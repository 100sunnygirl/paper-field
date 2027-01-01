//! 文库数据库的唯一访问通道。
//!
//! 渲染进程不再直连 SQLite：读走只读授权的连接池，写走单连接写池，
//! 批量写在一个事务里执行，任一步受影响行数不符合期望就整体回滚。
//! 每条语句先在本连接上预编译检查：只允许单条语句，拒绝 ATTACH / DETACH /
//! VACUUM 与白名单外的 PRAGMA，读连接只接受只读语句。即使页面被注入脚本，
//! 也无法借 SQL 在磁盘上写出任意文件。

use std::ffi::{c_char, c_int, c_void, CStr};
use std::path::{Path, PathBuf};
use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use libsqlite3_sys as ffi;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sqlx::sqlite::{
    SqliteConnectOptions, SqliteConnection, SqliteJournalMode, SqlitePool, SqlitePoolOptions,
};
use sqlx::{Column, Decode, Row, Sqlite, TypeInfo, ValueRef};
use tauri::{AppHandle, State};

pub const DB_FILE: &str = "paper-field.db";

#[derive(Clone)]
struct Pools {
    path: PathBuf,
    reader: SqlitePool,
    writer: SqlitePool,
}

#[derive(Default)]
pub struct Db {
    pools: tokio::sync::Mutex<Option<Pools>>,
    /// 换回旧库之后置位：直到重启都不再打开数据库。
    sealed: AtomicBool,
    /// 用户在「数据库不见了」的页面上明确选择从空文库开始。
    allow_new: AtomicBool,
}

/// 持有期间两个连接池保持关闭，要用数据库的调用都等着。
pub struct Closed<'a>(#[allow(dead_code)] tokio::sync::MutexGuard<'a, Option<Pools>>);

impl Db {
    async fn pools(&self, app: &AppHandle) -> Result<Pools, DbError> {
        let mut guard = self.pools.lock().await;
        if let Some(pools) = guard.as_ref() {
            return Ok(pools.clone());
        }
        if !crate::instance::held() {
            return Err(DbError::sql(
                "另一个 Paper Field 正在使用这个文库，请先关闭它再打开",
            ));
        }
        if matches!(
            crate::restore::restore_status(),
            crate::restore::RestoreStatus::Stuck { .. }
        ) {
            return Err(DbError::sql("上一次恢复没有完成，为保护数据暂不打开文库"));
        }
        if self.sealed.load(Ordering::SeqCst) {
            return Err(DbError::sql(
                "文库已经换回所选的备份，请重新启动 Paper Field",
            ));
        }
        let dir = crate::app_config_dir(app).map_err(DbError::sql)?;
        if !self.allow_new.load(Ordering::SeqCst) && crate::safeguard::database_lost(&dir) {
            return Err(DbError::sql(
                "找不到文库的数据库文件，没有新建空文库。可以从下面的备份里恢复。",
            ));
        }
        let path = dir.join(DB_FILE);
        let pools = open_library(&path).await?;
        *guard = Some(pools.clone());
        Ok(pools)
    }

    /// 结构变更（CREATE / ALTER / DROP）提交后换一批读连接。
    ///
    /// 早先载入过表结构的读连接不会马上察觉变更：对刚加了列的表做 `SELECT *` 时，
    /// sqlx 按旧列数取值会越界 panic，查询静默返回空结果。旧池不主动 close：
    /// 已经拿到它的调用照常做完，最后一个引用释放时连接随之关闭。
    async fn refresh_reader(&self) {
        let mut guard = self.pools.lock().await;
        let Some(pools) = guard.as_mut() else { return };
        match open_reader(&pools.path).await {
            Ok(fresh) => pools.reader = fresh,
            Err(err) => eprintln!("[paper-field] 结构变更后重建读连接失败：{err}"),
        }
    }

    async fn execute(&self, pools: &Pools, sql: &str, params: &[Value]) -> Result<u64, DbError> {
        let rows = execute_on(&pools.writer, sql, params).await?;
        if changes_schema(sql) {
            self.refresh_reader().await;
        }
        Ok(rows)
    }

    async fn batch(&self, pools: &Pools, steps: &[Step]) -> Result<Vec<u64>, DbError> {
        let rows = batch_on(&pools.writer, steps).await?;
        if steps.iter().any(|step| changes_schema(&step.sql)) {
            self.refresh_reader().await;
        }
        Ok(rows)
    }

    /// 关闭两个连接池：最后一个连接关闭时 SQLite 会做检查点并删掉 -wal。
    pub async fn close(&self) {
        drop(self.hold_closed().await);
    }

    /// 关闭连接池，并在返回值丢弃之前不让它重新打开：换数据库文件时，
    /// 后台的读写不能在两次改名之间把文件又打开、或新建出一个空库。
    pub async fn hold_closed(&self) -> Closed<'_> {
        let mut guard = self.pools.lock().await;
        if let Some(pools) = guard.take() {
            pools.writer.close().await;
            pools.reader.close().await;
        }
        Closed(guard)
    }

    pub fn seal(&self) {
        self.sealed.store(true, Ordering::SeqCst);
    }
}

/// `expect`：一步的受影响行数必须满足的条件。
#[derive(Deserialize, Default, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Expect {
    /// 恰好 1 行
    One,
    /// 至少 1 行
    Some,
    /// 不检查
    #[default]
    Any,
}

impl Expect {
    fn accepts(self, rows: u64) -> bool {
        match self {
            Expect::One => rows == 1,
            Expect::Some => rows >= 1,
            Expect::Any => true,
        }
    }
}

#[derive(Deserialize, Debug, Clone)]
pub struct Step {
    pub sql: String,
    #[serde(default)]
    pub params: Vec<Value>,
    #[serde(default)]
    pub expect: Expect,
}

/// 前端据 `kind` 区分「前提被改了」（conflict）与真正的 SQL 错误。
#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DbError {
    Conflict { step: usize },
    Sql { message: String },
}

impl DbError {
    fn sql(message: impl Into<String>) -> Self {
        DbError::Sql {
            message: message.into(),
        }
    }
}

