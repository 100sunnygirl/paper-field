// 解析结果的人工校正层：对某一小节标记「解析有误」并附校正文本。
// 第 8 版起存在文库数据库 parse_corrections（按论文 + 小节一行，随备份走、不设篇数上限）；
// 文库打开前退回旧的本机 localStorage。
// 全文重新解析后小节内容会变，旧版的校正不再套用到正文，但仍留在库里，可以查看和复制。
// 原始解析结果不改动：校正只在展示层生效，「查看原文」随时可对照。

import { localReadingOpen, writeLocalReading } from "./localReadingDb";

const STORAGE_KEY = "paper-field.parse-corrections";
/** 旧 localStorage 路径的篇数上限（裁最旧；入库后不再裁剪）。 */
const MAX_PAPERS = 20;

/** 一条校正：锚定到某版全文的某个小节（按小节标题文本 + 该版全文长度识别）。 */
export interface ParseCorrection {
  /** 小节锚点 id（fulltext.ts 的 ft-sec-N）。 */
  sectionId: string;
  /** 小节标题文本（§编号 + 标题），展示与复核用。 */
  sectionLabel: string;
  /** 该版全文的字符数：重新解析后全文变化即视为锚点失效。 */
  fulltextChars: number;
  /** 校正说明（为什么解析有误）。 */
  note: string;
  /** 本地校正后的文本（该小节的正确内容；空串 = 仅标记有误不改正文）。 */
  fixed: string;
  at: number;
}

export interface PaperCorrections {
  paperId: string;
  /** 该版全文的字符数（锚点有效性校验）。 */
  fulltextChars: number;
  corrections: ParseCorrection[];
}

/** 旧版 localStorage 里的全部校正（供第 8 版首次启动导入，不删除原键）。 */
export function readLegacyCorrections(): PaperCorrections[] {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) return [];
    return value.filter(
      (item): item is PaperCorrections =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as PaperCorrections).paperId === "string" &&
        typeof (item as PaperCorrections).fulltextChars === "number" &&
        Array.isArray((item as PaperCorrections).corrections),
    );
  } catch {
    return [];
  }
}

function persistAll(records: PaperCorrections[]): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (records.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // 存不下不影响阅读：校正层是本机增强，静默降级。
  }
}

/** 文库打开后的内存表（数据库为准），按论文分组；null 表示还在用旧的 localStorage。 */
let dbRows: Map<string, ParseCorrection[]> | null = null;

/**
 * 表的主键是（论文, 小节），同一小节在新旧两版全文里会撞上。旧版的行改存为「小节@全文长度」，
 * 新版保存更正时就不会顶掉它；读出来时去掉后缀。
 */
const ARCHIVE_MARK = "@";

function archivedId(sectionId: string, chars: number): string {
  return `${sectionId}${ARCHIVE_MARK}${chars}`;
}

function dbMode(): boolean {
  return dbRows !== null && localReadingOpen();
}

/** 文库打开时由 repo 调用：数据库里的校正成为唯一来源。 */
export function hydrateCorrections(
  rows: Array<{
    paper_id: string;
    section_id: string;
    section_label: string;
    fulltext_chars: number;
    note: string;
    fixed: string;
    at: number;
  }>,
): void {
  const map = new Map<string, ParseCorrection[]>();
  for (const row of rows) {
    if (!row.paper_id || !row.section_id) continue;
    const list = map.get(row.paper_id) ?? [];
    list.push({
      sectionId: row.section_id.split(ARCHIVE_MARK)[0]!,
      sectionLabel: row.section_label,
      fulltextChars: Number(row.fulltext_chars),
      note: row.note ?? "",
      fixed: row.fixed ?? "",
      at: Number(row.at),
    });
    map.set(row.paper_id, list);
  }
  dbRows = map;
}

function charsOf(markdown: string): number {
  return [...(markdown ?? "")].length;
}

/** 针对以前版本全文的校正：不再套用，留给用户对照和复制。 */
export function getStaleCorrections(paperId: string, markdown: string): ParseCorrection[] {
  if (!dbMode()) return [];
  const chars = charsOf(markdown);
  return (dbRows!.get(paperId) ?? []).filter((item) => item.fulltextChars !== chars).sort((a, b) => a.at - b.at);
}

/** 这篇论文当前这版全文的校正记录；全文变了（重新解析）返回 null（旧校正不再套用）。 */
export function getCorrections(paperId: string, markdown: string): PaperCorrections | null {
  const chars = charsOf(markdown);
  if (dbMode()) {
    const corrections = (dbRows!.get(paperId) ?? [])
      .filter((item) => item.fulltextChars === chars)
      .sort((a, b) => a.at - b.at);
    return corrections.length ? { paperId, fulltextChars: chars, corrections } : null;
  }
  const record = readLegacyCorrections().find((item) => item.paperId === paperId);
  if (!record) return null;
  if (record.fulltextChars !== chars) return null;
  return record;
}

