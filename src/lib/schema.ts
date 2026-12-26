import type { BatchStep, SqlEngine } from "./engine";

/**
 * Ordered schema versions. `PRAGMA user_version` is the only migration cursor.
 * Each step may add columns, backfill, and replace triggers (DROP + CREATE).
 * `CREATE TRIGGER IF NOT EXISTS` is not used for the final bodies: an existing
 * database would otherwise keep a stale trigger forever.
 */
export const SCHEMA_VERSION = 8;

export const DOMAIN_CASCADE_SQL = `CREATE TRIGGER pf_domain_cascade
    AFTER DELETE ON domains
    BEGIN
      DELETE FROM papers WHERE domain_id = OLD.id;
      DELETE FROM authors WHERE id NOT IN (SELECT author_id FROM paper_authors);
    END`;

const PAPER_CASCADE_LEGACY_SQL = `CREATE TRIGGER pf_paper_cascade
    AFTER DELETE ON papers
    BEGIN
      DELETE FROM llm_jobs WHERE paper_id = OLD.id;
      DELETE FROM paper_parse WHERE paper_id = OLD.id;
      DELETE FROM notes WHERE paper_id = OLD.id;
      DELETE FROM paper_authors WHERE paper_id = OLD.id;
    END`;

/** V7 的触发器体：那一版还没有 V8 的三张表，V7 只能引用到 paper_rereads。 */
const PAPER_CASCADE_V7_SQL = `CREATE TRIGGER pf_paper_cascade
    AFTER DELETE ON papers
    BEGIN
      DELETE FROM llm_jobs WHERE paper_id = OLD.id;
      DELETE FROM paper_parse WHERE paper_id = OLD.id;
      DELETE FROM notes WHERE paper_id = OLD.id;
      DELETE FROM paper_authors WHERE paper_id = OLD.id;
      DELETE FROM paper_rereads WHERE paper_id = OLD.id;
    END`;

export const PAPER_CASCADE_SQL = `CREATE TRIGGER pf_paper_cascade
    AFTER DELETE ON papers
    BEGIN
      DELETE FROM llm_jobs WHERE paper_id = OLD.id;
      DELETE FROM paper_parse WHERE paper_id = OLD.id;
      DELETE FROM notes WHERE paper_id = OLD.id;
      DELETE FROM paper_authors WHERE paper_id = OLD.id;
      DELETE FROM paper_rereads WHERE paper_id = OLD.id;
      DELETE FROM paper_reading_spots WHERE paper_id = OLD.id;
      DELETE FROM read_next WHERE paper_id = OLD.id;
      DELETE FROM parse_corrections WHERE paper_id = OLD.id;
    END`;

/**
 * One UPDATE of papers.author_replace rewrites that paper's authors.
 * The trigger body runs inside the same statement, so a failure rolls the
 * delete and the inserts back together even outside a batch (sql.js rejects
 * INSERT/DELETE inside a CTE, so the work cannot be one plain statement).
 * A global authors row is reused only when affiliation and lab are both set
 * and match. Blank affiliation never collapses two same-name coauthors.
 */
