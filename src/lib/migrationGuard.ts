import type { SqlEngine } from "./engine";
import { tableExists } from "./schema";

export interface ProtectedAuthorItem {
  name: string;
  nameZh: string | null;
  affiliation: string | null;
  lab: string | null;
  homepage: string | null;
  orcid: string | null;
  isCorresponding: boolean;
}

export interface ProtectedNoteItem {
  kind: string;
  content: string;
  source: string;
  userEdited: boolean;
  revisedAt: string | null;
}

export interface ProtectedReReadItem {
  readAt: string;
  note: string | null;
}

export interface ProtectedCorrectionItem {
  sectionId: string;
  sectionLabel: string;
  fulltextChars: number;
  note: string;
  fixed: string;
  at: number;
}

/** 第 8 版起进库的「读到哪儿」现场；表不存在或没有记录时为 null。 */
export interface ProtectedReadingSpot {
  top: number;
  section: string;
  fulltextOpen: boolean;
  at: number;
}

export interface ProtectedPaperFingerprint {
  id: string;
  domainId: string;
  domainName: string | null;
  domainCode: string | null;
  title: string;
  titleZh: string | null;
  abstract: string;
  year: number | null;
  venue: string | null;
  doi: string | null;
  arxivId: string | null;
  pdfUrl: string | null;
  pdfPath: string | null;
  codeUrl: string | null;
  codeOpenSource: string;
  projectPage: string | null;
  tags: string;
  labs: string;
  readingStatus: string;
  readAt: string | null;
  readingSince: string | null;
  authors: ProtectedAuthorItem[];
  notes: ProtectedNoteItem[];
  reReads: ProtectedReReadItem[];
  readingSpot: ProtectedReadingSpot | null;
  readNextOrder: number | null;
  corrections: ProtectedCorrectionItem[];
  parsedMarkdown: string;
}

export type ProtectedSnapshot = Map<string, ProtectedPaperFingerprint>;

const PAPER_OPTIONAL_TEXT_COLS = [
  "title_zh",
  "abstract",
  "venue",
  "doi",
  "arxiv_id",
  "pdf_url",
  "pdf_path",
  "code_url",
  "code_open_source",
  "project_page",
  "tags",
  "labs",
  "reading_status",
  "read_at",
  "reading_since",
] as const;

interface RawProtectedPaperRow {
  id: string;
  domain_id: string;
  title: string;
  title_zh: string | null;
  abstract: string | null;
  year: number | null;
  venue: string | null;
  doi: string | null;
  arxiv_id: string | null;
  pdf_url: string | null;
  pdf_path: string | null;
  code_url: string | null;
  code_open_source: string | null;
  project_page: string | null;
  tags: string | null;
  labs: string | null;
  reading_status: string | null;
  read_at: string | null;
  reading_since: string | null;
  user_notes_touched: number | null;
  user_meta_touched: number | null;
}

function colExpr(existing: Set<string>, col: string, fallbackSql = "NULL"): string {
  return existing.has(col) ? col : `${fallbackSql} AS ${col}`;
}

/**
 * 提取受保护论文的规范化快照：
 * - `targetIds` 未传时（迁移前）：提取所有「已读 / 在读 / 手写或改过笔记 / 手改过元数据 / 有复读记录 /
 *   有阅读位置 / 在「接下来读」队列里 / 有解析校正」的论文。
 * - `targetIds` 传入时（迁移后）：精确按迁移前锁定的论文 ID 集合逐篇提取，即便状态在迁移中被篡改也能精确定位字段差异。
 */
