// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestEngine, type TestEngineHandle } from "../test/helpers";
import { capturePaperDelete, restoreDeleteUndo } from "./deleteUndo";
import type { SqlEngine } from "./engine";
import { repo } from "./repo";

const holder = vi.hoisted(() => ({ engine: null as SqlEngine | null }));

vi.mock("./engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine")>();
  return {
    ...actual,
    getEngine: () => Promise.resolve(holder.engine!),
  };
});

let handle: TestEngineHandle;

beforeEach(async () => {
  localStorage.clear();
  handle = await makeTestEngine();
  holder.engine = handle.engine;
  for (const table of [
    "app_meta",
    "paper_rereads",
    "notes",
    "paper_authors",
    "paper_parse",
    "llm_jobs",
    "papers",
    "authors",
    "domains",
  ]) {
    await handle.engine.execute(`DELETE FROM ${table}`);
  }
});

afterEach(() => {
  handle.close();
});

describe("SQLite 阅读记录持久化（reading_since + paper_rereads）", () => {
  it("reading_since 在库内随状态转换维护：进入在读起算、转已读保留、回未读清空、撤销精确还原", async () => {
    const dom = await repo.createDomain({ name: "多模态", code: "MM-01" });
    const paper = await repo.createPaper({ domainId: dom.id, title: "Paper A" });
    expect((await repo.getPaper(paper.id))?.readingSince).toBeNull();

    await repo.setReadingStatus(paper.id, "reading");
    const firstSince = (await repo.getPaper(paper.id))?.readingSince;
    expect(firstSince).toBeTruthy();

    // reading -> read -> reading 保持首次在读起点
    await repo.setReadingStatus(paper.id, "read");
    expect((await repo.getPaper(paper.id))?.readingSince).toBe(firstSince);
    await repo.setReadingStatus(paper.id, "reading");
    expect((await repo.getPaper(paper.id))?.readingSince).toBe(firstSince);

    // 改为未读清空
    await repo.setReadingStatus(paper.id, "unread");
    expect((await repo.getPaper(paper.id))?.readingSince).toBeNull();

    // 撤销路径精确写回历史时间戳
    await repo.setReadingStatus(paper.id, "reading", null, "2026-01-15T10:00:00.000Z");
    expect((await repo.getPaper(paper.id))?.readingSince).toBe("2026-01-15T10:00:00.000Z");
  });

  it("paper_rereads 在库内无上限存储复读时间与备注，删除论文时触发器自动级联清理", async () => {
    const dom = await repo.createDomain({ name: "强化学习", code: "RL-01" });
    const paper = await repo.createPaper({ domainId: dom.id, title: "PPO" });
    await repo.setReadingStatus(paper.id, "read");

    const t1 = new Date("2026-02-01T08:00:00.000Z");
    const t2 = new Date("2026-04-10T09:30:00.000Z");
    await repo.recordReRead(paper.id, "  第二次细看 clipping 推导  ", t1);
    await repo.recordReRead(paper.id, "", t2);

    const detail = await repo.getPaper(paper.id);
    expect(detail?.reReads).toEqual([
      { at: "2026-02-01T08:00:00.000Z", note: "第二次细看 clipping 推导" },
      { at: "2026-04-10T09:30:00.000Z" },
    ]);

    await repo.deletePaper(paper.id);
    const left = await holder.engine!.select<{ n: number }>("SELECT COUNT(*) AS n FROM paper_rereads");
    expect(Number(left[0]?.n)).toBe(0);
  });

  it("软删除撤销（deleteUndo）与领域回收站恢复均完整保留 reading_since 与复读记录", async () => {
    const dom = await repo.createDomain({ name: "图网络", code: "GNN-01" });
    const paper = await repo.createPaper({ domainId: dom.id, title: "GCN" });
    await repo.setReadingStatus(paper.id, "reading", null, "2026-03-01T00:00:00.000Z");
    await repo.setReadingStatus(paper.id, "read", "2026-03-03T00:00:00.000Z", "2026-03-01T00:00:00.000Z");
    await repo.recordReRead(paper.id, "复读谱卷积部分", new Date("2026-05-01T00:00:00.000Z"));

    // 1. 单篇删除 + 撤销恢复
    const undo = await capturePaperDelete([paper.id], "GCN");
    await repo.deletePaper(paper.id);
    expect(await repo.getPaper(paper.id)).toBeNull();
    await restoreDeleteUndo(undo);

    const restored1 = await repo.getPaper(paper.id);
    expect(restored1?.readingSince).toBe("2026-03-01T00:00:00.000Z");
    expect(restored1?.reReads).toEqual([{ at: "2026-05-01T00:00:00.000Z", note: "复读谱卷积部分" }]);

    // 2. 整域移入回收站 + 从回收站恢复
    await repo.trashDomain(dom.id);
    await repo.deleteDomain(dom.id);
    expect(await repo.getPaper(paper.id)).toBeNull();

    await repo.restoreTrashedDomain(dom.id);
    const restored2 = await repo.getPaper(paper.id);
    expect(restored2?.readingSince).toBe("2026-03-01T00:00:00.000Z");
    expect(restored2?.readAt).toBe("2026-03-03T00:00:00.000Z");
    expect(restored2?.reReads).toEqual([{ at: "2026-05-01T00:00:00.000Z", note: "复读谱卷积部分" }]);
  });

  it("repo.init() 幂等将旧版 localStorage 中的复读与在读起点导入 SQLite，忽略已删论文且不破坏原键", async () => {
    const dom = await repo.createDomain({ name: "视觉", code: "CV-01" });
    const p1 = await repo.createPaper({ domainId: dom.id, title: "ViT" });

    localStorage.setItem(
      "paper-field.reading-since",
      JSON.stringify({
        [p1.id]: "2026-01-10T00:00:00.000Z",
        "ghost-paper": "2026-01-11T00:00:00.000Z",
      }),
    );
    localStorage.setItem(
      "paper-field.re-reads",
      JSON.stringify({
        [p1.id]: [
          { at: "2026-02-10T00:00:00.000Z", note: "重看 patch embedding" },
          { at: "2026-03-10T00:00:00.000Z" },
        ],
        "ghost-paper": [{ at: "2026-02-10T00:00:00.000Z", note: "不应导入" }],
      }),
    );

    await repo.init();
    // 再次调用 init() 不会重复插入
    await repo.init();

    const detail = await repo.getPaper(p1.id);
    expect(detail?.readingSince).toBe("2026-01-10T00:00:00.000Z");
    expect(detail?.reReads).toEqual([
      { at: "2026-02-10T00:00:00.000Z", note: "重看 patch embedding" },
      { at: "2026-03-10T00:00:00.000Z" },
    ]);
    const totalRows = await holder.engine!.select<{ n: number }>("SELECT COUNT(*) AS n FROM paper_rereads");
    expect(Number(totalRows[0]?.n)).toBe(2);
    // 原 localStorage 保留未被删除
    expect(localStorage.getItem("paper-field.re-reads")).toBeTruthy();
  });
});
