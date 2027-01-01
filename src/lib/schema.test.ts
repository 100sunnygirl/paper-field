import { readFileSync } from "node:fs";
import { join } from "node:path";
import initSqlJs from "sql.js";
import { describe, expect, it, vi } from "vitest";
import {
  applySchema,
  MigrationGuardError,
  NewerSchemaError,
  SqlJsEngine,
  type BatchStep,
  type SqlEngine,
} from "./engine";
import { captureProtectedSnapshot } from "./migrationGuard";
import { MIGRATIONS, runMigrations, SCHEMA_VERSION, userVersion, type MigrationDef } from "./schema";

async function rawDb() {
  const SQL = await initSqlJs();
  return new SQL.Database();
}

describe("迁移按版本原子提交", () => {
  it("某一版中途失败：该版全部回滚，版本号不变，修好后重跑成功", async () => {
    const db = await rawDb();
    const engine = new SqlJsEngine(db, { persist: false });
    await runMigrations(engine, 0);
    expect(await userVersion(engine)).toBe(SCHEMA_VERSION);

    // 回到 V5 之前的状态，再让 V6 的第二步失败
    const failing: SqlEngine = {
      execute: (sql, params) => engine.execute(sql, params),
      select: (sql, params) => engine.select(sql, params),
      batch: (steps: BatchStep[]) =>
        engine.batch(steps.map((step, index) => (index === 1 ? { sql: "INSERT INTO no_such_table VALUES (1)" } : step))),
    };
    db.run("PRAGMA user_version = 5");
    db.run("ALTER TABLE notes DROP COLUMN rev");
    db.run("ALTER TABLE papers DROP COLUMN mineru_job_id");
    await expect(runMigrations(failing, 5)).rejects.toThrow();
    expect(await userVersion(engine)).toBe(5);
    const cols = await engine.select<{ name: string }>("SELECT name FROM pragma_table_info('notes') WHERE name = 'rev'");
    expect(cols).toEqual([]);

    await runMigrations(engine, 5);
    expect(await userVersion(engine)).toBe(SCHEMA_VERSION);
  });

  it("修复旧版非事务迁移在 DROP 与 RENAME 之间崩溃留下的库", async () => {
    const db = await rawDb();
    const engine = new SqlJsEngine(db, { persist: false });
    await runMigrations(engine, 0);
    db.run("DROP TRIGGER IF EXISTS pf_domain_cascade");
    db.run("DROP TRIGGER IF EXISTS pf_paper_cascade");
    db.run("DROP TRIGGER IF EXISTS pf_author_replace");
    db.run("ALTER TABLE paper_authors RENAME TO paper_authors_next");
    db.run("PRAGMA user_version = 2");
    await applySchema(engine);
    expect(await userVersion(engine)).toBe(SCHEMA_VERSION);
    const tables = await engine.select<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'paper_authors%' ORDER BY name",
    );
    expect(tables.map((t) => t.name)).toEqual(["paper_authors"]);
  });

  it("V3 在主体完成、版本号未写时重跑不再报 trigger 引用错误", async () => {
    const db = await rawDb();
    const engine = new SqlJsEngine(db, { persist: false });
    await runMigrations(engine, 0);
    db.run("PRAGMA user_version = 2");
    await applySchema(engine);
    expect(await userVersion(engine)).toBe(SCHEMA_VERSION);
  });

  it("V6 把文件名标题改记 file 来源，未提交解析的论文记 pending", async () => {
    const db = await rawDb();
    const engine = new SqlJsEngine(db, { persist: false });
    await runMigrations(engine, 0);
    db.run("PRAGMA user_version = 5");
    db.run("ALTER TABLE notes DROP COLUMN rev");
    db.run("ALTER TABLE papers DROP COLUMN mineru_job_id");
    db.run("INSERT INTO domains (id, name, code, sort_order, created_at) VALUES ('d', 'D', 'D-01', 1, 'now')");
    db.run(
      `INSERT INTO papers (id, domain_id, title, pdf_path, pdf_original_path, field_sources, created_at, updated_at)
       VALUES ('a', 'd', 'attention', '/lib/1700-attention.pdf', '/home/u/attention.pdf', '{"title":"llm"}', 'now', 'now'),
              ('b', 'd', 'Real Title', '/lib/1700-x.pdf', NULL, '{"title":"llm"}', 'now', 'now')`,
    );
    await runMigrations(engine, 5);
    const rows = await engine.select<{ id: string; src: string; status: string | null }>(
      "SELECT id, json_extract(field_sources, '$.title') AS src, mineru_status AS status FROM papers ORDER BY id",
    );
    expect(rows).toEqual([
      { id: "a", src: "file", status: "pending" },
      { id: "b", src: "llm", status: "pending" },
    ]);
  });
});

