// 未保存的笔记草稿在本机的存放。
//
// 平时同步写 localStorage：每次输入都写，窗口意外重载也找得回。localStorage 有容量上限，
// 写不下时先把撤销快照、重新解析对照这些只在本次会话有用的大块内容挪出去；仍写不下就
// 改存进文库数据库（app_meta），并告诉用户。两处都失败时必须说出来，不能让人以为存好了。

import { releaseDeleteUndoStorage } from "./deleteUndo";
import { getEngine, type BatchStep } from "./engine";
import { log } from "./logger";
import { releaseReparseStorage } from "./reparse";
import type { NoteKind } from "./types";

export type NoteDrafts = Record<string, Partial<Record<NoteKind, string>>>;

const DRAFTS_KEY = "paper-field.note-drafts";
/** localStorage 写不下时，草稿在文库数据库里的那一份。 */
export const DRAFTS_META_KEY = "note-drafts";

function parse(raw: string | null | undefined): NoteDrafts {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as NoteDrafts) : {};
  } catch {
    return {};
  }
}

export function loadDrafts(): NoteDrafts {
  try {
    return typeof localStorage === "undefined" ? {} : parse(localStorage.getItem(DRAFTS_KEY));
  } catch {
    return {};
  }
}

function writeLocal(drafts: NoteDrafts): boolean {
  try {
    if (typeof localStorage === "undefined") return true;
    if (Object.keys(drafts).length) localStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts));
    else localStorage.removeItem(DRAFTS_KEY);
    return true;
  } catch {
    return false;
  }
}

/** 草稿现在存在哪里：本机、数据库，或者哪里都没存下。 */
export type DraftStorage = "local" | "database" | "failed";

let onChange: ((where: DraftStorage) => void) | null = null;
let where: DraftStorage = "local";
/** 最近一次 localStorage 没写下，正在靠数据库。 */
let overflow = false;
/** 数据库里可能留有草稿（本次写过，或启动时读到过）：回到 localStorage 之后要删掉它。 */
let inDatabase = false;
let pending: NoteDrafts | null = null;
let chain: Promise<void> = Promise.resolve();

export function setDraftStorageHandler(handler: ((where: DraftStorage) => void) | null): void {
  onChange = handler;
}

function report(next: DraftStorage): void {
  if (next === where) return;
  where = next;
  onChange?.(next);
}

/** 排队写数据库；连续输入时只写最后一份。 */
function writeDatabase(drafts: NoteDrafts): void {
  const queued = pending !== null;
  pending = drafts;
  if (queued) return;
  chain = chain.then(async () => {
    const latest = pending!;
    pending = null;
    const steps: BatchStep[] = Object.keys(latest).length
      ? [{ sql: "INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)", params: [DRAFTS_META_KEY, JSON.stringify(latest)] }]
      : [{ sql: "DELETE FROM app_meta WHERE key = ?", params: [DRAFTS_META_KEY] }];
    try {
      await (await getEngine()).batch(steps);
      if (!overflow) return;
      // 数据库里已是最新的一份；localStorage 里写失败前的旧内容不再作数。
      writeLocal({});
      report("database");
    } catch (err) {
      log.error("store", "笔记草稿写入数据库失败", err);
      if (overflow) report("failed");
    }
  });
}

export function persistDrafts(drafts: NoteDrafts): void {
  let stored = writeLocal(drafts);
  if (!stored) {
    releaseDeleteUndoStorage();
    stored = writeLocal(drafts);
  }
  if (!stored) {
    releaseReparseStorage();
    stored = writeLocal(drafts);
  }
  overflow = !stored;
  if (stored) {
    report("local");
    if (!inDatabase) return;
    inDatabase = false;
    writeDatabase({});
    return;
  }
  inDatabase = true;
  writeDatabase(drafts);
}

/** 打开文库后读回存在数据库里的草稿；同一块两边都有时用本机的：改存数据库后本机那份会清掉，还有就说明它更新。 */
export async function loadDatabaseDrafts(local: NoteDrafts): Promise<NoteDrafts> {
  const engine = await getEngine();
  const rows = await engine.select<{ value: string }>("SELECT value FROM app_meta WHERE key = ?", [DRAFTS_META_KEY]);
  if (!rows[0]) return local;
  inDatabase = true;
  const merged: NoteDrafts = { ...local };
  for (const [paperId, kinds] of Object.entries(parse(rows[0].value))) merged[paperId] = { ...kinds, ...merged[paperId] };
  return merged;
}

/** 测试用：等排队中的写入落库。 */
export function flushDrafts(): Promise<void> {
  return chain;
}