export async function captureProtectedSnapshot(
  engine: SqlEngine,
  targetIds?: ReadonlySet<string>,
): Promise<ProtectedSnapshot> {
  if (!(await tableExists(engine, "papers"))) return new Map();
  if (targetIds && targetIds.size === 0) return new Map();

  const paperTableCols = new Set(
    (await engine.select<{ name: string }>("PRAGMA table_info(papers)")).map((r) => r.name),
  );
  const [
    hasDomains,
    hasNotes,
    hasAuthors,
    hasPaperAuthors,
    hasParse,
    hasReReads,
    hasSpots,
    hasReadNext,
    hasCorrections,
  ] = await Promise.all([
    tableExists(engine, "domains"),
    tableExists(engine, "notes"),
    tableExists(engine, "authors"),
    tableExists(engine, "paper_authors"),
    tableExists(engine, "paper_parse"),
    tableExists(engine, "paper_rereads"),
    tableExists(engine, "paper_reading_spots"),
    tableExists(engine, "read_next"),
    tableExists(engine, "parse_corrections"),
  ]);

  const selectCols = [
    "id",
    colExpr(paperTableCols, "domain_id", "''"),
    colExpr(paperTableCols, "title", "''"),
    colExpr(paperTableCols, "year"),
    ...PAPER_OPTIONAL_TEXT_COLS.map((c) => colExpr(paperTableCols, c)),
    colExpr(paperTableCols, "user_notes_touched", "0"),
    colExpr(paperTableCols, "user_meta_touched", "0"),
  ].join(", ");

  const allPapers = await engine.select<RawProtectedPaperRow>(`SELECT ${selectCols} FROM papers`);
  if (!allPapers.length) return new Map();

  const notesByPaper = new Map<string, ProtectedNoteItem[]>();
  if (hasNotes) {
    const noteCols = new Set(
      (await engine.select<{ name: string }>("PRAGMA table_info(notes)")).map((r) => r.name),
    );
    const noteRows = await engine.select<{
      paper_id: string;
      kind: string;
      content: string | null;
      source: string | null;
      user_edited: number | null;
      revised_at: string | null;
    }>(
      `SELECT paper_id, kind,
              ${colExpr(noteCols, "content", "''")},
              ${colExpr(noteCols, "source", "'manual'")},
              ${colExpr(noteCols, "user_edited", "0")},
              ${colExpr(noteCols, "revised_at")}
         FROM notes
        ORDER BY paper_id ASC, kind ASC`,
    );
    for (const row of noteRows) {
      const list = notesByPaper.get(row.paper_id) ?? [];
      list.push({
        kind: String(row.kind),
        content: String(row.content ?? ""),
        source: String(row.source ?? "manual"),
        userEdited: Number(row.user_edited ?? 0) !== 0,
        revisedAt: row.revised_at ?? null,
      });
      notesByPaper.set(row.paper_id, list);
    }
  }

  const reReadsByPaper = new Map<string, ProtectedReReadItem[]>();
  if (hasReReads) {
    const rrRows = await engine.select<{ paper_id: string; read_at: string; note: string | null }>(
      "SELECT paper_id, read_at, note FROM paper_rereads ORDER BY paper_id ASC, sort_order ASC, read_at ASC",
    );
    for (const row of rrRows) {
      const list = reReadsByPaper.get(row.paper_id) ?? [];
      list.push({ readAt: String(row.read_at), note: row.note ?? null });
      reReadsByPaper.set(row.paper_id, list);
    }
  }

  // 第 8 版起进库的三类本机阅读记录：读到哪儿、「接下来读」的位置、解析校正。
  const spotByPaper = new Map<string, ProtectedReadingSpot>();
  if (hasSpots) {
    const spotRows = await engine.select<{
      paper_id: string;
      top: number;
      section: string;
      fulltext_open: number | null;
      at: number;
    }>("SELECT paper_id, top, section, fulltext_open, at FROM paper_reading_spots");
    for (const row of spotRows) {
      spotByPaper.set(row.paper_id, {
        top: Number(row.top),
        section: String(row.section),
        fulltextOpen: Number(row.fulltext_open ?? 0) !== 0,
        at: Number(row.at),
      });
    }
  }
  const readNextByPaper = new Map<string, number>();
  if (hasReadNext) {
    const queueRows = await engine.select<{ paper_id: string; sort_order: number }>(
      "SELECT paper_id, sort_order FROM read_next",
    );
    for (const row of queueRows) readNextByPaper.set(row.paper_id, Number(row.sort_order));
  }
  const correctionsByPaper = new Map<string, ProtectedCorrectionItem[]>();
  if (hasCorrections) {
    const corrRows = await engine.select<{
      paper_id: string;
      section_id: string;
      section_label: string;
      fulltext_chars: number;
      note: string | null;
      fixed: string | null;
      at: number;
    }>(
      `SELECT paper_id, section_id, section_label, fulltext_chars, note, fixed, at
         FROM parse_corrections
        ORDER BY paper_id ASC, section_id ASC`,
    );
    for (const row of corrRows) {
      const list = correctionsByPaper.get(row.paper_id) ?? [];
      list.push({
        sectionId: String(row.section_id),
        sectionLabel: String(row.section_label),
        fulltextChars: Number(row.fulltext_chars),
        note: String(row.note ?? ""),
        fixed: String(row.fixed ?? ""),
        at: Number(row.at),
      });
      correctionsByPaper.set(row.paper_id, list);
    }
  }

  const selectedPapers = allPapers.filter((row) => {
    if (targetIds) return targetIds.has(row.id);
    const status = row.reading_status ?? "unread";
    if (status === "read" || status === "reading") return true;
    if (Number(row.user_notes_touched ?? 0) !== 0 || Number(row.user_meta_touched ?? 0) !== 0) return true;
    if ((reReadsByPaper.get(row.id)?.length ?? 0) > 0) return true;
    if (spotByPaper.has(row.id) || readNextByPaper.has(row.id)) return true;
    if ((correctionsByPaper.get(row.id)?.length ?? 0) > 0) return true;
    const notes = notesByPaper.get(row.id) ?? [];
    return notes.some((n) => n.userEdited || (n.source === "manual" && n.content.trim() !== ""));
  });

  if (!selectedPapers.length) return new Map();

  const domainMap = new Map<string, { name: string; code: string }>();
  if (hasDomains) {
    const domRows = await engine.select<{ id: string; name: string; code: string }>(
      "SELECT id, name, code FROM domains",
    );
    for (const d of domRows) domainMap.set(d.id, { name: d.name, code: d.code });
  }

  const authorsByPaper = new Map<string, ProtectedAuthorItem[]>();
  if (hasAuthors && hasPaperAuthors) {
    const paCols = new Set(
      (await engine.select<{ name: string }>("PRAGMA table_info(paper_authors)")).map((r) => r.name),
    );
    const corrExpr = paCols.has("is_corresponding") ? "pa.is_corresponding" : "0 AS is_corresponding";
    const authorRows = await engine.select<{
      paper_id: string;
      name: string;
      name_zh: string | null;
      affiliation: string | null;
      lab: string | null;
      homepage: string | null;
      orcid: string | null;
      is_corresponding: number | null;
    }>(
      `SELECT pa.paper_id, a.name, a.name_zh, a.affiliation, a.lab, a.homepage, a.orcid, ${corrExpr}
         FROM paper_authors pa
         JOIN authors a ON a.id = pa.author_id
        ORDER BY pa.paper_id ASC, pa.sort_order ASC, a.id ASC`,
    );
    for (const row of authorRows) {
      const list = authorsByPaper.get(row.paper_id) ?? [];
      list.push({
        name: String(row.name),
        nameZh: row.name_zh ?? null,
        affiliation: row.affiliation ?? null,
        lab: row.lab ?? null,
        homepage: row.homepage ?? null,
        orcid: row.orcid ?? null,
        isCorresponding: Number(row.is_corresponding ?? 0) !== 0,
      });
      authorsByPaper.set(row.paper_id, list);
    }
  }

  const parseByPaper = new Map<string, string>();
  if (hasParse) {
    const parseRows = await engine.select<{ paper_id: string; markdown: string | null }>(
      "SELECT paper_id, markdown FROM paper_parse",
    );
    for (const row of parseRows) parseByPaper.set(row.paper_id, String(row.markdown ?? ""));
  }

  const out: ProtectedSnapshot = new Map();
  for (const row of selectedPapers) {
    const dom = domainMap.get(row.domain_id);
    out.set(row.id, {
      id: row.id,
      domainId: String(row.domain_id ?? ""),
      domainName: dom?.name ?? null,
      domainCode: dom?.code ?? null,
      title: String(row.title ?? ""),
      titleZh: row.title_zh ?? null,
      abstract: String(row.abstract ?? ""),
      year: row.year == null ? null : Number(row.year),
      venue: row.venue ?? null,
      doi: row.doi ?? null,
      arxivId: row.arxiv_id ?? null,
      pdfUrl: row.pdf_url ?? null,
      pdfPath: row.pdf_path ?? null,
      codeUrl: row.code_url ?? null,
      codeOpenSource: String(row.code_open_source ?? "unknown"),
      projectPage: row.project_page ?? null,
      tags: String(row.tags ?? "[]"),
      labs: String(row.labs ?? "[]"),
      readingStatus: String(row.reading_status ?? "unread"),
      readAt: row.read_at ?? null,
      readingSince: row.reading_since ?? null,
      authors: authorsByPaper.get(row.id) ?? [],
      notes: notesByPaper.get(row.id) ?? [],
      reReads: reReadsByPaper.get(row.id) ?? [],
      readingSpot: spotByPaper.get(row.id) ?? null,
      readNextOrder: readNextByPaper.get(row.id) ?? null,
      corrections: correctionsByPaper.get(row.id) ?? [],
      parsedMarkdown: parseByPaper.get(row.id) ?? "",
    });
  }
  return out;
}