impl From<sqlx::Error> for DbError {
    fn from(err: sqlx::Error) -> Self {
        DbError::sql(err.to_string())
    }
}

impl std::fmt::Display for DbError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DbError::Conflict { step } => write!(f, "写入冲突（第 {} 步）", step + 1),
            DbError::Sql { message } => f.write_str(message),
        }
    }
}

fn base_options(path: &Path) -> SqliteConnectOptions {
    SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .busy_timeout(Duration::from_secs(5))
        .foreign_keys(true)
        // macOS 的 fsync 只把数据交给硬盘，不保证真的写下去，断电仍可能丢或写乱；
        // 这两项让 SQLite 在提交和检查点时用 F_FULLFSYNC 等它写完。其他系统上不起作用。
        .pragma("fullfsync", "1")
        .pragma("checkpoint_fullfsync", "1")
}

async fn open_pools(path: &Path) -> Result<Pools, DbError> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| DbError::sql(e.to_string()))?;
    }
    // 先建写池：它负责在文件不存在时创建数据库并切到 WAL。
    let writer = SqlitePoolOptions::new()
        .max_connections(1)
        .min_connections(0)
        .idle_timeout(None)
        .max_lifetime(None)
        .after_connect(|conn, _| {
            Box::pin(async move { install_authorizer(conn, Role::Writer).await })
        })
        .connect_with(base_options(path))
        .await?;
    let reader = open_reader(path).await?;
    Ok(Pools {
        path: path.to_path_buf(),
        reader,
        writer,
    })
}

async fn open_reader(path: &Path) -> Result<SqlitePool, DbError> {
    Ok(SqlitePoolOptions::new()
        .max_connections(4)
        .min_connections(0)
        .after_connect(|conn, _| {
            Box::pin(async move { install_authorizer(conn, Role::Reader).await })
        })
        .connect_with(base_options(path))
        .await?)
}

/// 打开文库的唯一入口：先只读地看一眼版本号，再建读写连接池。
///
/// 库的版本号比本应用认识的新：更新版本的 Paper Field 写过它（比如装回了旧安装包）。
/// 旧版不认识新结构，照常读写可能写坏新版本的数据，所以连接池不交出去，
/// 任何 db_* 命令都拿到同一条提示，装回新版即可正常打开。
///
/// 必须在建写池之前拦：写池一连上就把日志模式切到 WAL（改写文件头），
/// 关闭时还会做检查点、删掉 -wal / -shm。建池之后的那次检查只兜底一种情况：
/// 新版本号还留在没归并的 -wal 里，只读预检看不到。
async fn open_library(path: &Path) -> Result<Pools, DbError> {
    if let Some(version) = newer_schema_on_disk(path).await {
        return Err(DbError::sql(newer_schema_message(version)));
    }
    let pools = open_pools(path).await?;
    if let Err(err) = refuse_newer_schema(&pools).await {
        pools.writer.close().await;
        pools.reader.close().await;
        return Err(err);
    }
    Ok(pools)
}

/// 不建写连接、不改文件地读出库的 `user_version`，比本应用认识的新时返回它。
///
/// `immutable` 让 SQLite 不加锁、不建 -shm，也不碰 -wal；文件不存在、打不开或读不出时
/// 返回 None，由调用方照常处理（`open_library` 建池后还会再查一次）。
/// 启动阶段改写 PDF 路径（library::relativize_database）也先过这一关。
pub(crate) async fn newer_schema_on_disk(path: &Path) -> Option<i64> {
    if !path.is_file() {
        return None;
    }
    let options = SqliteConnectOptions::new()
        .filename(path)
        .read_only(true)
        .immutable(true)
        .create_if_missing(false);
    let mut conn = match sqlx::ConnectOptions::connect(&options).await {
        Ok(conn) => conn,
        Err(err) => {
            eprintln!("[paper-field] 只读预检打开数据库失败：{err}");
            return None;
        }
    };
    let version = sqlx::query_scalar::<_, i64>("PRAGMA user_version")
        .fetch_one(&mut conn)
        .await;
    let _ = sqlx::Connection::close(conn).await;
    match version {
        Ok(version) if version > crate::restore::SCHEMA_VERSION => Some(version),
        Ok(_) => None,
        Err(err) => {
            eprintln!("[paper-field] 只读预检读取版本号失败：{err}");
            None
        }
    }
}

/// 建池之后的兜底检查（见 `open_library`）。
async fn refuse_newer_schema(pools: &Pools) -> Result<(), DbError> {
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(&pools.reader)
        .await?;
    if version > crate::restore::SCHEMA_VERSION {
        return Err(DbError::sql(newer_schema_message(version)));
    }
    Ok(())
}

fn newer_schema_message(version: i64) -> String {
    format!(
        "这个文库已由更新版本的 Paper Field 打开过（数据库版本 {version}，本版本只认识到 {}）。\
         为保护数据，本版本不会读写它。请安装最新版 Paper Field 后再打开，数据都还在。",
        crate::restore::SCHEMA_VERSION
    )
}

fn changes_schema(sql: &str) -> bool {
    matches!(leading_keyword(sql).as_str(), "CREATE" | "ALTER" | "DROP")
}

