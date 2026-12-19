#!/usr/bin/env node
// Old-version library fixtures for the migration tests (src/lib/schema.fixtures.test.ts
// and the `migration_fixtures` tests in src-tauri/src/db.rs).
//
//   node --experimental-strip-types scripts/schema-fixtures.mjs          # refresh the .json files
//   node --experimental-strip-types scripts/schema-fixtures.mjs --dbs    # also rebuild the .db files
//
// Each `<name>.db` is a library as a past release left it: that commit's own schema code
// creates it, then the same sample data (two domains, read / reading / unread papers,
// hand-written notes, two same-name coauthors) is written with plain SQL.
// `--dbs` needs full git history (`git fetch --unshallow`) and Node 22.6+ (node:sqlite).
//
// Each `<name>.json` holds what the tests compare against:
// - `snapshot`: the user's rows before migrating, which must read back the same after.
// - `ops`: every read and every batch the current src/lib/schema.ts issues while migrating
//   this fixture. Vitest re-records them on sql.js and requires an exact match; Rust replays
//   them through db.rs's own pools (authorizer, bundled SQLite) and checks the same rows.
// Changing a migration changes `ops`: rerun this script and commit the result.
// Adding a schema version: add a fixture for it below (its release commit), then rerun with --dbs.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "tests", "fixtures", "schema");

/** kind: "statements" = SCHEMA_STATEMENTS (+ PAPER_MIGRATIONS) as engine.ts ran them then; "migrations" = runMigrations(0). */
export const FIXTURES = [
  { name: "legacy-0.1", commit: "3b9ef92", kind: "statements", note: "initial release, no user_version, no pdf/mineru columns" },
  { name: "legacy-0.2.11", commit: "c1b7ccc", kind: "statements", note: "0.2.11: cascade triggers, FK clauses, no user_version" },
  { name: "v3", commit: "e30b7f2", kind: "migrations", note: "first versioned schema" },
  { name: "v4", commit: "de43c99", kind: "migrations" },
  { name: "v5", commit: "e3845ea", kind: "migrations" },
  { name: "v6", commit: "027603b", kind: "migrations", note: "schema shipped in v0.2.17" },
];

/** Portable reads of the user's data. Columns present since the first release only. */
export const SNAPSHOT = [
  { table: "domains", sql: "SELECT id, name, code, summary, sort_order, created_at FROM domains ORDER BY id" },
  {
    table: "papers",
    sql: `SELECT id, domain_id, title, title_zh, abstract, year, venue, doi, arxiv_id, pdf_url, code_url,
                 code_open_source, project_page, reading_status, read_at, notes_drafted_by_llm,
                 user_notes_touched, tags, labs, created_at, updated_at
            FROM papers ORDER BY id`,
  },
  { table: "notes", sql: "SELECT id, paper_id, kind, content, source, user_edited, revised_at FROM notes ORDER BY id" },
  { table: "authors", sql: "SELECT id, name, name_zh, affiliation, lab, homepage, orcid FROM authors ORDER BY id" },
  {
    table: "paper_authors",
    sql: "SELECT paper_id, author_id, is_corresponding FROM paper_authors ORDER BY paper_id, sort_order, author_id",
  },
  { table: "paper_parse", sql: "SELECT paper_id, markdown FROM paper_parse ORDER BY paper_id" },
  { table: "llm_jobs", sql: "SELECT id, paper_id, type, status, result_json, error FROM llm_jobs ORDER BY id" },
  { table: "app_meta", sql: "SELECT key, value FROM app_meta ORDER BY key" },
];

const T0 = "2026-09-01T08:00:00.000Z";

function columns(db, table) {
  return new Set(db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all().map((r) => r.name));
}

function hasTable(db, table) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
}

