//! Zip backup of the database, the library PDFs, and non-secret settings.
//! Restore copies the current database aside before replacing anything.
//! The zip is written beside `dest` and renamed over it only once complete;
//! its last entry, `manifest.json`, lets restore spot a backup missing PDFs.

use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use sqlx::Row;
use tauri::{AppHandle, State};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use crate::app_config_dir;
use crate::job_progress::Reporter;
use crate::secrets::scrub_json_secrets;

/// 用户在进度卡上点了「取消」。文件写完一个查一次；没写完的 zip 随即删除，目标文件不受影响。
static CANCEL: AtomicBool = AtomicBool::new(false);
const CANCELLED: &str = "BACKUP_CANCELLED";

pub(crate) const MANIFEST: &str = "manifest.json";

/// Entries this large need the zip64 format (the limit is 4 GiB - 1, compressed or not;
/// the margin covers incompressible data growing a little).
const ZIP64_FROM: u64 = 4_000_000_000;

fn stamp() -> String {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis().to_string())
        .unwrap_or_else(|_| "0".to_string())
}

fn config_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app_config_dir(app)
}

pub fn database_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(config_dir(app)?.join("paper-field.db"))
}

#[cfg(test)]
fn copy_sqlite_family(src: &Path, dest: &Path) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|err| err.to_string())?;
    }
    fs::copy(src, dest).map_err(|err| format!("复制数据库失败：{err}"))?;
    for suffix in ["-wal", "-shm", "-journal"] {
        let extra = PathBuf::from(format!("{}{suffix}", src.display()));
        if extra.exists() {
            let dest_extra = PathBuf::from(format!("{}{suffix}", dest.display()));
            fs::copy(&extra, &dest_extra).map_err(|err| format!("复制数据库日志失败：{err}"))?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn backup_database_file(
    app: AppHandle,
    from_version: Option<i64>,
    to_version: Option<i64>,
) -> Result<String, String> {
    create_premigrate_snapshot(database_file(&app)?, from_version, to_version).await
}

/// Holds the restore lock so an abandon can't swap the database mid-copy.
#[cfg(test)]
async fn backup_database_at(db: PathBuf) -> Result<String, String> {
    let _guard = crate::restore::OP_LOCK.lock().await;
    tauri::async_runtime::spawn_blocking(move || copy_database_aside(&db))
        .await
        .map_err(|err| err.to_string())?
}

#[cfg(test)]
fn copy_database_aside(src: &Path) -> Result<String, String> {
    if !src.exists() {
        return Ok(String::new());
    }
    let dest = src.with_file_name(format!("paper-field.db.premigrate-{}", stamp()));
    copy_sqlite_family(src, &dest)?;
    Ok(dest.display().to_string())
}

/// Returns whether the file existed and was added.
fn add_file(
    zip: &mut ZipWriter<File>,
    options: SimpleFileOptions,
    name: &str,
    path: &Path,
) -> Result<bool, String> {
    if !path.exists() {
        return Ok(false);
    }
    let mut file = File::open(path).map_err(|err| err.to_string())?;
    // zip 默认的格式放不下超过 4 GiB 的单个文件。
    let large = file.metadata().is_ok_and(|meta| meta.len() >= ZIP64_FROM);
    zip.start_file(name, options.large_file(large))
        .map_err(|err| err.to_string())?;
    // Stream: a large PDF is never held in memory whole.
    std::io::copy(&mut file, zip).map_err(|err| err.to_string())?;
    Ok(true)
}

fn add_scrubbed_settings(
    zip: &mut ZipWriter<File>,
    options: SimpleFileOptions,
    name: &str,
    path: &Path,
) -> Result<bool, String> {
    if !path.exists() {
        return Ok(false);
    }
    let raw = fs::read_to_string(path).map_err(|err| err.to_string())?;
    let scrubbed = scrub_json_secrets(&raw);
    zip.start_file(name, options)
        .map_err(|err| err.to_string())?;
    zip.write_all(scrubbed.as_bytes())
        .map_err(|err| err.to_string())?;
    Ok(true)
}

/// 弹出保存对话框后写备份；用户取消时返回 None。路径只来自系统对话框。
#[tauri::command]
pub async fn create_library_backup(app: AppHandle) -> Result<Option<String>, String> {
    let kind = crate::platform::PickKind::SaveFile {
        default_name: "paper-field-backup.zip",
        filter: ("Zip", &["zip"]),
    };
    let Some(dest) = crate::platform::pick_path(&app, "备份文库", kind).await? else {
        return Ok(None);
    };
    let dest = dest.to_string_lossy().to_string();
    CANCEL.store(false, Ordering::SeqCst);
    let mut reporter = Reporter::begin(&app, "backup");
    backup_at(config_dir(&app)?, dest.clone(), move |done, total| {
        reporter.step(done, total);
        !CANCEL.load(Ordering::SeqCst)
    })
    .await?;
    Ok(Some(dest))
}

#[tauri::command]
pub fn cancel_library_backup() {
    CANCEL.store(true, Ordering::SeqCst);
}

/// Holds the restore lock so an abandon can't move files back into
/// `library/` (or swap the database) while the zip is being written.
/// `step(done, total)` 在每个文件之后调用，返回 false 表示要停下来。
async fn backup_at(
    dir: PathBuf,
    dest: String,
    mut step: impl FnMut(usize, usize) -> bool + Send + 'static,
) -> Result<(), String> {
    let _guard = crate::restore::OP_LOCK.lock().await;
    let db = dir.join("paper-field.db");
    let snap = dir.join(format!(".backup-snapshot-{}.db", stamp()));
    if db.exists() {
        snapshot_database(&db, &snap).await?;
    }
    let snap2 = snap.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        write_backup_zip(&dir, &snap2, &dest, &mut step)
    })
    .await
    .map_err(|err| err.to_string())
    .and_then(|r| r);
    let _ = fs::remove_file(&snap);
    result
}

/// Consistent copy of the live database via `VACUUM INTO`, independent of WAL state.
async fn snapshot_database(db: &Path, snap: &Path) -> Result<(), String> {
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
    let options = SqliteConnectOptions::new()
        .filename(db)
        .read_only(true)
        .create_if_missing(false);
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .map_err(|err| format!("打开数据库失败：{err}"))?;
    let result = sqlx::query("VACUUM INTO ?")
        .bind(snap.to_string_lossy().to_string())
        .execute(&pool)
        .await
        .map(|_| ())
        .map_err(|err| format!("生成数据库快照失败：{err}"));
    pool.close().await;
    if result.is_err() {
        let _ = fs::remove_file(snap);
    }
    result
}

