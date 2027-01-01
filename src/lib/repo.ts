import { captureDomainDelete, capturePaperDelete, restoreDeleteUndo, type DeleteUndoEntry } from "./deleteUndo";
import { ConflictError, getEngine, type BatchStep, type SqlEngine } from "./engine";
import { planPreparedMeta } from "./mergeMeta";
import { readAllLegacyReadingSince } from "./readingSince";
import { readAllLegacyReReads } from "./reReads";
import { flushLocalReading, localReadingOpen, markLocalReadingOpen } from "./localReadingDb";
import { log } from "./logger";
import { loadDatabaseDrafts } from "./noteDrafts";
import { hydrateCorrections, readLegacyCorrections } from "./parseCorrections";
import { hydrateReadingSpots, readLegacyReadingSpots } from "./readingSpot";
import { hydrateReadNext, readLegacyReadNext } from "./readNext";
import { seedIfEmpty } from "./seed";
import type {
  Domain,
  DomainCensus,
  DraftedNotes,
  FieldProviders,
  FieldSource,
  FieldSources,
  FieldStats,
  JobStatus,
  JobType,
  Lab,
  MineruStatus,
  LlmJob,
  MetaField,
  NoteBlock,
  NoteKind,
  OpenSource,
  Paper,
  PaperDetail,
  PaperBrief,
  PaperListItem,
  PreparedMeta,
  ReadingStatus,
  ReReadRecord,
} from "./types";
import { NOTE_DISPLAY_ORDER, NOTE_KINDS } from "./types";
import { safeHttpUrl, withDefaultScheme } from "./urls";
import { isTauri, nowIso, parseJsonArray, uid } from "./util";

interface DomainRow {
  id: string;
  name: string;
  code: string;
  summary: string | null;
  sort_order: number;
  created_at: string;
}

interface PaperRow {
  id: string;
  domain_id: string;
  title: string;
  title_zh: string | null;
  abstract: string;
  year: number | null;
  venue: string | null;
  doi: string | null;
  arxiv_id: string | null;
  pdf_url: string | null;
  pdf_path: string | null;
  code_url: string | null;
  code_open_source: OpenSource;
  project_page: string | null;
  reading_status: ReadingStatus;
  read_at: string | null;
  reading_since?: string | null;
  llm_prepared_at: string | null;
  notes_drafted_by_llm: number;
  user_notes_touched: number;
  user_meta_touched: number;
  mineru_status: MineruStatus | null;
  mineru_parse_id: number | null;
  mineru_doc_ref: string | null;
  mineru_error: string | null;
  mineru_parse_ids: string | null;
  mineru_provider?: string | null;
  mineru_cred_fingerprint?: string | null;
  mineru_job_id?: string | null;
  notes_revised_at?: string | null;
  notes_filled?: number;
  tags: string;
  labs: string;
  field_sources?: string | null;
  field_providers?: string | null;
  meta_confidence?: number | null;
  meta_rev?: number | null;
  pdf_original_path?: string | null;
  created_at: string;
  updated_at: string;
  first_author?: string | null;
  author_count?: number;
  domain_name?: string;
  domain_code?: string;
}

interface AuthorRow {
  id: string;
  name: string;
  name_zh: string | null;
  affiliation: string | null;
  lab: string | null;
  homepage: string | null;
  orcid: string | null;
  sort_order: number;
  is_corresponding: number;
}

interface NoteRow {
  id: string;
  paper_id: string;
  kind: NoteKind;
  content: string;
  source: "manual" | "llm";
  user_edited: number;
  rev?: number | null;
  revised_at: string | null;
}

interface ReReadRow {
  id: string;
  paper_id: string;
  read_at: string;
  note: string | null;
  sort_order: number;
}

interface JobRow {
  id: string;
  paper_id: string;
  type: JobType;
  status: JobStatus;
  prompt: string | null;
  result_json: string | null;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  paper_title?: string;
  paper_title_zh?: string | null;
  domain_id?: string;
  domain_name?: string;
  domain_code?: string;
}

/** 论文列表共用 SELECT：extraColumns 让个别查询附带自己的派生列（归档的最近改笔记时间）。 */
function paperListSql(extraColumns = ""): string {
  return `
  SELECT p.*,
         d.name AS domain_name,
         d.code AS domain_code,
         (SELECT a.name FROM paper_authors pa
            JOIN authors a ON a.id = pa.author_id
           WHERE pa.paper_id = p.id
           ORDER BY pa.sort_order ASC LIMIT 1) AS first_author,
         (SELECT COUNT(*) FROM paper_authors pa WHERE pa.paper_id = p.id) AS author_count${extraColumns}
    FROM papers p
    JOIN domains d ON d.id = p.domain_id
`;
}

const PAPER_LIST_SQL = paperListSql();

/** 归档专用的派生列：最近改笔记时间 + 已写笔记块数（只挂在归档查询上，其他列表不碰 notes 表）。 */
const ARCHIVE_NOTES_COLUMN = `,
         (SELECT MAX(n.revised_at) FROM notes n WHERE n.paper_id = p.id) AS notes_revised_at,
         (SELECT COUNT(*) FROM notes n WHERE n.paper_id = p.id AND TRIM(n.content) != '') AS notes_filled`;

// 三种模式（现场 / 归档 / 入库）与跨域搜索共用的匹配条件：
// 标题、中文标题、摘要、期刊、DOI、arXiv、标签、实验室 JSON 文本 + 作者名。
const PAPER_SEARCH_MATCH_SQL = `(
            p.title LIKE ? ESCAPE '\\' OR IFNULL(p.title_zh,'') LIKE ? ESCAPE '\\' OR IFNULL(p.abstract,'') LIKE ? ESCAPE '\\'
            OR IFNULL(p.venue,'') LIKE ? ESCAPE '\\' OR IFNULL(p.doi,'') LIKE ? ESCAPE '\\' OR IFNULL(p.arxiv_id,'') LIKE ? ESCAPE '\\'
            OR p.tags LIKE ? ESCAPE '\\' OR p.labs LIKE ? ESCAPE '\\'
            OR EXISTS (
              SELECT 1 FROM paper_authors pa JOIN authors a ON a.id = pa.author_id
               WHERE pa.paper_id = p.id AND a.name LIKE ? ESCAPE '\\'
            )
          )`;

/** `%q%` with LIKE wildcards escaped, for `LIKE ? ESCAPE '\\'`: a search for
 *  `50%` or `a_b` matches only that literal text. */
export function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

function searchParams(like: string): unknown[] {
  return [like, like, like, like, like, like, like, like, like];
}