export const AUTHOR_REPLACE_SQL = `CREATE TRIGGER pf_author_replace
    AFTER UPDATE OF author_replace ON papers
    WHEN NEW.author_replace IS NOT NULL
    BEGIN
      DELETE FROM pf_author_stage WHERE paper_id = NEW.id;
      INSERT INTO pf_author_stage (paper_id, ord, new_id, name, affiliation, lab, corresponding)
      SELECT NEW.id,
             CAST(j.key AS INTEGER),
             lower(hex(randomblob(16))),
             TRIM(json_extract(j.value, '$.name')),
             NULLIF(TRIM(IFNULL(json_extract(j.value, '$.affiliation'), '')), ''),
             NULLIF(TRIM(IFNULL(json_extract(j.value, '$.lab'), '')), ''),
             CASE WHEN json_extract(j.value, '$.corresponding') IN (1, '1', 'true') THEN 1 ELSE 0 END
        FROM json_each(NEW.author_replace) AS j
       WHERE TRIM(IFNULL(json_extract(j.value, '$.name'), '')) != '';
      DELETE FROM paper_authors WHERE paper_id = NEW.id;
      INSERT INTO authors (id, name, name_zh, affiliation, lab, homepage, orcid)
      SELECT s.new_id, s.name, NULL, s.affiliation, s.lab, NULL, NULL
        FROM pf_author_stage s
       WHERE s.paper_id = NEW.id
         AND NOT (
           IFNULL(s.affiliation, '') != ''
           AND IFNULL(s.lab, '') != ''
           AND EXISTS (
             SELECT 1 FROM authors a
              WHERE lower(a.name) = lower(s.name)
                AND IFNULL(TRIM(a.affiliation), '') = IFNULL(s.affiliation, '')
                AND IFNULL(TRIM(a.lab), '') = IFNULL(s.lab, '')
           )
         );
      INSERT INTO paper_authors (paper_id, author_id, sort_order, is_corresponding)
      SELECT s.paper_id,
             COALESCE(
               (SELECT a.id FROM authors a
                 WHERE IFNULL(s.affiliation, '') != ''
                   AND IFNULL(s.lab, '') != ''
                   AND lower(a.name) = lower(s.name)
                   AND IFNULL(TRIM(a.affiliation), '') = IFNULL(s.affiliation, '')
                   AND IFNULL(TRIM(a.lab), '') = IFNULL(s.lab, '')
                 LIMIT 1),
               s.new_id
             ),
             s.ord,
             s.corresponding
        FROM pf_author_stage s
       WHERE s.paper_id = NEW.id;
      DELETE FROM pf_author_stage WHERE paper_id = NEW.id;
      UPDATE papers SET author_replace = NULL WHERE id = NEW.id;
    END`;

const BASE_TABLES = [
  `CREATE TABLE IF NOT EXISTS domains (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    code TEXT NOT NULL,
    summary TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS papers (
    id TEXT PRIMARY KEY,
    domain_id TEXT NOT NULL,
    title TEXT NOT NULL,
    title_zh TEXT,
    abstract TEXT NOT NULL DEFAULT '',
    year INTEGER,
    venue TEXT,
    doi TEXT,
    arxiv_id TEXT,
    pdf_url TEXT,
    pdf_path TEXT,
    code_url TEXT,
    code_open_source TEXT NOT NULL DEFAULT 'unknown',
    project_page TEXT,
    reading_status TEXT NOT NULL DEFAULT 'unread',
    read_at TEXT,
    llm_prepared_at TEXT,
    notes_drafted_by_llm INTEGER NOT NULL DEFAULT 0,
    user_notes_touched INTEGER NOT NULL DEFAULT 0,
    user_meta_touched INTEGER NOT NULL DEFAULT 0,
    mineru_status TEXT,
    mineru_parse_id INTEGER,
    mineru_doc_ref TEXT,
    mineru_error TEXT,
    mineru_parse_ids TEXT NOT NULL DEFAULT '[]',
    mineru_provider TEXT,
    tags TEXT NOT NULL DEFAULT '[]',
    labs TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS paper_parse (
    paper_id TEXT PRIMARY KEY,
    markdown TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS authors (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    name_zh TEXT,
    affiliation TEXT,
    lab TEXT,
    homepage TEXT,
    orcid TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS paper_authors (
    paper_id TEXT NOT NULL,
    author_id TEXT NOT NULL,
    sort_order INTEGER NOT NULL,
    is_corresponding INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (paper_id, author_id)
  )`,
  `CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'manual',
    user_edited INTEGER NOT NULL DEFAULT 0,
    revised_at TEXT,
    UNIQUE(paper_id, kind)
  )`,
  `CREATE TABLE IF NOT EXISTS llm_jobs (
    id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL,
    type TEXT NOT NULL,
    status TEXT NOT NULL,
    prompt TEXT,
    result_json TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_papers_domain ON papers(domain_id)`,
  `CREATE INDEX IF NOT EXISTS idx_papers_status ON papers(reading_status)`,
  `CREATE INDEX IF NOT EXISTS idx_papers_updated ON papers(updated_at)`,
  `CREATE INDEX IF NOT EXISTS idx_jobs_status ON llm_jobs(status)`,
  `CREATE INDEX IF NOT EXISTS idx_authors_name ON authors(name)`,
];