/// Removes temporary `.backup-snapshot-*.db` / `.premigrate-tmp-*.db` files left behind by a crash.
pub fn cleanup_backup_snapshots(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let stale_backup = name.starts_with(".backup-snapshot-") && name.ends_with(".db");
        let stale_premigrate = name.starts_with(".premigrate-tmp-") && name.ends_with(".db");
        let stale_restore_tmp = name.starts_with(".premigrate-restore-") && name.ends_with(".tmp");
        if stale_backup || stale_premigrate || stale_restore_tmp {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// Parses `paper-field.db.premigrate-v<from>-to-v<to>-<ms>` or legacy `paper-field.db.premigrate-<ms>`.
/// Rejects sidecars (`-wal`, `-shm`, `-journal`), `.partial`, path separators, and `..`.
pub(crate) fn parse_premigrate_name(name: &str) -> Option<(Option<i64>, Option<i64>, u128)> {
    if name.contains('/') || name.contains('\\') || name.contains("..") || name.contains('\0') {
        return None;
    }
    let rest = name.strip_prefix("paper-field.db.premigrate-")?;
    if rest.is_empty() {
        return None;
    }
    if let Some(after_v) = rest.strip_prefix('v') {
        let (from_s, tail) = after_v.split_once("-to-v")?;
        let (to_s, ms_s) = tail.split_once('-')?;
        if from_s.is_empty()
            || to_s.is_empty()
            || ms_s.is_empty()
            || !from_s.bytes().all(|b| b.is_ascii_digit())
            || !to_s.bytes().all(|b| b.is_ascii_digit())
            || !ms_s.bytes().all(|b| b.is_ascii_digit())
        {
            return None;
        }
        return Some((
            Some(from_s.parse().ok()?),
            Some(to_s.parse().ok()?),
            ms_s.parse().ok()?,
        ));
    }
    if !rest.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some((None, None, rest.parse().ok()?))
}

pub(crate) fn fresh_nonexistent_path(dir: &Path, prefix: &str, suffix: &str) -> PathBuf {
    let base_ms: u128 = stamp().parse().unwrap_or(0);
    for offset in 0..10_000u128 {
        let candidate = dir.join(format!("{prefix}{}{suffix}", base_ms + offset));
        if fs::symlink_metadata(&candidate).is_err() {
            return candidate;
        }
    }
    dir.join(format!("{prefix}{}-fallback{suffix}", base_ms))
}

/// Verifies `PRAGMA integrity_check == "ok"` and returns `(user_version, paper_count)`.
pub(crate) async fn verify_and_inspect_db(path: &Path) -> Result<(i64, Option<i64>), String> {
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
    let options = SqliteConnectOptions::new()
        .filename(path)
        .read_only(true)
        .create_if_missing(false);
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .map_err(|err| format!("打开数据库快照失败：{err}"))?;
    let outcome = async {
        let ic: String = sqlx::query("PRAGMA integrity_check")
            .fetch_one(&pool)
            .await
            .map_err(|err| format!("校验数据库快照失败：{err}"))?
            .get(0);
        if ic != "ok" {
            return Err(format!("数据库快照完整性校验未通过：{ic}"));
        }
        let version: i64 = sqlx::query("PRAGMA user_version")
            .fetch_one(&pool)
            .await
            .map_err(|err| format!("读取快照版本失败：{err}"))?
            .get(0);
        let papers: Option<i64> = sqlx::query("SELECT count(*) FROM papers")
            .fetch_one(&pool)
            .await
            .ok()
            .and_then(|row| row.try_get(0).ok());
        Ok((version, papers))
    }
    .await;
    pool.close().await;
    outcome
}

/// Windows `FlushFileBuffers` (called by `File::sync_all`) requires write access on the handle;
/// opening read-only with `File::open` fails with `ERROR_ACCESS_DENIED (os error 5)`.
fn sync_file(path: &Path) -> std::io::Result<()> {
    fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)?
        .sync_all()
}

/// `VACUUM INTO` a fresh file, verify it and flush it to disk. Returns what
/// `verify_and_inspect_db` found; the caller removes `snap` on error.
pub(crate) async fn verified_snapshot(
    db: &Path,
    snap: &Path,
) -> Result<(i64, Option<i64>), String> {
    snapshot_database(db, snap).await?;
    let found = verify_and_inspect_db(snap).await?;
    sync_file(snap).map_err(|err| format!("落盘数据库快照失败：{err}"))?;
    Ok(found)
}

/// Creates a verified single-file snapshot via `VACUUM INTO` + `PRAGMA integrity_check`
/// before any schema migration runs, returning the snapshot filename inside `app_config_dir`.
pub async fn create_premigrate_snapshot(
    db: PathBuf,
    from_version: Option<i64>,
    to_version: Option<i64>,
) -> Result<String, String> {
    let _guard = crate::restore::OP_LOCK.lock().await;
    if !db.exists() {
        return Ok(String::new());
    }
    let dir = db
        .parent()
        .ok_or_else(|| "无法解析数据库所在目录".to_string())?
        .to_path_buf();
    let tmp = fresh_nonexistent_path(&dir, ".premigrate-tmp-", ".db");
    if let Err(err) = verified_snapshot(&db, &tmp).await {
        let _ = fs::remove_file(&tmp);
        return Err(format!("迁移前快照校验失败：{err}"));
    }
    let prefix = match (from_version, to_version) {
        (Some(from), Some(to)) if from >= 0 && to >= 0 => {
            format!("paper-field.db.premigrate-v{from}-to-v{to}-")
        }
        _ => "paper-field.db.premigrate-".to_string(),
    };
    let dest = fresh_nonexistent_path(&dir, &prefix, "");
    let name = dest
        .file_name()
        .ok_or_else(|| "生成的快照文件名无效".to_string())?
        .to_string_lossy()
        .into_owned();
    if let Err(err) = fs::rename(&tmp, &dest) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("保存迁移前快照失败：{err}"));
    }
    Ok(name)
}

