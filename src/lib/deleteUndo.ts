import { getEngine, type BatchStep } from "./engine";
import type { NoteKind } from "./types";

/**
 * 删除的限时撤销（先软删除）：删除前把论文（或整个领域）连同笔记、解析、作者关联、
 * 作业历史做一份应用层快照存进 localStorage（限时缓冲）；超时未撤销即丢弃快照——
 * 之后仍可从回收站恢复（30 天，见 repo.ts）。这份快照多带作业历史和未保存草稿。撤销按行
 * 原样回插（主键即原主键，已经在库里的行不覆盖），笔记、关联与解析全部原样恢复。
 *
 * 缓冲只在应用层，不进数据库，因此不需要改 schema.ts。
 */

/** 通知上「撤销」按钮的停留时长：到期自动收起，撤销窗口随之结束。 */
export const DELETE_UNDO_TOAST_MS = 10_000;
/** 快照在缓冲里的兜底寿命（通知可因悬停暂停而活得比 10 秒长，这里放宽回收）。 */
export const DELETE_UNDO_TTL_MS = 60_000;

const BUFFER_KEY = "paper-field.delete-undo";

/** 一张表的行快照：列名 + 按列序对齐的行值（SELECT * 的原始列序）。 */
export interface TableSnapshot {
  table: string;
  columns: string[];
  rows: unknown[][];
}

export interface DeleteUndoData {
  /** 这些论文所属的领域行（可能不止一个）：撤销之前领域被删掉或合并时用它重建。 */
  domain?: TableSnapshot;
  papers: TableSnapshot;
  authors: TableSnapshot;
  paperAuthors: TableSnapshot;
  notes: TableSnapshot;
  parse: TableSnapshot;
  jobs: TableSnapshot;
  rereads?: TableSnapshot;
  /** 第 8 版：阅读位置、「接下来读」、解析校正（删除论文时随级联一起删掉，撤销时放回）。 */
  spots?: TableSnapshot;
  readNext?: TableSnapshot;
  corrections?: TableSnapshot;
}

export interface DeleteUndoEntry {
  /** 这次删除的编号（saveDeleteUndo 时补上）。 */
  id?: string;
  kind: "papers" | "domain";
  /** 通知里给用户看的范围描述（论文标题或领域名）。 */
  label: string;
  at: number;
  paperIds: string[];
  /** 论文所属领域（papers kind 时为共同领域；domain kind 时即该领域）。 */
  domainId: string;
  /** 一并带走、撤销时原样放回的未保存笔记草稿。 */
  drafts: Record<string, Partial<Record<NoteKind, string>>>;
  data: DeleteUndoData;
}

async function snapshotTable(sql: string, params: unknown[], table: string): Promise<TableSnapshot> {
  const engine = await getEngine();
  const rows = await engine.select<Record<string, unknown>>(sql, params);
  if (!rows.length) return { table, columns: [], rows: [] };
  const columns = Object.keys(rows[0]!);
  return { table, columns, rows: rows.map((row) => columns.map((key) => row[key] ?? null)) };
}

function inClause(ids: string[]): string {
  return ids.map(() => "?").join(", ");
}

/** 论文及其全部关联（不含领域行）的行快照。 */
async function snapshotPapers(paperIds: string[]): Promise<DeleteUndoData> {
  const chunk = inClause(paperIds);
  const [papers, authors, paperAuthors, notes, parse, jobs, rereads, spots, readNext, corrections] = await Promise.all([
    snapshotTable(`SELECT * FROM papers WHERE id IN (${chunk})`, paperIds, "papers"),
    snapshotTable(
      `SELECT DISTINCT a.* FROM authors a JOIN paper_authors pa ON pa.author_id = a.id WHERE pa.paper_id IN (${chunk})`,
      paperIds,
      "authors",
    ),
    snapshotTable(`SELECT * FROM paper_authors WHERE paper_id IN (${chunk})`, paperIds, "paper_authors"),
    snapshotTable(`SELECT * FROM notes WHERE paper_id IN (${chunk})`, paperIds, "notes"),
    snapshotTable(`SELECT * FROM paper_parse WHERE paper_id IN (${chunk})`, paperIds, "paper_parse"),
    snapshotTable(`SELECT * FROM llm_jobs WHERE paper_id IN (${chunk})`, paperIds, "llm_jobs"),
    snapshotTable(`SELECT * FROM paper_rereads WHERE paper_id IN (${chunk})`, paperIds, "paper_rereads"),
    snapshotTable(`SELECT * FROM paper_reading_spots WHERE paper_id IN (${chunk})`, paperIds, "paper_reading_spots"),
    snapshotTable(`SELECT * FROM read_next WHERE paper_id IN (${chunk})`, paperIds, "read_next"),
    snapshotTable(`SELECT * FROM parse_corrections WHERE paper_id IN (${chunk})`, paperIds, "parse_corrections"),
  ]);
  return { papers, authors, paperAuthors, notes, parse, jobs, rereads, spots, readNext, corrections };
}

