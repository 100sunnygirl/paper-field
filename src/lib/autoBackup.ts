import { log } from "./logger";
import { isTauri } from "./util";

/** 打开文库后先让界面和恢复中的任务跑起来，再做今天的备份。 */
const FIRST_DELAY_MS = 60_000;
/** 应用一直开着时隔多久问一次；不到一天 Rust 那边直接跳过。 */
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

let started = false;

/** 做今天的自动备份。返回 null 表示不用做或已做好，否则是没做成的原因。 */
export async function runAutoBackup(): Promise<string | null> {
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke<string | null>("auto_backup_database");
    return null;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    log.error("store", "自动备份没有做成", err);
    return reason;
  }
}

/** 文库打开后调用一次。备份没做成要说出来：可能是磁盘满了，也可能是数据库坏了。 */
export function startAutoBackup(onFailure: (reason: string) => void): void {
  if (started || !isTauri()) return;
  started = true;
  const run = () =>
    void runAutoBackup().then((reason) => {
      if (reason) onFailure(reason);
    });
  setTimeout(run, FIRST_DELAY_MS);
  setInterval(run, CHECK_EVERY_MS);
}
