import { isTauri } from "./util";

export async function backupLibrary(): Promise<string | null> {
  if (!isTauri()) throw new Error("DESKTOP_ONLY");
  const { invoke } = await import("@tauri-apps/api/core");
  const { getEngine } = await import("./engine");
  const engine = await getEngine();
  await engine.execute("PRAGMA wal_checkpoint(FULL)");
  // 保存对话框由 Rust 侧弹出：命令只写用户在系统对话框里选的位置。取消时返回 null。
  return invoke<string | null>("create_library_backup");
}

/** 当前文件写完就停；没写完的备份会删掉，原来的备份文件不变。 */
export async function cancelBackup(): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("cancel_library_backup");
}

/** Mirrors Rust `restore::BackupSummary`. */
export interface BackupSummary {
  papers: number;
  latestUpdatedAt: string | null;
  pdfs: number;
  zipBytes: number;
  /** Restored LLM/MinerU network settings that were switched off; null when none. */
  settingsNotice?: string | null;
}

export function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// ---------- 上次备份记录（本机 localStorage，浏览器与桌面共用） ----------

/** 超过该天数未备份时，备份卡给出过期提醒。 */
export const BACKUP_STALE_DAYS = 7;

/** 上次成功备份的本机记录：时间、位置与当时的规模，用于状态显示与定期提醒。 */
export interface BackupRecord {
  /** epoch 毫秒。 */
  at: number;
  /** 保存位置（桌面目录路径或浏览器下载文件名）。 */
  where: string;
  papers: number;
  pdfs: number | null;
}

const BACKUP_RECORD_KEY = "paper-field.last-backup";

export function readLastBackup(): BackupRecord | null {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(BACKUP_RECORD_KEY);
    const value = raw ? (JSON.parse(raw) as unknown) : null;
    if (
      value &&
      typeof value === "object" &&
      typeof (value as BackupRecord).at === "number" &&
      typeof (value as BackupRecord).where === "string"
    ) {
      return value as BackupRecord;
    }
    return null;
  } catch {
    return null;
  }
}

export function writeLastBackup(record: BackupRecord): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(BACKUP_RECORD_KEY, JSON.stringify(record));
  } catch {
    // 隐私模式等写不进：状态显示降级为「未记录」，不影响备份本身。
  }
}

/** 距上次备份的整天数（不足一天按 0）。 */
export function daysSinceBackup(at: number, now: number = Date.now()): number {
  return Math.max(0, Math.floor((now - at) / 86400000));
}

/** `lost` 是当前文库里备份没有的篇数（按论文 id 比对，不是两边总数之差）。 */
export function restoreSummaryLines(backup: BackupSummary, current: number, lost: number): string[] {
  return [
    `备份：${backup.papers} 篇文献，${backup.pdfs} 个 PDF，${formatBytes(backup.zipBytes)}`,
    `备份中最近更新：${backup.latestUpdatedAt ?? "未知"}`,
    `当前文库：${current} 篇文献`,
    ...(lost > 0 ? [`⚠ 当前文库有 ${lost} 篇不在备份里，恢复后这些论文会丢失。`] : []),
    ...(backup.settingsNotice ? [backup.settingsNotice] : []),
    "恢复会用备份替换当前文库，原文件会移到 pre-restore 目录。确定后应用将重启。",
  ];
}