/** 删除论文前的快照（forgetPapers 之后、DELETE 之前调用：作业按已取消状态入快照，撤销后不留幽灵「进行中」）。 */
export async function capturePaperDelete(paperIds: string[], label: string): Promise<DeleteUndoEntry> {
  const engine = await getEngine();
  const rows = await engine.select<{ domain_id: string }>(
    `SELECT domain_id FROM papers WHERE id = ?`,
    [paperIds[0]!],
  );
  const data = await snapshotPapers(paperIds);
  const idColumn = data.papers.columns.indexOf("id");
  return {
    kind: "papers",
    label,
    at: Date.now(),
    paperIds: data.papers.rows.map((row) => String(row[idColumn])),
    domainId: rows[0]?.domain_id ?? "",
    drafts: {},
    data: {
      domain: await snapshotTable(
        `SELECT * FROM domains WHERE id IN (SELECT domain_id FROM papers WHERE id IN (${inClause(paperIds)}))`,
        paperIds,
        "domains",
      ),
      ...data,
    },
  };
}

/** 删除领域前的快照（含领域行与域内全部论文及关联）。 */
export async function captureDomainDelete(domainId: string, label: string): Promise<DeleteUndoEntry> {
  const engine = await getEngine();
  const paperIds = (
    await engine.select<{ id: string }>(`SELECT id FROM papers WHERE domain_id = ?`, [domainId])
  ).map((row) => row.id);
  const domain = await snapshotTable(`SELECT * FROM domains WHERE id = ?`, [domainId], "domains");
  return {
    kind: "domain",
    label,
    at: Date.now(),
    paperIds,
    domainId,
    drafts: {},
    data: { domain, ...(await snapshotPapers(paperIds)) },
  };
}

// 内存兜底：localStorage 写不进（隐私模式 / 配额满）时撤销在本次会话内仍可用。
let memoryEntries: DeleteUndoEntry[] = [];

function entryAlive(entry: DeleteUndoEntry): boolean {
  return Date.now() - entry.at <= DELETE_UNDO_TTL_MS;
}

/** 写回还活着的条目；存不下时从最早的开始舍弃（内存里仍留着全部）。 */
function writeStored(entries: DeleteUndoEntry[]): void {
  try {
    if (typeof localStorage === "undefined") return;
    // 先清掉旧值：写失败时不留下已经用过的快照。
    localStorage.removeItem(BUFFER_KEY);
    for (let from = 0; from < entries.length; from += 1) {
      try {
        localStorage.setItem(BUFFER_KEY, JSON.stringify(entries.slice(from)));
        return;
      } catch {
        // 配额不够：少存一条再试。
      }
    }
  } catch {
    // 忽略：缓冲读写失败不影响主流程。
  }
}

