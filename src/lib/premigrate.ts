import { formatBytes } from "./backup";
import { resetEngine } from "./engine";
import { SCHEMA_VERSION } from "./schema";
import { formatDate } from "./util";

/** 来历：升级前自动留的、每天自动留的、换库或恢复时移到一边的旧数据库。 */
export type CopyKind = "upgrade" | "auto" | "replaced";

/** 一份能换回来的数据库副本（前两种由 Rust `VACUUM INTO` 生成并校验）。 */
export interface PremigrateItem {
  name: string;
  kind: CopyKind;
  fromVersion: number | null;
  toVersion: number | null;
  createdMs: number;
  bytes: number;
  schemaVersion: number | null;
  papers: number | null;
}

export const COPY_KIND_LABEL: Record<CopyKind, string> = {
  auto: "自动备份",
  upgrade: "升级前的备份",
  replaced: "换下来的旧数据",
};

export function premigrateVersionLabel(item: PremigrateItem): string {
  if (item.kind !== "upgrade") return COPY_KIND_LABEL[item.kind];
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
    title: item.kind === "upgrade" ? "恢复到升级前" : "恢复到这一份",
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
    `删除${COPY_KIND_LABEL[item.kind]} ${item.name}（${premigrateVersionLabel(item)}，${formatBytes(item.bytes)}）？`,
  ];
  if (totalCount <= 1) {
    lines.push(`这是最后一份${COPY_KIND_LABEL[item.kind]}。`);
  }
  lines.push("删除后不能恢复。");
  return lines.join("\n");
}

export async function deletePremigrateBackup(item: PremigrateItem, totalCount: number): Promise<boolean> {
  const { ask } = await import("@tauri-apps/plugin-dialog");
  const confirmed = await ask(deletePremigrateConfirmText(item, totalCount), {
    title: `删除${COPY_KIND_LABEL[item.kind]}`,
    kind: "warning",
  });
  if (!confirmed) return false;
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("delete_premigrate_backup", { name: item.name });
  return true;
}

/** 数据库文件不见了、但应用数据目录里有过文库。 */
export async function databaseLost(): Promise<boolean> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<boolean>("db_lost");
}

/** 用户明确选择从空文库开始；旧的数据库、备份和 PDF 都不动。 */
export async function startNewLibrary(): Promise<boolean> {
  const { ask } = await import("@tauri-apps/plugin-dialog");
  const confirmed = await ask("会新建一个空文库。原来的备份和 PDF 都留在应用数据目录里，以后仍可恢复。", {
    title: "新建空文库",
    kind: "warning",
    okLabel: "新建空文库",
    cancelLabel: "取消",
  });
  if (!confirmed) return false;
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("db_start_new");
  return true;
}
