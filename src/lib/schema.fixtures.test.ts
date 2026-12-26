import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import initSqlJs from "sql.js";
import { describe, expect, it } from "vitest";
import { applySchema, SqlJsEngine, type BatchStep, type SqlEngine } from "./engine";
import { runMigrations, SCHEMA_VERSION, userVersion } from "./schema";

/**
 * 旧版本留下的真实文库（tests/fixtures/schema，由 scripts/schema-fixtures.mjs 用当年的
 * schema 代码生成）：迁移到当前版本后，用户的论文、阅读状态、笔记、作者一行不差，
 * 表结构与新建的库一致。src-tauri/src/db.rs 的 migration_fixtures 用桌面端的连接池
 * 重放同一份 ops，检查同样的行。
 */

const DIR = join(process.cwd(), "tests", "fixtures", "schema");
const REGEN = "node --experimental-strip-types scripts/schema-fixtures.mjs";

type Row = Record<string, unknown>;
type Op = { op: "select"; sql: string; params: unknown[]; rows: Row[] } | { op: "batch"; steps: Array<{ sql: string; params: unknown[] }> };
interface Fixture {
  fixture: string;
  madeBy: string;
  userVersion: number;
  targetVersion: number;
  snapshot: Array<{ table: string; sql: string; rows: Row[] }>;
  ops: Op[];
  after: Array<{ table: string; sql: string; rows: Row[] }>;
}

const fixtures: Fixture[] = readdirSync(DIR)
  .filter((name) => name.endsWith(".json"))
  .sort()
  .map((name) => JSON.parse(readFileSync(join(DIR, name), "utf8")) as Fixture);

async function open(name: string) {
  const SQL = await initSqlJs();
  const db = new SQL.Database(readFileSync(join(DIR, `${name}.db`)));
  return { db, engine: new SqlJsEngine(db, { persist: false }) };
}

async function fresh() {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  const engine = new SqlJsEngine(db, { persist: false });
  await applySchema(engine);
  return engine;
}

function recording(engine: SqlEngine, ops: Op[]): SqlEngine {
  return {
    execute: (sql, params) => engine.execute(sql, params),
    select: async <T,>(sql: string, params: unknown[] = []) => {
      const rows = await engine.select<T>(sql, params);
      ops.push({ op: "select", sql, params, rows: rows as unknown as Row[] });
      return rows;
    },
    batch: (steps: BatchStep[]) => {
      ops.push({ op: "batch", steps: steps.map((s) => ({ sql: s.sql, params: s.params ?? [] })) });
      return engine.batch(steps);
    },
  };
}

/**
 * 首版和 0.2.x 的 CREATE TABLE 带表级外键（ON DELETE CASCADE），V1 起的新库改用触发器级联、
 * 不再声明外键；V1–V6 只在 V3 重建了 paper_authors，这几张表的外键留在老用户的库里。
 * 这里把差异逐条写明：多一条、少一条都会让测试失败。要消除它得靠一版重建这些表的迁移。
 */
const LEGACY_FKS: Record<string, Record<string, string[]>> = {
  "legacy-0.1": {
    papers: ["domain_id->domains.id CASCADE"],
    notes: ["paper_id->papers.id CASCADE"],
    llm_jobs: ["paper_id->papers.id CASCADE"],
  },
  "legacy-0.2.11": {
    papers: ["domain_id->domains.id CASCADE"],
    notes: ["paper_id->papers.id CASCADE"],
    llm_jobs: ["paper_id->papers.id CASCADE"],
    paper_parse: ["paper_id->papers.id CASCADE"],
  },
};

/** 每张表的列（类型、非空、默认值、主键）与外键，加上触发器、索引的 SQL。旧库列顺序可以不同。 */
async function shape(engine: SqlEngine) {
  const objects = await engine.select<{ type: string; name: string; sql: string | null }>(
    "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
  );
  const out: Record<string, unknown> = {};
  for (const o of objects) {
    if (o.type !== "table") {
      out[`${o.type}:${o.name}`] = (o.sql ?? "").replace(/\s+/g, " ").trim();
      continue;
    }
    out[`table:${o.name}`] = await engine.select(
      `SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info('${o.name}') ORDER BY name`,
    );
    const fks = await engine.select<{ from: string; table: string; to: string; on_delete: string }>(
      `SELECT "from", "table", "to", on_delete FROM pragma_foreign_key_list('${o.name}')`,
    );
    out[`fk:${o.name}`] = fks.map((fk) => `${fk.from}->${fk.table}.${fk.to} ${fk.on_delete}`).sort();
  }
  return out;
}

