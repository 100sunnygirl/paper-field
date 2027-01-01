//! 数据库文件本身的三道保护：
//!
//! - 每天自动留一份校验过的数据库副本（`paper-field.db.auto-v<版本>-p<论文数>-<毫秒>`），按新旧保留几份；
//! - 换回旧库（backup::swap_in_database_at）中途退出时，下次启动把它做完；
//! - 数据库文件不见了、但目录里明明有过文库时，不新建空库冒充原来的文库。

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::backup;
use crate::db::DB_FILE;

const SWAP_MARKER: &str = ".database-swap.json";
const SIDECARS: [&str; 3] = ["-wal", "-shm", "-journal"];
const DAY_MS: u128 = 24 * 60 * 60 * 1000;
/// 留一点余地：每天同一时间打开应用的人不会隔天才有一份。
const AUTO_INTERVAL_MS: u128 = 20 * 60 * 60 * 1000;
const AUTO_PREFIX: &str = "paper-field.db.auto-";

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn sidecar(db: &Path, suffix: &str) -> PathBuf {
    PathBuf::from(format!("{}{suffix}", db.display()))
}

fn has_bytes(path: &Path) -> bool {
    fs::metadata(path).is_ok_and(|meta| meta.is_file() && meta.len() > 0)
}

// ---- 每天的自动备份 ----

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AutoName {
    pub version: i64,
    pub papers: i64,
    pub created_ms: u128,
}

/// 解析自动备份的文件名；旁文件（-wal 等）、临时文件和带路径的名字都不认。
pub fn parse_auto_name(name: &str) -> Option<AutoName> {
    let rest = name.strip_prefix(AUTO_PREFIX)?.strip_prefix('v')?;
    let mut parts = rest.split('-');
    let version = parts.next()?;
    let papers = parts.next()?.strip_prefix('p')?;
    let created = parts.next()?;
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    if parts.next().is_some() || !digits(version) || !digits(papers) || !digits(created) {
        return None;
    }
    Some(AutoName {
        version: version.parse().ok()?,
        papers: papers.parse().ok()?,
        created_ms: created.parse().ok()?,
    })
}

fn auto_backups(dir: &Path) -> Vec<(String, AutoName)> {
    let mut out: Vec<(String, AutoName)> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let parsed = parse_auto_name(&name)?;
            Some((name, parsed))
        })
        .collect();
    out.sort_by(|a, b| b.1.created_ms.cmp(&a.1.created_ms));
    out
}

/// 保留：最近 3 份、最近 3 个有备份的周各一份、最近 2 个有备份的月各一份，
/// 再加论文最多的一份——文库被误清空之后，一天天的新备份不会把有内容的那份挤掉。
fn auto_backups_to_delete(newest_first: &[(String, AutoName)]) -> Vec<String> {
    let mut keep: HashSet<&str> = newest_first
        .iter()
        .take(3)
        .map(|(n, _)| n.as_str())
        .collect();
    for (span, count) in [(7 * DAY_MS, 3), (30 * DAY_MS, 2)] {
        let mut seen: Vec<u128> = Vec::new();
        for (name, item) in newest_first {
            let bucket = item.created_ms / span;
            if seen.contains(&bucket) {
                continue;
            }
            if seen.len() == count {
                break;
            }
            seen.push(bucket);
            keep.insert(name);
        }
    }
    // 论文一样多时留最新的。
    if let Some((name, _)) = newest_first
        .iter()
        .rev()
        .max_by_key(|(_, item)| item.papers)
    {
        keep.insert(name);
    }
    newest_first
        .iter()
        .filter(|(name, _)| !keep.contains(name.as_str()))
        .map(|(name, _)| name.clone())
        .collect()
}

/// 距上一份不到一天、正在恢复或没有数据库时返回 `None`。副本先写临时文件，
/// 通过完整性校验并落盘之后才改成正式名字；旧备份在这之后才清理。
pub async fn auto_backup_at(dir: &Path, now: u128) -> Result<Option<String>, String> {
    let _guard = crate::restore::OP_LOCK.lock().await;
    let db = dir.join(DB_FILE);
    if !has_bytes(&db) || crate::restore::pending_marker(dir) {
        return Ok(None);
    }
    // 时钟拨快时留下的「未来」备份不算数，否则时钟拨回来之后很久都不再备份。
    let recent = auto_backups(dir).iter().any(|(_, item)| {
        item.created_ms <= now + DAY_MS / 24
            && now.saturating_sub(item.created_ms) < AUTO_INTERVAL_MS
    });
    if recent {
        return Ok(None);
    }
    let bytes = fs::metadata(&db).map(|meta| meta.len()).unwrap_or(0);
    crate::restore::check_free_space(bytes.saturating_mul(2), crate::restore::free_bytes(dir))
        .map_err(|_| "磁盘空间不足，今天的自动备份没有做".to_string())?;
    let tmp = backup::fresh_nonexistent_path(dir, ".premigrate-tmp-", ".db");
    let checked = backup::verified_snapshot(&db, &tmp).await;
    let (version, papers) = match checked {
        Ok(found) => found,
        Err(err) => {
            let _ = fs::remove_file(&tmp);
            return Err(format!("自动备份没有做成：{err}"));
        }
    };
    let name = format!("{AUTO_PREFIX}v{version}-p{}-{now}", papers.unwrap_or(0));
    if let Err(err) = fs::rename(&tmp, dir.join(&name)) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("保存自动备份失败：{err}"));
    }
    for old in auto_backups_to_delete(&auto_backups(dir)) {
        if let Err(err) = fs::remove_file(dir.join(&old)) {
            eprintln!("[paper-field] 清理旧的自动备份 {old} 失败：{err}");
        }
    }
    Ok(Some(name))
}