/// Where a copy of the database that can be put back came from.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum CopyKind {
    /// Taken before a schema migration.
    Upgrade,
    /// The daily copy (safeguard.rs).
    Auto,
    /// A database moved aside by a restore or rollback: `<dir>/paper-field.db`.
    Replaced,
}

/// Resolves a copy's name (never a path) to its database file.
pub(crate) fn database_copy(dir: &Path, name: &str) -> Option<(CopyKind, PathBuf)> {
    if parse_premigrate_name(name).is_some() {
        return Some((CopyKind::Upgrade, dir.join(name)));
    }
    if crate::safeguard::parse_auto_name(name).is_some() {
        return Some((CopyKind::Auto, dir.join(name)));
    }
    crate::safeguard::is_replaced_dir(name)
        .then(|| (CopyKind::Replaced, dir.join(name).join("paper-field.db")))
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PremigrateItem {
    pub name: String,
    pub kind: CopyKind,
    pub from_version: Option<i64>,
    pub to_version: Option<i64>,
    pub created_ms: u128,
    pub bytes: u64,
    pub schema_version: Option<i64>,
    pub papers: Option<i64>,
}

fn sqlite_family_bytes(main: &Path) -> u64 {
    let mut total = fs::symlink_metadata(main).map(|m| m.len()).unwrap_or(0);
    for suffix in ["-wal", "-shm", "-journal"] {
        let side = PathBuf::from(format!("{}{suffix}", main.display()));
        if let Ok(meta) = fs::symlink_metadata(&side) {
            if meta.is_file() {
                total += meta.len();
            }
        }
    }
    total
}

pub async fn list_premigrate_at(dir: PathBuf) -> Result<Vec<PremigrateItem>, String> {
    let mut out = Vec::new();
    for entry in fs::read_dir(&dir).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some((kind, path)) = database_copy(&dir, &name) else {
            continue;
        };
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_file() || meta.file_type().is_symlink() {
            continue;
        }
        let bytes = sqlite_family_bytes(&path);
        // The daily copies were verified when written and carry what the list
        // shows in their name: opening each one again would make the page slow.
        if let Some(auto) = crate::safeguard::parse_auto_name(&name) {
            out.push(PremigrateItem {
                name,
                kind,
                from_version: None,
                to_version: None,
                created_ms: auto.created_ms,
                bytes,
                schema_version: Some(auto.version),
                papers: Some(auto.papers),
            });
            continue;
        }
        let (from_version, to_version, created_ms) =
            parse_premigrate_name(&name).unwrap_or_else(|| {
                let ms = name.rsplit('-').next().and_then(|ms| ms.parse().ok());
                (None, None, ms.unwrap_or(0))
            });
        let (schema_version, papers) = match verify_and_inspect_db(&path).await {
            Ok((ver, count)) => (Some(ver), count),
            Err(_) => (from_version, None),
        };
        out.push(PremigrateItem {
            name,
            kind,
            from_version,
            to_version,
            created_ms,
            bytes,
            schema_version,
            papers,
        });
    }
    out.sort_by(|a, b| {
        b.created_ms
            .cmp(&a.created_ms)
            .then_with(|| b.name.cmp(&a.name))
    });
    Ok(out)
}

#[tauri::command]
pub async fn list_premigrate_backups(app: AppHandle) -> Result<Vec<PremigrateItem>, String> {
    list_premigrate_at(config_dir(&app)?).await
}

pub async fn delete_premigrate_at(dir: &Path, name: &str) -> Result<(), String> {
    let _guard = crate::restore::OP_LOCK.lock().await;
    let Some((CopyKind::Upgrade | CopyKind::Auto, target)) = database_copy(dir, name) else {
        return Err("不是有效的迁移前快照名称".into());
    };
    if crate::restore::pending_marker(dir) {
        return Err("有尚未完成的文库恢复，暂不能清理快照".into());
    }
    let meta = fs::symlink_metadata(&target).map_err(|_| "快照文件不存在".to_string())?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err("不是有效的迁移前快照文件".into());
    }
    fs::remove_file(&target).map_err(|e| format!("删除快照失败：{e}"))?;
    for suffix in ["-wal", "-shm", "-journal"] {
        let side = dir.join(format!("{name}{suffix}"));
        if fs::symlink_metadata(&side).is_ok_and(|m| m.is_file() && !m.file_type().is_symlink()) {
            let _ = fs::remove_file(&side);
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn delete_premigrate_backup(app: AppHandle, name: String) -> Result<(), String> {
    delete_premigrate_at(&config_dir(&app)?, &name).await
}

/// Replaces `paper-field.db` with a verified copy of `name` (keeping `name` intact),
/// moving the displaced live database (+ `-wal`/`-shm`/`-journal`) into `<preserve_prefix>-<ts>/`.
/// Caller must close `Db` pools before calling so no live handles remain open.
pub async fn swap_in_premigrate_at(
    dir: &Path,
    name: &str,
    preserve_prefix: &str,
) -> Result<String, String> {
    let _guard = crate::restore::OP_LOCK.lock().await;
    let Some((kind, snap)) = database_copy(dir, name) else {
        return Err("不是有效的迁移前快照名称".into());
    };
    if crate::restore::pending_marker(dir) {
        return Err("有尚未完成的文库恢复，请先完成或放弃恢复".into());
    }
    let meta = fs::symlink_metadata(&snap).map_err(|_| "迁移前快照文件不存在".to_string())?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err("迁移前快照文件无效".into());
    }
    let (ver, _) = verify_and_inspect_db(&snap).await?;
    if ver > crate::restore::SCHEMA_VERSION {
        return Err(format!(
            "该快照来自更高版本的应用（数据库版本 {ver}），当前应用支持到版本 {}，请先升级应用",
            crate::restore::SCHEMA_VERSION
        ));
    }
    let staged = fresh_nonexistent_path(dir, ".premigrate-restore-", ".tmp");
    if let Err(err) = verified_snapshot(&snap, &staged).await {
        let _ = fs::remove_file(&staged);
        return Err(format!("准备快照副本失败：{err}"));
    }
    // A full restore moved the PDFs aside together with this database.
    if kind == CopyKind::Replaced {
        if let Err(err) = copy_missing_pdfs(&dir.join(name).join("library"), &dir.join("library")) {
            let _ = fs::remove_file(&staged);
            return Err(format!("找回这份文库的 PDF 失败：{err}"));
        }
    }

    let preserve_dir = fresh_nonexistent_path(dir, &format!("{preserve_prefix}-"), "");
    // From here until `end_swap` a quit leaves no live database: the marker lets
    // the next launch finish (safeguard::finish_interrupted_swap).
    let begun = fs::create_dir_all(&preserve_dir)
        .map_err(|e| format!("创建原数据保护目录失败：{e}"))
        .and_then(|()| crate::safeguard::begin_swap(dir, &staged, &preserve_dir));
    if let Err(err) = begun {
        let _ = fs::remove_dir(&preserve_dir);
        let _ = fs::remove_file(&staged);
        return Err(err);
    }
    let mut moved: Vec<(PathBuf, PathBuf)> = Vec::new();
    for file_name in [
        "paper-field.db",
        "paper-field.db-wal",
        "paper-field.db-shm",
        "paper-field.db-journal",
    ] {
        let live = dir.join(file_name);
        if fs::symlink_metadata(&live).is_ok() {
            let saved = preserve_dir.join(file_name);
            if let Err(err) = fs::rename(&live, &saved) {
                for (orig, bak) in moved.into_iter().rev() {
                    let _ = fs::rename(bak, orig);
                }
                give_up_swap(dir, &preserve_dir, &staged);
                return Err(format!("移存当前数据库失败：{err}"));
            }
            moved.push((live, saved));
        }
    }

    let live_db = dir.join("paper-field.db");
    if let Err(err) = fs::rename(&staged, &live_db) {
        for (orig, bak) in moved.into_iter().rev() {
            let _ = fs::rename(bak, orig);
        }
        give_up_swap(dir, &preserve_dir, &staged);
        return Err(format!("替换数据库失败：{err}"));
    }
    crate::safeguard::end_swap(dir);
    if moved.is_empty() {
        let _ = fs::remove_dir(&preserve_dir);
    }
    Ok(preserve_dir.display().to_string())
}

/// The old files were put back in this launch. If that failed too, the marker and
/// the staged copy stay, so the next launch still ends up with a database.
fn give_up_swap(dir: &Path, preserve: &Path, staged: &Path) {
    let _ = fs::remove_dir(preserve);
    if dir.join("paper-field.db").exists() || !preserve.exists() {
        let _ = fs::remove_file(staged);
        crate::safeguard::end_swap(dir);
    }
}

/// Copies PDFs that are missing from `to`; never replaces one that is there.
fn copy_missing_pdfs(from: &Path, to: &Path) -> std::io::Result<()> {
    if !from.is_dir() {
        return Ok(());
    }
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let dest = to.join(entry.file_name());
        if !entry.file_type()?.is_file() || fs::symlink_metadata(&dest).is_ok() {
            continue;
        }
        let partial = to.join(format!("{}.partial", entry.file_name().to_string_lossy()));
        fs::copy(entry.path(), &partial)?;
        fs::rename(&partial, &dest)?;
    }
    Ok(())
}