/** 在指定历史版本库里写入全套受保护论文资产（已读+手写笔记+同名共作者+解析全文、在读、手改元数据）。 */
async function seedProtectedAssets(engine: SqlEngine): Promise<void> {
  await engine.execute(
    "INSERT INTO domains (id, name, code, summary, sort_order, created_at) VALUES ('dom-1', '多模态推理', 'MM-01', '核心领域', 1, '2025-01-01T00:00:00.000Z')",
  );
  // p-read：已读 + 5 块笔记 + 两位作者 + 解析全文
  await engine.execute(
    `INSERT INTO papers (
       id, domain_id, title, title_zh, abstract, year, venue, doi, arxiv_id,
       pdf_url, pdf_path, code_url, code_open_source, project_page,
       reading_status, read_at, user_notes_touched, user_meta_touched,
       tags, labs, created_at, updated_at
     ) VALUES (
       'p-read', 'dom-1', 'Attention Is All You Need', '注意力机制', 'Transformer abstract.',
       2017, 'NeurIPS', '10.5555/3295222.3295349', '1706.03762',
       'https://arxiv.org/pdf/1706.03762', 'library/1700-attention.pdf',
       'https://github.com/tensorflow/tensor2tensor', 'open', 'https://example.org/transformer',
       'read', '2025-02-10T12:00:00.000Z', 1, 1,
       '["transformer","classic"]', '[{"name":"Google Brain","institution":"Google"}]',
       '2025-02-01T00:00:00.000Z', '2025-02-10T12:00:00.000Z'
     )`,
  );
  // p-reading：在读论文
  await engine.execute(
    `INSERT INTO papers (
       id, domain_id, title, abstract, reading_status, created_at, updated_at
     ) VALUES (
       'p-reading', 'dom-1', 'Scaling Laws for Neural Language Models', 'Scaling abstract.',
       'reading', '2025-03-01T00:00:00.000Z', '2025-03-02T00:00:00.000Z'
     )`,
  );
  // p-meta：未读但用户手动改过元数据
  await engine.execute(
    `INSERT INTO papers (
       id, domain_id, title, venue, year, reading_status, user_meta_touched, created_at, updated_at
     ) VALUES (
       'p-meta', 'dom-1', 'Curated Unread Paper', 'ICLR', 2024,
       'unread', 1, '2025-03-05T00:00:00.000Z', '2025-03-05T01:00:00.000Z'
     )`,
  );
  // 作者与关联（兼容 v1/v2 的 (paper_id, author_id) 主键与 v3+ 的 (paper_id, sort_order) 主键）
  await engine.execute(
    `INSERT INTO authors (id, name, name_zh, affiliation, lab, homepage, orcid) VALUES
       ('au-1', 'Ashish Vaswani', NULL, 'Google Brain', 'Brain', NULL, '0000-0001-0000-0001'),
       ('au-2', 'Noam Shazeer', NULL, 'Google Brain', 'Brain', NULL, NULL)`,
  );
  await engine.execute(
    `INSERT INTO paper_authors (paper_id, author_id, sort_order, is_corresponding) VALUES
       ('p-read', 'au-1', 0, 1),
       ('p-read', 'au-2', 2, 0)`,
  );
  await engine.execute(
    `INSERT INTO notes (id, paper_id, kind, content, source, user_edited, revised_at) VALUES
       ('n-sum', 'p-read', 'summary', '核心贡献是完全基于自注意力的序列建模。', 'manual', 1, '2025-02-10T11:00:00.000Z'),
       ('n-hi', 'p-read', 'highlights', '多头注意力并行化程度极高。', 'llm', 1, '2025-02-10T11:10:00.000Z'),
       ('n-wk', 'p-read', 'weaknesses', '长序列二次复杂度 $O(n^2)$。', 'manual', 1, '2025-02-10T11:20:00.000Z'),
       ('n-imp', 'p-read', 'implications', '启发后续稀疏注意力改进。', 'manual', 1, '2025-02-10T11:30:00.000Z'),
       ('n-rem', 'p-read', 'remarks', '必读经典。', 'manual', 1, '2025-02-10T11:40:00.000Z')`,
  );
  await engine.execute(
    "INSERT INTO paper_parse (paper_id, markdown, updated_at) VALUES ('p-read', '# 1 Introduction\\n\\nParsed text.', '2025-02-09T00:00:00.000Z')",
  );
}