/** 命中片段：在 content 里定位 q（不区分大小写）并截取前后各约 24 字。 */
export function hitSnippet(content: string, q: string, radius = 24): string {
  const flat = content.replace(/\s+/g, " ").trim();
  const at = flat.toLowerCase().indexOf(q.trim().toLowerCase());
  if (!q.trim() || at < 0) return flat.slice(0, radius * 2);
  const start = Math.max(0, at - radius);
  const end = Math.min(flat.length, at + q.trim().length + radius);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end).trim()}${end < flat.length ? "…" : ""}`;
}

function mapDomain(row: DomainRow): Domain {
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    summary: row.summary,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
  };
}

/**
 * 领域附加字段（关键问题 / 强调色）存在 app_meta 的一个 JSON 键里：不必为此改 domains 表
 * 结构、加一次迁移，且随数据库一起进备份、跨设备保留。
 */
const DOMAIN_EXTRA_KEY = "domain-extra";

export interface DomainExtraPatch {
  keyQuestion?: string | null;
  accent?: string | null;
}

type DomainExtras = Record<string, DomainExtraPatch>;

async function readDomainExtras(engine: SqlEngine): Promise<DomainExtras> {
  const rows = await engine.select<{ value: string }>(
    "SELECT value FROM app_meta WHERE key = ?",
    [DOMAIN_EXTRA_KEY],
  );
  const raw = rows[0]?.value;
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as DomainExtras) : {};
  } catch {
    return {};
  }
}

function applyDomainExtra(domain: Domain, extra: DomainExtraPatch | undefined): Domain {
  // 总是归一化出两个可选字段（空一律为 null），调用方不区分 undefined / null。
  return {
    ...domain,
    keyQuestion:
      typeof extra?.keyQuestion === "string" && extra.keyQuestion.trim() ? extra.keyQuestion.trim() : null,
    accent: typeof extra?.accent === "string" && extra.accent.trim() ? extra.accent.trim() : null,
  };
}

/** 读出全部领域（含附加字段）。 */
async function domainsWithExtras(engine: SqlEngine, where = ""): Promise<Domain[]> {
  const rows = await engine.select<DomainRow>(
    `SELECT * FROM domains ${where} ORDER BY sort_order ASC, created_at ASC`,
  );
  const extras = await readDomainExtras(engine);
  return rows.map((row) => applyDomainExtra(mapDomain(row), extras[row.id]));
}

function mapPaper(row: PaperRow): Paper {
  return {
    id: row.id,
    domainId: row.domain_id,
    title: row.title,
    titleZh: row.title_zh,
    abstract: row.abstract ?? "",
    year: row.year,
    venue: row.venue,
    doi: row.doi,
    arxivId: row.arxiv_id,
    pdfUrl: row.pdf_url,
    pdfPath: row.pdf_path,
    codeUrl: row.code_url,
    codeOpenSource: row.code_open_source,
    projectPage: row.project_page,
    readingStatus: row.reading_status,
    readAt: row.read_at,
    readingSince: row.reading_since ?? null,
    llmPreparedAt: row.llm_prepared_at,
    notesDraftedByLlm: Boolean(row.notes_drafted_by_llm),
    userNotesTouched: Boolean(row.user_notes_touched),
    userMetaTouched: Boolean(row.user_meta_touched),
    fieldSources: parseFieldSources(row.field_sources),
    fieldProviders: parseFieldProviders(row.field_providers),
    metaConfidence: row.meta_confidence == null ? null : Number(row.meta_confidence),
    metaRev: Number(row.meta_rev ?? 0),
    pdfOriginalPath: row.pdf_original_path ?? null,
    mineruStatus: asMineruStatus(row.mineru_status),
    mineruParseId: row.mineru_parse_id == null ? null : String(row.mineru_parse_id),
    mineruDocRef: row.mineru_doc_ref,
    mineruError: row.mineru_error,
    // 旧库存的是数字数组，官方 API 时代统一归一为字符串（doclib 数字 id 字符串化）。
    mineruParseIds: parseJsonArray<string>(row.mineru_parse_ids, []).map((id) => String(id)),
    mineruProvider: row.mineru_provider ?? null,
    mineruCredFingerprint: row.mineru_cred_fingerprint ?? null,
    mineruJobId: row.mineru_job_id ?? null,
    tags: parseJsonArray<string>(row.tags, []),
    labs: parseJsonArray<Lab>(row.labs, []),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}


/** 把领域附加字段的一个补丁合并进 app_meta 的 JSON 键（读-合-写，单键低频操作）。 */
async function writeDomainExtra(engine: SqlEngine, id: string, patch: DomainExtraPatch): Promise<void> {
  const extras = await readDomainExtras(engine);
  const current = extras[id] ?? {};
  const next: DomainExtraPatch = { ...current };
  for (const key of Object.keys(patch) as Array<keyof DomainExtraPatch>) {
    const value = patch[key];
    next[key] = value && typeof value === "string" && value.trim() ? value.trim() : null;
  }
  // accent 可能未定义（undefined）：用真值判断，两者都空才删条目。
  if (!next.keyQuestion && !next.accent) delete extras[id];
  else extras[id] = next;
  // 全空时顺手删掉键，app_meta 不残留 "{}" 空行。
  if (Object.keys(extras).length) {
    await engine.execute("INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)", [
      DOMAIN_EXTRA_KEY,
      JSON.stringify(extras),
    ]);
  } else {
    await engine.execute("DELETE FROM app_meta WHERE key = ?", [DOMAIN_EXTRA_KEY]);
  }
}

function titleFromPdf(path: string): string {
  const base = path.split(/[/\\]/).pop() ?? "";
  const title = base.replace(/\.pdf$/i, "").trim();
  return title || "Untitled paper";
}

/** 短码规范化：大写；留空时按排序号自动生成 D-01 递增。 */
function domainCodeOf(raw: string, sortOrder: number): string {
  const code = raw.trim().toUpperCase();
  return code || `D-${String(sortOrder).padStart(2, "0")}`;
}

function asMineruStatus(value: string | null): MineruStatus | null {
  if (
    value === "pending" ||
    value === "queued" ||
    value === "submitted" ||
    value === "parsing" ||
    value === "done" ||
    value === "error" ||
    value === "cancelled"
  ) {
    return value;
  }
  return null;
}

function parseFieldSources(raw: string | null | undefined): FieldSources {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as FieldSources;
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

function parseFieldProviders(raw: string | null | undefined): FieldProviders {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as FieldProviders;
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

const META_PATCH_KEYS = [
  "title",
  "titleZh",
  "abstract",
  "year",
  "venue",
  "doi",
  "arxivId",
  "pdfUrl",
  "codeUrl",
  "codeOpenSource",
  "projectPage",
  "tags",
  "labs",
] as const;

function mapListItem(row: PaperRow): PaperListItem {
  return {
    ...mapPaper(row),
    firstAuthor: row.first_author ?? null,
    authorCount: Number(row.author_count ?? 0),
    domainName: row.domain_name ?? "",
    domainCode: row.domain_code ?? "",
    notesRevisedAt: row.notes_revised_at ?? null,
    notesFilled: row.notes_filled == null ? undefined : Number(row.notes_filled),
  };
}

async function adoptPdf(source: string): Promise<{ libraryPath: string; originalPath: string }> {
  if (!isTauri()) return { libraryPath: source, originalPath: source };
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<{ libraryPath: string; originalPath: string }>("import_pdf_to_library", { source });
}

/** 元数据字段 → 列名与编码；SET 子句只由这张白名单拼出。 */
const PAPER_COLUMNS: Record<string, { column: string; encode?: (value: unknown) => unknown }> = {
  title: { column: "title" },
  titleZh: { column: "title_zh" },
  abstract: { column: "abstract" },
  year: { column: "year" },
  venue: { column: "venue" },
  doi: { column: "doi" },
  arxivId: { column: "arxiv_id" },
  pdfUrl: { column: "pdf_url" },
  codeUrl: { column: "code_url" },
  codeOpenSource: { column: "code_open_source" },
  projectPage: { column: "project_page" },
  tags: { column: "tags", encode: (value) => JSON.stringify(value ?? []) },
  labs: { column: "labs", encode: (value) => JSON.stringify(value ?? []) },
  domainId: { column: "domain_id" },
};

function setColumn(sets: string[], params: unknown[], key: string, value: unknown): void {
  const spec = PAPER_COLUMNS[key];
  if (!spec) return;
  sets.push(`${spec.column} = ?`);
  params.push(spec.encode ? spec.encode(value) : value);
}

/**
 * 逐键更新 JSON 对象列（field_sources / field_providers）：只动这次改的键，
 * 不用快照整体覆盖，并发写入的其他键不会丢。
 */
function jsonPatch(column: string, set: Array<[string, string]>, remove: string[]): { sql: string; params: unknown[] } | null {
  if (!set.length && !remove.length) return null;
  let expr = `COALESCE(${column}, '{}')`;
  const params: unknown[] = [];
  if (set.length) {
    expr = `json_set(${expr}, ${set.map(() => "?, ?").join(", ")})`;
    for (const [key, value] of set) params.push(`$.${key}`, value);
  }
  if (remove.length) {
    expr = `json_remove(${expr}, ${remove.map(() => "?").join(", ")})`;
    params.push(...remove.map((key) => `$.${key}`));
  }
  return { sql: `${column} = ${expr}`, params };
}

function authorPayload(
  authors: Array<{ name: string; affiliation?: string | null; lab?: string | null; isCorresponding?: boolean }>,
): string {
  return JSON.stringify(
    authors
      .filter((author) => author.name?.trim())
      .map((author) => ({
        name: author.name.trim(),
        affiliation: author.affiliation?.trim() || "",
        lab: author.lab?.trim() || "",
        corresponding: author.isCorresponding ? 1 : 0,
      })),
  );
}

function claimedRevBlocksInsert(revs: Partial<Record<NoteKind, number>> | undefined, kind: NoteKind): boolean {
  return revs !== undefined && Object.prototype.hasOwnProperty.call(revs, kind);
}

function emptyNoteSteps(paperId: string, at: string): BatchStep[] {
  return NOTE_KINDS.map((kind) => ({
    sql: `INSERT OR IGNORE INTO notes (id, paper_id, kind, content, source, user_edited, revised_at)
       VALUES (?, ?, ?, '', 'manual', 0, ?)`,
    params: [uid(), paperId, kind, at],
  }));
}

const LEGACY_LOCAL_READING_KEY = "legacy_local_reading_migrated_v7";

/**
 * 一次性幂等导入旧版 localStorage 中的「在读起点」与「复读记录」至 SQLite：
 * 仅对库内仍存在的 paper_id 写入，不删除原 localStorage 键，导入标记落 app_meta。
 */
async function importLegacyLocalReading(engine: SqlEngine): Promise<void> {
  const done = await engine.select<{ value: string }>(
    "SELECT value FROM app_meta WHERE key = ?",
    [LEGACY_LOCAL_READING_KEY],
  );
  if (done.length) return;
  const legacySince = readAllLegacyReadingSince();
  const legacyReReads = readAllLegacyReReads();
  const candidateIds = [...new Set([...Object.keys(legacySince), ...Object.keys(legacyReReads)])].filter(Boolean);
  const steps: BatchStep[] = [];
  if (candidateIds.length) {
    const existingPapers = new Set<string>();
    for (let i = 0; i < candidateIds.length; i += 400) {
      const chunk = candidateIds.slice(i, i + 400);
      const rows = await engine.select<{ id: string }>(
        `SELECT id FROM papers WHERE id IN (${chunk.map(() => "?").join(", ")})`,
        chunk,
      );
      for (const row of rows) existingPapers.add(row.id);
    }
    for (const [paperId, iso] of Object.entries(legacySince)) {
      if (!existingPapers.has(paperId)) continue;
      steps.push({
        sql: "UPDATE papers SET reading_since = COALESCE(reading_since, ?) WHERE id = ?",
        params: [iso, paperId],
      });
    }
    for (const [paperId, records] of Object.entries(legacyReReads)) {
      if (!existingPapers.has(paperId) || !records.length) continue;
      const existing = await engine.select<{ read_at: string; note: string | null }>(
        "SELECT read_at, note FROM paper_rereads WHERE paper_id = ?",
        [paperId],
      );
      const seen = new Set(existing.map((r) => `${r.read_at}\0${r.note ?? ""}`));
      let order = existing.length;
      for (const record of records) {
        const note = record.note?.trim() || null;
        const sig = `${record.at}\0${note ?? ""}`;
        if (seen.has(sig)) continue;
        seen.add(sig);
        steps.push({
          sql: "INSERT INTO paper_rereads (id, paper_id, read_at, note, sort_order) VALUES (?, ?, ?, ?, ?)",
          params: [uid(), paperId, record.at, note, order++],
        });
      }
    }
  }
  steps.push({
    sql: "INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)",
    params: [LEGACY_LOCAL_READING_KEY, nowIso()],
  });
  await engine.batch(steps);
}

const LEGACY_LOCAL_READING_V8_KEY = "legacy_local_reading_migrated_v8";

async function existingPaperIds(engine: SqlEngine, ids: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (let i = 0; i < ids.length; i += 400) {
    const chunk = ids.slice(i, i + 400);
    if (!chunk.length) continue;
    const rows = await engine.select<{ id: string }>(
      `SELECT id FROM papers WHERE id IN (${chunk.map(() => "?").join(", ")})`,
      chunk,
    );
    for (const row of rows) found.add(row.id);
  }
  return found;
}

/**
 * 一次性幂等导入旧版 localStorage 中的阅读位置、「接下来读」队列与解析校正（第 8 版）：
 * 只写库里还在的论文，已有的行不覆盖，不删除原 localStorage 键，导入标记落 app_meta。
 */
async function importLegacyLocalReadingV8(engine: SqlEngine): Promise<void> {
  const done = await engine.select<{ value: string }>("SELECT value FROM app_meta WHERE key = ?", [
    LEGACY_LOCAL_READING_V8_KEY,
  ]);
  if (done.length) return;
  const spots = readLegacyReadingSpots();
  const queue = readLegacyReadNext();
  const corrections = readLegacyCorrections();
  const ids = [
    ...new Set([...Object.keys(spots), ...queue, ...corrections.map((record) => record.paperId)]),
  ].filter(Boolean);
  const existing = await existingPaperIds(engine, ids);
  const steps: BatchStep[] = [];
  for (const [paperId, spot] of Object.entries(spots)) {
    if (!existing.has(paperId)) continue;
    steps.push({
      sql: `INSERT OR IGNORE INTO paper_reading_spots (paper_id, top, section, fulltext_open, at)
            VALUES (?, ?, ?, ?, ?)`,
      params: [paperId, spot.top, spot.section, spot.fulltextOpen ? 1 : 0, spot.at],
    });
  }
  const queued = await engine.select<{ c: number }>("SELECT COUNT(*) AS c FROM read_next");
  if (Number(queued[0]?.c ?? 0) === 0) {
    queue
      .filter((paperId) => existing.has(paperId))
      .forEach((paperId, index) => {
        steps.push({ sql: "INSERT OR IGNORE INTO read_next (paper_id, sort_order) VALUES (?, ?)", params: [paperId, index] });
      });
  }
  for (const record of corrections) {
    if (!existing.has(record.paperId)) continue;
    for (const item of record.corrections) {
      if (!item?.sectionId) continue;
      steps.push({
        sql: `INSERT OR IGNORE INTO parse_corrections
                (paper_id, section_id, section_label, fulltext_chars, note, fixed, at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`,
        params: [
          record.paperId,
          item.sectionId,
          item.sectionLabel ?? "",
          Number(item.fulltextChars ?? record.fulltextChars),
          item.note ?? "",
          item.fixed ?? "",
          Number(item.at) || 0,
        ],
      });
    }
  }
  steps.push({
    sql: "INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)",
    params: [LEGACY_LOCAL_READING_V8_KEY, nowIso()],
  });
  await engine.batch(steps);
}

/** 把第 8 版三张表读进各模块的内存表，之后它们的读写都以数据库为准。 */
async function hydrateLocalReading(engine: SqlEngine): Promise<void> {
  const [spots, queue, corrections] = await Promise.all([
    engine.select<{ paper_id: string; top: number; section: string; fulltext_open: number; at: number }>(
      "SELECT paper_id, top, section, fulltext_open, at FROM paper_reading_spots",
    ),
    engine.select<{ paper_id: string }>("SELECT paper_id FROM read_next ORDER BY sort_order ASC, paper_id ASC"),
    engine.select<{
      paper_id: string;
      section_id: string;
      section_label: string;
      fulltext_chars: number;
      note: string;
      fixed: string;
      at: number;
    }>("SELECT paper_id, section_id, section_label, fulltext_chars, note, fixed, at FROM parse_corrections"),
  ]);
  hydrateReadingSpots(spots);
  hydrateReadNext(queue);
  hydrateCorrections(corrections);
  markLocalReadingOpen(true);
}

async function prepareLibrary(): Promise<void> {
  const engine = await getEngine();
  await seedIfEmpty(engine);
  await importLegacyLocalReading(engine);
  await importLegacyLocalReadingV8(engine);
  await hydrateLocalReading(engine);
  // 应用上次退出（崩溃 / 强杀）时残留的 queued/running 作业永远不会自行结束，
  // 会把状态栏钉在「作业运行中」并把论文钉在入库模式；启动时统一清扫为 error。
  await engine.execute(
    `UPDATE llm_jobs SET status = 'error', error = '上次退出应用时中断了', finished_at = ?
      WHERE status IN ('queued','running')`,
    [nowIso()],
  );
  await rescueHiddenPapers(engine);
  await purgeExpiredTrash(engine);
}

/** 删除的东西在回收站里留多久。 */
export const TRASH_DAYS = 30;
const DOMAIN_TRASH = "domain-trash:";
const PAPER_TRASH = "paper-trash:";

export interface TrashedPaper {
  id: string;
  title: string;
  domainName: string;
  deletedAt: string;
  daysLeft: number;
}

/** 合并领域的撤销凭据：来源领域的行与当时移走的论文。 */
export interface MergeUndo {
  domain: Record<string, unknown>;
  paperIds: string[];
  intoDomainId: string;
}

type Row = Record<string, unknown>;

/** 论文行之外要一起保存的各表；键名沿用已有快照的写法。 */
const TRASH_TABLES = {
  notes: "notes",
  parses: "paper_parse",
  links: "paper_authors",
  rereads: "paper_rereads",
  spots: "paper_reading_spots",
  readNext: "read_next",
  corrections: "parse_corrections",
} as const;
type TrashTable = keyof typeof TRASH_TABLES;

/** 回收站快照：直接存原始行。旧快照可能缺后来新增的几张表。 */
type TrashSnapshot = {
  domain: Row;
  papers: Row[];
  authors: Row[];
  deletedAt: string;
  /** 删除时还没保存的笔记草稿：只在本机，不放进来就随删除一起没了。 */
  drafts?: PaperDrafts;
} & Partial<Record<TrashTable, Row[]>>;

/** 未保存的笔记草稿，按论文分组。 */
export type PaperDrafts = Record<string, Partial<Record<NoteKind, string>>>;

/** 目标领域已经不在了（刚被删除或合并）。论文不会被移到看不见的地方。 */
export class DomainMissingError extends Error {
  constructor() {
    super("这个领域已经不在了");
    this.name = "DomainMissingError";
  }
}

/** 放在一批写入的最前面：领域不在时整批回滚。新建的库没有外键约束，只能自己核对。 */
function requireDomainStep(domainId: string): BatchStep {
  return { sql: "UPDATE domains SET sort_order = sort_order WHERE id = ?", params: [domainId], expect: "one" };
}

/** 第一步是 requireDomainStep 的写入：那一步不成立时说清是领域不在了。 */
async function batchInDomain(engine: SqlEngine, domainId: string, steps: BatchStep[]): Promise<void> {
  try {
    await engine.batch([requireDomainStep(domainId), ...steps]);
  } catch (err) {
    if (err instanceof ConflictError && err.step === 0) throw new DomainMissingError();
    throw err;
  }
}

/** 领域行已经找不到时用的替身：论文总得有个看得见的去处。 */
function rescuedDomainRow(id: string): Row {
  return { id, name: "找回的论文", code: "找回", summary: null, sort_order: 9999, created_at: nowIso() };
}

/**
 * 早先的版本允许把论文撤销、移回到已经删除的领域：论文还在库里，但哪个列表都不显示。
 * 打开文库时给它们补上领域（回收站里有原来的就用原来的），只增加领域行，不改论文。
 */
async function rescueHiddenPapers(engine: SqlEngine): Promise<void> {
  try {
    const rows = await engine.select<{ id: string }>(
      "SELECT DISTINCT domain_id AS id FROM papers WHERE domain_id NOT IN (SELECT id FROM domains)",
    );
    if (!rows.length) return;
    const steps: BatchStep[] = [];
    for (const { id } of rows) {
      const trashed = await readTrash(engine, `${DOMAIN_TRASH}${id}`).catch(() => null);
      steps.push(insertRowStep("domains", trashed?.domain ?? rescuedDomainRow(id)));
    }
    await engine.batch(steps);
    log.warn("store", `找回了 ${rows.length} 个领域里看不见的论文`);
  } catch (err) {
    log.warn("store", "找回看不见的论文失败", err);
  }
}

/** 删除前要核对没有变化的内容。解析全文很大，又总是连同更新时间一起写，只比长度和时间。 */
const GUARDED_TABLES = ["papers", ...Object.values(TRASH_TABLES)] as const;

/**
 * 这些论文当前内容的一份文本，用同一条语句在删除的事务里再算一次：不相同就说明
 * 存进回收站之后又有改动，删除不能继续。idsSql 只含一个参数。
 */
async function contentSql(engine: SqlEngine, idsSql: string): Promise<{ sql: string; params: number }> {
  const parts: string[] = [];
  for (const table of GUARDED_TABLES) {
    const columns = (await engine.select<{ name: string }>(`PRAGMA table_info(${table})`)).map((row) =>
      table === "paper_parse" && row.name === "markdown" ? "length(markdown)" : `"${row.name}"`,
    );
    const key = table === "papers" ? "id" : "paper_id";
    parts.push(
      `(SELECT json_group_array(json_array(${columns.join(", ")}))
          FROM (SELECT * FROM ${table} WHERE ${key} IN (${idsSql}) ORDER BY rowid))`,
    );
  }
  return { sql: `json_array(${parts.join(", ")})`, params: parts.length };
}

const DELETE_ATTEMPTS = 5;

/**
 * 存进回收站和删除在同一个事务里，并且核对两者之间内容没有变化：导入、解析、保存笔记
 * 都可能在读快照之后才写完。有变化就重读再来，不会删掉没存下来的内容。
 */
async function deleteGuarded<T>(
  engine: SqlEngine,
  ids: { sql: string; param: string },
  read: () => Promise<{ steps: BatchStep[]; result: T }>,
): Promise<T> {
  const content = await contentSql(engine, ids.sql);
  const params = Array.from({ length: content.params }, () => ids.param);
  for (let attempt = 1; ; attempt += 1) {
    const before = (await engine.select<{ content: string }>(`SELECT ${content.sql} AS content`, params))[0]!.content;
    const { steps, result } = await read();
    try {
      await engine.batch([
        {
          sql: `INSERT OR REPLACE INTO app_meta (key, value) SELECT 'delete-guard', '1' WHERE ${content.sql} = ?`,
          params: [...params, before],
          expect: "one",
        },
        { sql: "DELETE FROM app_meta WHERE key = 'delete-guard'" },
        ...steps,
      ]);
      return result;
    } catch (err) {
      if (!(err instanceof ConflictError) || err.step !== 0) throw err;
      if (attempt >= DELETE_ATTEMPTS) throw new Error("论文内容还在更新，请稍后再删");
    }
  }
}

/** 撤销快照只是多一条退路：读不出来时删除照常（回收站里仍有一份）。 */
async function captureUndo(capture: () => Promise<DeleteUndoEntry>): Promise<DeleteUndoEntry | null> {
  try {
    return await capture();
  } catch (err) {
    log.error("store", "删除撤销快照失败（删除继续，本次不可撤销）", err);
    return null;
  }
}

const DAY_MS = 86_400_000;
/** 到期之后再留几天：到期是按系统时钟算的，时钟可能不对。 */
const TRASH_GRACE_DAYS = 7;
const TRASH_CLOCK_KEY = "trash-clock";

/** 清理到期内容的记录：上次打开文库的时间，以及各条是什么时候第一次发现到期的。 */
interface TrashClock {
  seenAt: number;
  expired: Record<string, number>;
}

function trashExpired(deletedAt: string, now: number): boolean {
  return now - new Date(deletedAt).getTime() >= TRASH_DAYS * DAY_MS;
}

/** 还在库里的都能恢复：到期后等待清理的那几天显示剩 1 天。 */
function trashDaysLeft(deletedAt: string): number {
  const left = TRASH_DAYS - Math.floor((Date.now() - new Date(deletedAt).getTime()) / DAY_MS);
  return Math.min(TRASH_DAYS, Math.max(1, left));
}

async function selectIn(engine: SqlEngine, table: string, column: string, ids: string[]): Promise<Row[]> {
  const out: Row[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    out.push(
      ...(await engine.select<Row>(`SELECT * FROM ${table} WHERE ${column} IN (${chunk.map(() => "?").join(", ")})`, chunk)),
    );
  }
  return out;
}

async function collectTrashRows(engine: SqlEngine, papers: Row[]): Promise<Omit<TrashSnapshot, "domain" | "deletedAt">> {
  const ids = papers.map((paper) => String(paper.id));
  const related: Partial<Record<TrashTable, Row[]>> = {};
  for (const key of Object.keys(TRASH_TABLES) as TrashTable[]) {
    related[key] = await selectIn(engine, TRASH_TABLES[key], "paper_id", ids);
  }
  const authorIds = [...new Set(related.links!.map((link) => String(link.author_id)))];
  return { papers, ...related, authors: await selectIn(engine, "authors", "id", authorIds) };
}

/** 只留 keep 认可的论文；作者行多留几个无妨，恢复时已存在的会跳过。 */
function filterTrash(snapshot: TrashSnapshot, keep: (paperId: string) => boolean): TrashSnapshot {
  const next: TrashSnapshot = { ...snapshot, papers: snapshot.papers.filter((row) => keep(String(row.id))) };
  for (const key of Object.keys(TRASH_TABLES) as TrashTable[]) {
    next[key] = (snapshot[key] ?? []).filter((row) => keep(String(row.paper_id)));
  }
  return next;
}

function withoutPapers(snapshot: TrashSnapshot, ids: Set<string>): TrashSnapshot {
  return filterTrash(snapshot, (id) => !ids.has(id));
}

/** 新快照加上旧快照里另外的论文；同一篇以新的为准。 */
function mergeTrash(snapshot: TrashSnapshot, prior: TrashSnapshot): TrashSnapshot {
  const rest = withoutPapers(prior, new Set(snapshot.papers.map((row) => String(row.id))));
  const next: TrashSnapshot = {
    ...snapshot,
    papers: [...snapshot.papers, ...rest.papers],
    authors: [...snapshot.authors, ...rest.authors],
    drafts: { ...prior.drafts, ...snapshot.drafts },
  };
  for (const key of Object.keys(TRASH_TABLES) as TrashTable[]) next[key] = [...(snapshot[key] ?? []), ...(rest[key] ?? [])];
  return next;
}

async function readTrash(engine: SqlEngine, key: string): Promise<TrashSnapshot | null> {
  const rows = await engine.select<{ value: string }>("SELECT value FROM app_meta WHERE key = ?", [key]);
  return rows[0] ? (JSON.parse(rows[0].value) as TrashSnapshot) : null;
}

/** 每篇一份快照，附上所属领域的行：领域之后被删掉也能恢复。 */
async function paperTrashSteps(engine: SqlEngine, ids: string[], drafts: PaperDrafts = {}): Promise<BatchStep[]> {
  const papers = await selectIn(engine, "papers", "id", [...new Set(ids)]);
  const all = await collectTrashRows(engine, papers);
  const domains = new Map(
    (await selectIn(engine, "domains", "id", [...new Set(papers.map((paper) => String(paper.domain_id)))])).map((row) => [
      String(row.id),
      row,
    ]),
  );
  const deletedAt = nowIso();
  const byPaper = new Map<TrashTable, Map<string, Row[]>>();
  for (const key of Object.keys(TRASH_TABLES) as TrashTable[]) {
    const groups = new Map<string, Row[]>();
    for (const row of all[key] ?? []) {
      const id = String(row.paper_id);
      groups.set(id, [...(groups.get(id) ?? []), row]);
    }
    byPaper.set(key, groups);
  }
  const authors = new Map(all.authors.map((row) => [String(row.id), row]));
  const steps: BatchStep[] = [];
  for (const paper of papers) {
    const id = String(paper.id);
    const domain = domains.get(String(paper.domain_id)) ?? rescuedDomainRow(String(paper.domain_id));
    const snapshot: TrashSnapshot = { domain, papers: [paper], authors: [], deletedAt };
    if (drafts[id]) snapshot.drafts = { [id]: drafts[id] };
    for (const [key, groups] of byPaper) snapshot[key] = groups.get(id) ?? [];
    snapshot.authors = snapshot.links!.flatMap((link) => {
      const author = authors.get(String(link.author_id));
      return author ? [author] : [];
    });
    steps.push({
      sql: "INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)",
      params: [`${PAPER_TRASH}${id}`, JSON.stringify(snapshot)],
    });
  }
  return steps;
}

/** 整域快照；领域不存在时返回 null。从回收站找回单篇时会顺带重建领域：再删一次不能盖掉之前那份快照里的其他论文。 */
async function domainTrashStep(
  engine: SqlEngine,
  id: string,
  drafts: PaperDrafts = {},
): Promise<{ step: BatchStep; paperCount: number } | null> {
  const domain = (await engine.select<Row>("SELECT * FROM domains WHERE id = ?", [id]))[0];
  if (!domain) return null;
  const papers = await engine.select<Row>("SELECT * FROM papers WHERE domain_id = ?", [id]);
  const snapshot: TrashSnapshot = { domain: { ...domain }, ...(await collectTrashRows(engine, papers)), deletedAt: nowIso() };
  const kept = papers.map((paper) => String(paper.id)).filter((paperId) => drafts[paperId]);
  if (kept.length) snapshot.drafts = Object.fromEntries(kept.map((paperId) => [paperId, drafts[paperId]!]));
  const key = `${DOMAIN_TRASH}${id}`;
  const prior = await readTrash(engine, key);
  return {
    step: {
      sql: "INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)",
      params: [key, JSON.stringify(prior ? mergeTrash(snapshot, prior) : snapshot)],
    },
    paperCount: papers.length,
  };
}

/** 按「SELECT * 行对象的键」生成列清单，与当前库的实际列一致，不手工维护。 */
function insertRowStep(table: string, row: Row): BatchStep {
  const columns = Object.keys(row);
  return {
    sql: `INSERT OR IGNORE INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    params: columns.map((column) => row[column] ?? null),
  };
}

