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
  return "旧版备份";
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
    `备份：${premigrateVersionLabel(item)} · ${date} · ${papers} · ${formatBytes(item.bytes)}`,
    "",
    "会用这份备份替换现在的数据，然后重启。现在的数据会先另存一份。",
  ].join("\n");
}

export async function restorePremigrateBackup(item: PremigrateItem): Promise<boolean> {
  const { ask } = await import("@tauri-apps/plugin-dialog");
  const confirmed = await ask(restorePremigrateConfirmText(item), {
    title: "恢复到升级前",
    kind: "warning",
    okLabel: "恢复并重启",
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
    `删除升级前的备份 ${item.name}（${premigrateVersionLabel(item)}，${formatBytes(item.bytes)}）？`,
  ];
  if (totalCount <= 1) {
    lines.push("这是最后一份升级前的备份。");
  }
  lines.push("删除后不能恢复。");
  return lines.join("\n");
}

export async function deletePremigrateBackup(item: PremigrateItem, totalCount: number): Promise<boolean> {
  const { ask } = await import("@tauri-apps/plugin-dialog");
  const confirmed = await ask(deletePremigrateConfirmText(item, totalCount), {
    title: "删除升级前的备份",
    kind: "warning",
  });
  if (!confirmed) return false;
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("delete_premigrate_backup", { name: item.name });
  return true;
}