describe("迁移防线：受保护论文指纹核对与自动回退", () => {
  const SNAP = `paper-field.db.premigrate-v${SCHEMA_VERSION}-to-v${SCHEMA_VERSION + 1}-1700000000000`;

  it.each([1, 2, 3, 4, 5, 6, 7])(
    "在 v%i 结构上采集的受保护论文指纹，升级到最新版本后逐篇一致（指纹读取兼容各版本缺列）",
    async (startVersion) => {
      const db = await rawDb();
      const engine = new SqlJsEngine(db, { persist: false });
      const upToStart = MIGRATIONS.filter((m) => m.version <= startVersion);
      await runMigrations(engine, 0, upToStart);
      expect(await userVersion(engine)).toBe(startVersion);

      await seedProtectedAssets(engine);
      const before = await captureProtectedSnapshot(engine);
      expect(before.size).toBe(3);

      await applySchema(engine);
      expect(await userVersion(engine)).toBe(SCHEMA_VERSION);

      const after = await captureProtectedSnapshot(engine);
      expect(after.size).toBe(3);
      expect([...after.entries()]).toEqual([...before.entries()]);
    },
  );

  it("故障注入：若未来某版迁移篡改了已读论文的笔记内容，硬防线立即拦截并自动回退至升级前快照", async () => {
    const db = await rawDb();
    const engine = new SqlJsEngine(db, { persist: false });
    await applySchema(engine);
    await seedProtectedAssets(engine);

    const maliciousV8: MigrationDef = {
      version: SCHEMA_VERSION + 1,
      up: async () => [
        { sql: "UPDATE notes SET content = '被迁移脚本意外清空' WHERE paper_id = 'p-read' AND kind = 'summary'" },
      ],
    };

    const err = await applySchema(engine, {
      migrations: [...MIGRATIONS, maliciousV8],
      targetVersion: SCHEMA_VERSION + 1,
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(MigrationGuardError);
    expect((err as MigrationGuardError).rolledBack).toBe(true);
    expect((err as Error).message).toContain("现场笔记内容或手写标记被改动");

    // 验证已自动回退到升级前完好状态：版本号仍是 SCHEMA_VERSION，笔记与复读毫发无损
    expect(await userVersion(engine)).toBe(SCHEMA_VERSION);
    const note = await engine.select<{ content: string }>(
      "SELECT content FROM notes WHERE paper_id = 'p-read' AND kind = 'summary'",
    );
    expect(note[0]?.content).toBe("核心贡献是完全基于自注意力的序列建模。");
  });

  it("首发版本建的库带外键声明：升级前就有的孤立行不挡升级，迁移新造成的才拦截", async () => {
    const legacyWithOrphan = async () => {
      const SQL = await initSqlJs();
      const db = new SQL.Database(readFileSync(join(process.cwd(), "tests/fixtures/schema/legacy-0.2.11.db")));
      const engine = new SqlJsEngine(db, { persist: false });
      await runMigrations(engine, 0, MIGRATIONS.filter((m) => m.version <= 6));
      db.run("PRAGMA foreign_keys = OFF");
      db.run("INSERT INTO llm_jobs (id, paper_id, type, status, created_at) VALUES ('j-orphan', 'gone', 'prepareMeta', 'done', 't')");
      return { db, engine };
    };

    const old = await legacyWithOrphan();
    await applySchema(old.engine);
    expect(await userVersion(old.engine)).toBe(SCHEMA_VERSION);
    expect(await old.engine.select("SELECT id FROM llm_jobs WHERE id = 'j-orphan'")).toHaveLength(1);

    const broken = await legacyWithOrphan();
    // 迁移期间关掉外键，模拟一版迁移自己写出了新的孤立行。
    const execute = broken.engine.execute.bind(broken.engine);
    broken.engine.execute = async (sql, params) => (sql === "PRAGMA foreign_keys = ON" ? 0 : execute(sql, params));
    const err = await applySchema(broken.engine, {
      migrations: [
        ...MIGRATIONS,
        {
          version: SCHEMA_VERSION + 1,
          up: async () => [
            { sql: "INSERT INTO llm_jobs (id, paper_id, type, status, created_at) VALUES ('j-new', 'gone', 'prepareMeta', 'done', 't')" },
          ],
        },
      ],
      targetVersion: SCHEMA_VERSION + 1,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MigrationGuardError);
    expect((err as Error).message).toContain("外键一致性校验失败");
  });

  it("故障注入：若迁移篡改了已读论文的阅读状态或误删受保护论文，同样拦截并自动回退", async () => {
    const db = await rawDb();
    const engine = new SqlJsEngine(db, { persist: false });
    await applySchema(engine);
    await seedProtectedAssets(engine);

    const tamperStatus: MigrationDef = {
      version: SCHEMA_VERSION + 1,
      up: async () => [{ sql: "UPDATE papers SET reading_status = 'unread' WHERE id = 'p-read'" }],
    };

    await expect(
      applySchema(engine, {
        migrations: [...MIGRATIONS, tamperStatus],
        targetVersion: SCHEMA_VERSION + 1,
      }),
    ).rejects.toThrow(/readingStatus 被改动/);

    expect(await userVersion(engine)).toBe(SCHEMA_VERSION);
    const status = await engine.select<{ reading_status: string }>(
      "SELECT reading_status FROM papers WHERE id = 'p-read'",
    );
    expect(status[0]?.reading_status).toBe("read");
  });

  it("故障注入：未读论文只有阅读位置、队列位置或解析校正，被迁移改掉或删掉同样拦截并回退", async () => {
    const db = await rawDb();
    const engine = new SqlJsEngine(db, { persist: false });
    await applySchema(engine);
    await seedProtectedAssets(engine);
    await engine.execute(
      "INSERT INTO papers (id, domain_id, title, reading_status, created_at, updated_at) VALUES ('p-spot', 'dom-1', 'Only Spot', 'unread', '2025-04-01T00:00:00.000Z', '2025-04-01T00:00:00.000Z')",
    );
    await engine.execute(
      "INSERT INTO paper_reading_spots (paper_id, top, section, fulltext_open, at) VALUES ('p-spot', 420, 'method', 1, 1700000000000)",
    );
    await engine.execute("INSERT INTO read_next (paper_id, sort_order) VALUES ('p-spot', 0)");
    await engine.execute(
      "INSERT INTO parse_corrections (paper_id, section_id, section_label, fulltext_chars, note, fixed, at) VALUES ('p-read', 'sec-1', '1 Introduction', 26, '公式断行', '修正后的段落', 1700000000001)",
    );

    const before = await captureProtectedSnapshot(engine);
    expect(before.has("p-spot")).toBe(true);
    expect(before.get("p-read")?.corrections).toHaveLength(1);

    for (const [sql, reason] of [
      ["UPDATE paper_reading_spots SET top = 0 WHERE paper_id = 'p-spot'", /阅读位置被改动/],
      ["DELETE FROM read_next", /readNextOrder 被改动/],
      ["DELETE FROM parse_corrections", /解析校正被改动/],
    ] as const) {
      const bad: MigrationDef = { version: SCHEMA_VERSION + 1, up: async () => [{ sql }] };
      await expect(
        applySchema(engine, { migrations: [...MIGRATIONS, bad], targetVersion: SCHEMA_VERSION + 1 }),
      ).rejects.toThrow(reason);
      expect(await userVersion(engine)).toBe(SCHEMA_VERSION);
    }
    const after = await captureProtectedSnapshot(engine);
    expect([...after.entries()]).toEqual([...before.entries()]);
  });

  const tamper = (sql: string): { migrations: MigrationDef[]; targetVersion: number } => ({
    migrations: [...MIGRATIONS, { version: SCHEMA_VERSION + 1, up: async () => [{ sql }] }],
    targetVersion: SCHEMA_VERSION + 1,
  });

  /** 受保护论文之外的内容：未读论文、回收站、领域的关键问题。 */
  async function seedKeepsakes(engine: SqlEngine): Promise<void> {
    await engine.execute(
      `INSERT INTO papers (id, domain_id, title, created_at, updated_at) VALUES ('p-unread', 'dom-1', 'Unread', 't', 't')`,
    );
    await engine.execute(
      `INSERT INTO app_meta (key, value) VALUES ('paper-trash:p-x', '{"papers":[]}'), ('domain-extra', '{"dom-1":{"keyQuestion":"为什么"}}')`,
    );
  }

  it.each([
    ["回收站里的内容", "DELETE FROM app_meta WHERE key LIKE 'paper-trash:%'"],
    ["领域", "UPDATE app_meta SET value = '{}' WHERE key = 'domain-extra'"],
    ["领域", "UPDATE domains SET name = '改了'"],
    ["论文", "DELETE FROM papers WHERE id = 'p-unread'"],
  ])("受保护论文之外的%s也核对：被迁移改掉就回退（%s）", async (label, sql) => {
    const engine = new SqlJsEngine(await rawDb(), { persist: false });
    await applySchema(engine);
    await seedProtectedAssets(engine);
    await seedKeepsakes(engine);
    const err = await applySchema(engine, tamper(sql)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MigrationGuardError);
    expect((err as MigrationGuardError).rolledBack).toBe(true);
    if (!sql.includes("UPDATE domains")) expect((err as Error).message).toContain(label);
    expect(await userVersion(engine)).toBe(SCHEMA_VERSION);
  });

  /** 迁移提交之后、核对之前退出应用：核对要读的那一步再也没有返回。 */
  async function quitBeforeVerify(engine: SqlJsEngine, sql: string): Promise<void> {
    const real = engine.select.bind(engine);
    engine.select = (async (query: string, params?: unknown[]) => {
      if (query === "PRAGMA integrity_check") throw new Error("quit");
      return real(query, params);
    }) as typeof engine.select;
    engine.restoreSnapshot = async () => {
      throw new Error("quit");
    };
    await applySchema(engine, tamper(sql)).catch(() => undefined);
    engine.select = real as typeof engine.select;
    expect(await userVersion(engine)).toBe(SCHEMA_VERSION + 1);
  }
  const marker = (engine: SqlEngine) => engine.select("SELECT 1 FROM app_meta WHERE key = 'migration-checkpoint'");

  it("核对之前退出：下次启动接着核对，没问题就照常打开", async () => {
    const engine = new SqlJsEngine(await rawDb(), { persist: false });
    await applySchema(engine);
    await seedProtectedAssets(engine);
    await seedKeepsakes(engine);
    await quitBeforeVerify(engine, "CREATE TABLE extra (id TEXT)");
    expect(await marker(engine)).toHaveLength(1);
    await applySchema(engine, tamper("SELECT 1"));
    expect(await marker(engine)).toHaveLength(0);
  });

  it.each(["UPDATE notes SET content = '' WHERE id = 'n-sum'", "DELETE FROM app_meta WHERE key LIKE 'paper-trash:%'"])(
    "核对之前退出：下次启动仍能发现迁移弄丢的内容（%s）",
    async (sql) => {
      const engine = new SqlJsEngine(await rawDb(), { persist: false });
      await applySchema(engine);
      await seedProtectedAssets(engine);
      await seedKeepsakes(engine);
      await quitBeforeVerify(engine, sql);
      await expect(applySchema(engine, tamper("SELECT 1"))).rejects.toBeInstanceOf(MigrationGuardError);
      // 没能换回备份时不放行：再启动一次仍然拦住。
      await expect(applySchema(engine, tamper("SELECT 1"))).rejects.toBeInstanceOf(MigrationGuardError);
    },
  );

  it("桌面端路径：迁移前传入版本跨度生成快照，校验失败时调用 rollback_premigrate_database 自动回滚", async () => {
    const db = await rawDb();
    const engine = new SqlJsEngine(db, { persist: false });
    await applySchema(engine);
    await seedProtectedAssets(engine);

    const core = await import("@tauri-apps/api/core");
    const invokeMock = vi.mocked(core.invoke);
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "backup_database_file") return SNAP;
      if (cmd === "rollback_premigrate_database") return "/cfg/quarantine-migration-1700000000001";
      throw new Error(`unexpected cmd ${cmd}`);
    });

    const win = globalThis as unknown as { window?: Record<string, unknown> };
    const hadWindow = "window" in globalThis;
    if (!win.window) (globalThis as unknown as Record<string, unknown>).window = {};
    win.window!.__TAURI_INTERNALS__ = {};
    try {
      const badMigration: MigrationDef = {
        version: SCHEMA_VERSION + 1,
        up: async () => [{ sql: "DELETE FROM papers WHERE id = 'p-read'" }],
      };
      const err = await applySchema(engine, {
        migrations: [...MIGRATIONS, badMigration],
        targetVersion: SCHEMA_VERSION + 1,
      }).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(MigrationGuardError);
      expect((err as MigrationGuardError).rolledBack).toBe(true);
      expect((err as MigrationGuardError).snapshotName).toBe(SNAP);
      expect(invokeMock).toHaveBeenCalledWith("backup_database_file", {
        fromVersion: SCHEMA_VERSION,
        toVersion: SCHEMA_VERSION + 1,
      });
      expect(invokeMock).toHaveBeenCalledWith("rollback_premigrate_database", {
        name: SNAP,
      });
    } finally {
      delete win.window!.__TAURI_INTERNALS__;
      if (!hadWindow) delete (globalThis as unknown as Record<string, unknown>).window;
    }
  });
});

describe("旧版打开新版本写过的库", () => {
  it("版本号更新：在任何写入之前拒绝，库保持原样", async () => {
    const db = await rawDb();
    const engine = new SqlJsEngine(db, { persist: false });
    await runMigrations(engine, 0);
    db.run("INSERT INTO domains (id, name, code, created_at) VALUES ('d1', '视觉', 'CV', '2026-01-01')");
    db.run(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    const before = db.export();

    const err = await applySchema(engine).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NewerSchemaError);
    expect((err as NewerSchemaError).version).toBe(SCHEMA_VERSION + 1);
    expect((err as Error).message).toContain("更新版本");

    expect(await userVersion(engine)).toBe(SCHEMA_VERSION + 1);
    expect(db.export()).toEqual(before);
  });

  it("版本号相同或更旧：照常打开", async () => {
    const db = await rawDb();
    const engine = new SqlJsEngine(db, { persist: false });
    await applySchema(engine);
    expect(await userVersion(engine)).toBe(SCHEMA_VERSION);
    await applySchema(engine);
    expect(await userVersion(engine)).toBe(SCHEMA_VERSION);
  });
});