/// 迁移失败或受保护论文指纹校验不通过时的自动回滚：异常库移入 `quarantine-migration-<ts>/`，
/// 原 `premigrate` 快照原样保留并复制回 `paper-field.db`。
#[tauri::command]
pub async fn rollback_premigrate_database(
    app: AppHandle,
    db: State<'_, crate::db::Db>,
    name: String,
) -> Result<String, String> {
    // 换完之前不让任何读写重新打开数据库。
    let _closed = db.hold_closed().await;
    swap_in_premigrate_at(&config_dir(&app)?, &name, "quarantine-migration").await
}

/// 用户主动回滚到指定的迁移前快照：当前库先完整移入 `pre-restore-<ts>/`（出现在「恢复前的原数据」中），
/// 再将所选快照复制回 `paper-field.db`。
#[tauri::command]
pub async fn restore_premigrate_backup(
    app: AppHandle,
    db: State<'_, crate::db::Db>,
    name: String,
) -> Result<String, String> {
    let _closed = db.hold_closed().await;
    let preserved = swap_in_premigrate_at(&config_dir(&app)?, &name, "pre-restore").await?;
    // 前端接着就重启：界面上还是旧内容，期间的写入不该落进刚换回来的库。
    db.seal();
    Ok(preserved)
}

/// `<dest>.partial` (or `.partial-<n>` if taken), created fresh beside `dest`
/// so the final rename stays on one filesystem.
fn create_partial(dest: &Path) -> Result<(PathBuf, File), String> {
    let mut n = 0u32;
    loop {
        let mut name = dest.as_os_str().to_os_string();
        name.push(if n == 0 {
            ".partial".to_string()
        } else {
            format!(".partial-{n}")
        });
        let tmp = PathBuf::from(name);
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)
        {
            Ok(file) => return Ok((tmp, file)),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists && n < 1000 => n += 1,
            Err(err) => return Err(format!("无法创建备份：{err}")),
        }
    }
}