/** 从快照插回：领域、作者、论文、其余各表，id 全部沿用；已经在库里的不动。 */
function trashRestoreSteps(snapshot: TrashSnapshot): BatchStep[] {
  return [
    insertRowStep("domains", snapshot.domain),
    ...snapshot.authors.map((row) => insertRowStep("authors", row)),
    ...snapshot.papers.flatMap((row) => [
      insertRowStep("papers", row),
      // 回收站那份随后就删：论文没有真的回到库里时整批回滚。
      { sql: "UPDATE papers SET id = id WHERE id = ?", params: [row.id], expect: "one" as const },
    ]),
    ...(Object.keys(TRASH_TABLES) as TrashTable[]).flatMap((key) =>
      (snapshot[key] ?? []).map((row) => insertRowStep(TRASH_TABLES[key], row)),
    ),
  ];
}

/** 恢复会往阅读位置、「接下来读」等表里插行：重读进内存，免得下次写队列时又被清掉。 */
async function rereadLocalReading(engine: SqlEngine): Promise<void> {
  if (!localReadingOpen()) return;
  await flushLocalReading();
  await hydrateLocalReading(engine);
}

/** 回收站快照里的论文 PDF 路径。 */
const TRASH_PDF_SQL = `SELECT DISTINCT json_extract(p.value, '$.pdf_path') AS path
  FROM app_meta m, json_each(CASE WHEN json_valid(m.value) THEN m.value ELSE '{}' END, '$.papers') p
 WHERE (m.key LIKE '${DOMAIN_TRASH}%' OR m.key LIKE '${PAPER_TRASH}%')`;

/** 清除快照，并删掉文库里再没有论文或快照用到的 PDF 副本。用户原来的文件不动。 */
async function purgeTrash(engine: SqlEngine, keys: string[]): Promise<void> {
  const paths = new Set<string>();
  for (const key of keys) {
    const rows = await engine.select<{ path: string | null }>(`${TRASH_PDF_SQL} AND m.key = ?`, [key]);
    for (const row of rows) if (row.path?.startsWith("library/")) paths.add(row.path);
  }
  await engine.batch(keys.map((key) => ({ sql: "DELETE FROM app_meta WHERE key = ?", params: [key] })));
  if (!paths.size || !isTauri()) return;
  try {
    const used = await engine.select<{ path: string | null }>(
      `SELECT pdf_path AS path FROM papers WHERE pdf_path IS NOT NULL UNION ${TRASH_PDF_SQL}`,
    );
    for (const row of used) if (row.path) paths.delete(row.path);
    if (!paths.size) return;
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("delete_library_pdfs", { names: [...paths] });
  } catch (err) {
    // 记录已经清除；副本删不掉（例如正被其他程序打开）只是多占一点空间。
    log.warn("store", "清理文库 PDF 副本失败", err);
  }
}

async function readTrashClock(engine: SqlEngine): Promise<TrashClock | null> {
  const rows = await engine.select<{ value: string }>("SELECT value FROM app_meta WHERE key = ?", [TRASH_CLOCK_KEY]);
  try {
    const value = JSON.parse(rows[0]?.value ?? "null") as TrashClock | null;
    return value && typeof value.seenAt === "number" && value.expired && typeof value.expired === "object" ? value : null;
  } catch {
    return null;
  }
}

/**
 * 启动时清除到期的快照；失败不影响打开文库。
 *
 * 清除不可恢复，而「过了 30 天」只有系统时钟说了算：时钟一次拨快就会让回收站全部到期。
 * 所以第一次发现到期时只记下来，再过 7 天仍然到期才清；这期间时钟倒退过，或者一下跳过
 * 30 天以上（也可能是很久没打开应用），都重新等 7 天。
 */
async function purgeExpiredTrash(engine: SqlEngine): Promise<void> {
  try {
    const now = Date.now();
    const clock = await readTrashClock(engine);
    const steady = clock !== null && now >= clock.seenAt && now - clock.seenAt < TRASH_DAYS * DAY_MS;
    const rows = await engine.select<{ key: string; deleted_at: string | null }>(
      `SELECT key, json_extract(value, '$.deletedAt') AS deleted_at FROM app_meta
        WHERE (key LIKE '${DOMAIN_TRASH}%' OR key LIKE '${PAPER_TRASH}%') AND json_valid(value)`,
    );
    const waiting: TrashClock["expired"] = {};
    const due: string[] = [];
    for (const row of rows) {
      if (!row.deleted_at || !trashExpired(row.deleted_at, now)) continue;
      const since = steady ? (clock.expired[row.key] ?? now) : now;
      if (now - since >= TRASH_GRACE_DAYS * DAY_MS) due.push(row.key);
      else waiting[row.key] = since;
    }
    await engine.execute("INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)", [
      TRASH_CLOCK_KEY,
      JSON.stringify({ seenAt: now, expired: waiting } satisfies TrashClock),
    ]);
    if (due.length) await purgeTrash(engine, due);
  } catch (err) {
    log.warn("store", "清理过期的回收站内容失败", err);
  }
}

let initFlight: Promise<void> | null = null;