/**
 * 首版的 papers 表没有 pdf_path：这个索引必须排在 V1 补列之后，
 * 否则首版留下的库迁移时报 "no such column: pdf_path"，整个文库打不开。
 */
const PDF_PATH_INDEX_SQL = `CREATE INDEX IF NOT EXISTS idx_papers_pdf_path ON papers(pdf_path)`;

/** Columns that older CREATE TABLE bodies may lack. Definition includes the name. */
const V1_PAPER_COLUMNS: Array<[string, string]> = [
  ["pdf_path", "pdf_path TEXT"],
  ["user_meta_touched", "user_meta_touched INTEGER NOT NULL DEFAULT 0"],
  ["mineru_status", "mineru_status TEXT"],
  ["mineru_parse_id", "mineru_parse_id INTEGER"],
  ["mineru_doc_ref", "mineru_doc_ref TEXT"],
  ["mineru_error", "mineru_error TEXT"],
  ["mineru_parse_ids", "mineru_parse_ids TEXT NOT NULL DEFAULT '[]'"],
  ["mineru_provider", "mineru_provider TEXT"],
];

async function columnExists(engine: SqlEngine, table: string, name: string): Promise<boolean> {
  const rows = await engine.select<{ name: string }>(
    `SELECT name FROM pragma_table_info('${table}') WHERE name = ?`,
    [name],
  );
  return rows.length > 0;
}

async function addColumn(engine: SqlEngine, table: string, name: string, definition: string): Promise<BatchStep[]> {
  if (await columnExists(engine, table, name)) return [];
  return [{ sql: `ALTER TABLE ${table} ADD COLUMN ${definition}` }];
}

/*
 * 每一版迁移分两段：先只读地规划出要执行的语句，再把这些语句与
 * `PRAGMA user_version = N` 放进同一个 batch（同一个事务）。中途崩溃时整版回滚，
 * 版本号不变，下次启动从头重跑这一版，不会出现「跑了一半、版本号没写」的库。
 */

async function migrateV1(engine: SqlEngine): Promise<BatchStep[]> {
  // 新库由 CREATE TABLE 直接带齐这些列；只有老库才需要逐列补。
  const legacy = await tableExists(engine, "papers");
  const steps: BatchStep[] = BASE_TABLES.map((sql) => ({ sql }));
  if (legacy) {
    for (const [name, definition] of V1_PAPER_COLUMNS) {
      steps.push(...(await addColumn(engine, "papers", name, definition)));
    }
  }
  steps.push(
    { sql: PDF_PATH_INDEX_SQL },
    { sql: "DROP TRIGGER IF EXISTS pf_domain_cascade" },
    { sql: "DROP TRIGGER IF EXISTS pf_paper_cascade" },
    { sql: DOMAIN_CASCADE_SQL },
    { sql: PAPER_CASCADE_LEGACY_SQL },
  );
  return steps;
}

async function migrateV2(engine: SqlEngine): Promise<BatchStep[]> {
  return [
    ...(await addColumn(engine, "papers", "field_sources", "field_sources TEXT NOT NULL DEFAULT '{}'")),
    ...(await addColumn(engine, "papers", "meta_confidence", "meta_confidence REAL")),
    ...(await addColumn(engine, "papers", "meta_rev", "meta_rev INTEGER NOT NULL DEFAULT 0")),
    ...(await addColumn(engine, "papers", "pdf_original_path", "pdf_original_path TEXT")),
    ...(await backfillFieldSources(engine)),
  ];
}

