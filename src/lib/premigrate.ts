import { formatBytes } from "./backup";
import { resetEngine } from "./engine";
import { SCHEMA_VERSION } from "./schema";
import { formatDate } from "./util";

/** 一份应用升级迁移前由 Rust `VACUUM INTO` 生成并校验的数据库快照。 */
export interface PremigrateItem {
  name: string;
  fromVersion: number | null;
  toVersion: number | null;
  createdMs: number;
  bytes: number;
  schemaVersion: number | null;
  papers: number | null;
}

export function premigrateVersionLabel(item: PremigrateItem): string {
  if (item.fromVersion !== null && item.toVersion !== null) {
    return `v${item.fromVersion} → v${item.toVersion}`;
  }
  if (item.schemaVersion !== null) {
    return `数据库 v${item.schemaVersion}`;
  }
  return "旧版迁移快照";
}

export function premigrateCompatible(item: PremigrateItem, supportedVersion = SCHEMA_VERSION): boolean {
  const ver = item.schemaVersion ?? item.fromVersion;
  return ver === null || ver <= supportedVersion;
}

export async function listPremigrateBackups(): Promise<PremigrateItem[]> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<PremigrateItem[]>("list_premigrate_backups");
}

export async function revealPremigrateBackup(name: string): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("reveal_premigrate_backup", { name });
}

export async function revealAppDataDir(): Promise<string> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string>("reveal_app_data_dir");
}

export function restorePremigrateConfirmText(item: PremigrateItem): string {
  const date = formatDate(new Date(item.createdMs).toISOString());
  const papers = item.papers === null ? "未知" : `${item.papers} 篇文献`;
  return [
    `快照：${premigrateVersionLabel(item)} · ${date} · ${papers} · ${formatBytes(item.bytes)}`,
    "",
    "回滚会先将当前数据库完整移入 pre-restore 目录保留（不会覆盖或删除任何现有文件），再用这份快照替换当前数据库并重启应用。",
    "若你打算退回旧版安装包，也可取消并在文件管理器中直接取用该快照文件。",
  ].join("\n");
}

export async function restorePremigrateBackup(item: PremigrateItem): Promise<boolean> {
  const { ask } = await import("@tauri-apps/plugin-dialog");
  const confirmed = await ask(restorePremigrateConfirmText(item), {
    title: "确认回滚到升级前快照",
    kind: "warning",
    okLabel: "回滚并重启",
    cancelLabel: "取消",
  });
  if (!confirmed) return false;
  await resetEngine();
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke<string>("restore_premigrate_backup", { name: item.name });
  const { relaunch } = await import("@tauri-apps/plugin-process");
  await relaunch();
  return true;
}

export function deletePremigrateConfirmText(item: PremigrateItem, totalCount: number): string {
  const lines = [
    `删除升级前数据库快照 ${item.name}（${premigrateVersionLabel(item)}，${formatBytes(item.bytes)}）？`,
  ];
  if (totalCount <= 1) {
    lines.push("这是当前保留的最后一份升级前数据库快照。");
  }
  lines.push("此操作不可撤销。");
  return lines.join("\n");
}

export async function deletePremigrateBackup(item: PremigrateItem, totalCount: number): Promise<boolean> {
  const { ask } = await import("@tauri-apps/plugin-dialog");
  const confirmed = await ask(deletePremigrateConfirmText(item, totalCount), {
    title: "删除升级前数据库快照",
    kind: "warning",
  });
  if (!confirmed) return false;
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("delete_premigrate_backup", { name: item.name });
  return true;
}