/// The previous backup at `dest` stays intact until the new one is complete
/// and synced; on any error the partial file is removed.
fn write_backup_zip(
    dir: &Path,
    snap: &Path,
    dest: &str,
    step: &mut dyn FnMut(usize, usize) -> bool,
) -> Result<(), String> {
    let dest = Path::new(dest);
    let (tmp, file) = create_partial(dest)?;
    let result = fill_backup_zip(dir, snap, file, step)
        .and_then(|()| fs::rename(&tmp, dest).map_err(|err| format!("保存备份失败：{err}")));
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

fn fill_backup_zip(
    dir: &Path,
    snap: &Path,
    file: File,
    step: &mut dyn FnMut(usize, usize) -> bool,
) -> Result<(), String> {
    // On error the writer's Drop still finishes a valid-looking zip: the caller deletes it.
    let mut zip = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let mut files = Vec::new();
    let library = dir.join("library");
    if library.is_dir() {
        for entry in fs::read_dir(&library).map_err(|err| err.to_string())? {
            let entry = entry.map_err(|err| err.to_string())?;
            let path = entry.path();
            if path
                .extension()
                .and_then(|ext| ext.to_str())
                .map(|ext| ext.eq_ignore_ascii_case("pdf"))
                != Some(true)
            {
                continue;
            }
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if name.contains("..") || name.contains('/') || name.contains('\\') {
                continue;
            }
            files.push((format!("library/{name}"), path));
        }
    }
    // 数据库也算一个文件，总数从一开始就准。
    let total = files.len() + 1;
    add_file(&mut zip, options, "paper-field.db", snap)?;
    if !step(1, total) {
        return Err(CANCELLED.into());
    }
    let mut pdfs = 0usize;
    for (index, (name, path)) in files.iter().enumerate() {
        if add_file(&mut zip, options, name, path)? {
            pdfs += 1;
        }
        if !step(index + 2, total) {
            return Err(CANCELLED.into());
        }
    }
    let mut settings = Vec::new();
    // biblio-settings.json 只有用户邮箱（个人信息、换台机器重填即可），不进备份。
    for name in ["llm-settings.json", "mineru-settings.json"] {
        if add_scrubbed_settings(
            &mut zip,
            options,
            &format!("settings/{name}"),
            &dir.join(name),
        )? {
            settings.push(name);
        }
    }
    // Last entry, so a zip that has it got everything before it.
    let created_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let manifest = serde_json::json!({
        "format": 1,
        "appVersion": env!("CARGO_PKG_VERSION"),
        "createdAt": created_ms,
        "pdfs": pdfs,
        "settings": settings,
    });
    zip.start_file(MANIFEST, options)
        .map_err(|err| err.to_string())?;
    zip.write_all(manifest.to_string().as_bytes())
        .map_err(|err| err.to_string())?;
    let file = zip.finish().map_err(|err| format!("完成备份失败：{err}"))?;
    file.sync_all()
        .map_err(|err| format!("写入备份失败：{err}"))
}

pub(crate) fn safe_entry_name(name: &str) -> Option<&str> {
    if name.is_empty() || name.starts_with('/') || name.starts_with('\\') || name.contains("..") {
        return None;
    }
    let normalized = name.replace('\\', "/");
    if normalized
        .split('/')
        .any(|part| part == ".." || part.is_empty() && normalized.contains("//"))
    {
        return None;
    }
    Some(name)
}

#[cfg(test)]
mod tester_backup_b1 {
    use super::*;
    use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions};
    use sqlx::Row;
    fn tmp(n: &str) -> PathBuf {
        crate::test_util::unique_temp_dir(&format!("pf-tester-{n}"))
    }

    #[test]
    fn b1_snapshot_includes_uncheckpointed_wal_writes() {
        tauri::async_runtime::block_on(async {
            let d = tmp("b1");
            let db = d.join("paper-field.db");
            let snap = d.join("snap.db");
            let opts = SqliteConnectOptions::new()
                .filename(&db)
                .create_if_missing(true)
                .journal_mode(SqliteJournalMode::Wal);
            let live = SqlitePoolOptions::new()
                .max_connections(1)
                .connect_with(opts)
                .await
                .unwrap();
            sqlx::query("PRAGMA wal_autocheckpoint=0")
                .execute(&live)
                .await
                .unwrap();
            sqlx::query("CREATE TABLE papers(id INTEGER PRIMARY KEY, t TEXT)")
                .execute(&live)
                .await
                .unwrap();
            for i in 0..50 {
                sqlx::query("INSERT INTO papers(t) VALUES (?)")
                    .bind(format!("p{i}"))
                    .execute(&live)
                    .await
                    .unwrap();
            }
            let wal = fs::metadata(d.join("paper-field.db-wal"))
                .map(|m| m.len())
                .unwrap_or(0);
            assert!(wal > 0, "precondition: WAL must hold uncheckpointed data");
            // live connection still open, WAL not checkpointed
            snapshot_database(&db, &snap).await.expect("snapshot");
            let s = SqlitePoolOptions::new()
                .connect_with(SqliteConnectOptions::new().filename(&snap).read_only(true))
                .await
                .unwrap();
            let n: i64 = sqlx::query("SELECT count(*) c FROM papers")
                .fetch_one(&s)
                .await
                .unwrap()
                .get("c");
            let ic: String = sqlx::query("PRAGMA integrity_check")
                .fetch_one(&s)
                .await
                .unwrap()
                .get(0);
            eprintln!("B1 wal_bytes={wal} snapshot_rows={n} integrity={ic}");
            assert_eq!(n, 50);
            assert_eq!(ic, "ok");
            // the raw main file alone (old behaviour) would miss them
            let raw = d.join("raw.db");
            fs::copy(&db, &raw).unwrap();
            let r = SqlitePoolOptions::new()
                .connect_with(SqliteConnectOptions::new().filename(&raw).read_only(true))
                .await;
            let raw_rows: i64 = match r {
                Ok(p) => sqlx::query("SELECT count(*) c FROM papers")
                    .fetch_one(&p)
                    .await
                    .map(|x| x.get("c"))
                    .unwrap_or(-1),
                Err(_) => -1,
            };
            eprintln!("B1 old-behaviour raw copy rows={raw_rows} (-1 = table missing)");
        });
    }

    #[test]
    fn b3_missing_db_not_created() {
        tauri::async_runtime::block_on(async {
            let d = tmp("b3");
            let db = d.join("paper-field.db");
            let snap = d.join("snap.db");
            assert!(snapshot_database(&db, &snap).await.is_err());
            assert!(!db.exists(), "BUG: empty db created");
            assert!(!snap.exists());
        });
    }

    #[test]
    fn b5_backup_waits_while_abandon_holds_lock() {
        let d = tmp("b5");
        fs::create_dir_all(d.join("library")).unwrap();
        fs::write(d.join("library").join("a.pdf"), b"%PDF a").unwrap();
        let dest = d.join("out.zip");
        // abandon_restore holds this lock while it moves files back into library/.
        let guard = crate::restore::OP_LOCK.blocking_lock();
        let (d2, dest2) = (d.clone(), dest.to_string_lossy().into_owned());
        let h = std::thread::spawn(move || {
            tauri::async_runtime::block_on(backup_at(d2, dest2, |_, _| true))
        });
        std::thread::sleep(std::time::Duration::from_millis(100));
        assert!(!h.is_finished(), "backup must wait for the restore lock");
        assert!(!dest.exists(), "nothing written while waiting");
        drop(guard);
        h.join().unwrap().unwrap();
        assert!(dest.exists());
    }

    #[test]
    fn b7_db_copy_waits_while_abandon_holds_lock() {
        let d = tmp("b7");
        fs::write(d.join("paper-field.db"), b"db").unwrap();
        fs::write(d.join("paper-field.db-wal"), b"wal").unwrap();
        fs::write(d.join("paper-field.db-shm"), b"shm").unwrap();
        let copies = |d: &Path| {
            fs::read_dir(d)
                .unwrap()
                .flatten()
                .filter(|e| {
                    e.file_name()
                        .to_string_lossy()
                        .starts_with("paper-field.db.premigrate-")
                })
                .count()
        };
        // While waiting nothing at all may be copied: not the db, nor its -wal / -shm.
        let guard = crate::restore::OP_LOCK.blocking_lock();
        let d2 = d.clone();
        let h = std::thread::spawn(move || {
            tauri::async_runtime::block_on(backup_database_at(d2.join("paper-field.db")))
        });
        std::thread::sleep(std::time::Duration::from_millis(100));
        assert!(!h.is_finished(), "db copy must wait for the restore lock");
        assert_eq!(copies(&d), 0, "nothing copied while waiting");
        drop(guard);
        let out = h.join().unwrap().unwrap();
        assert_eq!(fs::read(&out).unwrap(), b"db");
        assert_eq!(fs::read(format!("{out}-wal")).unwrap(), b"wal");
        assert_eq!(fs::read(format!("{out}-shm")).unwrap(), b"shm");
        assert_eq!(copies(&d), 3, "db, -wal and -shm copied once each");
        // No database yet: nothing to copy, empty path.
        assert_eq!(
            tauri::async_runtime::block_on(backup_database_at(
                tmp("b7-none").join("paper-field.db")
            ))
            .unwrap(),
            ""
        );
    }

    #[test]
    fn b6_backup_round_trip_keeps_bytes() {
        use std::io::Read;
        let d = tmp("b6");
        fs::create_dir_all(d.join("library")).unwrap();
        // Larger than io::copy's buffer so streaming really takes several chunks.
        let big: Vec<u8> = (0..300_000u32).map(|i| (i * 31 % 251) as u8).collect();
        fs::write(d.join("library").join("big.pdf"), &big).unwrap();
        fs::write(d.join("library").join("small.PDF"), b"%PDF s").unwrap();
        fs::write(d.join("library").join("skip.txt"), b"no").unwrap();
        let dest = d.join("out.zip");
        tauri::async_runtime::block_on(backup_at(
            d.clone(),
            dest.to_string_lossy().into_owned(),
            |_, _| true,
        ))
        .unwrap();
        let mut z = zip::ZipArchive::new(File::open(&dest).unwrap()).unwrap();
        let mut read = |n: &str| {
            let mut v = Vec::new();
            z.by_name(n).unwrap().read_to_end(&mut v).unwrap();
            v
        };
        assert_eq!(read("library/big.pdf"), big);
        assert_eq!(read("library/small.PDF"), b"%PDF s");
        assert!(z.by_name("library/skip.txt").is_err());
        assert!(fs::read_dir(&d).unwrap().flatten().all(|e| !e
            .file_name()
            .to_string_lossy()
            .starts_with(".backup-snapshot-")));
    }

    fn partials(d: &Path) -> Vec<String> {
        fs::read_dir(d)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.contains(".partial"))
            .collect()
    }

    #[test]
    fn b8_failed_backup_keeps_previous_zip_and_leaves_no_partial() {
        let d = tmp("b8");
        fs::create_dir_all(d.join("library")).unwrap();
        fs::write(d.join("library").join("a.pdf"), b"%PDF a").unwrap();
        // A directory named like a PDF: reading it fails halfway through the zip.
        fs::create_dir_all(d.join("library").join("broken.pdf")).unwrap();
        let dest = d.join("out.zip");
        fs::write(&dest, b"previous backup").unwrap();
        assert!(tauri::async_runtime::block_on(backup_at(
            d.clone(),
            dest.to_string_lossy().into_owned(),
            |_, _| true
        ))
        .is_err());
        assert_eq!(
            fs::read(&dest).unwrap(),
            b"previous backup",
            "old backup untouched"
        );
        assert!(partials(&d).is_empty(), "{:?}", partials(&d));
    }

    #[test]
    fn b8b_cancelled_backup_keeps_previous_zip_and_counts_files() {
        let d = tmp("b8b");
        fs::create_dir_all(d.join("library")).unwrap();
        for name in ["a.pdf", "b.pdf", "c.pdf"] {
            fs::write(d.join("library").join(name), b"%PDF").unwrap();
        }
        let dest = d.join("out.zip");
        fs::write(&dest, b"previous backup").unwrap();
        // add_file 找不到数据库快照时跳过；数据库仍占一个名额，总数 = 3 + 1。
        let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let log = seen.clone();
        let result = tauri::async_runtime::block_on(backup_at(
            d.clone(),
            dest.to_string_lossy().into_owned(),
            move |done, total| {
                log.lock().unwrap().push((done, total));
                done < 2
            },
        ));
        assert_eq!(result.unwrap_err(), CANCELLED);
        assert_eq!(*seen.lock().unwrap(), vec![(1, 4), (2, 4)]);
        assert_eq!(fs::read(&dest).unwrap(), b"previous backup");
        assert!(partials(&d).is_empty(), "{:?}", partials(&d));
    }

    #[test]
    fn b9_backup_replaces_dest_and_ends_with_manifest() {
        let d = tmp("b9");
        fs::create_dir_all(d.join("library")).unwrap();
        fs::write(d.join("library").join("a.pdf"), b"%PDF a").unwrap();
        fs::write(d.join("library").join("b.PDF"), b"%PDF b").unwrap();
        fs::write(
            d.join("biblio-settings.json"),
            br#"{"email":"reader@example.com"}"#,
        )
        .unwrap();
        fs::write(
            d.join("mineru-settings.json"),
            br#"{"version":2,"api":{"token":"secret-token"}}"#,
        )
        .unwrap();
        let dest = d.join("out.zip");
        fs::write(&dest, b"previous backup").unwrap();
        // Someone else's file on the first temp name: never reused or deleted.
        fs::write(d.join("out.zip.partial"), b"not ours").unwrap();
        tauri::async_runtime::block_on(backup_at(
            d.clone(),
            dest.to_string_lossy().into_owned(),
            |_, _| true,
        ))
        .unwrap();
        assert_eq!(fs::read(d.join("out.zip.partial")).unwrap(), b"not ours");
        assert_eq!(partials(&d), vec!["out.zip.partial".to_string()]);
        let mut z = zip::ZipArchive::new(File::open(&dest).unwrap()).unwrap();
        assert!(
            z.by_name("settings/biblio-settings.json").is_err(),
            "email stays out of the backup"
        );
        let mut mineru = String::new();
        std::io::Read::read_to_string(
            &mut z.by_name("settings/mineru-settings.json").unwrap(),
            &mut mineru,
        )
        .unwrap();
        assert!(!mineru.contains("secret-token"), "{mineru}");
        let last = z.by_index(z.len() - 1).unwrap();
        assert_eq!(last.name().unwrap(), MANIFEST, "manifest is the last entry");
        let m: serde_json::Value = serde_json::from_reader(last).unwrap();
        assert_eq!(
            (m["format"].as_u64(), m["pdfs"].as_u64()),
            (Some(1), Some(2))
        );
        assert_eq!(m["appVersion"], env!("CARGO_PKG_VERSION"));
        assert_eq!(m["settings"], serde_json::json!(["mineru-settings.json"]));
        assert!(m["createdAt"].as_u64().unwrap() > 0);
    }

    #[test]
    fn b10_backup_round_trips_through_restore() {
        let d = tmp("b10");
        let src = d.join("src");
        fs::create_dir_all(src.join("library")).unwrap();
        tauri::async_runtime::block_on(async {
            let o = SqliteConnectOptions::new()
                .filename(src.join("paper-field.db"))
                .create_if_missing(true);
            let p = SqlitePoolOptions::new()
                .max_connections(1)
                .connect_with(o)
                .await
                .unwrap();
            sqlx::query("CREATE TABLE papers(id INTEGER PRIMARY KEY)")
                .execute(&p)
                .await
                .unwrap();
            sqlx::query("INSERT INTO papers DEFAULT VALUES")
                .execute(&p)
                .await
                .unwrap();
            p.close().await;
        });
        fs::write(src.join("library").join("a.pdf"), b"%PDF a").unwrap();
        let zip_path = d.join("b.zip");
        tauri::async_runtime::block_on(backup_at(
            src.clone(),
            zip_path.to_string_lossy().into_owned(),
            |_, _| true,
        ))
        .unwrap();
        let live = d.join("live");
        fs::create_dir_all(&live).unwrap();
        let s = tauri::async_runtime::block_on(crate::restore::stage_restore(&live, &zip_path))
            .unwrap();
        assert_eq!((s.papers, s.pdfs), (1, 1));
        tauri::async_runtime::block_on(crate::restore::commit_preview(&live)).unwrap();
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis();
        let status = crate::restore::apply_pending_restore_at(&live, now);
        assert!(
            matches!(status, crate::restore::RestoreStatus::Restored { .. }),
            "{status:?}"
        );
        assert_eq!(
            fs::read(live.join("library").join("a.pdf")).unwrap(),
            b"%PDF a"
        );
        assert!(!live.join(MANIFEST).exists() && !live.join("library").join(MANIFEST).exists());
    }

    #[test]
    fn b11_db_copy_includes_rollback_journal() {
        let d = tmp("b11");
        fs::write(d.join("paper-field.db"), b"db").unwrap();
        fs::write(d.join("paper-field.db-journal"), b"journal").unwrap();
        let out = copy_database_aside(&d.join("paper-field.db")).unwrap();
        assert_eq!(fs::read(format!("{out}-journal")).unwrap(), b"journal");
    }

    #[test]
    fn b4_cleanup_removes_only_snapshots() {
        let d = tmp("b4");
        for n in [
            ".backup-snapshot-1.db",
            ".backup-snapshot-2.db",
            ".premigrate-tmp-1.db",
            ".premigrate-restore-1.tmp",
            "paper-field.db",
            ".backup-snapshot-x.txt",
        ] {
            fs::write(d.join(n), "x").unwrap();
        }
        cleanup_backup_snapshots(&d);
        assert!(
            !d.join(".backup-snapshot-1.db").exists() && !d.join(".backup-snapshot-2.db").exists()
        );
        assert!(
            !d.join(".premigrate-tmp-1.db").exists()
                && !d.join(".premigrate-restore-1.tmp").exists()
        );
        assert!(d.join("paper-field.db").exists() && d.join(".backup-snapshot-x.txt").exists());
    }

    #[test]
    fn m1_parse_premigrate_name_strictly_validates() {
        assert_eq!(
            parse_premigrate_name("paper-field.db.premigrate-v6-to-v7-1760000000000"),
            Some((Some(6), Some(7), 1760000000000))
        );
        assert_eq!(
            parse_premigrate_name("paper-field.db.premigrate-1750000000000"),
            Some((None, None, 1750000000000))
        );
        for bad in [
            "",
            "paper-field.db",
            "paper-field.db.premigrate-",
            "paper-field.db.premigrate-1750-wal",
            "paper-field.db.premigrate-1750.partial",
            "paper-field.db.premigrate-v6-to-v-1750",
            "../paper-field.db.premigrate-1750",
            "sub/paper-field.db.premigrate-1750",
        ] {
            assert_eq!(parse_premigrate_name(bad), None, "must reject {bad}");
        }
    }

    #[test]
    fn m2_verified_premigrate_snapshot_and_rollback_lifecycle() {
        tauri::async_runtime::block_on(async {
            let d = tmp("m2");
            let db_path = d.join("paper-field.db");
            let opts = SqliteConnectOptions::new()
                .filename(&db_path)
                .create_if_missing(true)
                .journal_mode(SqliteJournalMode::Wal);
            let live = SqlitePoolOptions::new()
                .max_connections(1)
                .connect_with(opts)
                .await
                .unwrap();
            sqlx::query("PRAGMA wal_autocheckpoint=0")
                .execute(&live)
                .await
                .unwrap();
            sqlx::query("CREATE TABLE papers (id TEXT PRIMARY KEY, title TEXT)")
                .execute(&live)
                .await
                .unwrap();
            sqlx::query("INSERT INTO papers (id, title) VALUES ('p1', 'Original Read Paper')")
                .execute(&live)
                .await
                .unwrap();
            sqlx::query("PRAGMA user_version = 6")
                .execute(&live)
                .await
                .unwrap();

            // 生成带版本号的 VACUUM INTO 快照（包含尚未 checkpoint 的 WAL 数据）
            let snap_name = create_premigrate_snapshot(db_path.clone(), Some(6), Some(7))
                .await
                .unwrap();
            assert!(
                snap_name.starts_with("paper-field.db.premigrate-v6-to-v7-"),
                "{snap_name}"
            );

            // 模拟迁移写坏了主库并关闭连接池
            sqlx::query("UPDATE papers SET title = 'Corrupted By Migration' WHERE id = 'p1'")
                .execute(&live)
                .await
                .unwrap();
            sqlx::query("PRAGMA user_version = 7")
                .execute(&live)
                .await
                .unwrap();
            live.close().await;

            // 列出快照：应包含版本号与论文数
            let listed = list_premigrate_at(d.clone()).await.unwrap();
            assert_eq!(listed.len(), 1);
            assert_eq!(listed[0].from_version, Some(6));
            assert_eq!(listed[0].to_version, Some(7));
            assert_eq!(listed[0].schema_version, Some(6));
            assert_eq!(listed[0].papers, Some(1));

            // 自动回滚：写坏的库移入 quarantine-migration-*，原快照保留不消耗，主库恢复为升级前数据
            let quarantine = swap_in_premigrate_at(&d, &snap_name, "quarantine-migration")
                .await
                .unwrap();
            assert!(Path::new(&quarantine).join("paper-field.db").is_file());
            assert!(
                d.join(&snap_name).is_file(),
                "premigrate snapshot itself must remain intact"
            );

            let restored = SqlitePoolOptions::new()
                .max_connections(1)
                .connect_with(
                    SqliteConnectOptions::new()
                        .filename(&db_path)
                        .read_only(true),
                )
                .await
                .unwrap();
            let ver: i64 = sqlx::query("PRAGMA user_version")
                .fetch_one(&restored)
                .await
                .unwrap()
                .get(0);
            let title: String = sqlx::query("SELECT title FROM papers WHERE id = 'p1'")
                .fetch_one(&restored)
                .await
                .unwrap()
                .get(0);
            restored.close().await;
            assert_eq!(ver, 6);
            assert_eq!(title, "Original Read Paper");

            // 手动删除快照
            delete_premigrate_at(&d, &snap_name).await.unwrap();
            assert!(!d.join(&snap_name).exists());
        });
    }

    /// 换库时移走的旧库（连同当时一起移走的 PDF）也能找回来，原件不动。
    #[test]
    fn m4_lists_and_restores_every_kind_of_copy() {
        tauri::async_runtime::block_on(async {
            let d = tmp("m4");
            let old = d.join("pre-restore-20");
            fs::create_dir_all(old.join("library")).unwrap();
            fs::create_dir_all(d.join("library")).unwrap();
            fs::write(old.join("library/a.pdf"), b"old a").unwrap();
            fs::write(old.join("library/b.pdf"), b"old b").unwrap();
            fs::write(d.join("library/b.pdf"), b"live b").unwrap();
            let pool = SqlitePoolOptions::new()
                .max_connections(1)
                .connect_with(
                    SqliteConnectOptions::new()
                        .filename(old.join("paper-field.db"))
                        .create_if_missing(true)
                        .journal_mode(SqliteJournalMode::Wal),
                )
                .await
                .unwrap();
            sqlx::query("CREATE TABLE papers (id TEXT PRIMARY KEY)")
                .execute(&pool)
                .await
                .unwrap();
            sqlx::query("INSERT INTO papers VALUES ('p1')")
                .execute(&pool)
                .await
                .unwrap();
            pool.close().await;
            let saved = old.join("paper-field.db");
            fs::copy(&saved, d.join("paper-field.db.premigrate-v6-to-v7-10")).unwrap();
            fs::copy(&saved, d.join("paper-field.db.auto-v8-p7-30")).unwrap();

            let listed = list_premigrate_at(d.clone()).await.unwrap();
            let kinds: Vec<_> = listed
                .iter()
                .map(|i| (i.kind, i.created_ms, i.papers))
                .collect();
            assert_eq!(
                kinds,
                [
                    (CopyKind::Auto, 30, Some(7)),
                    (CopyKind::Replaced, 20, Some(1)),
                    (CopyKind::Upgrade, 10, Some(1)),
                ]
            );

            // 数据库不见了：从移走的旧库恢复。
            assert!(crate::safeguard::database_lost(&d));
            swap_in_premigrate_at(&d, "pre-restore-20", "pre-restore")
                .await
                .unwrap();
            let (_, papers) = verify_and_inspect_db(&d.join("paper-field.db"))
                .await
                .unwrap();
            assert_eq!(papers, Some(1));
            assert!(saved.is_file());
            assert_eq!(fs::read(d.join("library/a.pdf")).unwrap(), b"old a");
            assert_eq!(fs::read(d.join("library/b.pdf")).unwrap(), b"live b");
            assert!(!d.join(".database-swap.json").exists());

            for name in [
                "pre-restore-20",
                "../paper-field.db.auto-v8-p7-30",
                "pre-restore-x",
            ] {
                assert!(delete_premigrate_at(&d, name).await.is_err(), "{name}");
            }
            delete_premigrate_at(&d, "paper-field.db.auto-v8-p7-30")
                .await
                .unwrap();
        });
    }

    #[test]
    fn m3_refuses_to_restore_future_version_premigrate_snapshot() {
        tauri::async_runtime::block_on(async {
            let d = tmp("m3");
            let future_snap = d.join("paper-field.db.premigrate-v98-to-v99-1770000000000");
            let pool = SqlitePoolOptions::new()
                .max_connections(1)
                .connect_with(
                    SqliteConnectOptions::new()
                        .filename(&future_snap)
                        .create_if_missing(true),
                )
                .await
                .unwrap();
            sqlx::query("CREATE TABLE papers (id TEXT PRIMARY KEY)")
                .execute(&pool)
                .await
                .unwrap();
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "PRAGMA user_version = {}",
                crate::restore::SCHEMA_VERSION + 5
            )))
            .execute(&pool)
            .await
            .unwrap();
            pool.close().await;

            fs::write(d.join("paper-field.db"), b"keep-me").unwrap();
            let err = swap_in_premigrate_at(
                &d,
                "paper-field.db.premigrate-v98-to-v99-1770000000000",
                "pre-restore",
            )
            .await
            .unwrap_err();
            assert!(err.contains("更高版本"), "{err}");
            assert_eq!(fs::read(d.join("paper-field.db")).unwrap(), b"keep-me");
        });
    }
}