/// 前端在文库打开之后、以及应用一直开着时定期调用；该不该做由这里决定。
#[tauri::command]
pub async fn auto_backup_database(app: AppHandle) -> Result<Option<String>, String> {
    auto_backup_at(&crate::app_config_dir(&app)?, now_ms()).await
}

// ---- 换回旧库中途退出 ----

/// 换库要先移走现在的库、再放进准备好的那份：两步之间退出，目录里就没有数据库了。
/// 动手之前写下这份标记，下次启动据此做完。
#[derive(Serialize, Deserialize, Debug)]
struct SwapMarker {
    /// 已校验、已落盘的新库（临时文件名）。
    staged: String,
    /// 移走的旧库所在目录。
    preserve: String,
}

fn file_name(path: &Path) -> Result<String, String> {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .ok_or_else(|| "文件名无效".to_string())
}

pub fn begin_swap(dir: &Path, staged: &Path, preserve: &Path) -> Result<(), String> {
    let marker = SwapMarker {
        staged: file_name(staged)?,
        preserve: file_name(preserve)?,
    };
    let json = serde_json::to_vec(&marker).map_err(|err| err.to_string())?;
    crate::io_util::atomic_write(&dir.join(SWAP_MARKER), &json)
}

pub fn end_swap(dir: &Path) {
    let _ = fs::remove_file(dir.join(SWAP_MARKER));
}

/// 启动时、清理临时文件之前调用。只移动文件，不删除任何一份数据库。
pub fn finish_interrupted_swap(dir: &Path) {
    let Ok(raw) = fs::read(dir.join(SWAP_MARKER)) else {
        return;
    };
    let plain =
        |name: &str| !name.is_empty() && !name.contains(['/', '\\']) && !name.contains("..");
    let marker = match serde_json::from_slice::<SwapMarker>(&raw) {
        Ok(marker) if plain(&marker.staged) && plain(&marker.preserve) => marker,
        _ => {
            eprintln!("[paper-field] 换库标记读不出来，留给用户从备份里选");
            end_swap(dir);
            return;
        }
    };
    let live = dir.join(DB_FILE);
    let staged = dir.join(&marker.staged);
    let preserve = dir.join(&marker.preserve);
    if !live.exists() {
        let result = if has_bytes(&staged) {
            finish_forward(&live, &staged, &preserve)
        } else {
            put_back(&live, &preserve)
        };
        if let Err(err) = result {
            // 标记留着，下次启动再试；这期间不会新建空库（见 database_lost）。
            eprintln!("[paper-field] 接着换库失败：{err}");
            return;
        }
    }
    // 还没来得及移走任何东西时，留下的是一个空目录。
    let _ = fs::remove_dir(&preserve);
    end_swap(dir);
}

/// 旧库的旁文件可能还没移走：留在原处会被 SQLite 套到新库上。
fn finish_forward(live: &Path, staged: &Path, preserve: &Path) -> std::io::Result<()> {
    for suffix in SIDECARS {
        let from = sidecar(live, suffix);
        if from.exists() {
            fs::create_dir_all(preserve)?;
            fs::rename(&from, sidecar(&preserve.join(DB_FILE), suffix))?;
        }
    }
    fs::rename(staged, live)
}

fn put_back(live: &Path, preserve: &Path) -> std::io::Result<()> {
    let saved = preserve.join(DB_FILE);
    for suffix in SIDECARS {
        let from = sidecar(&saved, suffix);
        if from.exists() && !sidecar(live, suffix).exists() {
            fs::rename(&from, sidecar(live, suffix))?;
        }
    }
    fs::rename(&saved, live)
}

// ---- 数据库文件不见了 ----