export const repo = {
  init(): Promise<void> {
    initFlight ??= prepareLibrary().finally(() => {
      initFlight = null;
    });
    return initFlight;
  },

  async listDomains(): Promise<Domain[]> {
    const engine = await getEngine();
    return domainsWithExtras(engine);
  },

  /** 各领域论文概览（总数 / 三态 / 最近已读 / 最近活跃 / 本周新增）：一次 GROUP BY 读全。 */
  async domainCensus(): Promise<DomainCensus[]> {
    const engine = await getEngine();
    const weekSince = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const rows = await engine.select<{
      domain_id: string;
      total: number;
      unread: number;
      reading: number;
      read: number;
      last_read_at: string | null;
      last_activity_at: string | null;
      week_count: number;
    }>(
      `SELECT domain_id,
              COUNT(*) AS total,
              SUM(CASE WHEN reading_status = 'unread' THEN 1 ELSE 0 END) AS unread,
              SUM(CASE WHEN reading_status = 'reading' THEN 1 ELSE 0 END) AS reading,
              SUM(CASE WHEN reading_status = 'read' THEN 1 ELSE 0 END) AS read,
              MAX(read_at) AS last_read_at,
              MAX(updated_at) AS last_activity_at,
              SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS week_count
         FROM papers
        GROUP BY domain_id`,
      [weekSince],
    );
    return rows.map((row) => ({
      domainId: row.domain_id,
      total: Number(row.total ?? 0),
      unread: Number(row.unread ?? 0),
      reading: Number(row.reading ?? 0),
      read: Number(row.read ?? 0),
      lastReadAt: row.last_read_at ?? null,
      lastActivityAt: row.last_activity_at ?? null,
      weekCount: Number(row.week_count ?? 0),
    }));
  },

  async getDomain(id: string): Promise<Domain | null> {
    const engine = await getEngine();
    const rows = await engine.select<DomainRow>("SELECT * FROM domains WHERE id = ?", [id]);
    if (!rows[0]) return null;
    const extras = await readDomainExtras(engine);
    return applyDomainExtra(mapDomain(rows[0]), extras[id]);
  },

  async createDomain(
    input: { name: string; code: string; summary?: string; keyQuestion?: string | null; accent?: string | null },
  ): Promise<Domain> {
    const engine = await getEngine();
    const existing = await engine.select<{ max_order: number | null }>(
      "SELECT MAX(sort_order) AS max_order FROM domains",
    );
    const sortOrder = (existing[0]?.max_order ?? 0) + 1;
    const domain: Domain = {
      id: uid(),
      name: input.name.trim(),
      // 短码可选：留空时按排序自动生成（D-01 递增），保证界面恒有短码可显示。
      code: domainCodeOf(input.code, sortOrder),
      summary: input.summary?.trim() || null,
      keyQuestion: input.keyQuestion?.trim() || null,
      accent: input.accent?.trim() || null,
      sortOrder,
      createdAt: nowIso(),
    };
    await engine.execute(
      "INSERT INTO domains (id, name, code, summary, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      [domain.id, domain.name, domain.code, domain.summary, domain.sortOrder, domain.createdAt],
    );
    if (domain.keyQuestion || domain.accent) {
      await writeDomainExtra(engine, domain.id, {
        keyQuestion: domain.keyQuestion,
        accent: domain.accent,
      });
    }
    return domain;
  },

  async updateDomain(
    id: string,
    input: { name: string; code: string; summary?: string; keyQuestion?: string | null; accent?: string | null },
  ): Promise<void> {
    const engine = await getEngine();
    const code = domainCodeOf(input.code, 0);
    // 编辑时清空短码 → 保留原短码而不是写空串，列表/标题处恒有值。
    let effectiveCode = code;
    if (!input.code.trim()) {
      const rows = await engine.select<{ code: string }>("SELECT code FROM domains WHERE id = ?", [id]);
      effectiveCode = rows[0]?.code ?? code;
    }
    await engine.execute("UPDATE domains SET name = ?, code = ?, summary = ? WHERE id = ?", [
      input.name.trim(),
      effectiveCode,
      input.summary?.trim() || null,
      id,
    ]);
    if (input.keyQuestion !== undefined || input.accent !== undefined) {
      await writeDomainExtra(engine, id, {
        ...(input.keyQuestion !== undefined ? { keyQuestion: input.keyQuestion?.trim() || null } : {}),
        ...(input.accent !== undefined ? { accent: input.accent?.trim() || null } : {}),
      });
    }
  },

  /** 手动排序：把给定顺序写回 sort_order（1 起连续编号，同一事务）。 */
  async reorderDomains(orderedIds: string[]): Promise<void> {
    if (!orderedIds.length) return;
    const engine = await getEngine();
    await engine.batch(
      orderedIds.map((id, index) => ({
        sql: "UPDATE domains SET sort_order = ? WHERE id = ?",
        params: [index + 1, id],
      })),
    );
  },

  /**
   * 删除领域与其中的论文，连同存进回收站、读撤销快照在一起核对：期间刚导入的论文、
   * 刚保存的笔记不会没存下来就被删掉（见 deleteGuarded）。空领域不进回收站。
   *
   * 级联清理由 pf_domain_cascade → pf_paper_cascade 触发器在同一条 DELETE 里完成。
   */
  async deleteDomain(
    id: string,
    options: { label?: string; drafts?: PaperDrafts } = {},
  ): Promise<{ papers: number; undo: DeleteUndoEntry | null }> {
    const engine = await getEngine();
    return deleteGuarded(engine, { sql: "SELECT id FROM papers WHERE domain_id = ?", param: id }, async () => {
      const trash = await domainTrashStep(engine, id, options.drafts);
      const undo = trash ? await captureUndo(() => captureDomainDelete(id, options.label ?? "")) : null;
      return {
        steps: [
          ...(trash?.paperCount ? [trash.step] : []),
          { sql: "DELETE FROM domains WHERE id = ?", params: [id] },
        ],
        result: { papers: trash?.paperCount ?? 0, undo },
      };
    });
  },

  async listPapers(domainId: string, search = ""): Promise<PaperListItem[]> {
    const engine = await getEngine();
    const q = search.trim();
    if (!q) {
      const rows = await engine.select<PaperRow>(
        `${PAPER_LIST_SQL} WHERE p.domain_id = ? ORDER BY p.created_at DESC`,
        [domainId],
      );
      return rows.map(mapListItem);
    }
    const like = likePattern(q);
    const rows = await engine.select<PaperRow>(
      `${PAPER_LIST_SQL}
        WHERE p.domain_id = ?
          AND ${PAPER_SEARCH_MATCH_SQL}
        ORDER BY p.created_at DESC`,
      [domainId, ...searchParams(like)],
    );
    return rows.map(mapListItem);
  },

  /**
   * 结构化检索（tag:/domain:/year: 前缀，可组合 + 自由文本）。
   * domain: 同时匹配领域名称与短码；tag: 精确匹配标签；year: 匹配年份。
   */
  async searchStructured(
    query: { tags: string[]; domains: string[]; years: number[]; text: string },
  ): Promise<PaperListItem[]> {
    const engine = await getEngine();
    const clauses: string[] = [];
    const params: unknown[] = [];
    for (const tag of query.tags) {
      clauses.push("EXISTS (SELECT 1 FROM json_each(p.tags) WHERE json_each.value = ?)");
      params.push(tag);
    }
    for (const domain of query.domains) {
      clauses.push("(d.name LIKE ? ESCAPE '\\' OR d.code LIKE ? ESCAPE '\\')");
      const like = likePattern(domain);
      params.push(like, like);
    }
    for (const year of query.years) {
      clauses.push("p.year = ?");
      params.push(year);
    }
    if (query.text.trim()) {
      clauses.push(PAPER_SEARCH_MATCH_SQL);
      params.push(...searchParams(likePattern(query.text.trim())));
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = await engine.select<PaperRow>(
      `${PAPER_LIST_SQL} ${where} ORDER BY p.updated_at DESC`,
      params,
    );
    return rows.map(mapListItem);
  },

  async searchAll(search: string): Promise<PaperListItem[]> {
    const engine = await getEngine();
    const q = search.trim();
    if (!q) return [];
    const like = likePattern(q);
    const rows = await engine.select<PaperRow>(
      `${PAPER_LIST_SQL}
        WHERE ${PAPER_SEARCH_MATCH_SQL}
        ORDER BY p.updated_at DESC`,
      searchParams(like),
    );
    return rows.map(mapListItem);
  },

  async listArchive(filter: {
    search?: string;
    openSource?: OpenSource | "all";
    /** 搜索范围扩展：把「我的笔记」内容也纳入匹配（与元数据命中取并集）。 */
    searchNotes?: boolean;
    /** 搜索范围扩展：把 MinerU 解析全文也纳入匹配。 */
    searchFulltext?: boolean;
  }): Promise<PaperListItem[]> {
    const engine = await getEngine();
    const clauses = ["p.reading_status = 'read'"];
    const params: unknown[] = [];
    if (filter.openSource && filter.openSource !== "all") {
      clauses.push("p.code_open_source = ?");
      params.push(filter.openSource);
    }
    if (filter.search?.trim()) {
      const like = likePattern(filter.search.trim());
      // 范围开关把笔记 / 解析全文以 EXISTS 并进匹配条件（与元数据命中取并集）。
      const parts = [PAPER_SEARCH_MATCH_SQL];
      if (filter.searchNotes) {
        parts.push(`EXISTS (SELECT 1 FROM notes n WHERE n.paper_id = p.id AND n.content LIKE ? ESCAPE '\\')`);
      }
      if (filter.searchFulltext) {
        parts.push(
          `EXISTS (SELECT 1 FROM paper_parse m WHERE m.paper_id = p.id AND m.markdown LIKE ? ESCAPE '\\')`,
        );
      }
      clauses.push(parts.length > 1 ? `(${parts.join(" OR ")})` : PAPER_SEARCH_MATCH_SQL);
      params.push(...searchParams(like));
      if (filter.searchNotes) params.push(like);
      if (filter.searchFulltext) params.push(like);
    }
    const rows = await engine.select<PaperRow>(
      `${paperListSql(ARCHIVE_NOTES_COLUMN)} WHERE ${clauses.join(" AND ")} ORDER BY IFNULL(p.read_at, p.updated_at) DESC`,
      params,
    );
    return rows.map(mapListItem);
  },

  async listIntake(search = ""): Promise<PaperListItem[]> {
    const engine = await getEngine();
    const q = search.trim();
    if (!q) {
      const rows = await engine.select<PaperRow>(
        `${PAPER_LIST_SQL}
          WHERE p.reading_status != 'read'
             OR EXISTS (SELECT 1 FROM llm_jobs j WHERE j.paper_id = p.id AND j.status IN ('queued','running'))
          ORDER BY p.created_at DESC`,
      );
      return rows.map(mapListItem);
    }
    const like = likePattern(q);
    const rows = await engine.select<PaperRow>(
      `${PAPER_LIST_SQL}
        WHERE (p.reading_status != 'read'
           OR EXISTS (SELECT 1 FROM llm_jobs j WHERE j.paper_id = p.id AND j.status IN ('queued','running')))
          AND ${PAPER_SEARCH_MATCH_SQL}
        ORDER BY p.created_at DESC`,
      searchParams(like),
    );
    return rows.map(mapListItem);
  },

  /**
   * 笔记命中片段：在给定论文里找第一块包含 q 的笔记（按展示顺序优先），
   * 返回命中的块类型与前后文片段（归档搜索范围「含笔记」的行内展示）。
   */
  async noteHitExcerpts(
    q: string,
    paperIds: string[],
  ): Promise<Array<{ paperId: string; kind: NoteKind; snippet: string }>> {
    const unique = [...new Set(paperIds)].filter(Boolean);
    const query = q.trim();
    if (!query || !unique.length) return [];
    const engine = await getEngine();
    const like = likePattern(query);
    const priority = new Map(NOTE_DISPLAY_ORDER.map((kind, index) => [kind, index]));
    const first = new Map<string, { paperId: string; kind: NoteKind; snippet: string }>();
    for (let start = 0; start < unique.length; start += 400) {
      const chunk = unique.slice(start, start + 400);
      const rows = await engine.select<{ paper_id: string; kind: NoteKind; content: string }>(
        `SELECT paper_id, kind, content FROM notes
          WHERE content LIKE ? ESCAPE '\\'
            AND paper_id IN (${chunk.map(() => "?").join(", ")})`,
        [like, ...chunk],
      );
      for (const row of rows) {
        const current = first.get(row.paper_id);
        const candidate = { paperId: row.paper_id, kind: row.kind, snippet: hitSnippet(row.content, query) };
        if (!current || (priority.get(candidate.kind) ?? 99) < (priority.get(current.kind) ?? 99)) {
          first.set(row.paper_id, candidate);
        }
      }
    }
    return [...first.values()];
  },

  /** 解析全文命中片段：给定论文里 MinerU 全文包含 q 时返回前后文片段。 */
  async fulltextHitExcerpts(q: string, paperIds: string[]): Promise<Array<{ paperId: string; snippet: string }>> {
    const unique = [...new Set(paperIds)].filter(Boolean);
    const query = q.trim();
    if (!query || !unique.length) return [];
    const engine = await getEngine();
    const like = likePattern(query);
    const out: Array<{ paperId: string; snippet: string }> = [];
    for (let start = 0; start < unique.length; start += 400) {
      const chunk = unique.slice(start, start + 400);
      const rows = await engine.select<{ paper_id: string; markdown: string }>(
        `SELECT paper_id, markdown FROM paper_parse
          WHERE markdown LIKE ? ESCAPE '\\'
            AND paper_id IN (${chunk.map(() => "?").join(", ")})`,
        [like, ...chunk],
      );
      for (const row of rows) out.push({ paperId: row.paper_id, snippet: hitSnippet(row.markdown, query) });
    }
    return out;
  },

  async getPaper(id: string): Promise<PaperDetail | null> {
    const engine = await getEngine();
    const papers = await engine.select<PaperRow>("SELECT * FROM papers WHERE id = ?", [id]);
    if (!papers[0]) return null;
    const paper = mapPaper(papers[0]);
    const domain = await this.getDomain(paper.domainId);
    if (!domain) return null;
    const authors = await engine.select<AuthorRow>(
      `SELECT a.*, pa.sort_order, pa.is_corresponding
         FROM paper_authors pa JOIN authors a ON a.id = pa.author_id
        WHERE pa.paper_id = ? ORDER BY pa.sort_order ASC`,
      [id],
    );
    const notesRows = await engine.select<NoteRow>(
      "SELECT * FROM notes WHERE paper_id = ?",
      [id],
    );
    const notes = {} as Record<NoteKind, NoteBlock>;
    for (const kind of NOTE_KINDS) {
      const row = notesRows.find((n) => n.kind === kind);
      notes[kind] = row
        ? {
            id: row.id,
            paperId: row.paper_id,
            kind: row.kind,
            content: row.content,
            source: row.source,
            userEdited: Boolean(row.user_edited),
            rev: Number(row.rev ?? 0),
            revisedAt: row.revised_at,
          }
        : {
            id: uid(),
            paperId: id,
            kind,
            content: "",
            source: "manual",
            userEdited: false,
            rev: 0,
            revisedAt: null,
          };
    }
    const parsed = await engine.select<{ markdown: string }>(
      "SELECT markdown FROM paper_parse WHERE paper_id = ?",
      [id],
    );
    const rereadRows = await engine.select<ReReadRow>(
      "SELECT * FROM paper_rereads WHERE paper_id = ? ORDER BY sort_order ASC, read_at ASC",
      [id],
    );
    return {
      ...paper,
      parsedMarkdown: parsed[0]?.markdown ?? "",
      domain,
      authors: authors.map((row) => ({
        id: row.id,
        name: row.name,
        nameZh: row.name_zh,
        affiliation: row.affiliation,
        lab: row.lab,
        homepage: row.homepage,
        orcid: row.orcid,
        order: row.sort_order,
        isCorresponding: Boolean(row.is_corresponding),
      })),
      notes,
      reReads: rereadRows.map((row) => ({
        at: row.read_at,
        ...(row.note ? { note: row.note } : {}),
      })),
    };
  },

  async listReReads(paperId: string): Promise<ReReadRecord[]> {
    if (!paperId) return [];
    const engine = await getEngine();
    const rows = await engine.select<ReReadRow>(
      "SELECT * FROM paper_rereads WHERE paper_id = ? ORDER BY sort_order ASC, read_at ASC",
      [paperId],
    );
    return rows.map((row) => ({
      at: row.read_at,
      ...(row.note ? { note: row.note } : {}),
    }));
  },

  async recordReRead(paperId: string, note?: string, now: Date = new Date()): Promise<ReReadRecord[]> {
    if (!paperId) return [];
    const engine = await getEngine();
    const cleanNote = note?.trim() ? note.trim() : null;
    await engine.execute(
      `INSERT INTO paper_rereads (id, paper_id, read_at, note, sort_order)
       VALUES (?, ?, ?, ?, COALESCE((SELECT MAX(sort_order) + 1 FROM paper_rereads WHERE paper_id = ?), 0))`,
      [uid(), paperId, now.toISOString(), cleanNote, paperId],
    );
    return this.listReReads(paperId);
  },

  async clearReReads(paperId: string): Promise<void> {
    if (!paperId) return;
    const engine = await getEngine();
    await engine.execute("DELETE FROM paper_rereads WHERE paper_id = ?", [paperId]);
  },

  async pdfPaths(): Promise<string[]> {
    const engine = await getEngine();
    const rows = await engine.select<{ path: string }>(
      `SELECT pdf_path AS path FROM papers WHERE pdf_path IS NOT NULL AND pdf_path != ''
       UNION
       SELECT pdf_original_path AS path FROM papers WHERE pdf_original_path IS NOT NULL AND pdf_original_path != ''`,
    );
    return rows.map((row) => row.path);
  },

  /**
   * 导入去重用的全库轻量引用：每篇论文的标题 / 标识符 / 所属领域 / PDF 路径。
   * 导入预览用它做两件事——按路径定位「已在库中」的原条目（省逐条查询），
   * 以及 DOI/arXiv/标题的跨领域重复候选（同一论文换文件名/路径也能对上）。
   */
  async paperRefsForDedup(): Promise<
    Array<{
      id: string;
      title: string;
      titleZh: string | null;
      arxivId: string | null;
      doi: string | null;
      domainId: string;
      domainName: string;
      pdfPath: string | null;
      pdfOriginalPath: string | null;
    }>
  > {
    const engine = await getEngine();
    const rows = await engine.select<PaperRow>(PAPER_LIST_SQL);
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      titleZh: row.title_zh ?? null,
      arxivId: row.arxiv_id ?? null,
      doi: row.doi ?? null,
      domainId: row.domain_id,
      domainName: row.domain_name ?? "",
      pdfPath: row.pdf_path ?? null,
      pdfOriginalPath: row.pdf_original_path ?? null,
    }));
  },

  /**
   * 为已有论文补充本地 PDF：把文库副本路径写进 pdf_path / pdf_original_path。
   * 论文已有关联 PDF 时不替换（返回 has-pdf，由调用方解释）；原本没有 PDF 的论文
   * 顺带进入待解析（mineru_status 仍为空时记 pending，由既有解析队列接手）。
   */
  async attachPdfToPaper(
    paperId: string,
    adopted: { libraryPath: string; originalPath: string },
  ): Promise<"attached" | "has-pdf"> {
    const engine = await getEngine();
    const rows = await engine.select<PaperRow>("SELECT * FROM papers WHERE id = ?", [paperId]);
    const paper = rows[0];
    if (!paper) throw new Error("论文不存在");
    if (paper.pdf_path && paper.pdf_path.trim()) return "has-pdf";
    const at = nowIso();
    await engine.batch([
      {
        sql: `UPDATE papers
              SET pdf_path = ?, pdf_original_path = ?,
                  mineru_status = COALESCE(mineru_status, 'pending'),
                  updated_at = ?
              WHERE id = ?`,
        params: [adopted.libraryPath, adopted.originalPath, at, paperId],
        expect: "one",
      },
    ]);
    return "attached";
  },

  /** 库内带 PDF 的论文数（设置页备份预检显示用）。 */
  async pdfCount(): Promise<number> {
    const engine = await getEngine();
    const rows = await engine.select<{ n: number }>(
      "SELECT count(*) AS n FROM papers WHERE pdf_path IS NOT NULL AND pdf_path != ''",
    );
    return Number(rows[0]?.n ?? 0);
  },

  /**
   * 手动添加时选的本地 PDF 同样复制进文库（库里存相对名，原路径记在 pdf_original_path），
   * 这样它也进备份、也参与去重。已在库中时报错，不重复建档。
   */
  /** own：这篇论文自己现在的路径。文库里的副本丢了、要用原文件重新关联时，不算「已在库中」。 */
  async adoptManualPdf(
    path: string,
    own: Array<string | null> = [],
  ): Promise<{ libraryPath: string; originalPath: string }> {
    const known = new Set((await this.pdfPaths()).filter((item) => !own.includes(item)));
    if (known.has(path)) throw new Error("这个 PDF 已在库中");
    const adopted = await adoptPdf(path);
    if (known.has(adopted.originalPath)) throw new Error("这个 PDF 已在库中");
    return adopted;
  },

  async importLocalPdfs(
    domainId: string,
    paths: string[],
  ): Promise<{ created: Paper[]; skipped: string[] }> {
    const created: Paper[] = [];
    const skipped: string[] = [];
    const known = new Set(await this.pdfPaths());
    for (const path of paths) {
      const adopted = await adoptPdf(path);
      if (known.has(path) || known.has(adopted.libraryPath) || known.has(adopted.originalPath)) {
        skipped.push(path);
        continue;
      }
      const paper = await this.createPaper({
        domainId,
        pdfPath: adopted.libraryPath,
        pdfOriginalPath: adopted.originalPath,
      });
      known.add(adopted.libraryPath);
      known.add(adopted.originalPath);
      created.push(paper);
    }
    return { created, skipped };
  },

  async createPaper(input: {
    domainId: string;
    pdfPath?: string;
    pdfOriginalPath?: string;
    title?: string;
    arxivId?: string;
    doi?: string;
    /** Manual intake: title / arXiv / DOI the user typed are user-owned. */
    userOwned?: boolean;
  }): Promise<Paper> {
    const engine = await getEngine();
    const at = nowIso();
    const pdfPath = input.pdfPath?.trim() || null;
    const explicitTitle = input.title?.trim() || "";
    // 文件名标题取用户原来的文件名（文库副本带时间戳前缀），来源记 file：文献库与模型都可以替换它。
    const fileTitle = pdfPath ? titleFromPdf(input.pdfOriginalPath?.trim() || pdfPath) : "";
    const title = explicitTitle || fileTitle || "未命名论文";
    const arxivId = input.arxivId?.trim() || null;
    const doi = input.doi?.trim() || null;
    const sources: FieldSources = {};
    if (explicitTitle || input.userOwned) sources.title = "user";
    else if (fileTitle) sources.title = "file";
    if (arxivId) sources.arxivId = "user";
    if (doi) sources.doi = "user";
    const userMetaTouched = Boolean(explicitTitle || input.userOwned || arxivId || doi);
    const paper: Paper = {
      id: uid(),
      domainId: input.domainId,
      title,
      titleZh: null,
      abstract: "",
      year: null,
      venue: null,
      doi,
      arxivId,
      pdfUrl: null,
      pdfPath,
      pdfOriginalPath: input.pdfOriginalPath?.trim() || null,
      codeUrl: null,
      codeOpenSource: "unknown",
      projectPage: null,
      readingStatus: "unread",
      readAt: null,
      llmPreparedAt: null,
      notesDraftedByLlm: false,
      userNotesTouched: false,
      userMetaTouched,
      fieldSources: sources,
      metaConfidence: null,
      metaRev: userMetaTouched ? 1 : 0,
      // 有 PDF 即待解析：没有可用解析源时也能在批量入口里看到它。
      mineruStatus: pdfPath ? "pending" : null,
      mineruParseId: null,
      mineruDocRef: null,
      mineruError: null,
      mineruParseIds: [],
      mineruProvider: null,
      mineruCredFingerprint: null,
      tags: [],
      labs: [],
      createdAt: at,
      updatedAt: at,
    };
    // 论文与五块空笔记一起提交：不会留下没有笔记行的论文。
    await batchInDomain(engine, paper.domainId, [
      {
        sql: `INSERT INTO papers (
        id, domain_id, title, title_zh, abstract, year, venue, doi, arxiv_id, pdf_url, pdf_path,
        code_url, code_open_source, project_page, reading_status, read_at, llm_prepared_at,
        notes_drafted_by_llm, user_notes_touched, user_meta_touched, mineru_parse_ids, tags, labs,
        field_sources, meta_rev, pdf_original_path, mineru_status, created_at, updated_at
      ) VALUES (?, ?, ?, NULL, '', NULL, NULL, ?, ?, NULL, ?, NULL, 'unknown', NULL, 'unread', NULL, NULL, 0, 0, ?, '[]', '[]', '[]', ?, ?, ?, ?, ?, ?)`,
        params: [
          paper.id,
          paper.domainId,
          paper.title,
          paper.doi,
          paper.arxivId,
          paper.pdfPath,
          userMetaTouched ? 1 : 0,
          JSON.stringify(sources),
          paper.metaRev,
          paper.pdfOriginalPath,
          paper.mineruStatus,
          at,
          at,
        ],
        expect: "one",
      },
      ...emptyNoteSteps(paper.id, at),
    ]);
    return paper;
  },

  async updatePaper(
    id: string,
    patch: Partial<{
      title: string;
      titleZh: string | null;
      abstract: string;
      year: number | null;
      venue: string | null;
      doi: string | null;
      arxivId: string | null;
      pdfUrl: string | null;
      codeUrl: string | null;
      codeOpenSource: OpenSource;
      projectPage: string | null;
      tags: string[];
      labs: Lab[];
      domainId: string;
    }>,
    touchMeta = false,
  ): Promise<void> {
    // 只写 patch 里出现的列：后台写入（链接校验、解析状态）不会被这里的旧快照抹掉。
    const engine = await getEngine();
    const sets: string[] = [];
    const params: unknown[] = [];
    const metaKeys: string[] = [];
    for (const [key, raw] of Object.entries(patch)) {
      if (raw === undefined || !PAPER_COLUMNS[key]) continue;
      let value: unknown = raw;
      if (key === "pdfUrl" || key === "codeUrl" || key === "projectPage") {
        // 用户手填的 github.com/x 补上 https://；后台写入只接受完整的 http(s) 链接。
        const text = typeof raw === "string" ? raw : "";
        value = safeHttpUrl(touchMeta ? withDefaultScheme(text) : text);
      }
      setColumn(sets, params, key, value);
      if ((META_PATCH_KEYS as readonly string[]).includes(key)) metaKeys.push(key);
    }
    if (touchMeta && metaKeys.length) {
      const sources = jsonPatch("field_sources", metaKeys.map((key) => [key, "user"]), [])!;
      const providers = jsonPatch("field_providers", [], metaKeys)!;
      sets.push(sources.sql, providers.sql, "user_meta_touched = 1", "meta_rev = meta_rev + 1");
      params.push(...sources.params, ...providers.params);
    }
    sets.push("updated_at = ?");
    params.push(nowIso(), id);
    const step: BatchStep = { sql: `UPDATE papers SET ${sets.join(", ")} WHERE id = ?`, params, expect: "one" };
    try {
      if (patch.domainId !== undefined) await batchInDomain(engine, patch.domainId, [step]);
      else await engine.batch([step]);
    } catch (err) {
      if (err instanceof ConflictError) throw new Error("论文不存在");
      throw err;
    }
  },

  async setReadingStatus(
    id: string,
    status: ReadingStatus,
    restoreReadAt?: string | null,
    restoreReadingSince?: string | null,
  ): Promise<void> {
    const engine = await getEngine();
    const at = nowIso();
    // read → reading → read 的往返不应把最初标记已读的时间覆盖成新时间：
    // 已读取历史值（无则记现在），在读保留历史值，未读清空。
    // reading_since：改为 reading 时无记录则记现在、已有保留；改为 read 时保留；改为 unread 清空。
    // restoreReadAt / restoreReadingSince（撤销路径）：精确写回撤销前库里的时间戳（含 null）。
    const rows = await engine.select<PaperRow>("SELECT * FROM papers WHERE id = ?", [id]);
    const prev = rows[0];
    const readAt =
      restoreReadAt !== undefined
        ? restoreReadAt
        : status === "read"
          ? prev?.read_at ?? at
          : status === "reading"
            ? prev?.read_at ?? null
            : null;
    const readingSince =
      restoreReadingSince !== undefined
        ? restoreReadingSince
        : status === "unread"
          ? null
          : status === "reading"
            ? prev?.reading_since ?? at
            : prev?.reading_since ?? null;
    await engine.execute(
      "UPDATE papers SET reading_status = ?, read_at = ?, reading_since = ?, updated_at = ? WHERE id = ?",
      [status, readAt, readingSince, at, id],
    );
  },

  async deletePaper(id: string, options?: { drafts?: PaperDrafts }): Promise<DeleteUndoEntry | null> {
    return this.deletePapers([id], options);
  },

  async restoreDeleted(entry: DeleteUndoEntry): Promise<void> {
    const engine = await getEngine();
    // 撤销之后论文已经回来了：回收站里不能再留它们的快照，否则以后点恢复会把后来删掉的又带回来。
    const steps: BatchStep[] = entry.paperIds.map((id) => ({
      sql: "DELETE FROM app_meta WHERE key = ?",
      params: [`${PAPER_TRASH}${id}`],
    }));
    if (entry.kind === "domain") {
      const key = `${DOMAIN_TRASH}${entry.domainId}`;
      const snapshot = await readTrash(engine, key);
      const rest = snapshot ? withoutPapers(snapshot, new Set(entry.paperIds)) : null;
      steps.push(
        rest?.papers.length
          ? { sql: "UPDATE app_meta SET value = ? WHERE key = ?", params: [JSON.stringify(rest), key] }
          : { sql: "DELETE FROM app_meta WHERE key = ?", params: [key] },
      );
    }
    await restoreDeleteUndo(entry, steps);
  },

  /**
   * 为已有论文关联 / 替换本机 PDF（编辑对话框「关联/替换文件」与拖入正文舞台共用）。
   * 文件先经 adoptManualPdf 复制进文库；这里只写路径。从未解析过的论文补 pending，
   * 让批量解析入口能看到它。
   */
  async attachPdf(paperId: string, pdf: { libraryPath: string; originalPath: string }): Promise<void> {
    const engine = await getEngine();
    await engine.batch([
      {
        sql: `UPDATE papers
               SET pdf_path = ?, pdf_original_path = ?,
                   mineru_status = COALESCE(mineru_status, 'pending'),
                   updated_at = ?
             WHERE id = ?`,
        params: [pdf.libraryPath, pdf.originalPath, nowIso(), paperId],
        expect: "one",
      },
    ]);
  },

  /**
   * 先把每篇连同笔记、解析和未保存的草稿存进回收站（30 天），再删除，同一个事务
   * （见 deleteGuarded）；级联清理由 pf_paper_cascade 触发器完成。返回撤销用的快照。
   */
  async deletePapers(ids: string[], options: { drafts?: PaperDrafts } = {}): Promise<DeleteUndoEntry | null> {
    if (!ids.length) return null;
    const engine = await getEngine();
    const unique = [...new Set(ids)];
    return deleteGuarded(engine, { sql: "SELECT value FROM json_each(?)", param: JSON.stringify(unique) }, async () => {
      const steps = await paperTrashSteps(engine, unique, options.drafts);
      const undo = await captureUndo(() => capturePaperDelete(unique, ""));
      // 按 500 个分块：一条 IN (…) 的绑定参数不能超过 SQLite 的变量上限。
      for (let i = 0; i < unique.length; i += 500) {
        const chunk = unique.slice(i, i + 500);
        steps.push({ sql: `DELETE FROM papers WHERE id IN (${chunk.map(() => "?").join(", ")})`, params: chunk });
      }
      return { steps, result: undo };
    });
  },

  /** 批量移动：把多篇论文改到同一领域（同一事务；IN 列表按 500 分块）。 */
  async movePapers(ids: string[], domainId: string): Promise<void> {
    if (!ids.length) return;
    const engine = await getEngine();
    const at = nowIso();
    const steps: BatchStep[] = [];
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      const placeholders = chunk.map(() => "?").join(", ");
      steps.push({
        sql: `UPDATE papers SET domain_id = ?, updated_at = ? WHERE id IN (${placeholders})`,
        params: [domainId, at, ...chunk],
      });
    }
    await batchInDomain(engine, domainId, steps);
  },

  /** 这批论文现有哪些标签、各覆盖几篇（批量标签对话框的移除候选）。 */
  async tagsOfPapers(ids: string[]): Promise<Array<{ tag: string; count: number }>> {
    const unique = [...new Set(ids)].filter(Boolean);
    if (!unique.length) return [];
    const engine = await getEngine();
    const counts = new Map<string, number>();
    for (let start = 0; start < unique.length; start += 400) {
      const chunk = unique.slice(start, start + 400);
      const rows = await engine.select<{ tags: string }>(
        `SELECT tags FROM papers WHERE id IN (${chunk.map(() => "?").join(", ")})`,
        chunk,
      );
      for (const row of rows) {
        for (const tag of parseJsonArray<string>(row.tags, [])) {
          counts.set(tag, (counts.get(tag) ?? 0) + 1);
        }
      }
    }
    return [...counts.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  },

  /**
   * 批量增删标签：与各篇现有 tags 合并 / 剔除后整批写回（同一事务）。
   * 与单篇编辑同一口径：tags 来源记 user、bump meta_rev，AI 不会覆盖这些标签。
   */
  async applyTagsToPapers(ids: string[], tags: string[], mode: "add" | "remove"): Promise<void> {
    const unique = [...new Set(ids)].filter(Boolean);
    const wanted = [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))];
    if (!unique.length || !wanted.length) return;
    const engine = await getEngine();
    const at = nowIso();
    const rows: Array<{ id: string; tags: string }> = [];
    for (let start = 0; start < unique.length; start += 400) {
      const chunk = unique.slice(start, start + 400);
      rows.push(
        ...(await engine.select<{ id: string; tags: string }>(
          `SELECT id, tags FROM papers WHERE id IN (${chunk.map(() => "?").join(", ")})`,
          chunk,
        )),
      );
    }
    const steps: BatchStep[] = rows.map((row) => {
      const current = parseJsonArray<string>(row.tags, []);
      const next =
        mode === "add"
          ? [...new Set([...current, ...wanted])]
          : current.filter((tag) => !wanted.includes(tag));
      return {
        sql: `UPDATE papers SET tags = ?,
                field_sources = json_set(COALESCE(field_sources, '{}'), '$.tags', 'user'),
                field_providers = json_remove(COALESCE(field_providers, '{}'), '$.tags'),
                user_meta_touched = 1, meta_rev = meta_rev + 1, updated_at = ?
              WHERE id = ?`,
        params: [JSON.stringify(next), at, row.id],
      };
    });
    if (steps.length) await engine.batch(steps);
  },

  async replaceAuthors(
    paperId: string,
    authors: Array<{
      name: string;
      affiliation?: string | null;
      lab?: string | null;
      isCorresponding?: boolean;
    }>,
    touchMeta = false,
    expectedMetaRev: number | null = null,
  ): Promise<void> {
    const engine = await getEngine();
    // pf_author_replace runs inside this UPDATE, so the link delete and the
    // author inserts commit or roll back with it.
    await engine.execute(
      `UPDATE papers SET author_replace = ?, updated_at = ?,
         user_meta_touched = CASE WHEN ? = 1 THEN 1 ELSE user_meta_touched END,
         meta_rev = meta_rev + CASE WHEN ? = 1 THEN 1 ELSE 0 END,
         field_sources = CASE WHEN ? = 1
           THEN json_set(COALESCE(field_sources, '{}'), '$.authors', 'user')
           ELSE field_sources END,
         field_providers = CASE WHEN ? = 1
           THEN json_remove(COALESCE(field_providers, '{}'), '$.authors')
           ELSE field_providers END
       WHERE id = ? AND (? IS NULL OR meta_rev = ?)`,
      [
        authorPayload(authors),
        nowIso(),
        touchMeta ? 1 : 0,
        touchMeta ? 1 : 0,
        touchMeta ? 1 : 0,
        touchMeta ? 1 : 0,
        paperId,
        expectedMetaRev,
        expectedMetaRev,
      ],
    );
  },

  async updateNote(
    paperId: string,
    kind: NoteKind,
    content: string,
    source: "manual" | "llm" = "manual",
    markUserEdited = true,
  ): Promise<void> {
    const engine = await getEngine();
    const at = nowIso();
    const existing = await engine.select<NoteRow>(
      "SELECT * FROM notes WHERE paper_id = ? AND kind = ?",
      [paperId, kind],
    );
    const steps: BatchStep[] = [];
    if (existing[0]) {
      steps.push({
        sql: `UPDATE notes SET content = ?, source = CASE WHEN ? = 'llm' AND user_edited = 0 THEN 'llm' ELSE source END,
           user_edited = ?, rev = rev + 1, revised_at = ? WHERE id = ?`,
        params: [content, source, markUserEdited ? 1 : existing[0].user_edited, at, existing[0].id],
        expect: "one",
      });
    } else {
      steps.push({
        sql: `INSERT INTO notes (id, paper_id, kind, content, source, user_edited, rev, revised_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
        params: [uid(), paperId, kind, content, source, markUserEdited ? 1 : 0, at],
      });
    }
    steps.push(
      markUserEdited
        ? { sql: "UPDATE papers SET user_notes_touched = 1, updated_at = ? WHERE id = ?", params: [at, paperId], expect: "one" }
        : { sql: "UPDATE papers SET updated_at = ? WHERE id = ?", params: [at, paperId], expect: "one" },
    );
    // 论文刚被删掉时不能报告「已保存」：整批回滚，输入留在草稿里。
    await engine.batch(steps);
  },

  async applyPreparedMeta(
    paperId: string,
    meta: PreparedMeta,
    overwrite = false,
    ctx?: {
      startedRev?: number;
      source?: FieldSource;
      jobId?: string;
      replaceApi?: boolean;
      /**
       * 字段级覆盖白名单（确认对话框逐项勾选）：只允许替换勾选的手动字段。
       * 只收窄整批 overwrite 的作用面，不放宽；缺省沿用整批语义。
       */
      allowFields?: ReadonlySet<MetaField>;
      /** 与这次写入同一个事务提交的一步（通常是作业 → done）；它的前提不成立时整批不写。 */
      finish?: BatchStep;
    },
  ): Promise<"committed" | "cancelled" | "conflict"> {
    const engine = await getEngine();
    const source: "api" | "llm" = ctx?.source === "api" ? "api" : "llm";
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (ctx?.jobId && (await this.jobStatus(ctx.jobId)) !== "running") return "cancelled";
      const current = await engine.select<PaperRow>("SELECT * FROM papers WHERE id = ?", [paperId]);
      if (!current[0]) throw new Error("论文不存在");
      const prev = mapPaper(current[0]);
      const authorCount = await engine.select<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM paper_authors WHERE paper_id = ?",
        [paperId],
      );
      const plan = planPreparedMeta(
        {
          ...prev,
          fieldSources: prev.fieldSources ?? {},
          fieldProviders: prev.fieldProviders ?? {},
          metaRev: prev.metaRev ?? 0,
          authorCount: Number(authorCount[0]?.cnt ?? 0),
        },
        meta,
        overwrite,
        source,
        ctx?.startedRev,
        ctx?.replaceApi ?? false,
        ctx?.allowFields,
      );
      const at = nowIso();
      const sets: string[] = [];
      const params: unknown[] = [];
      for (const field of plan.changed) {
        if (field !== "authors") setColumn(sets, params, field, plan[field]);
      }
      const sources = jsonPatch(
        "field_sources",
        plan.changed.map((field) => [field, plan.fieldSources[field]!]),
        [],
      );
      const providers = jsonPatch(
        "field_providers",
        plan.changed.filter((field) => plan.fieldProviders[field]).map((field) => [field, plan.fieldProviders[field]!]),
        plan.changed.filter((field) => !plan.fieldProviders[field]),
      );
      for (const patch of [sources, providers]) {
        if (!patch) continue;
        sets.push(patch.sql);
        params.push(...patch.params);
      }
      sets.push(
        "meta_confidence = COALESCE(?, meta_confidence)",
        "llm_prepared_at = CASE WHEN ? = 'llm' THEN ? ELSE llm_prepared_at END",
        "updated_at = ?",
      );
      params.push(plan.confidence, source, at, at);
      const jobId = ctx?.jobId ?? "";
      // 字段、来源与作者在同一个事务里：meta_rev 变了（用户刚改过）或作业已取消，整批不写，重读再来。
      const steps: BatchStep[] = [
        {
          sql: `UPDATE papers SET ${sets.join(", ")}
                 WHERE id = ? AND meta_rev = ?
                   AND (? = '' OR EXISTS (SELECT 1 FROM llm_jobs WHERE id = ? AND status = 'running'))`,
          params: [...params, paperId, prev.metaRev ?? 0, jobId, jobId],
          expect: "one",
        },
      ];
      if (plan.replaceAuthors) {
        steps.push({
          sql: "UPDATE papers SET author_replace = ? WHERE id = ? AND meta_rev = ?",
          params: [authorPayload(meta.authors), paperId, prev.metaRev ?? 0],
          expect: "one",
        });
      }
      if (ctx?.finish) steps.push(ctx.finish);
      try {
        await engine.batch(steps);
        return "committed";
      } catch (err) {
        if (!(err instanceof ConflictError)) throw err;
        if (ctx?.finish && err.step === steps.length - 1) return "cancelled";
      }
    }
    return "conflict";
  },

  /**
   * AI 起草的笔记逐块写入。`revs` 是作业开始（或用户确认覆盖）时每块的版本号：
   * 请求期间被用户改过的块版本号已变，整块跳过。不覆盖时用户改过的块一律保留。
   * `kinds` 限定这次只写哪些块（确认对话框逐项勾选的结果）；缺省 = 全部五块，
   * 未列出的块既不写也不计入「被保留」的返回值。
   * 返回本次请求范围内被保留下来的块。
   */
  async applyDraftedNotes(
    paperId: string,
    notes: DraftedNotes,
    overwrite: boolean,
    revs?: Partial<Record<NoteKind, number>>,
    /** 与笔记同一个事务提交的一步（作业 → done）；作业已被取消时整批不写，返回 null。 */
    finish?: BatchStep,
    kinds?: NoteKind[],
  ): Promise<NoteKind[] | null> {
    const engine = await getEngine();
    const paper = await engine.select<PaperRow>("SELECT * FROM papers WHERE id = ?", [paperId]);
    if (!paper[0]) throw new Error("论文不存在");
    const blocks = await engine.select<NoteRow>("SELECT * FROM notes WHERE paper_id = ?", [paperId]);
    const at = nowIso();
    const steps: BatchStep[] = [];
    const candidates: NoteKind[] = [];
    for (const kind of kinds ?? NOTE_KINDS) {
      const block = blocks.find((row) => row.kind === kind);
      if (block) {
        if (block.user_edited && !overwrite) continue;
        candidates.push(kind);
        steps.push({
          sql: `UPDATE notes SET content = ?, source = 'llm', user_edited = 0, rev = rev + 1, revised_at = ?
                 WHERE id = ? AND rev = ? AND (user_edited = 0 OR ? = 1)`,
          params: [notes[kind] ?? "", at, block.id, revs?.[kind] ?? Number(block.rev ?? 0), overwrite ? 1 : 0],
        });
      } else if (!claimedRevBlocksInsert(revs, kind)) {
        candidates.push(kind);
        steps.push({
          sql: `INSERT OR IGNORE INTO notes (id, paper_id, kind, content, source, user_edited, rev, revised_at)
                VALUES (?, ?, ?, ?, 'llm', 0, 1, ?)`,
          params: [uid(), paperId, kind, notes[kind] ?? "", at],
        });
      }
    }
    steps.push({ sql: "UPDATE papers SET notes_drafted_by_llm = 1, updated_at = ? WHERE id = ?", params: [at, paperId] });
    if (finish) steps.push(finish);
    let rows: number[];
    try {
      rows = await engine.batch(steps);
    } catch (err) {
      if (finish && err instanceof ConflictError) return null;
      throw err;
    }
    const written = new Set(candidates.filter((_, index) => rows[index] > 0));
    return (kinds ?? NOTE_KINDS).filter((kind) => !written.has(kind));
  },

  /**
   * 后台链接校验的条件写入：只有链接仍是检查时那个值、且不归用户时才改。
   * 校验期间用户在编辑框里改过的链接不会被清掉或换回去。返回是否写入。
   */
  async replaceLinkIf(
    paperId: string,
    field: "codeUrl" | "projectPage",
    expected: string | null,
    next: string | null,
  ): Promise<boolean> {
    const engine = await getEngine();
    const column = field === "codeUrl" ? "code_url" : "project_page";
    const changed = await engine.execute(
      `UPDATE papers SET ${column} = ?,
         field_sources = CASE WHEN ? IS NULL THEN json_remove(COALESCE(field_sources, '{}'), ?) ELSE field_sources END,
         field_providers = CASE WHEN ? IS NULL THEN json_remove(COALESCE(field_providers, '{}'), ?) ELSE field_providers END,
         updated_at = ?
       WHERE id = ? AND ${column} IS ? AND IFNULL(json_extract(field_sources, ?), '') <> 'user'`,
      [next, next, `$.${field}`, next, `$.${field}`, nowIso(), paperId, expected, `$.${field}`],
    );
    return changed > 0;
  },

  async createJob(paperId: string, type: JobType, prompt: string): Promise<LlmJob> {
    const engine = await getEngine();
    const job: LlmJob = {
      id: uid(),
      paperId,
      type,
      status: "queued",
      prompt,
      resultJson: null,
      error: null,
      createdAt: nowIso(),
      startedAt: null,
      finishedAt: null,
    };
    await engine.execute(
      `INSERT INTO llm_jobs (id, paper_id, type, status, prompt, result_json, error, created_at, started_at, finished_at)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, NULL, NULL)`,
      [job.id, job.paperId, job.type, job.status, job.prompt, job.createdAt],
    );
    return job;
  },

  async jobStatus(id: string): Promise<JobStatus | null> {
    const engine = await getEngine();
    const rows = await engine.select<{ status: JobStatus }>("SELECT status FROM llm_jobs WHERE id = ?", [id]);
    return rows[0]?.status ?? null;
  },

  /**
   * Conditional write: only queued/running rows move. Returns false when the job
   * was already cancelled (or otherwise terminal), so a late apply cannot resurrect it.
   */
  async updateJob(
    id: string,
    patch: Partial<Pick<LlmJob, "status" | "resultJson" | "error" | "startedAt" | "finishedAt">>,
  ): Promise<boolean> {
    const engine = await getEngine();
    const rows = await engine.select<JobRow>("SELECT * FROM llm_jobs WHERE id = ?", [id]);
    if (!rows[0]) return false;
    if (!patch.status) return false;
    const changed = await engine.execute(
      `UPDATE llm_jobs SET status = ?, result_json = COALESCE(?, result_json), error = COALESCE(?, error),
              started_at = COALESCE(?, started_at), finished_at = COALESCE(?, finished_at)
        WHERE id = ? AND status IN ('queued', 'running')`,
      [
        patch.status,
        patch.resultJson ?? null,
        patch.error ?? null,
        patch.startedAt ?? null,
        patch.finishedAt ?? null,
        id,
      ],
    );
    return changed > 0;
  },

  /**
   * 建作业即进入 running。`claimMineru` 时同一事务里把论文的解析状态所有权交给这次作业：
   * 之后只有它能改写解析状态，重新解析或取消收回所有权后，旧的一轮写什么都不生效。
   */
  async startJob(
    paperId: string,
    type: JobType,
    prompt: string | null,
    claimMineru?: { resume: boolean },
  ): Promise<LlmJob> {
    const engine = await getEngine();
    const at = nowIso();
    const job: LlmJob = {
      id: uid(),
      paperId,
      type,
      status: "running",
      prompt,
      resultJson: null,
      error: null,
      createdAt: at,
      startedAt: at,
      finishedAt: null,
    };
    const steps: BatchStep[] = [
      {
        sql: `INSERT INTO llm_jobs (id, paper_id, type, status, prompt, result_json, error, created_at, started_at, finished_at)
              VALUES (?, ?, ?, 'running', ?, NULL, NULL, ?, ?, NULL)`,
        params: [job.id, paperId, type, prompt, at, at],
        expect: "one",
      },
    ];
    if (claimMineru) {
      steps.push({
        sql: `UPDATE papers SET mineru_job_id = ?,
                mineru_status = CASE WHEN ? = 1 THEN mineru_status ELSE 'queued' END,
                mineru_error = CASE WHEN ? = 1 THEN mineru_error ELSE NULL END,
                updated_at = ?
              WHERE id = ?`,
        params: [job.id, claimMineru.resume ? 1 : 0, claimMineru.resume ? 1 : 0, at, paperId],
        expect: "one",
      });
    }
    await engine.batch(steps);
    return job;
  },

  /**
   * 结束一个作业，并把随之落库的数据放进同一个事务：作业行只在仍是 running 时才改，
   * 任何一步前提不成立（作业已被取消、解析所有权已被收回……）整批回滚。返回是否提交。
   */
  async finishJob(
    jobId: string,
    status: "done" | "error" | "cancelled",
    options: { error?: string | null; resultJson?: string | null; steps?: BatchStep[] } = {},
  ): Promise<boolean> {
    const engine = await getEngine();
    try {
      await engine.batch([
        {
          sql: `UPDATE llm_jobs SET status = ?, error = COALESCE(?, error), result_json = COALESCE(?, result_json), finished_at = ?
                 WHERE id = ? AND status IN ('queued', 'running')`,
          params: [status, options.error ?? null, options.resultJson ?? null, nowIso(), jobId],
          expect: "one",
        },
        ...(options.steps ?? []),
      ]);
      return true;
    } catch (err) {
      if (err instanceof ConflictError) return false;
      throw err;
    }
  },

  /** 这篇论文的解析状态是否仍归这次作业所有，且作业仍在运行。 */
  async ownsMineru(paperId: string, jobId: string): Promise<boolean> {
    const engine = await getEngine();
    const rows = await engine.select<{ ok: number }>(
      `SELECT 1 AS ok FROM papers p JOIN llm_jobs j ON j.id = ?
        WHERE p.id = ? AND p.mineru_job_id = ? AND j.status = 'running'`,
      [jobId, paperId, jobId],
    );
    return rows.length > 0;
  },

  /** 某篇论文仍在排队或运行的作业（删除论文前取消它们）。 */
  async activeJobIds(paperIds: string[]): Promise<Array<{ id: string; paperId: string; type: JobType }>> {
    if (!paperIds.length) return [];
    const engine = await getEngine();
    const out: Array<{ id: string; paperId: string; type: JobType }> = [];
    for (let i = 0; i < paperIds.length; i += 400) {
      const chunk = paperIds.slice(i, i + 400);
      const rows = await engine.select<{ id: string; paper_id: string; type: JobType }>(
        `SELECT id, paper_id, type FROM llm_jobs
          WHERE status IN ('queued', 'running') AND paper_id IN (${chunk.map(() => "?").join(", ")})`,
        chunk,
      );
      out.push(...rows.map((row) => ({ id: row.id, paperId: row.paper_id, type: row.type })));
    }
    return out;
  },

  async paperIdsInDomain(domainId: string): Promise<string[]> {
    const engine = await getEngine();
    const rows = await engine.select<{ id: string }>("SELECT id FROM papers WHERE domain_id = ?", [domainId]);
    return rows.map((row) => row.id);
  },

  /** 删除确认的损失清单：领域内论文数 / 笔记数 / 已读数（一次聚合查询）。 */
  async domainDeletionStats(domainId: string): Promise<{ papers: number; notes: number; read: number }> {
    const engine = await getEngine();
    const rows = await engine.select<{ papers: number; notes: number; read: number }>(
      `SELECT
         (SELECT COUNT(*) FROM papers WHERE domain_id = ?) AS papers,
         (SELECT COUNT(*) FROM notes n JOIN papers p ON p.id = n.paper_id WHERE p.domain_id = ?) AS notes,
         (SELECT COUNT(*) FROM papers WHERE domain_id = ? AND reading_status = 'read') AS read`,
      [domainId, domainId, domainId],
    );
    const row = rows[0];
    return {
      papers: Number(row?.papers ?? 0),
      notes: Number(row?.notes ?? 0),
      read: Number(row?.read ?? 0),
    };
  },

  /** 本机的草稿并上写不下时存进数据库的那些。 */
  async withDatabaseDrafts(local: PaperDrafts): Promise<PaperDrafts> {
    return loadDatabaseDrafts(local);
  },

  // ---- 领域回收站（app_meta 快照方案，不动 schema 版本）----
  //
  // pf_domain_cascade 触发器在 DELETE 单语句内删光论文/笔记，无法在 SQL 层拦截；
  // 快照用现有的 app_meta 就能存，不必为它建表、升 schema 版本（版本可以升，做法是在
  // schema.ts 加一步迁移，并同步 restore.rs 的 SCHEMA_VERSION）。因此删除前把整域
  // 数据序列化为一份 JSON 快照存进 app_meta（与库同文件：进备份、跨设备保留），
  // 30 天后过期。恢复时重建领域并逐行重插论文/笔记/作者/链接，id 全部沿用，
  // 解析全文随论文行一起恢复。
  async trashDomain(id: string): Promise<{ snapshotId: string; paperCount: number } | null> {
    const engine = await getEngine();
    const trash = await domainTrashStep(engine, id);
    if (!trash) return null;
    await engine.batch([trash.step]);
    return { snapshotId: `${DOMAIN_TRASH}${id}`, paperCount: trash.paperCount };
  },

  /** 回收站快照里带着的未保存草稿：恢复之前先取出来，恢复之后放回编辑框。 */
  async trashedDrafts(target: { domainId: string } | { paperIds: string[] }): Promise<PaperDrafts> {
    const engine = await getEngine();
    const keys = "domainId" in target ? [`${DOMAIN_TRASH}${target.domainId}`] : target.paperIds.map((id) => `${PAPER_TRASH}${id}`);
    const out: PaperDrafts = {};
    for (const key of keys) {
      const rows = await engine.select<{ drafts: string | null }>(
        "SELECT json_extract(value, '$.drafts') AS drafts FROM app_meta WHERE key = ? AND json_valid(value)",
        [key],
      );
      if (rows[0]?.drafts) Object.assign(out, JSON.parse(rows[0].drafts) as PaperDrafts);
    }
    return out;
  },

  /** 回收站里的领域（30 天内）；附带可恢复的论文数与剩余天数。 */
  async listTrashedDomains(): Promise<Array<{ id: string; name: string; code: string; deletedAt: string; papers: number; daysLeft: number }>> {
    const engine = await getEngine();
    const rows = await engine.select<{ key: string; value: string }>(
      "SELECT key, value FROM app_meta WHERE key LIKE 'domain-trash:%'",
    );
    const out: Array<{ id: string; name: string; code: string; deletedAt: string; papers: number; daysLeft: number }> = [];
    for (const row of rows) {
      try {
        const snapshot = JSON.parse(row.value) as {
          domain?: { id: string; name: string; code: string };
          deletedAt?: string;
          papers?: unknown[];
        };
        if (!snapshot.domain || !snapshot.deletedAt) continue;
        const daysLeft = trashDaysLeft(snapshot.deletedAt);
        out.push({
          id: snapshot.domain.id,
          name: snapshot.domain.name,
          code: snapshot.domain.code,
          deletedAt: snapshot.deletedAt,
          papers: snapshot.papers?.length ?? 0,
          daysLeft,
        });
      } catch {
        // 坏快照跳过。
      }
    }
    return out.sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : -1));
  },

  /** 从快照恢复整域（领域、论文、笔记、作者、关联、解析全文，id 全部沿用）。 */
  async restoreTrashedDomain(id: string): Promise<number> {
    const engine = await getEngine();
    const snapshot = await readTrash(engine, `${DOMAIN_TRASH}${id}`);
    if (!snapshot) throw new Error("回收站里没有这个领域");
    await engine.batch([
      ...trashRestoreSteps(snapshot),
      { sql: "DELETE FROM app_meta WHERE key = ?", params: [`${DOMAIN_TRASH}${id}`] },
    ]);
    await rereadLocalReading(engine);
    return snapshot.papers.length;
  },

  /** 彻底删除回收站里的快照（不可再恢复），连同文库里不再用到的 PDF 副本。 */
  async purgeTrashedDomain(id: string): Promise<void> {
    await purgeTrash(await getEngine(), [`${DOMAIN_TRASH}${id}`]);
  },

  /** 回收站里单独删除的论文（30 天内），最近删除的在前；同一批删除的 deletedAt 相同。 */
  async listTrashedPapers(): Promise<TrashedPaper[]> {
    const engine = await getEngine();
    // 快照带着解析全文，只在库里取要显示的几项，不整份读出来。
    const rows = await engine.select<{
      id: string;
      title: string | null;
      title_zh: string | null;
      domain_name: string | null;
      deleted_at: string;
    }>(
      `SELECT substr(key, ${PAPER_TRASH.length + 1}) AS id,
              json_extract(value, '$.papers[0].title') AS title,
              json_extract(value, '$.papers[0].title_zh') AS title_zh,
              json_extract(value, '$.domain.name') AS domain_name,
              json_extract(value, '$.deletedAt') AS deleted_at
         FROM app_meta
        WHERE key LIKE '${PAPER_TRASH}%' AND json_valid(value)
        ORDER BY deleted_at DESC`,
    );
    return rows.map((row) => ({
      id: row.id,
      title: row.title_zh || row.title || "未命名论文",
      domainName: row.domain_name ?? "",
      deletedAt: row.deleted_at,
      daysLeft: trashDaysLeft(row.deleted_at),
    }));
  },

  /** 恢复单独删除的论文；原领域已经不在时按快照重建。返回恢复的篇数。 */
  async restoreTrashedPapers(ids: string[]): Promise<number> {
    const engine = await getEngine();
    const steps: BatchStep[] = [];
    let restored = 0;
    for (const id of new Set(ids)) {
      const key = `${PAPER_TRASH}${id}`;
      const snapshot = await readTrash(engine, key);
      if (!snapshot) continue;
      steps.push(...trashRestoreSteps(snapshot), { sql: "DELETE FROM app_meta WHERE key = ?", params: [key] });
      restored += 1;
    }
    if (!restored) throw new Error("回收站里没有这篇论文");
    await engine.batch(steps);
    await rereadLocalReading(engine);
    return restored;
  },

  async purgeTrashedPapers(ids: string[]): Promise<void> {
    await purgeTrash(await getEngine(), ids.map((id) => `${PAPER_TRASH}${id}`));
  },

  /** 合并预览：两个领域的论文数与同名论文（标题完全一致视为同一工作）。 */
  async mergePreview(fromDomainId: string, intoDomainId: string): Promise<{
    fromName: string;
    intoName: string;
    fromCount: number;
    intoCount: number;
    duplicates: Array<{ title: string }>;
  } | null> {
    const engine = await getEngine();
    const domains = await engine.select<DomainRow>(
      "SELECT * FROM domains WHERE id IN (?, ?)",
      [fromDomainId, intoDomainId],
    );
    const from = domains.find((row) => row.id === fromDomainId);
    const into = domains.find((row) => row.id === intoDomainId);
    if (!from || !into) return null;
    const fromTitles = await engine.select<{ title: string }>("SELECT title FROM papers WHERE domain_id = ?", [fromDomainId]);
    const intoTitles = await engine.select<{ title: string }>("SELECT title FROM papers WHERE domain_id = ?", [intoDomainId]);
    const intoSet = new Set(intoTitles.map((row) => row.title));
    const duplicates = fromTitles.filter((row) => intoSet.has(row.title)).map((row) => ({ title: row.title }));
    return {
      fromName: from.name,
      intoName: into.name,
      fromCount: fromTitles.length,
      intoCount: intoTitles.length,
      duplicates,
    };
  },

  /**
   * 合并执行：来源领域的全部论文（含笔记、解析、作者关联）改到目标领域，再删除来源领域，同一个事务。
   * 在途作业由调用方先取消。返回撤销凭据。
   */
  async mergeDomains(fromDomainId: string, intoDomainId: string): Promise<MergeUndo> {
    const engine = await getEngine();
    const domain = (await engine.select<Row>("SELECT * FROM domains WHERE id = ?", [fromDomainId]))[0];
    if (!domain) throw new Error("来源领域已不存在");
    const paperIds = await this.paperIdsInDomain(fromDomainId);
    await batchInDomain(engine, intoDomainId, [
      {
        sql: "UPDATE papers SET domain_id = ?, updated_at = ? WHERE domain_id = ? AND EXISTS (SELECT 1 FROM domains WHERE id = ?)",
        params: [intoDomainId, nowIso(), fromDomainId, intoDomainId],
        expect: paperIds.length ? "some" : "any",
      },
      { sql: "DELETE FROM domains WHERE id = ?", params: [fromDomainId] },
    ]);
    return { domain, paperIds, intoDomainId };
  },

  /** 撤销合并：重建来源领域，把当时移走、现在还在目标领域的论文移回去。返回移回的篇数。 */
  async undoMerge(undo: MergeUndo): Promise<number> {
    const engine = await getEngine();
    const steps: BatchStep[] = [insertRowStep("domains", undo.domain)];
    for (let i = 0; i < undo.paperIds.length; i += 500) {
      const chunk = undo.paperIds.slice(i, i + 500);
      steps.push({
        sql: `UPDATE papers SET domain_id = ?, updated_at = ? WHERE domain_id = ? AND id IN (${chunk.map(() => "?").join(", ")})`,
        params: [undo.domain.id, nowIso(), undo.intoDomainId, ...chunk],
      });
    }
    const [, ...moved] = await engine.batch(steps);
    return moved.reduce((sum, count) => sum + count, 0);
  },

  /** 重新解析：重置解析状态并收回所有权，旧的一轮写入不再生效。多篇在同一个事务里。 */
  async resetMineru(paperIds: string[]): Promise<void> {
    if (!paperIds.length) return;
    const engine = await getEngine();
    const at = nowIso();
    await engine.batch(
      paperIds.map((id) => ({
        sql: `UPDATE papers SET mineru_status = 'queued', mineru_error = NULL, mineru_parse_id = NULL,
                mineru_parse_ids = '[]', mineru_doc_ref = NULL, mineru_provider = NULL,
                mineru_cred_fingerprint = NULL, mineru_job_id = NULL, updated_at = ?
              WHERE id = ?`,
        params: [at, id],
      })),
    );
  },

  async listJobs(limit = 40): Promise<LlmJob[]> {
    const engine = await getEngine();
    const rows = await engine.select<JobRow>(
      `SELECT j.*, p.title AS paper_title, p.title_zh AS paper_title_zh,
              p.domain_id AS domain_id, d.name AS domain_name, d.code AS domain_code
         FROM llm_jobs j
         JOIN papers p ON p.id = j.paper_id
         JOIN domains d ON d.id = p.domain_id
        ORDER BY j.created_at DESC LIMIT ?`,
      [limit],
    );
    return rows.map((row) => ({
      id: row.id,
      paperId: row.paper_id,
      type: row.type,
      status: row.status,
      prompt: row.prompt,
      resultJson: row.result_json,
      error: row.error,
      createdAt: row.created_at,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      paperTitle: row.paper_title,
      paperTitleZh: row.paper_title_zh ?? null,
      domainId: row.domain_id,
      domainName: row.domain_name,
      domainCode: row.domain_code,
    }));
  },

  /** 作业面板用的轻量书目（标题 + 领域）：只查需要的列，不加载作者 / 笔记 / 全文。 */
  async paperBriefs(ids: string[]): Promise<PaperBrief[]> {
    const unique = [...new Set(ids)].filter(Boolean);
    if (!unique.length) return [];
    const engine = await getEngine();
    const rows: Array<{
      id: string;
      title: string;
      title_zh: string | null;
      domain_id: string;
      domain_name: string;
      domain_code: string;
    }> = [];
    // 分块查询：一次导入上千篇时，IN 列表不超出 SQLite 的绑定参数上限。
    for (let start = 0; start < unique.length; start += 400) {
      const chunk = unique.slice(start, start + 400);
      rows.push(
        ...(await engine.select<(typeof rows)[number]>(
          `SELECT p.id, p.title, p.title_zh, p.domain_id, d.name AS domain_name, d.code AS domain_code
             FROM papers p JOIN domains d ON d.id = p.domain_id
            WHERE p.id IN (${chunk.map(() => "?").join(", ")})`,
          chunk,
        )),
      );
    }
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      titleZh: row.title_zh,
      domainId: row.domain_id,
      domainName: row.domain_name,
      domainCode: row.domain_code,
    }));
  },

  async activeJobsForPaper(paperId: string): Promise<LlmJob[]> {
    const jobs = await this.listJobs(80);
    return jobs.filter(
      (job) => job.paperId === paperId && (job.status === "queued" || job.status === "running"),
    );
  },

  async stats(): Promise<FieldStats> {
    const engine = await getEngine();
    const totals = await engine.select<{ total: number; read: number; open_source: number }>(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN reading_status = 'read' THEN 1 ELSE 0 END) AS read,
         SUM(CASE WHEN code_open_source = 'open' THEN 1 ELSE 0 END) AS open_source
       FROM papers`,
    );
    const jobs = await engine.select<{ queued: number; running: number }>(
      `SELECT
         SUM(CASE WHEN status = 'queued' THEN 1 ELSE 0 END) AS queued,
         SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) AS running
       FROM llm_jobs`,
    );
    return {
      total: Number(totals[0]?.total ?? 0),
      read: Number(totals[0]?.read ?? 0),
      openSource: Number(totals[0]?.open_source ?? 0),
      queued: Number(jobs[0]?.queued ?? 0),
      running: Number(jobs[0]?.running ?? 0),
    };
  },

  /** onRead 每读完一篇调用一次；返回 false 表示用户取消，立即停下。 */
  async papersForExport(domainId: string, onRead?: (done: number, total: number) => boolean): Promise<PaperDetail[]> {
    const papers = await this.listPapers(domainId);
    const details: PaperDetail[] = [];
    for (const [index, paper] of papers.entries()) {
      const detail = await this.getPaper(paper.id);
      if (detail) details.push(detail);
      if (onRead && !onRead(index + 1, papers.length)) throw new Error("EXPORT_CANCELLED");
    }
    return details;
  },

  async setMineruState(
    id: string,
    patch: {
      status?: MineruStatus | null;
      parseId?: string | null;
      docRef?: string | null;
      error?: string | null;
      parseIds?: string[];
      provider?: string | null;
      credFingerprint?: string | null;
      /** 改写解析状态的所有者；null 表示收回所有权（重新解析时让旧的一轮失效）。 */
      jobId?: string | null;
    },
    /** 只有当前所有者（那次 MinerU 作业）才能写；缺省表示不绑定在某次运行上。 */
    owner?: string,
  ): Promise<boolean> {
    const engine = await getEngine();
    const columns = Object.entries({
      mineru_status: patch.status,
      mineru_parse_id: patch.parseId,
      mineru_doc_ref: patch.docRef,
      mineru_error: patch.error,
      mineru_parse_ids: patch.parseIds && JSON.stringify(patch.parseIds),
      mineru_provider: patch.provider,
      mineru_cred_fingerprint: patch.credFingerprint,
      mineru_job_id: patch.jobId,
    }).filter(([, value]) => value !== undefined);
    // 取消、完成、失败和作业自身的进度写入都不得盖住已经结束的状态。
    // 不绑定作业的失败写入（凭据过期、熔断暂停）还允许写在从未解析过的论文上（状态为空）。
    const inflightStates = "mineru_status IN ('pending','queued','submitted','parsing')";
    const inflightOnly = owner !== undefined || patch.status === "done" || patch.status === "cancelled";
    const inflightGuard = inflightOnly
      ? ` AND ${inflightStates}`
      : patch.status === "error"
        ? ` AND (mineru_status IS NULL OR ${inflightStates})`
        : "";
    const ownerGuard = owner === undefined ? "" : " AND mineru_job_id IS ?";
    const changed = await engine.execute(
      `UPDATE papers SET ${columns.map(([name]) => `${name} = ?, `).join("")}updated_at = ? WHERE id = ?${inflightGuard}${ownerGuard}`,
      [...columns.map(([, value]) => value), nowIso(), id, ...(owner === undefined ? [] : [owner])],
    );
    return changed > 0;
  },

  /** 认领完成写成 done 之后发现论文已取消：只把刚刚写成 done 的作业改回 cancelled。 */
  async revertDoneJob(id: string): Promise<boolean> {
    const engine = await getEngine();
    const changed = await engine.execute(
      `UPDATE llm_jobs SET status = 'cancelled', error = 'cancelled', finished_at = ?
        WHERE id = ? AND status = 'done'`,
      [nowIso(), id],
    );
    return changed > 0;
  },

  async saveParsedMarkdown(id: string, markdown: string): Promise<void> {
    const engine = await getEngine();
    const at = nowIso();
    await engine.batch([
      {
        sql: `INSERT INTO paper_parse (paper_id, markdown, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(paper_id) DO UPDATE SET markdown = excluded.markdown, updated_at = excluded.updated_at`,
        params: [id, markdown, at],
      },
      { sql: "UPDATE papers SET updated_at = ? WHERE id = ?", params: [at, id] },
    ]);
  },

  async listPendingMineru(): Promise<string[]> {
    const engine = await getEngine();
    const rows = await engine.select<{ id: string }>(
      `SELECT id FROM papers
        WHERE pdf_path IS NOT NULL AND pdf_path != ''
          AND mineru_status IN ('queued', 'submitted', 'parsing')
        ORDER BY updated_at ASC`,
    );
    return rows.map((row) => row.id);
  },

  /** 解析失败或从未提交过解析的论文（供 INTAKE 页批量发送）；跨领域，按时间先后排序。 */
  async listFailedMineru(): Promise<string[]> {
    const engine = await getEngine();
    const rows = await engine.select<{ id: string }>(
      `SELECT id FROM papers
        WHERE pdf_path IS NOT NULL AND pdf_path != '' AND mineru_status IN ('error', 'pending')
        ORDER BY updated_at ASC`,
    );
    return rows.map((row) => row.id);
  },

  async listReadyForMeta(): Promise<string[]> {
    const engine = await getEngine();
    const rows = await engine.select<{ id: string }>(
      `SELECT p.id FROM papers p
         JOIN paper_parse m ON m.paper_id = p.id
        WHERE p.llm_prepared_at IS NULL AND m.markdown != ''
        ORDER BY p.updated_at ASC`,
    );
    return rows.map((row) => row.id);
  },
};