const SCALAR_KEYS: Array<keyof ProtectedPaperFingerprint> = [
  "domainId",
  "domainName",
  "domainCode",
  "title",
  "titleZh",
  "abstract",
  "year",
  "venue",
  "doi",
  "arxivId",
  "pdfUrl",
  "pdfPath",
  "codeUrl",
  "codeOpenSource",
  "projectPage",
  "tags",
  "labs",
  "readingStatus",
  "readAt",
  "readingSince",
  "readNextOrder",
  "parsedMarkdown",
];

function firstPaperDiff(before: ProtectedPaperFingerprint, after: ProtectedPaperFingerprint): string | null {
  for (const key of SCALAR_KEYS) {
    if (before[key] !== after[key]) {
      return `字段 ${key} 被改动`;
    }
  }
  if (JSON.stringify(before.authors) !== JSON.stringify(after.authors)) {
    return "作者列表或机构信息被改动";
  }
  if (JSON.stringify(before.notes) !== JSON.stringify(after.notes)) {
    return "现场笔记内容或手写标记被改动";
  }
  if (JSON.stringify(before.reReads) !== JSON.stringify(after.reReads)) {
    return "复读记录被改动";
  }
  if (JSON.stringify(before.readingSpot) !== JSON.stringify(after.readingSpot)) {
    return "阅读位置被改动";
  }
  if (JSON.stringify(before.corrections) !== JSON.stringify(after.corrections)) {
    return "解析校正被改动";
  }
  return null;
}