/// 换库或恢复时移走的旧库所在的目录名。
pub fn is_replaced_dir(name: &str) -> bool {
    ["pre-restore-", "quarantine-migration-"]
        .iter()
        .filter_map(|prefix| name.strip_prefix(prefix))
        .any(|ms| !ms.is_empty() && ms.bytes().all(|b| b.is_ascii_digit()))
}

/// 数据库文件不在（或是空文件），但目录里有过文库：旧库、备份、数据库日志或文库里的 PDF。
/// 这时新建空库会让人以为内容全没了，之后的备份也都是空的。
pub fn database_lost(dir: &Path) -> bool {
    let db = dir.join(DB_FILE);
    if has_bytes(&db) {
        return false;
    }
    if has_bytes(&sidecar(&db, "-wal")) || has_bytes(&sidecar(&db, "-journal")) {
        return true;
    }
    let pdfs = fs::read_dir(dir.join("library"))
        .into_iter()
        .flatten()
        .flatten()
        .any(|entry| {
            entry
                .path()
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"))
        });
    pdfs || fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .any(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            backup::parse_premigrate_name(&name).is_some()
                || parse_auto_name(&name).is_some()
                || (is_replaced_dir(&name) && has_bytes(&entry.path().join(DB_FILE)))
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions};

    fn tmp(name: &str) -> PathBuf {
        let dir = crate::test_util::unique_temp_dir(&format!("pf-safeguard-{name}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 关闭后仍留着 -wal 的库，和真实文库一样用 WAL。
    async fn write_db(path: &Path, papers: usize) {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(
                SqliteConnectOptions::new()
                    .filename(path)
                    .create_if_missing(true)
                    .journal_mode(SqliteJournalMode::Wal),
            )
            .await
            .unwrap();
        sqlx::query("CREATE TABLE IF NOT EXISTS papers (id TEXT PRIMARY KEY)")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM papers")
            .execute(&pool)
            .await
            .unwrap();
        for n in 0..papers {
            sqlx::query("INSERT INTO papers VALUES (?)")
                .bind(format!("p{n}"))
                .execute(&pool)
                .await
                .unwrap();
        }
        sqlx::query("PRAGMA user_version = 8")
            .execute(&pool)
            .await
            .unwrap();
        pool.close().await;
    }

    async fn count(path: &Path) -> Option<i64> {
        backup::verify_and_inspect_db(path).await.unwrap().1
    }

    fn auto_names(dir: &Path) -> Vec<String> {
        auto_backups(dir)
            .into_iter()
            .map(|(name, _)| name)
            .collect()
    }

    #[test]
    fn auto_names_are_strict() {
        assert_eq!(
            parse_auto_name("paper-field.db.auto-v8-p12-1700000000000"),
            Some(AutoName {
                version: 8,
                papers: 12,
                created_ms: 1_700_000_000_000
            })
        );
        for bad in [
            "paper-field.db.auto-v8-p12-1700000000000-wal",
            "paper-field.db.auto-v8-p12-",
            "paper-field.db.auto-v8-12-1",
            "paper-field.db.auto-v8-p12-1/../x",
            "../paper-field.db.auto-v8-p12-1",
            "paper-field.db.premigrate-1",
        ] {
            assert_eq!(parse_auto_name(bad), None, "{bad}");
        }
    }

    #[tokio::test]
    async fn backs_up_once_a_day_and_ignores_future_copies() {
        let dir = tmp("daily");
        assert_eq!(auto_backup_at(&dir, DAY_MS).await.unwrap(), None);
        write_db(&dir.join(DB_FILE), 2).await;
        let day = |n: u128| 100 * DAY_MS + n * DAY_MS;
        let first = auto_backup_at(&dir, day(0)).await.unwrap().unwrap();
        assert_eq!(count(&dir.join(&first)).await, Some(2));
        assert_eq!(auto_backup_at(&dir, day(0) + 1).await.unwrap(), None);
        assert!(auto_backup_at(&dir, day(400)).await.unwrap().is_some());
        assert!(auto_backup_at(&dir, day(1)).await.unwrap().is_some());
        assert!(
            !fs::read_dir(&dir)
                .unwrap()
                .flatten()
                .any(|e| e.file_name().to_string_lossy().contains("tmp")),
            "no temporary file is left"
        );
    }

    #[tokio::test]
    async fn a_damaged_database_does_not_push_out_good_copies() {
        let dir = tmp("damaged");
        write_db(&dir.join(DB_FILE), 1).await;
        auto_backup_at(&dir, 100 * DAY_MS).await.unwrap().unwrap();
        let before = auto_names(&dir);
        fs::write(dir.join(DB_FILE), vec![7u8; 8192]).unwrap();
        assert!(auto_backup_at(&dir, 102 * DAY_MS).await.is_err());
        assert_eq!(auto_names(&dir), before);
    }

    #[test]
    fn retention_keeps_recent_weekly_monthly_and_the_fullest_copy() {
        let mut items: Vec<(String, AutoName)> = Vec::new();
        for day in 1000u128..1120 {
            // 第 1010 天之后文库被误清空。
            let papers = if day <= 1010 { day as i64 } else { 0 };
            let item = AutoName {
                version: 8,
                papers,
                created_ms: day * DAY_MS,
            };
            items.insert(0, (format!("{day}"), item));
            let gone = auto_backups_to_delete(&items);
            items.retain(|(name, _)| !gone.contains(name));
        }
        let kept: Vec<u128> = items
            .iter()
            .map(|(name, _)| name.parse().unwrap())
            .collect();
        assert!(kept.starts_with(&[1119, 1118, 1117]), "{kept:?}");
        assert!(kept.contains(&1010), "{kept:?}");
        assert!(kept.len() <= 9, "{kept:?}");
        assert!(
            kept.iter().any(|day| (1119 - 21..=1119 - 7).contains(day)),
            "{kept:?}"
        );
    }

    /// 两次改名之间退出：现在的库已移走，准备好的那份还没放进来。
    #[tokio::test]
    async fn an_interrupted_swap_is_finished_on_the_next_launch() {
        for moved_wal in [true, false] {
            let dir = tmp("swap-forward");
            let live = dir.join(DB_FILE);
            let staged = dir.join(".premigrate-restore-1.tmp");
            let preserve = dir.join("pre-restore-1");
            write_db(&live, 5).await;
            write_db(&staged, 2).await;
            fs::create_dir_all(&preserve).unwrap();
            fs::write(sidecar(&live, "-wal"), b"old wal").unwrap();
            begin_swap(&dir, &staged, &preserve).unwrap();
            fs::rename(&live, preserve.join(DB_FILE)).unwrap();
            if moved_wal {
                fs::rename(
                    sidecar(&live, "-wal"),
                    sidecar(&preserve.join(DB_FILE), "-wal"),
                )
                .unwrap();
            }

            finish_interrupted_swap(&dir);
            backup::cleanup_backup_snapshots(&dir);
            assert_eq!(count(&live).await, Some(2), "moved_wal={moved_wal}");
            assert_eq!(
                fs::read(sidecar(&preserve.join(DB_FILE), "-wal")).unwrap(),
                b"old wal"
            );
            assert!(preserve.join(DB_FILE).is_file());
            assert!(!dir.join(SWAP_MARKER).exists());
        }
    }

    #[tokio::test]
    async fn a_swap_without_its_staged_copy_puts_the_old_database_back() {
        let dir = tmp("swap-back");
        let live = dir.join(DB_FILE);
        let preserve = dir.join("pre-restore-1");
        fs::create_dir_all(&preserve).unwrap();
        write_db(&preserve.join(DB_FILE), 5).await;
        begin_swap(&dir, &dir.join(".premigrate-restore-1.tmp"), &preserve).unwrap();
        finish_interrupted_swap(&dir);
        assert_eq!(count(&live).await, Some(5));
        assert!(!preserve.exists());
    }

    #[tokio::test]
    async fn a_swap_that_had_not_started_or_had_finished_changes_nothing() {
        let dir = tmp("swap-noop");
        let live = dir.join(DB_FILE);
        write_db(&live, 5).await;
        begin_swap(
            &dir,
            &dir.join(".premigrate-restore-1.tmp"),
            &dir.join("pre-restore-1"),
        )
        .unwrap();
        finish_interrupted_swap(&dir);
        assert_eq!(count(&live).await, Some(5));
        assert!(!dir.join(SWAP_MARKER).exists());
    }

    #[test]
    fn a_missing_database_is_noticed_only_when_there_was_a_library() {
        let fresh = tmp("lost-fresh");
        fs::write(fresh.join("llm-settings.json"), b"{}").unwrap();
        fs::create_dir_all(fresh.join("library")).unwrap();
        assert!(!database_lost(&fresh));

        let evidence: [(&str, &str); 6] = [
            ("pdf", "library/a.PDF"),
            ("pre", "pre-restore-17/paper-field.db"),
            ("quarantine", "quarantine-migration-17/paper-field.db"),
            ("premigrate", "paper-field.db.premigrate-v6-to-v7-17"),
            ("auto", "paper-field.db.auto-v8-p3-17"),
            ("wal", "paper-field.db-wal"),
        ];
        for (name, file) in evidence {
            let dir = tmp(&format!("lost-{name}"));
            let path = dir.join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, b"x").unwrap();
            assert!(database_lost(&dir), "{name}");
            fs::write(dir.join(DB_FILE), b"").unwrap();
            assert!(database_lost(&dir), "{name}: empty file");
            fs::write(dir.join(DB_FILE), b"db").unwrap();
            assert!(!database_lost(&dir), "{name}: present");
        }
    }
}