interface LegacyPaperSourceRow {
  id: string;
  title: string;
  title_zh: string | null;
  abstract: string | null;
  year: number | null;
  venue: string | null;
  doi: string | null;
  arxiv_id: string | null;
  pdf_url: string | null;
  code_url: string | null;
  code_open_source: string | null;
  project_page: string | null;
  tags: string | null;
  labs: string | null;
  user_meta_touched: number | null;
  author_count: number | null;
}

/** Existing non-empty fields become user-owned or model-owned so the first lookup does not clobber a library. */
async function backfillFieldSources(engine: SqlEngine): Promise<BatchStep[]> {
  const rows = await engine.select<LegacyPaperSourceRow>(
    `SELECT id, title, title_zh, abstract, year, venue, doi, arxiv_id, pdf_url, code_url,
            code_open_source, project_page, tags, labs, user_meta_touched,
            (SELECT COUNT(*) FROM paper_authors pa WHERE pa.paper_id = papers.id) AS author_count
       FROM papers`,
  );
  const steps: BatchStep[] = [];
  for (const row of rows) {
    const src = row.user_meta_touched ? "user" : "llm";
    const sources: Record<string, string> = {};
    if (row.title?.trim() && row.title !== "未命名论文") sources.title = src;
    if (row.title_zh?.trim()) sources.titleZh = src;
    if (row.abstract?.trim()) sources.abstract = src;
    if (row.year != null) sources.year = src;
    if (row.venue?.trim()) sources.venue = src;
    if (row.doi?.trim()) sources.doi = src;
    if (row.arxiv_id?.trim()) sources.arxivId = src;
    if (row.pdf_url?.trim()) sources.pdfUrl = src;
    if (row.code_url?.trim()) sources.codeUrl = src;
    if (row.project_page?.trim()) sources.projectPage = src;
    if (row.code_open_source && row.code_open_source !== "unknown") sources.codeOpenSource = src;
    if (row.tags && row.tags !== "[]") sources.tags = src;
    if (row.labs && row.labs !== "[]") sources.labs = src;
    if (Number(row.author_count ?? 0) > 0) sources.authors = src;
    if (Object.keys(sources).length) {
      steps.push({ sql: "UPDATE papers SET field_sources = ? WHERE id = ?", params: [JSON.stringify(sources), row.id] });
    }
  }
  return steps;
}

/**
 * paper_authors was keyed by (paper_id, author_id), so two coauthors who share
 * a name and have no affiliation collapsed into one row. Position in the paper
 * is the key; global author reuse happens only in the write path.
 * Triggers are replaced again so a later edit of their bodies reaches existing databases.
 */