/** Same rows for every fixture; optional columns are filled where that version has them. */
function writeSample(db) {
  const run = (sql, ...params) => db.prepare(sql).run(...params);
  run("INSERT INTO domains (id, name, code, summary, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)", "d-cv", "视觉", "CV", "图像与视频", 0, T0);
  run("INSERT INTO domains (id, name, code, summary, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)", "d-nlp", "语言", "NLP", null, 1, T0);
  const paper = `INSERT INTO papers (id, domain_id, title, title_zh, abstract, year, venue, doi, arxiv_id, pdf_url, code_url,
      code_open_source, project_page, reading_status, read_at, notes_drafted_by_llm, user_notes_touched, tags, labs,
      created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
  run(paper, "p-read", "d-cv", "Deep Residual Learning for Image Recognition", "深度残差学习", "We present a residual learning framework.",
    2016, "CVPR", "10.1109/CVPR.2016.90", "1512.03385", "https://arxiv.org/pdf/1512.03385", "https://github.com/KaimingHe/deep-residual-networks",
    "yes", null, "read", "2026-09-03T10:00:00.000Z", 0, 1, '["backbone","经典"]', '["MSRA"]', T0, "2026-09-03T10:00:00.000Z");
  run(paper, "p-reading", "d-nlp", "attention-is-all-you-need", null, "", null, null, null, null, null, null,
    "unknown", null, "reading", null, 1, 0, "[]", "[]", T0, T0);
  run(paper, "p-unread", "d-nlp", "Language Models are Few-Shot Learners", null, "多行摘要\n第二行，含 'quote' 与 %_ 通配符。",
    2020, "NeurIPS", null, "2005.14165", null, null, "no", "https://example.org/gpt3", "unread", null, 0, 0, '["LLM"]', "[]", T0, T0);
  const paperCols = columns(db, "papers");
  if (paperCols.has("pdf_path")) {
    run("UPDATE papers SET pdf_path = ? WHERE id = ?", "/Users/me/Library/Application Support/com.paperfield.app/library/attention-is-all-you-need.pdf", "p-reading");
  }
  if (paperCols.has("user_meta_touched")) run("UPDATE papers SET user_meta_touched = 1 WHERE id = 'p-read'");

  const note = "INSERT INTO notes (id, paper_id, kind, content, source, user_edited, revised_at) VALUES (?, ?, ?, ?, ?, ?, ?)";
  run(note, "n-1", "p-read", "summary", "## 我的总结\n\n残差连接让 152 层网络也能训练。\n\n- 读于九月\n- 复现：ImageNet top-1 76%", "manual", 1, "2026-09-03T10:05:00.000Z");
  run(note, "n-2", "p-read", "highlights", "恒等映射 + 跳连", "llm", 1, "2026-09-03T10:06:00.000Z");
  run(note, "n-3", "p-reading", "summary", "AI 草稿：自注意力取代循环。", "llm", 0, T0);
  run(note, "n-4", "p-reading", "questions", "", "manual", 0, null);

  const author = "INSERT INTO authors (id, name, name_zh, affiliation, lab, homepage, orcid) VALUES (?, ?, ?, ?, ?, ?, ?)";
  run(author, "a-he", "Kaiming He", "何恺明", "Microsoft Research", "MSRA", null, null);
  run(author, "a-zhang-1", "Wei Zhang", null, null, null, null, null);
  run(author, "a-zhang-2", "Wei Zhang", null, null, null, null, null);
  run(author, "a-vaswani", "Ashish Vaswani", null, "Google", "Brain", null, "0000-0000-0000-0001");
  const link = "INSERT INTO paper_authors (paper_id, author_id, sort_order, is_corresponding) VALUES (?, ?, ?, ?)";
  run(link, "p-read", "a-he", 0, 1);
  run(link, "p-read", "a-zhang-1", 1, 0);
  run(link, "p-read", "a-zhang-2", 2, 0);
  run(link, "p-reading", "a-vaswani", 0, 0);

  run(`INSERT INTO llm_jobs (id, paper_id, type, status, prompt, result_json, error, created_at, started_at, finished_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, "j-1", "p-reading", "prepare", "done", "p", '{"ok":true}', null, T0, T0, T0);
  if (hasTable(db, "paper_parse")) {
    run("INSERT INTO paper_parse (paper_id, markdown, updated_at) VALUES (?, ?, ?)", "p-read", "# Deep Residual Learning\n\n正文…", T0);
  }
  if (hasTable(db, "app_meta")) run("INSERT INTO app_meta (key, value) VALUES ('seeded', ?)", T0);
}