function readStored(): DeleteUndoEntry[] {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(BUFFER_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as DeleteUndoEntry | DeleteUndoEntry[];
    // 旧版本只存一条（不是数组）。
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

let sweepTimer: ReturnType<typeof setTimeout> | null = null;

/** 过期的快照带着整篇解析全文，留在 localStorage 里会挤得笔记草稿存不下：到期就清掉。 */
function scheduleSweep(): void {
  if (sweepTimer !== null) clearTimeout(sweepTimer);
  sweepTimer = null;
  if (!memoryEntries.length) return;
  const oldest = Math.min(...memoryEntries.map((entry) => entry.at));
  sweepTimer = setTimeout(sweepDeleteUndo, Math.max(0, oldest + DELETE_UNDO_TTL_MS - Date.now()) + 50);
}

/** 丢掉过期的快照，包括上次运行留下的。 */
export function sweepDeleteUndo(): void {
  memoryEntries = liveEntries();
  writeStored(memoryEntries);
  scheduleSweep();
}

/** 给笔记草稿腾地方：撤销快照只留在内存里，本次会话内照常能撤销。 */
export function releaseDeleteUndoStorage(): void {
  memoryEntries = liveEntries();
  writeStored([]);
}

function liveEntries(): DeleteUndoEntry[] {
  return (memoryEntries.length ? memoryEntries : readStored()).filter(entryAlive);
}

/** 存入缓冲：每次删除各留一份，直到各自撤销或过期。返回这次删除的编号，撤销时凭它取回。 */
export function saveDeleteUndo(entry: DeleteUndoEntry): string {
  const id = entry.id ?? crypto.randomUUID();
  memoryEntries = [...liveEntries().filter((item) => item.id !== id), { ...entry, id }];
  writeStored(memoryEntries);
  scheduleSweep();
  return id;
}

/** 取出一次删除的快照（缺省取最近一次）；已撤销过或已过期返回 null。 */
export function takeDeleteUndo(id?: string): DeleteUndoEntry | null {
  const entries = liveEntries();
  const taken = id === undefined ? entries[entries.length - 1] : entries.find((entry) => entry.id === id);
  memoryEntries = entries.filter((entry) => entry !== taken);
  writeStored(memoryEntries);
  scheduleSweep();
  return taken ?? null;
}

/** 缓冲里还有可撤销的删除吗（最近一次；不取出、不清除）。 */
export function peekDeleteUndo(): DeleteUndoEntry | null {
  const entries = liveEntries();
  return entries[entries.length - 1] ?? null;
}

/** 清空缓冲（测试与「窗口已过」后的主动清扫）。 */
export function clearDeleteUndo(): void {
  memoryEntries = [];
  writeStored([]);
  scheduleSweep();
}

/** 按行原样回插：领域 → 作者 → 论文 → 关联 → 笔记 → 解析 → 作业，一个事务完成；extra 是同一事务里的附加语句。 */
export async function restoreDeleteUndo(entry: DeleteUndoEntry, extra: BatchStep[] = []): Promise<void> {
  const engine = await getEngine();
  const order: TableSnapshot[] = [];
  if (entry.data.domain) order.push(entry.data.domain);
  order.push(
    entry.data.authors,
    entry.data.papers,
    entry.data.paperAuthors,
    entry.data.notes,
    entry.data.parse,
    entry.data.jobs,
  );
  if (entry.data.rereads) order.push(entry.data.rereads);
  if (entry.data.spots) order.push(entry.data.spots);
  if (entry.data.readNext) order.push(entry.data.readNext);
  if (entry.data.corrections) order.push(entry.data.corrections);
  const steps: BatchStep[] = order.flatMap((snapshot) =>
    snapshot.rows.map((row) => ({
      // 不用 REPLACE：旧库的表带级联外键，替换领域或作者行会连带删掉后来加进去的论文和署名。
      sql: `INSERT OR IGNORE INTO "${snapshot.table}" (${snapshot.columns
        .map((col) => `"${col}"`)
        .join(", ")}) VALUES (${snapshot.columns.map(() => "?").join(", ")})`,
      params: row,
    })),
  );
  // 论文必须真的回到一个看得见的领域里，否则整批回滚，回收站那份留着。
  for (const id of entry.paperIds) {
    steps.push({
      sql: "UPDATE papers SET id = id WHERE id = ? AND domain_id IN (SELECT id FROM domains)",
      params: [id],
      expect: "one",
    });
  }
  steps.push(...extra);
  if (steps.length) await engine.batch(steps);
}