async function migrateV3(engine: SqlEngine): Promise<BatchStep[]> {
  // Triggers reference paper_authors. Drop them all before the table is rebuilt,
  // or SQLite refuses the DROP / RENAME with "no such table: paper_authors".
  const steps: BatchStep[] = [
    { sql: "DROP TRIGGER IF EXISTS pf_domain_cascade" },
    { sql: "DROP TRIGGER IF EXISTS pf_paper_cascade" },
    { sql: "DROP TRIGGER IF EXISTS pf_author_replace" },
  ];
  const hasLinks = await tableExists(engine, "paper_authors");
  const hasNext = await tableExists(engine, "paper_authors_next");
  if (hasLinks) {
    steps.push(
      { sql: "DROP TABLE IF EXISTS paper_authors_next" },
      {
        sql: `CREATE TABLE paper_authors_next (
        paper_id TEXT NOT NULL,
        author_id TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        is_corresponding INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (paper_id, sort_order)
      )`,
      },
      {
        sql: `INSERT INTO paper_authors_next (paper_id, author_id, sort_order, is_corresponding)
       SELECT paper_id, author_id,
              ROW_NUMBER() OVER (PARTITION BY paper_id ORDER BY sort_order, author_id) - 1,
              is_corresponding
         FROM paper_authors`,
      },
      { sql: "DROP TABLE paper_authors" },
      { sql: "ALTER TABLE paper_authors_next RENAME TO paper_authors" },
    );
  } else if (hasNext) {
    // 旧版本非事务迁移在 DROP 与 RENAME 之间崩溃留下的库：把重建好的表接回来。
    steps.push({ sql: "ALTER TABLE paper_authors_next RENAME TO paper_authors" });
  }
  steps.push(
    { sql: DOMAIN_CASCADE_SQL },
    { sql: PAPER_CASCADE_LEGACY_SQL },
    ...(await addColumn(engine, "papers", "author_replace", "author_replace TEXT")),
    {
      sql: `CREATE TABLE IF NOT EXISTS pf_author_stage (
    paper_id TEXT NOT NULL,
    ord INTEGER NOT NULL,
    new_id TEXT NOT NULL,
    name TEXT NOT NULL,
    affiliation TEXT,
    lab TEXT,
    corresponding INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (paper_id, ord)
  )`,
    },
    { sql: AUTHOR_REPLACE_SQL },
  );
  return steps;
}

async function migrateV4(engine: SqlEngine): Promise<BatchStep[]> {
  return addColumn(engine, "papers", "field_providers", "field_providers TEXT NOT NULL DEFAULT '{}'");
}

/** Nullable credential fingerprint. One ADD COLUMN; no backfill, no table rebuild. */
async function migrateV5(engine: SqlEngine): Promise<BatchStep[]> {
  return addColumn(engine, "papers", "mineru_cred_fingerprint", "mineru_cred_fingerprint TEXT");
}

function pdfStem(path: string | null): string {
  const base = (path ?? "").split(/[/\\]/).pop() ?? "";
  return base.replace(/\.pdf$/i, "").trim();
}

/**
 * - notes.rev：笔记版本号，AI 回写按块比对，请求期间用户改过的块不被覆盖。
 * - papers.mineru_job_id：解析状态的所有者（哪一次运行），旧的一轮写入不再生效。
 * - 文件名标题改记 `file` 来源，文献库与模型都可以替换它。
 * - 有 PDF 却从未提交过解析的论文记为 pending，批量入口能看到它们。
 */
async function migrateV6(engine: SqlEngine): Promise<BatchStep[]> {
  const steps: BatchStep[] = [
    ...(await addColumn(engine, "notes", "rev", "rev INTEGER NOT NULL DEFAULT 0")),
    ...(await addColumn(engine, "papers", "mineru_job_id", "mineru_job_id TEXT")),
    {
      sql: `UPDATE papers SET mineru_status = 'pending'
             WHERE mineru_status IS NULL AND pdf_path IS NOT NULL AND pdf_path != ''`,
    },
  ];
  const rows = await engine.select<{ id: string; title: string; pdf_path: string | null; pdf_original_path: string | null }>(
    `SELECT id, title, pdf_path, pdf_original_path FROM papers
      WHERE json_extract(field_sources, '$.title') = 'llm' AND pdf_path IS NOT NULL`,
  );
  for (const row of rows) {
    const title = row.title.trim();
    if (title && (title === pdfStem(row.pdf_path) || title === pdfStem(row.pdf_original_path))) {
      steps.push({
        sql: "UPDATE papers SET field_sources = json_set(field_sources, '$.title', 'file') WHERE id = ?",
        params: [row.id],
      });
    }
  }
  return steps;
}

/**
 * - papers.reading_since：「在读起点」入库（替代 localStorage 200 篇上限，随备份/导出保留）。
 * - paper_rereads：复读记录与备注统一入库（替代 localStorage 500 篇上限），不改动任何已有行值。
 */