/** 不分已读未读都要核对的内容：每一项的键 → 内容摘要。 */
export type Keepsakes = Map<string, string>;

const TRASH_PREFIXES = ["domain-trash:", "paper-trash:"];
/** app_meta 里由用户写下的内容；其余键是应用自己的标记，迁移可以改。 */
const USER_META_SQL = `key IN ('domain-extra', 'note-drafts') OR ${TRASH_PREFIXES.map((p) => `key LIKE '${p}%'`).join(" OR ")}`;

/** 53 位内容摘要（cyrb53）：只用来比较迁移前后是否相同，不作安全用途。 */
function digest(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${text.length}:${4294967296 * (2097151 & h2) + (h1 >>> 0)}`;
}

/**
 * 受保护论文之外的用户内容：全部论文（含未读）还在且标题不变、全部笔记、领域、
 * 领域的关键问题与颜色、回收站、存在数据库里的草稿。回收站快照带着整篇解析全文，逐条读。
 */
export async function captureKeepsakes(engine: SqlEngine): Promise<Keepsakes> {
  const out: Keepsakes = new Map();
  for (const row of await engine.select<{ id: string; title: string }>("SELECT id, title FROM papers")) {
    out.set(`paper:${row.id}`, digest(String(row.title)));
  }
  if (await tableExists(engine, "notes")) {
    const rows = await engine.select<{ paper_id: string; kind: string; content: string | null }>(
      "SELECT paper_id, kind, content FROM notes",
    );
    for (const row of rows) out.set(`note:${row.paper_id}:${row.kind}`, digest(String(row.content ?? "")));
  }
  if (await tableExists(engine, "domains")) {
    const rows = await engine.select<{ id: string; name: string; code: string; summary: string | null }>(
      "SELECT id, name, code, summary FROM domains",
    );
    for (const row of rows) out.set(`domain:${row.id}`, digest(JSON.stringify([row.name, row.code, row.summary ?? null])));
  }
  if (await tableExists(engine, "app_meta")) {
    for (const { key } of await engine.select<{ key: string }>(`SELECT key FROM app_meta WHERE ${USER_META_SQL}`)) {
      const rows = await engine.select<{ value: string }>("SELECT value FROM app_meta WHERE key = ?", [key]);
      out.set(`meta:${key}`, digest(String(rows[0]?.value ?? "")));
    }
  }
  return out;
}

function keepsakeLabel(key: string): string {
  if (key.startsWith("paper:")) return "论文";
  if (key.startsWith("note:")) return "笔记";
  if (key.startsWith("domain:") || key === "meta:domain-extra") return "领域";
  return key === "meta:note-drafts" ? "笔记草稿" : "回收站里的内容";
}

/**
 * 迁移前写进 app_meta 的核对凭据。各版本的迁移各自提交，版本号随之前进：在全部核对完之前
 * 退出应用，下次启动版本号已经是新的，不会再核对。有这份凭据，下次启动会接着核对。
 */
export interface MigrationCheckpoint {
  format: 1;
  /** 受保护论文的完整内容摘要（论文 id → 摘要）。 */
  papers: Record<string, string>;
  keepsakes: Record<string, string>;
  violations: Record<string, number>;
  /** 升级前那份数据库快照的文件名（桌面端）。 */
  snapshotName: string | null;
}

const CHECKPOINT_KEY = "migration-checkpoint";

export async function writeMigrationCheckpoint(
  engine: SqlEngine,
  before: ProtectedSnapshot,
  keepsakes: Keepsakes,
  violations: ReadonlyMap<string, number>,
  snapshotName: string | null,
): Promise<void> {
  // 最早的库可能还没有这张表；表本身就是第 1 版结构的一部分。
  await engine.execute("CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const checkpoint: MigrationCheckpoint = {
    format: 1,
    papers: Object.fromEntries([...before].map(([id, paper]) => [id, digest(JSON.stringify(paper))])),
    keepsakes: Object.fromEntries(keepsakes),
    violations: Object.fromEntries(violations),
    snapshotName,
  };
  await engine.execute("INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)", [
    CHECKPOINT_KEY,
    JSON.stringify(checkpoint),
  ]);
}

export async function readMigrationCheckpoint(engine: SqlEngine): Promise<MigrationCheckpoint | null> {
  if (!(await tableExists(engine, "app_meta"))) return null;
  const rows = await engine.select<{ value: string }>("SELECT value FROM app_meta WHERE key = ?", [CHECKPOINT_KEY]);
  if (!rows[0]) return null;
  try {
    const value = JSON.parse(rows[0].value) as MigrationCheckpoint;
    return value?.format === 1 ? value : null;
  } catch {
    return null;
  }
}

export async function clearMigrationCheckpoint(engine: SqlEngine): Promise<void> {
  await engine.execute("DELETE FROM app_meta WHERE key = ?", [CHECKPOINT_KEY]);
}

/** 接着核对上次没核对完的迁移（见 {@link MigrationCheckpoint}）。 */
export async function verifyCheckpoint(engine: SqlEngine, checkpoint: MigrationCheckpoint): Promise<void> {
  await verifyMigrationOutcome(
    engine,
    new Map(),
    new Map(Object.entries(checkpoint.violations)),
    new Map(Object.entries(checkpoint.keepsakes)),
  );
  const ids = Object.keys(checkpoint.papers);
  const after = await captureProtectedSnapshot(engine, new Set(ids));
  for (const id of ids) {
    const paper = after.get(id);
    if (!paper || digest(JSON.stringify(paper)) !== checkpoint.papers[id]) {
      throw new Error(`受保护论文「${paper?.title ?? id}」在迁移中发生意外变更`);
    }
  }
}

/**
 * 每张表现有的外键违规行数。首发到 0.2.11 建的库表上带外键声明，可能早就留有孤立行；
 * 它们不是迁移造成的，旧版本也照常打开，所以只拦截迁移后比迁移前多出来的部分。
 * 按表计数而不按 rowid 比对：迁移重建表会重排 rowid。
 */
export async function foreignKeyViolations(engine: SqlEngine): Promise<Map<string, number>> {
  const rows = await engine.select<{ table: string }>("PRAGMA foreign_key_check");
  const counts = new Map<string, number>();
  for (const { table } of rows) counts.set(table, (counts.get(table) ?? 0) + 1);
  return counts;
}

/**
 * 迁移后执行四道硬核查：
 * 1. `PRAGMA integrity_check` 必须为 `"ok"`；
 * 2. `PRAGMA foreign_key_check` 不得比迁移前多出违规行（见 {@link foreignKeyViolations}）；
 * 3. 迁移前锁定的全部受保护论文必须一篇不少，且核心字段、作者、笔记、阅读与复读记录 100% 零改动；
 * 4. 其余用户内容（未读论文、领域、回收站、草稿，见 {@link captureKeepsakes}）不少也不变。
 */
export async function verifyMigrationOutcome(
  engine: SqlEngine,
  before: ProtectedSnapshot,
  violationsBefore: ReadonlyMap<string, number>,
  keepsakesBefore: Keepsakes = new Map(),
): Promise<void> {
  const icRows = await engine.select<Record<string, unknown>>("PRAGMA integrity_check");
  const ic = String(Object.values(icRows[0] ?? {})[0] ?? "");
  if (ic !== "ok") {
    throw new Error(`数据库完整性校验失败（${ic || "未知结果"}）`);
  }

  let added = 0;
  for (const [table, count] of await foreignKeyViolations(engine)) {
    added += Math.max(0, count - (violationsBefore.get(table) ?? 0));
  }
  if (added > 0) {
    throw new Error(`外键一致性校验失败（新增 ${added} 处不一致）`);
  }

  const after = await captureProtectedSnapshot(engine, new Set(before.keys()));
  for (const [id, prev] of before) {
    const next = after.get(id);
    if (!next) {
      throw new Error(`受保护论文「${prev.title}」（${id}）在迁移后丢失`);
    }
    const diff = firstPaperDiff(prev, next);
    if (diff) {
      throw new Error(`受保护论文「${prev.title}」（${id}）在迁移中发生意外变更：${diff}`);
    }
  }

  if (!keepsakesBefore.size) return;
  const keepsakes = await captureKeepsakes(engine);
  for (const [key, value] of keepsakesBefore) {
    if (keepsakes.get(key) !== value) {
      throw new Error(`${keepsakeLabel(key)}在迁移中${keepsakes.has(key) ? "被改动" : "丢失"}（${key}）`);
    }
  }
}