/// 写连接只有一条：上一次调用若在 BEGIN 之后没能 ROLLBACK（回滚本身失败，或任务中途 panic），
/// 它会带着未结束的事务回到池里，之后的写入都不会提交。每次写之前先收拾掉。
async fn end_stray_transaction(conn: &mut SqliteConnection) -> Result<(), DbError> {
    let in_transaction = {
        let mut handle = conn.lock_handle().await?;
        // SAFETY: 句柄在 lock_handle 期间独占且有效。
        unsafe { ffi::sqlite3_get_autocommit(handle.as_raw_handle().as_ptr()) == 0 }
    };
    if in_transaction {
        eprintln!("[paper-field] 写连接上有未结束的事务，先回滚");
        sqlx::query("ROLLBACK").execute(&mut *conn).await?;
    }
    Ok(())
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Role {
    Reader,
    Writer,
}

async fn install_authorizer(conn: &mut SqliteConnection, role: Role) -> Result<(), sqlx::Error> {
    let mut handle = conn.lock_handle().await?;
    let db = handle.as_raw_handle().as_ptr();
    let callback: unsafe extern "C" fn(
        *mut c_void,
        c_int,
        *const c_char,
        *const c_char,
        *const c_char,
        *const c_char,
    ) -> c_int = match role {
        Role::Reader => authorize_reader,
        Role::Writer => authorize_writer,
    };
    // SAFETY: db 是本连接的有效句柄，lock_handle 期间独占；回调不持有任何指针。
    let rc = unsafe { ffi::sqlite3_set_authorizer(db, Some(callback), ptr::null_mut()) };
    if rc != ffi::SQLITE_OK {
        return Err(sqlx::Error::Protocol("无法安装 SQLite 授权回调".into()));
    }
    Ok(())
}

/// SAFETY 约定：SQLite 传入的字符串指针要么为空，要么是以 NUL 结尾的 UTF-8。
unsafe fn arg_str<'a>(p: *const c_char) -> Option<&'a str> {
    if p.is_null() {
        None
    } else {
        CStr::from_ptr(p).to_str().ok()
    }
}

fn pragma_allowed(name: Option<&str>, value: Option<&str>, role: Role) -> bool {
    let Some(name) = name.map(str::to_ascii_lowercase) else {
        return false;
    };
    match name.as_str() {
        // 只读查询：表结构、版本号、日志模式、完整性与外键核查
        "table_info" | "table_xinfo" | "index_list" => true,
        "integrity_check" | "foreign_key_check" => value.is_none(),
        "user_version" | "journal_mode" => {
            value.is_none() || (role == Role::Writer && name == "user_version")
        }
        "foreign_keys" | "wal_checkpoint" => role == Role::Writer,
        _ => false,
    }
}

unsafe extern "C" fn authorize_writer(
    _: *mut c_void,
    action: c_int,
    arg1: *const c_char,
    arg2: *const c_char,
    _: *const c_char,
    _: *const c_char,
) -> c_int {
    match action {
        ffi::SQLITE_ATTACH | ffi::SQLITE_DETACH => ffi::SQLITE_DENY,
        ffi::SQLITE_PRAGMA => {
            if pragma_allowed(arg_str(arg1), arg_str(arg2), Role::Writer) {
                ffi::SQLITE_OK
            } else {
                ffi::SQLITE_DENY
            }
        }
        _ => ffi::SQLITE_OK,
    }
}

unsafe extern "C" fn authorize_reader(
    _: *mut c_void,
    action: c_int,
    arg1: *const c_char,
    arg2: *const c_char,
    _: *const c_char,
    _: *const c_char,
) -> c_int {
    match action {
        ffi::SQLITE_SELECT | ffi::SQLITE_READ | ffi::SQLITE_FUNCTION | ffi::SQLITE_RECURSIVE => {
            ffi::SQLITE_OK
        }
        ffi::SQLITE_PRAGMA => {
            if pragma_allowed(arg_str(arg1), arg_str(arg2), Role::Reader) {
                ffi::SQLITE_OK
            } else {
                ffi::SQLITE_DENY
            }
        }
        _ => ffi::SQLITE_DENY,
    }
}

/// 跳过空白、注释与空语句（前导分号）后的第一个关键字（大写）。
/// SQLite 会把 `;VACUUM …` 前面的空语句跳过，这里也得跳过，否则关键字过滤会被绕开。
fn leading_keyword(sql: &str) -> String {
    let mut rest = sql;
    loop {
        rest = rest.trim_start_matches(|c: char| c.is_whitespace() || c == ';');
        if let Some(after) = rest.strip_prefix("--") {
            rest = after.split_once('\n').map_or("", |(_, tail)| tail);
        } else if let Some(after) = rest.strip_prefix("/*") {
            rest = after.split_once("*/").map_or("", |(_, tail)| tail);
        } else {
            break;
        }
    }
    rest.chars()
        .take_while(|c| c.is_ascii_alphabetic())
        .collect::<String>()
        .to_ascii_uppercase()
}

/// 在本连接上预编译整段 SQL：必须恰好一条语句；读连接上还必须是只读语句。
/// 授权回调在预编译时生效，被拒的语句在这里就报错。
async fn vet(conn: &mut SqliteConnection, sql: &str, role: Role) -> Result<(), DbError> {
    if matches!(
        leading_keyword(sql).as_str(),
        "VACUUM" | "ATTACH" | "DETACH"
    ) {
        return Err(DbError::sql("不允许的语句"));
    }
    let mut handle = conn.lock_handle().await?;
    let db = handle.as_raw_handle().as_ptr();
    let bytes = sql.as_bytes();
    let len = c_int::try_from(bytes.len()).map_err(|_| DbError::sql("语句过长"))?;
    // SAFETY: db 独占；SQL 缓冲区在本函数内有效，按长度传入，不要求 NUL 结尾。
    unsafe {
        let start = bytes.as_ptr().cast::<c_char>();
        let end = start.add(bytes.len());
        let mut cursor = start;
        let mut count = 0usize;
        while cursor < end {
            let mut stmt: *mut ffi::sqlite3_stmt = ptr::null_mut();
            let mut tail: *const c_char = ptr::null();
            let remaining = c_int::try_from(end.offset_from(cursor)).unwrap_or(len);
            let rc = ffi::sqlite3_prepare_v2(db, cursor, remaining, &mut stmt, &mut tail);
            if rc != ffi::SQLITE_OK {
                let message = CStr::from_ptr(ffi::sqlite3_errmsg(db))
                    .to_string_lossy()
                    .into_owned();
                return Err(DbError::sql(message));
            }
            if stmt.is_null() {
                break; // 只剩空白或注释
            }
            count += 1;
            let readonly = ffi::sqlite3_stmt_readonly(stmt) != 0;
            ffi::sqlite3_finalize(stmt);
            if count > 1 {
                return Err(DbError::sql("一次只能执行一条语句"));
            }
            if role == Role::Reader && !readonly {
                return Err(DbError::sql("读取通道只接受只读语句"));
            }
            if tail.is_null() || tail <= cursor {
                break;
            }
            cursor = tail;
        }
        if count == 0 {
            return Err(DbError::sql("空语句"));
        }
    }
    Ok(())
}

/// 语句文本来自前端：可执行的范围由 `vet` 与授权回调限定，值一律走绑定参数。
fn bind_all<'q>(
    sql: &str,
    params: &'q [Value],
) -> sqlx::query::Query<'q, Sqlite, sqlx::sqlite::SqliteArguments> {
    let mut query = sqlx::query(sqlx::AssertSqlSafe(sql.to_owned()));
    for value in params {
        query = match value {
            Value::Null => query.bind(None::<String>),
            Value::Bool(b) => query.bind(i64::from(*b)),
            Value::Number(n) => match n.as_i64() {
                Some(i) => query.bind(i),
                None => query.bind(n.as_f64().unwrap_or_default()),
            },
            Value::String(s) => query.bind(s.as_str()),
            other => query.bind(other.to_string()),
        };
    }
    query
}