async function migrateV7(engine: SqlEngine): Promise<BatchStep[]> {
  return [
    ...(await addColumn(engine, "papers", "reading_since", "reading_since TEXT")),
    {
      sql: `CREATE TABLE IF NOT EXISTS paper_rereads (
        id TEXT PRIMARY KEY,
        paper_id TEXT NOT NULL,
        read_at TEXT NOT NULL,
        note TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0
      )`,
    },
    {
      sql: "CREATE INDEX IF NOT EXISTS idx_paper_rereads_paper ON paper_rereads(paper_id, sort_order, read_at)",
    },
    { sql: "DROP TRIGGER IF EXISTS pf_paper_cascade" },
    { sql: PAPER_CASCADE_V7_SQL },
  ];
}

/**
 * 之前只存在本机 localStorage、不进备份的三类阅读记录入库（启动时一次性导入旧键，不删原键）：
 * - paper_reading_spots：每篇论文的阅读位置（滚动位置、所在区段、全文是否展开），取消原 50 篇上限。
 * - read_next：「接下来读」队列及顺序。
 * - parse_corrections：解析全文的人工校正，按（论文, 小节）一行，取消原 20 篇上限。
 * 只新建表并替换删除论文的级联触发器，不改动任何已有行。
 */
async function migrateV8(): Promise<BatchStep[]> {
  return [
    {
      sql: `CREATE TABLE IF NOT EXISTS paper_reading_spots (
        paper_id TEXT PRIMARY KEY,
        top REAL NOT NULL,
        section TEXT NOT NULL,
        fulltext_open INTEGER NOT NULL DEFAULT 0,
        at INTEGER NOT NULL
      )`,
    },
    {
      sql: `CREATE TABLE IF NOT EXISTS read_next (
        paper_id TEXT PRIMARY KEY,
        sort_order INTEGER NOT NULL
      )`,
    },
    {
      sql: `CREATE TABLE IF NOT EXISTS parse_corrections (
        paper_id TEXT NOT NULL,
        section_id TEXT NOT NULL,
        section_label TEXT NOT NULL,
        fulltext_chars INTEGER NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        fixed TEXT NOT NULL DEFAULT '',
        at INTEGER NOT NULL,
        PRIMARY KEY (paper_id, section_id)
      )`,
    },
    { sql: "DROP TRIGGER IF EXISTS pf_paper_cascade" },
    { sql: PAPER_CASCADE_SQL },
  ];
}

export interface MigrationDef {
  version: number;
  up: (engine: SqlEngine) => Promise<BatchStep[]>;
}

export const MIGRATIONS: readonly MigrationDef[] = [
  { version: 1, up: migrateV1 },
  { version: 2, up: migrateV2 },
  { version: 3, up: migrateV3 },
  { version: 4, up: migrateV4 },
  { version: 5, up: migrateV5 },
  { version: 6, up: migrateV6 },
  { version: 7, up: migrateV7 },
  { version: 8, up: migrateV8 },
];

export async function userVersion(engine: SqlEngine): Promise<number> {
  const rows = await engine.select<{ user_version: number }>("PRAGMA user_version");
  return Number(rows[0]?.user_version ?? 0);
}

export async function tableExists(engine: SqlEngine, name: string): Promise<boolean> {
  const rows = await engine.select<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    [name],
  );
  return rows.length > 0;
}

/** Run every migration newer than `fromVersion`; each version and its user_version stamp commit together. */
export async function runMigrations(
  engine: SqlEngine,
  fromVersion: number,
  migrations: readonly MigrationDef[] = MIGRATIONS,
): Promise<void> {
  for (const migration of migrations) {
    if (migration.version <= fromVersion) continue;
    const steps = await migration.up(engine);
    await engine.batch([...steps, { sql: `PRAGMA user_version = ${migration.version}` }]);
  }
}