/** SqlEngine over node:sqlite, recording reads and batches when `ops` is given. */
export function nodeEngine(db, ops) {
  const norm = (params = []) => params.map((p) => (typeof p === "boolean" ? Number(p) : p));
  const plain = (row) => Object.fromEntries(Object.entries(row));
  return {
    async execute(sql, params) {
      return Number(db.prepare(sql).run(...norm(params)).changes);
    },
    async select(sql, params = []) {
      const rows = db.prepare(sql).all(...norm(params)).map(plain);
      ops?.push({ op: "select", sql, params, rows });
      return rows;
    },
    async batch(steps) {
      ops?.push({ op: "batch", steps: steps.map((s) => ({ sql: s.sql, params: s.params ?? [] })) });
      const out = [];
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const step of steps) out.push(Number(db.prepare(step.sql).run(...norm(step.params)).changes));
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
      return out;
    },
  };
}

function snapshot(db) {
  const out = {};
  for (const { table, sql } of SNAPSHOT) {
    out[table] = hasTable(db, table) ? db.prepare(sql).all().map((r) => Object.fromEntries(Object.entries(r))) : [];
  }
  return out;
}

async function loadSchemaAt(commit, work) {
  const src = execFileSync("git", ["show", `${commit}:src/lib/schema.ts`], { cwd: ROOT, encoding: "utf8" });
  const file = join(work, `schema-${commit}.ts`);
  writeFileSync(file, src);
  return import(pathToFileURL(file).href);
}

async function buildDb(fixture, work) {
  const path = join(OUT, `${fixture.name}.db`);
  rmSync(path, { force: true });
  const db = new DatabaseSync(path);
  const schema = await loadSchemaAt(fixture.commit, work);
  db.exec("PRAGMA foreign_keys = ON");
  if (fixture.kind === "statements") {
    for (const sql of schema.SCHEMA_STATEMENTS) db.exec(sql);
    for (const sql of schema.PAPER_MIGRATIONS ?? []) {
      try {
        db.exec(sql);
      } catch (err) {
        if (!String(err).toLowerCase().includes("duplicate column")) throw err;
      }
    }
    if (schema.PAPER_MIGRATIONS) db.exec("CREATE INDEX IF NOT EXISTS idx_papers_pdf_path ON papers(pdf_path)");
  } else {
    await schema.runMigrations(nodeEngine(db), 0);
  }
  writeSample(db);
  db.exec("VACUUM");
  db.close();
}

async function record(fixture, work) {
  const src = join(OUT, `${fixture.name}.db`);
  const copy = join(work, `${fixture.name}.db`);
  writeFileSync(copy, readFileSync(src));
  const db = new DatabaseSync(copy);
  const before = snapshot(db);
  const version = Number(db.prepare("PRAGMA user_version").get().user_version);
  const schema = await import(pathToFileURL(join(ROOT, "src", "lib", "schema.ts")).href);
  const ops = [];
  await schema.runMigrations(nodeEngine(db, ops), version);
  db.close();
  const out = {
    fixture: fixture.name,
    madeBy: fixture.commit,
    note: fixture.note ?? null,
    userVersion: version,
    targetVersion: schema.SCHEMA_VERSION,
    snapshot: SNAPSHOT.map(({ table, sql }) => ({ table, sql, rows: before[table] })),
    ops,
  };
  writeFileSync(join(OUT, `${fixture.name}.json`), JSON.stringify(out, null, 2) + "\n");
}

async function main() {
  const work = mkdtempSync(join(tmpdir(), "pf-schema-fixtures-"));
  try {
    for (const fixture of FIXTURES) {
      if (process.argv.includes("--dbs") || !existsSync(join(OUT, `${fixture.name}.db`))) {
        await buildDb(fixture, work);
      }
      await record(fixture, work);
      console.log(`${fixture.name}: ok`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}