export function saveCorrection(input: {
  paperId: string;
  markdown: string;
  sectionId: string;
  sectionLabel: string;
  note: string;
  fixed: string;
}): void {
  const chars = charsOf(input.markdown);
  const correction: ParseCorrection = {
    sectionId: input.sectionId,
    sectionLabel: input.sectionLabel,
    fulltextChars: chars,
    note: input.note,
    fixed: input.fixed,
    at: Date.now(),
  };
  if (dbMode()) {
    const kept = (dbRows!.get(input.paperId) ?? []).filter(
      (item) => item.fulltextChars !== chars || item.sectionId !== input.sectionId,
    );
    dbRows!.set(input.paperId, [...kept, correction]);
    void writeLocalReading([
      {
        sql: `UPDATE OR REPLACE parse_corrections SET section_id = section_id || '${ARCHIVE_MARK}' || fulltext_chars
               WHERE paper_id = ? AND fulltext_chars != ? AND instr(section_id, '${ARCHIVE_MARK}') = 0`,
        params: [input.paperId, chars],
      },
      // 又回到了以前那一版全文：归档的那条由这次保存的替换。
      {
        sql: "DELETE FROM parse_corrections WHERE paper_id = ? AND section_id = ?",
        params: [input.paperId, archivedId(input.sectionId, chars)],
      },
      {
        sql: `INSERT OR REPLACE INTO parse_corrections
                (paper_id, section_id, section_label, fulltext_chars, note, fixed, at)
              SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM papers WHERE id = ?)`,
        params: [
          input.paperId,
          correction.sectionId,
          correction.sectionLabel,
          chars,
          correction.note,
          correction.fixed,
          correction.at,
          input.paperId,
        ],
      },
    ]);
    return;
  }
  const all = readLegacyCorrections();
  const existing = all.find((item) => item.paperId === input.paperId && item.fulltextChars === chars);
  const others = all.filter((item) => item.paperId !== input.paperId);
  const record: PaperCorrections = {
    paperId: input.paperId,
    fulltextChars: chars,
    corrections: [...(existing?.corrections ?? []).filter((item) => item.sectionId !== input.sectionId), correction],
  };
  persistAll([record, ...others].slice(0, MAX_PAPERS));
}

/** 删除当前这版全文某一小节的校正；以前版本的不动。 */
export function removeCorrection(paperId: string, sectionId: string, markdown: string): void {
  if (dbMode()) {
    const chars = charsOf(markdown);
    dropFromMemory(paperId, (item) => item.fulltextChars === chars && item.sectionId === sectionId);
    void writeLocalReading([
      {
        sql: "DELETE FROM parse_corrections WHERE paper_id = ? AND fulltext_chars = ? AND section_id IN (?, ?)",
        params: [paperId, chars, sectionId, archivedId(sectionId, chars)],
      },
    ]);
    return;
  }
  const records = readLegacyCorrections();
  const record = records.find((item) => item.paperId === paperId);
  if (!record) return;
  record.corrections = record.corrections.filter((item) => item.sectionId !== sectionId);
  if (!record.corrections.length) persistAll(records.filter((item) => item.paperId !== paperId));
  else persistAll(records);
}

function dropFromMemory(paperId: string, drop: (item: ParseCorrection) => boolean): void {
  const list = (dbRows!.get(paperId) ?? []).filter((item) => !drop(item));
  if (list.length) dbRows!.set(paperId, list);
  else dbRows!.delete(paperId);
}

/** 放弃当前这版全文的全部校正（回到原始解析结果）；以前版本的不动。 */
export function clearCorrections(paperId: string, markdown: string): void {
  if (dbMode()) {
    const chars = charsOf(markdown);
    dropFromMemory(paperId, (item) => item.fulltextChars === chars);
    void writeLocalReading([
      { sql: "DELETE FROM parse_corrections WHERE paper_id = ? AND fulltext_chars = ?", params: [paperId, chars] },
    ]);
    return;
  }
  persistAll(readLegacyCorrections().filter((item) => item.paperId !== paperId));
}

/** 测试专用：清掉旧 localStorage 并退回旧路径。 */
export function resetCorrections(): void {
  dbRows = null;
  try {
    if (typeof localStorage !== "undefined") localStorage.removeItem(STORAGE_KEY);
  } catch {
    // 忽略。
  }
}

/**
 * 应用校正层后的展示文本：被校正的小节替换为 fixed（非空时），并在文末附校正记录清单。
 * 没有生效校正时原样返回。
 */
export function applyCorrections(markdown: string, record: PaperCorrections | null): string {
  if (!record?.corrections.length) return markdown;
  const lines = markdown.split(/\r?\n/);
  // 小节区间按标题行切（ft-sec-N 与标题出现顺序一致，编号即第 N 个标题）。
  const headingLines: number[] = [];
  let fenceChar: string | null = null;
  lines.forEach((line, index) => {
    const fence = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const mark = fence[1][0];
      if (!fenceChar) fenceChar = mark;
      else if (mark === fenceChar) fenceChar = null;
      return;
    }
    if (fenceChar) return;
    if (/^ {0,3}#{1,6}\s+\S/.test(line)) headingLines.push(index);
  });
  // 从后往前替换：前面小区间的行号不受影响。
  const ordered = [...record.corrections].sort(
    (a, b) => rank(b.sectionId) - rank(a.sectionId),
  );
  for (const correction of ordered) {
    if (!correction.fixed.trim()) continue;
    const index = rank(correction.sectionId) - 1;
    const start = headingLines[index];
    if (start === undefined) continue;
    const end = index + 1 < headingLines.length ? headingLines[index + 1] : lines.length;
    lines.splice(start, end - start, lines[start], "", correction.fixed.trim(), "");
  }
  return lines.join("\n");
}

function rank(sectionId: string): number {
  return Number(sectionId.replace("ft-sec-", "")) || 0;
}