fn to_json(row: &sqlx::sqlite::SqliteRow) -> Result<Map<String, Value>, DbError> {
    let mut out = Map::new();
    for (index, column) in row.columns().iter().enumerate() {
        let raw = row.try_get_raw(index)?;
        let value = if raw.is_null() {
            Value::Null
        } else {
            match raw.type_info().name() {
                "INTEGER" | "NUMERIC" | "BOOLEAN" => Value::from(
                    <i64 as Decode<Sqlite>>::decode(raw)
                        .map_err(|e| DbError::sql(e.to_string()))?,
                ),
                "REAL" => Value::from(
                    <f64 as Decode<Sqlite>>::decode(raw)
                        .map_err(|e| DbError::sql(e.to_string()))?,
                ),
                "BLOB" => Value::from(
                    <Vec<u8> as Decode<Sqlite>>::decode(raw)
                        .map_err(|e| DbError::sql(e.to_string()))?,
                ),
                _ => Value::from(
                    <String as Decode<Sqlite>>::decode(raw)
                        .map_err(|e| DbError::sql(e.to_string()))?,
                ),
            }
        };
        out.insert(column.name().to_string(), value);
    }
    Ok(out)
}

async fn select_on(
    pool: &SqlitePool,
    sql: &str,
    params: &[Value],
) -> Result<Vec<Map<String, Value>>, DbError> {
    let mut conn = pool.acquire().await?;
    vet(&mut conn, sql, Role::Reader).await?;
    let rows = bind_all(sql, params).fetch_all(&mut *conn).await?;
    rows.iter().map(to_json).collect()
}

/// 单条写入，自动提交（PRAGMA wal_checkpoint 这类不能放进事务的语句也走这里）。
async fn execute_on(pool: &SqlitePool, sql: &str, params: &[Value]) -> Result<u64, DbError> {
    let mut conn = pool.acquire().await?;
    end_stray_transaction(&mut conn).await?;
    vet(&mut conn, sql, Role::Writer).await?;
    Ok(bind_all(sql, params)
        .execute(&mut *conn)
        .await?
        .rows_affected())
}

async fn batch_on(pool: &SqlitePool, steps: &[Step]) -> Result<Vec<u64>, DbError> {
    let mut conn = pool.acquire().await?;
    end_stray_transaction(&mut conn).await?;
    sqlx::query("BEGIN IMMEDIATE").execute(&mut *conn).await?;
    let mut out = Vec::with_capacity(steps.len());
    for (index, step) in steps.iter().enumerate() {
        let result = async {
            vet(&mut conn, &step.sql, Role::Writer).await?;
            let rows = bind_all(&step.sql, &step.params)
                .execute(&mut *conn)
                .await?
                .rows_affected();
            if step.expect.accepts(rows) {
                Ok(rows)
            } else {
                Err(DbError::Conflict { step: index })
            }
        }
        .await;
        match result {
            Ok(rows) => out.push(rows),
            Err(err) => {
                let _ = sqlx::query("ROLLBACK").execute(&mut *conn).await;
                return Err(err);
            }
        }
    }
    if let Err(err) = sqlx::query("COMMIT").execute(&mut *conn).await {
        let _ = sqlx::query("ROLLBACK").execute(&mut *conn).await;
        return Err(err.into());
    }
    Ok(out)
}

#[tauri::command]
pub async fn db_select(
    app: AppHandle,
    db: State<'_, Db>,
    sql: String,
    params: Vec<Value>,
) -> Result<Vec<Map<String, Value>>, DbError> {
    let pools = db.pools(&app).await?;
    select_on(&pools.reader, &sql, &params).await
}

#[tauri::command]
pub async fn db_execute(
    app: AppHandle,
    db: State<'_, Db>,
    sql: String,
    params: Vec<Value>,
) -> Result<u64, DbError> {
    let pools = db.pools(&app).await?;
    db.execute(&pools, &sql, &params).await
}

#[tauri::command]
pub async fn db_batch(
    app: AppHandle,
    db: State<'_, Db>,
    steps: Vec<Step>,
) -> Result<Vec<u64>, DbError> {
    let pools = db.pools(&app).await?;
    db.batch(&pools, &steps).await
}

/// 重启前（恢复文库）由前端调用；之后的访问会重新打开连接池。
#[tauri::command]
pub async fn db_close(db: State<'_, Db>) -> Result<(), DbError> {
    db.close().await;
    Ok(())
}

/// 数据库文件不见了、但目录里有过文库（见 safeguard::database_lost）。
#[tauri::command]
pub fn db_lost(app: AppHandle) -> Result<bool, String> {
    Ok(crate::safeguard::database_lost(&crate::app_config_dir(
        &app,
    )?))
}