function withLegacyFks(expected: Record<string, unknown>, name: string) {
  const out = { ...expected };
  for (const [table, fks] of Object.entries(LEGACY_FKS[name] ?? {})) out[`fk:${table}`] = fks;
  return out;
}

async function rows(engine: SqlEngine, sql: string) {
  return engine.select<Row>(sql);
}

describe("旧版本文库迁移到当前版本", () => {
  it("每个 schema 版本都有一份旧库样本，且样本记录的是当前迁移", () => {
    expect(Object.keys(LEGACY_FKS).every((name) => fixtures.some((f) => f.fixture === name))).toBe(true);
    const versions = fixtures.map((f) => f.userVersion);
    expect(versions, `缺少 user_version = ${SCHEMA_VERSION} 的样本：在 ${REGEN} 里加上这一版的发布提交，再加 --dbs 运行`).toContain(
      SCHEMA_VERSION,
    );
    for (const f of fixtures) {
      expect(f.targetVersion, `${f.fixture}.json 过期：运行 ${REGEN}`).toBe(SCHEMA_VERSION);
    }
  });

  describe.each(fixtures.map((f) => [f.fixture, f] as const))("%s", (name, fixture) => {
    it("迁移发出的读写与样本记录一致（桌面端按同一份重放）", async () => {
      const { engine } = await open(name);
      expect(await userVersion(engine)).toBe(fixture.userVersion);
      const ops: Op[] = [];
      await runMigrations(recording(engine, ops), fixture.userVersion);
      expect(ops, `${name}.json 过期：迁移改了就运行 ${REGEN} 并提交结果`).toEqual(fixture.ops);
    });

    it("经正式入口打开：版本到最新，用户数据一行不差，结构与新库一致", async () => {
      const { db, engine } = await open(name);
      await applySchema(engine);
      expect(await userVersion(engine)).toBe(SCHEMA_VERSION);
      for (const snap of fixture.snapshot) {
        expect(await rows(engine, snap.sql), `${name}: ${snap.table}`).toEqual(snap.rows);
      }
      expect(await rows(engine, "PRAGMA integrity_check")).toEqual([{ integrity_check: "ok" }]);
      expect(await rows(engine, "PRAGMA foreign_key_check")).toEqual([]);
      expect(await shape(engine)).toEqual(withLegacyFks(await shape(await fresh()), name));
      for (const table of fixture.after) {
        expect(await rows(engine, table.sql), `${name}: ${table.table} 迁移后的全部列`).toEqual(table.rows);
      }

      // 再开一次什么都不改。
      const bytes = db.export();
      await applySchema(engine);
      expect(db.export()).toEqual(bytes);
    });

    it("迁移后的触发器照常工作：改作者、删论文、删领域", async () => {
      const { engine } = await open(name);
      await applySchema(engine);

      await engine.execute("UPDATE papers SET author_replace = ? WHERE id = 'p-read'", [
        JSON.stringify([{ name: "Kaiming He" }, { name: "Wei Zhang" }, { name: "Wei Zhang" }, { name: "Jian Sun" }]),
      ]);
      const authors = await rows(
        engine,
        `SELECT a.name FROM paper_authors pa JOIN authors a ON a.id = pa.author_id
          WHERE pa.paper_id = 'p-read' ORDER BY pa.sort_order`,
      );
      expect(authors.map((a) => a.name)).toEqual(["Kaiming He", "Wei Zhang", "Wei Zhang", "Jian Sun"]);

      await engine.execute("DELETE FROM papers WHERE id = 'p-read'");
      expect(await rows(engine, "SELECT id FROM notes WHERE paper_id = 'p-read'")).toEqual([]);
      expect(await rows(engine, "SELECT paper_id FROM paper_parse WHERE paper_id = 'p-read'")).toEqual([]);
      expect(await rows(engine, "SELECT id FROM paper_rereads WHERE paper_id = 'p-read'")).toEqual([]);

      await engine.execute("DELETE FROM domains WHERE id = 'd-nlp'");
      expect(await rows(engine, "SELECT id FROM papers")).toEqual([]);
      expect(await rows(engine, "SELECT id FROM notes")).toEqual([]);
    });
  });

  it("首版（无 pdf_path 列）的库能迁移：pdf_path 索引排在补列之后", async () => {
    const { engine } = await open("legacy-0.1");
    await applySchema(engine);
    const index = await rows(engine, "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_papers_pdf_path'");
    expect(index).toHaveLength(1);
  });
});