/// 用户明确选择从空文库开始；旧的数据库、备份和 PDF 都不动。
#[tauri::command]
pub fn db_start_new(db: State<'_, Db>) {
    db.allow_new.store(true, Ordering::SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    async fn pools(name: &str) -> (std::path::PathBuf, Pools) {
        let dir = crate::test_util::unique_temp_dir(&format!("pf-db-{name}"));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(DB_FILE);
        let pools = open_pools(&path).await.unwrap();
        execute_on(
            &pools.writer,
            "CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT, n REAL)",
            &[],
        )
        .await
        .unwrap();
        (dir, pools)
    }

    fn step(sql: &str, params: Vec<Value>, expect: Expect) -> Step {
        Step {
            sql: sql.into(),
            params,
            expect,
        }
    }

    /// 3.51.3 之前的 SQLite 在多个连接同时写入和做检查点时，极少数情况下会弄坏 WAL 模式的库。
    #[test]
    fn bundled_sqlite_has_the_wal_reset_fix() {
        // SAFETY: 无参数，返回编译进来的版本号。
        assert!(unsafe { ffi::sqlite3_libversion_number() } >= 3_051_003);
    }

    /// 落盘参数要设在写连接上；pragma 被授权回调挡住，所以直接按同一份选项连一次。
    #[tokio::test]
    async fn commits_wait_for_the_disk_on_macos() {
        let dir = crate::test_util::unique_temp_dir("pf-db-fullfsync");
        std::fs::create_dir_all(&dir).unwrap();
        let options = base_options(&dir.join(DB_FILE));
        let mut conn = sqlx::ConnectOptions::connect(&options).await.unwrap();
        for (sql, want) in [
            ("PRAGMA fullfsync", 1i64),
            ("PRAGMA checkpoint_fullfsync", 1),
            ("PRAGMA synchronous", 2),
        ] {
            let got: i64 = sqlx::query_scalar(sql).fetch_one(&mut conn).await.unwrap();
            assert_eq!(got, want, "{sql}");
        }
    }

    /// 换数据库文件期间，要用数据库的调用得等着，不能把文件重新打开。
    #[tokio::test]
    async fn nothing_can_reopen_the_library_while_it_is_held_closed() {
        let (_dir, p) = pools("held").await;
        let db = Db::default();
        *db.pools.lock().await = Some(p.clone());
        let closed = db.hold_closed().await;
        assert!(p.writer.is_closed() && p.reader.is_closed());
        assert!(db.pools.try_lock().is_err());
        drop(closed);
        assert!(db.pools.try_lock().unwrap().is_none());
    }

    /// 删除前核对内容没有变化的那条语句（src/lib/repo.ts deleteGuarded）要过得了授权回调，
    /// 读写两边算出同样的文本，内容变了就不成立。
    #[tokio::test]
    async fn delete_guard_statement_runs_on_both_connections() {
        let (_dir, p) = pools("guard").await;
        for sql in [
            "CREATE TABLE m (key TEXT PRIMARY KEY, value TEXT)",
            "INSERT INTO t (v) VALUES ('一'), ('二')",
        ] {
            execute_on(&p.writer, sql, &[]).await.unwrap();
        }
        let content = "json_array((SELECT json_group_array(json_array(length(\"v\"), \"v\")) \
                       FROM (SELECT * FROM t WHERE v IN (SELECT value FROM json_each(?)) ORDER BY rowid)))";
        let ids = json!("[\"一\",\"二\"]");
        let read = || async {
            let sql = format!("SELECT {content} AS c");
            select_on(&p.reader, &sql, &[ids.clone()]).await.unwrap()[0]["c"].clone()
        };
        let before = read().await;
        let guard = || {
            step(
                &format!(
                    "INSERT OR REPLACE INTO m (key, value) SELECT 'g', '1' WHERE {content} = ?"
                ),
                vec![ids.clone(), before.clone()],
                Expect::One,
            )
        };
        batch_on(&p.writer, &[guard()]).await.unwrap();
        execute_on(&p.writer, "INSERT INTO t (v) VALUES ('二')", &[])
            .await
            .unwrap();
        assert_eq!(
            batch_on(&p.writer, &[guard()]).await.unwrap_err(),
            DbError::Conflict { step: 0 }
        );
    }

    #[tokio::test]
    async fn newer_schema_is_refused_and_left_untouched() {
        let (_dir, p) = pools("newer").await;
        let newer = crate::restore::SCHEMA_VERSION + 1;
        execute_on(&p.writer, &format!("PRAGMA user_version = {newer}"), &[])
            .await
            .unwrap();
        execute_on(&p.writer, "INSERT INTO t (v) VALUES ('keep')", &[])
            .await
            .unwrap();
        let err = refuse_newer_schema(&p).await.unwrap_err();
        assert!(err.to_string().contains("更新版本"), "{err}");
        assert!(err.to_string().contains(&newer.to_string()), "{err}");
        let rows = select_on(&p.reader, "SELECT v FROM t", &[]).await.unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["v"], json!("keep"));
    }

    /// 离线写好一份「更新版本」的库：不经 open_pools，日志模式由调用方定。
    async fn write_newer_db(name: &str, journal: SqliteJournalMode) -> std::path::PathBuf {
        let dir = crate::test_util::unique_temp_dir(&format!("pf-db-{name}"));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(DB_FILE);
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(
                SqliteConnectOptions::new()
                    .filename(&path)
                    .create_if_missing(true)
                    .journal_mode(journal),
            )
            .await
            .unwrap();
        for sql in [
            "CREATE TABLE papers (id TEXT PRIMARY KEY, title TEXT)".to_string(),
            "INSERT INTO papers VALUES ('p1', '读过的论文')".to_string(),
            format!(
                "PRAGMA user_version = {}",
                crate::restore::SCHEMA_VERSION + 1
            ),
        ] {
            sqlx::query(sqlx::AssertSqlSafe(sql))
                .execute(&pool)
                .await
                .unwrap();
        }
        pool.close().await;
        path
    }

    fn sidecars(path: &Path) -> Vec<String> {
        ["-wal", "-shm", "-journal"]
            .iter()
            .filter(|suffix| PathBuf::from(format!("{}{suffix}", path.display())).exists())
            .map(|suffix| suffix.to_string())
            .collect()
    }

    #[tokio::test]
    async fn newer_library_on_disk_is_refused_before_any_byte_changes() {
        for (name, journal) in [
            ("newer-delete", SqliteJournalMode::Delete),
            ("newer-wal", SqliteJournalMode::Wal),
        ] {
            let path = write_newer_db(name, journal).await;
            let before = std::fs::read(&path).unwrap();
            assert!(sidecars(&path).is_empty(), "{name}");
            assert_eq!(
                newer_schema_on_disk(&path).await,
                Some(crate::restore::SCHEMA_VERSION + 1),
                "{name}"
            );
            let err = match open_library(&path).await {
                Err(err) => err,
                Ok(_) => panic!("{name}: newer library was opened"),
            };
            assert!(err.to_string().contains("更新版本"), "{name}: {err}");
            assert_eq!(
                std::fs::read(&path).unwrap(),
                before,
                "{name}: bytes changed"
            );
            assert!(sidecars(&path).is_empty(), "{name}: {:?}", sidecars(&path));
        }
    }

    #[tokio::test]
    async fn precheck_passes_missing_current_and_older_libraries() {
        let dir = crate::test_util::unique_temp_dir("pf-db-precheck");
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(newer_schema_on_disk(&dir.join(DB_FILE)).await, None);
        let (_dir, p) = pools("precheck").await;
        let current = crate::restore::SCHEMA_VERSION;
        execute_on(&p.writer, &format!("PRAGMA user_version = {current}"), &[])
            .await
            .unwrap();
        let path = p.path.clone();
        p.writer.close().await;
        p.reader.close().await;
        assert_eq!(newer_schema_on_disk(&path).await, None);
        let reopened = open_library(&path).await.unwrap();
        reopened.writer.close().await;
        reopened.reader.close().await;
    }

    #[tokio::test]
    async fn current_and_older_schema_open_normally() {
        let (_dir, p) = pools("current").await;
        refuse_newer_schema(&p).await.unwrap();
        let current = crate::restore::SCHEMA_VERSION;
        execute_on(&p.writer, &format!("PRAGMA user_version = {current}"), &[])
            .await
            .unwrap();
        refuse_newer_schema(&p).await.unwrap();
    }

    #[tokio::test]
    async fn execute_reports_rows_and_select_returns_typed_json() {
        let (_dir, p) = pools("rows").await;
        let n = execute_on(
            &p.writer,
            "INSERT INTO t (v, n) VALUES (?, ?), (?, ?)",
            &[json!("a"), json!(1.5), json!(null), json!(2)],
        )
        .await
        .unwrap();
        assert_eq!(n, 2);
        let rows = select_on(&p.reader, "SELECT id, v, n FROM t ORDER BY id", &[])
            .await
            .unwrap();
        assert_eq!(rows[0]["v"], json!("a"));
        assert_eq!(rows[0]["n"], json!(1.5));
        assert_eq!(rows[1]["v"], Value::Null);
        assert_eq!(rows[0]["id"], json!(1));
        assert_eq!(
            execute_on(&p.writer, "UPDATE t SET v = 'x' WHERE v = 'missing'", &[])
                .await
                .unwrap(),
            0
        );
    }

    #[tokio::test]
    async fn batch_rolls_back_whole_transaction_on_unmet_expectation() {
        let (_dir, p) = pools("conflict").await;
        let err = batch_on(
            &p.writer,
            &[
                step("INSERT INTO t (v) VALUES ('kept?')", vec![], Expect::One),
                step("UPDATE t SET v = 'x' WHERE id = 999", vec![], Expect::One),
            ],
        )
        .await
        .unwrap_err();
        assert_eq!(err, DbError::Conflict { step: 1 });
        let rows = select_on(&p.reader, "SELECT count(*) AS c FROM t", &[])
            .await
            .unwrap();
        assert_eq!(rows[0]["c"], json!(0));
        // 回滚后连接仍可用
        let ok = batch_on(
            &p.writer,
            &[step("INSERT INTO t (v) VALUES ('a')", vec![], Expect::One)],
        )
        .await
        .unwrap();
        assert_eq!(ok, vec![1]);
    }

    #[tokio::test]
    async fn batch_sql_error_rolls_back() {
        let (_dir, p) = pools("sqlerr").await;
        let err = batch_on(
            &p.writer,
            &[
                step("INSERT INTO t (v) VALUES ('a')", vec![], Expect::Any),
                step("INSERT INTO nope VALUES (1)", vec![], Expect::Any),
            ],
        )
        .await
        .unwrap_err();
        assert!(matches!(err, DbError::Sql { .. }));
        let rows = select_on(&p.reader, "SELECT count(*) AS c FROM t", &[])
            .await
            .unwrap();
        assert_eq!(rows[0]["c"], json!(0));
    }

    #[tokio::test]
    async fn migrations_style_ddl_and_user_version_are_transactional() {
        let (_dir, p) = pools("ddl").await;
        let err = batch_on(
            &p.writer,
            &[
                step("ALTER TABLE t ADD COLUMN extra TEXT", vec![], Expect::Any),
                step("PRAGMA user_version = 7", vec![], Expect::Any),
                step("INSERT INTO missing VALUES (1)", vec![], Expect::Any),
            ],
        )
        .await;
        assert!(err.is_err());
        let v = select_on(&p.reader, "PRAGMA user_version", &[])
            .await
            .unwrap();
        assert_eq!(v[0]["user_version"], json!(0));
        let cols = select_on(
            &p.reader,
            "SELECT name FROM pragma_table_info('t') WHERE name = 'extra'",
            &[],
        )
        .await
        .unwrap();
        assert!(cols.is_empty());
    }

    #[tokio::test]
    async fn rejects_multiple_statements_and_file_writing_statements() {
        let (dir, p) = pools("deny").await;
        let outside = dir.join("evil.db");
        let outside_sql = outside.to_string_lossy().replace('\'', "''");
        for sql in [
            "INSERT INTO t (v) VALUES ('a'); DELETE FROM t".to_string(),
            format!("ATTACH DATABASE '{outside_sql}' AS evil"),
            format!("VACUUM INTO '{outside_sql}'"),
            format!("/* c */ vacuum into '{outside_sql}'"),
            "PRAGMA writable_schema = 1".to_string(),
        ] {
            assert!(
                execute_on(&p.writer, &sql, &[]).await.is_err(),
                "writer must reject: {sql}"
            );
        }
        assert!(select_on(
            &p.reader,
            &format!("SELECT 1; VACUUM INTO '{outside_sql}'"),
            &[]
        )
        .await
        .is_err());
        assert!(!outside.exists());
        // 尾随分号与注释不算第二条语句
        assert_eq!(
            execute_on(&p.writer, "INSERT INTO t (v) VALUES ('a'); -- note", &[])
                .await
                .unwrap(),
            1
        );
    }

    #[tokio::test]
    async fn reader_cannot_write() {
        let (_dir, p) = pools("reader").await;
        for sql in [
            "INSERT INTO t (v) VALUES ('a')",
            "DELETE FROM t",
            "CREATE TABLE x (a)",
            "PRAGMA user_version = 3",
        ] {
            assert!(
                select_on(&p.reader, sql, &[]).await.is_err(),
                "reader must reject: {sql}"
            );
        }
        assert!(select_on(&p.reader, "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 3) SELECT count(*) AS n FROM c", &[])
            .await
            .is_ok());
        assert!(select_on(
            &p.reader,
            "SELECT json_extract('{\"a\":1}', '$.a') AS a",
            &[]
        )
        .await
        .is_ok());
    }

    #[tokio::test]
    async fn triggers_and_wal_checkpoint_work_on_writer() {
        let (_dir, p) = pools("trigger").await;
        execute_on(
            &p.writer,
            "CREATE TRIGGER trg AFTER INSERT ON t BEGIN UPDATE t SET v = 'set' WHERE id = NEW.id; END",
            &[],
        )
        .await
        .unwrap();
        execute_on(&p.writer, "INSERT INTO t (v) VALUES ('x')", &[])
            .await
            .unwrap();
        let rows = select_on(&p.reader, "SELECT v FROM t", &[]).await.unwrap();
        assert_eq!(rows[0]["v"], json!("set"));
        execute_on(&p.writer, "PRAGMA wal_checkpoint(FULL)", &[])
            .await
            .unwrap();
        execute_on(&p.writer, "PRAGMA foreign_keys = ON", &[])
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn readers_see_new_columns_after_a_schema_batch() {
        let (_dir, p) = pools("schema").await;
        execute_on(&p.writer, "INSERT INTO t (v) VALUES ('a')", &[])
            .await
            .unwrap();
        let db = Db::default();
        *db.pools.lock().await = Some(p.clone());
        // 让读连接先载入旧表结构
        select_on(
            &p.reader,
            "SELECT name FROM pragma_table_info('t') WHERE name = 'extra'",
            &[],
        )
        .await
        .unwrap();
        db.batch(
            &p,
            &[step(
                "ALTER TABLE t ADD COLUMN extra TEXT NOT NULL DEFAULT 'e'",
                vec![],
                Expect::Any,
            )],
        )
        .await
        .unwrap();
        let reader = db.pools.lock().await.as_ref().unwrap().reader.clone();
        let rows = select_on(&reader, "SELECT * FROM t WHERE v = ?", &[json!("a")])
            .await
            .unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["extra"], json!("e"));
    }

    #[tokio::test]
    async fn a_stray_transaction_on_the_writer_is_rolled_back_before_the_next_write() {
        let (_dir, p) = pools("stray").await;
        {
            let mut conn = p.writer.acquire().await.unwrap();
            sqlx::query("BEGIN IMMEDIATE")
                .execute(&mut *conn)
                .await
                .unwrap();
            sqlx::query("INSERT INTO t (v) VALUES ('lost')")
                .execute(&mut *conn)
                .await
                .unwrap();
            // 不提交、不回滚就把连接还回池里
        }
        batch_on(
            &p.writer,
            &[step(
                "INSERT INTO t (v) VALUES ('kept')",
                vec![],
                Expect::One,
            )],
        )
        .await
        .unwrap();
        execute_on(&p.writer, "INSERT INTO t (v) VALUES ('also')", &[])
            .await
            .unwrap();
        let rows = select_on(&p.reader, "SELECT v FROM t ORDER BY id", &[])
            .await
            .unwrap();
        let values: Vec<_> = rows.iter().map(|row| row["v"].clone()).collect();
        assert_eq!(values, vec![json!("kept"), json!("also")]);
    }

    #[test]
    fn leading_keyword_skips_comments() {
        assert_eq!(leading_keyword("  -- x\n /* y */ vacuum"), "VACUUM");
        assert_eq!(leading_keyword("SELECT 1"), "SELECT");
        assert_eq!(leading_keyword("/* unterminated"), "");
        assert_eq!(leading_keyword(";VACUUM INTO 'x'"), "VACUUM");
        assert_eq!(
            leading_keyword(" ; ;\n-- c\n; /* d */ ;attach 'x' AS y"),
            "ATTACH"
        );
    }

    #[tokio::test]
    async fn leading_semicolons_do_not_bypass_the_keyword_filter() {
        let (dir, p) = pools("semi").await;
        let outside = dir.join("evil.db");
        let outside_sql = outside.to_string_lossy().replace('\'', "''");
        for sql in [
            format!(";VACUUM INTO '{outside_sql}'"),
            format!(" ; ;VACUUM INTO '{outside_sql}'"),
            format!(";/* c */; vacuum into '{outside_sql}'"),
            format!(";-- c\nVACUUM INTO '{outside_sql}'"),
            format!(";ATTACH DATABASE '{outside_sql}' AS evil"),
            format!("; ;attach '{outside_sql}' AS evil"),
            ";DETACH DATABASE evil".to_string(),
        ] {
            let err = execute_on(&p.writer, &sql, &[]).await.unwrap_err();
            assert_eq!(
                err,
                DbError::sql("不允许的语句"),
                "writer must reject: {sql}"
            );
            assert!(
                select_on(&p.reader, &sql, &[]).await.is_err(),
                "reader must reject: {sql}"
            );
        }
        assert!(!outside.exists());
    }

    #[tokio::test]
    async fn reader_allows_readonly_integrity_and_fk_checks_but_rejects_arg_form() {
        let (_dir, p) = pools("integrity").await;
        let ic = select_on(&p.reader, "PRAGMA integrity_check", &[])
            .await
            .unwrap();
        assert_eq!(ic[0]["integrity_check"], json!("ok"));
        let fk = select_on(&p.reader, "PRAGMA foreign_key_check", &[])
            .await
            .unwrap();
        assert!(fk.is_empty());
        assert!(select_on(&p.reader, "PRAGMA integrity_check(1)", &[])
            .await
            .is_err());
    }
}

/// 旧版本留下的真实文库（tests/fixtures/schema，见 scripts/schema-fixtures.mjs）：
/// 把 src/lib/schema.ts 迁移每一个样本时发出的读和批量写，原样经本模块的连接池
/// （授权回调、预编译检查、打包的 SQLite）重放，读到的行必须与 sql.js 上记录的一致，
/// 迁移完用户数据一行不差。Vitest 那边保证 ops 与当前迁移代码同步。
#[cfg(test)]
mod migration_fixtures {
    use super::*;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Fixture {
        fixture: String,
        user_version: i64,
        target_version: i64,
        snapshot: Vec<Snapshot>,
        ops: Vec<Op>,
        after: Vec<Snapshot>,
    }

    #[derive(Deserialize)]
    struct Snapshot {
        table: String,
        sql: String,
        rows: Vec<Map<String, Value>>,
    }

    #[derive(Deserialize)]
    #[serde(tag = "op", rename_all = "lowercase")]
    enum Op {
        Select {
            sql: String,
            params: Vec<Value>,
            rows: Vec<Map<String, Value>>,
        },
        Batch {
            steps: Vec<Step>,
        },
    }

    fn fixture_dir() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("tests")
            .join("fixtures")
            .join("schema")
    }

    fn fixtures() -> Vec<(PathBuf, Fixture)> {
        let mut out: Vec<(PathBuf, Fixture)> = std::fs::read_dir(fixture_dir())
            .expect("tests/fixtures/schema")
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.extension().and_then(|e| e.to_str()) == Some("json"))
            .map(|path| {
                let raw = std::fs::read_to_string(&path).unwrap();
                let fixture: Fixture = serde_json::from_str(&raw)
                    .unwrap_or_else(|err| panic!("{}: {err}", path.display()));
                (path.with_extension("db"), fixture)
            })
            .collect();
        out.sort_by(|a, b| a.1.fixture.cmp(&b.1.fixture));
        out
    }

    async fn user_version(pool: &SqlitePool) -> i64 {
        let rows = select_on(pool, "PRAGMA user_version", &[]).await.unwrap();
        rows[0]["user_version"].as_i64().unwrap()
    }

    #[tokio::test]
    async fn every_fixture_migrates_through_the_desktop_pools_without_losing_rows() {
        let all = fixtures();
        assert!(
            all.iter()
                .any(|(_, f)| f.user_version == crate::restore::SCHEMA_VERSION),
            "缺少 user_version = {} 的旧库样本",
            crate::restore::SCHEMA_VERSION
        );
        for (db_file, fixture) in all {
            let name = fixture.fixture.as_str();
            assert_eq!(
                fixture.target_version,
                crate::restore::SCHEMA_VERSION,
                "{name}.json 过期：运行 scripts/schema-fixtures.mjs"
            );
            let dir = crate::test_util::unique_temp_dir(&format!("pf-fixture-{name}"));
            std::fs::create_dir_all(&dir).unwrap();
            let path = dir.join(DB_FILE);
            std::fs::copy(&db_file, &path).unwrap();
            let mut pools = open_pools(&path).await.unwrap();
            assert_eq!(
                user_version(&pools.reader).await,
                fixture.user_version,
                "{name}"
            );

            for (index, op) in fixture.ops.iter().enumerate() {
                match op {
                    Op::Select { sql, params, rows } => {
                        let got = select_on(&pools.reader, sql, params)
                            .await
                            .unwrap_or_else(|err| panic!("{name} op {index}: {err}\n{sql}"));
                        assert_eq!(&got, rows, "{name} op {index}: {sql}");
                    }
                    Op::Batch { steps } => {
                        batch_on(&pools.writer, steps)
                            .await
                            .unwrap_or_else(|err| panic!("{name} op {index}: {err}"));
                        if steps.iter().any(|step| changes_schema(&step.sql)) {
                            pools.reader = open_reader(&path).await.unwrap();
                        }
                    }
                }
            }

            assert_eq!(
                user_version(&pools.reader).await,
                crate::restore::SCHEMA_VERSION,
                "{name}"
            );
            for snap in &fixture.snapshot {
                let got = select_on(&pools.reader, &snap.sql, &[])
                    .await
                    .unwrap_or_else(|err| panic!("{name} {}: {err}", snap.table));
                assert_eq!(
                    got, snap.rows,
                    "{name}: {} 迁移后与迁移前不一致",
                    snap.table
                );
            }
            for table in &fixture.after {
                let got = select_on(&pools.reader, &table.sql, &[])
                    .await
                    .unwrap_or_else(|err| panic!("{name} {}: {err}", table.table));
                assert_eq!(
                    got, table.rows,
                    "{name}: {} 迁移后的全部列与 sql.js 记录不一致",
                    table.table
                );
            }
            pools.writer.close().await;
            pools.reader.close().await;

            let plain = SqlitePoolOptions::new()
                .max_connections(1)
                .connect_with(SqliteConnectOptions::new().filename(&path))
                .await
                .unwrap();
            let check: String = sqlx::query_scalar("PRAGMA integrity_check")
                .fetch_one(&plain)
                .await
                .unwrap();
            assert_eq!(check, "ok", "{name}");
            plain.close().await;
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
}
