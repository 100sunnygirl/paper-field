// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestEngine, type TestEngineHandle } from "../test/helpers";
import { capturePaperDelete, restoreDeleteUndo } from "./deleteUndo";
import type { SqlEngine } from "./engine";
import { flushLocalReading, markLocalReadingOpen } from "./localReadingDb";
import { clearCorrections, getCorrections, getStaleCorrections, removeCorrection, saveCorrection } from "./parseCorrections";
import { loadReadingSpots, saveReadingSpot } from "./readingSpot";
import { readNextAdd, readNextList, readNextMove, readNextRemove } from "./readNext";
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

const MD = "# 1 Intro\n\n正文一\n\n# 2 Method\n\n正文二\n\n# 3 Results\n\n正文三";

async function count(table: string, where = "1 = 1", params: unknown[] = []): Promise<number> {
  const rows = await holder.engine!.select<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, params);
  return Number(rows[0]?.n ?? 0);
}

beforeEach(async () => {
  localStorage.clear();
  markLocalReadingOpen(false);
  handle = await makeTestEngine();
  holder.engine = handle.engine;
  await handle.engine.execute("DELETE FROM app_meta");
  await handle.engine.execute("DELETE FROM domains");
});

afterEach(() => {
  handle.close();
});

describe("第 8 版：阅读位置、「接下来读」、解析更正入库", () => {
  it("repo.init 幂等导入旧 localStorage：只导入库里还在的论文，保留原键，之后读写以数据库为准", async () => {
    const dom = await repo.createDomain({ name: "视觉", code: "CV-01" });
    const a = await repo.createPaper({ domainId: dom.id, title: "ViT" });
    const b = await repo.createPaper({ domainId: dom.id, title: "Swin" });
    localStorage.setItem(
      "paper-field.reading-spot",
      JSON.stringify({
        [a.id]: { top: 1200, section: "ft-sec-2", fulltextOpen: true, at: 1700000000000 },
        ghost: { top: 1, section: "abstract", fulltextOpen: false, at: 1 },
      }),
    );
    localStorage.setItem("paper-field.read-next", JSON.stringify([b.id, "ghost", a.id]));
    localStorage.setItem(
      "paper-field.parse-corrections",
      JSON.stringify([
        {
          paperId: a.id,
          fulltextChars: 42,
          corrections: [
            { sectionId: "ft-sec-2", sectionLabel: "§2", fulltextChars: 42, note: "表格错位", fixed: "修正后", at: 5 },
          ],
        },
        { paperId: "ghost", fulltextChars: 1, corrections: [] },
      ]),
    );

    await repo.init();
    await repo.init();

    expect(await count("paper_reading_spots")).toBe(1);
    expect(await count("read_next")).toBe(2);
    expect(await count("parse_corrections")).toBe(1);
    expect(loadReadingSpots()[a.id]).toEqual({ top: 1200, section: "ft-sec-2", fulltextOpen: true, at: 1700000000000 });
    expect(readNextList()).toEqual([b.id, a.id]);
    expect(localStorage.getItem("paper-field.reading-spot")).toBeTruthy();
    expect(localStorage.getItem("paper-field.read-next")).toBeTruthy();
    expect(localStorage.getItem("paper-field.parse-corrections")).toBeTruthy();

    // 之后的写入进数据库，不再写 localStorage。
    localStorage.clear();
    readNextMove(a.id, "top");
    await flushLocalReading();
    const order = await holder.engine!.select<{ paper_id: string }>("SELECT paper_id FROM read_next ORDER BY sort_order");
    expect(order.map((row) => row.paper_id)).toEqual([a.id, b.id]);
    expect(localStorage.getItem("paper-field.read-next")).toBeNull();
  });

  it("阅读位置不再只留 50 篇；重启后从数据库读回", async () => {
    const dom = await repo.createDomain({ name: "语言", code: "NLP-01" });
    await repo.init();
    const ids: string[] = [];
    for (let i = 0; i < 55; i += 1) ids.push((await repo.createPaper({ domainId: dom.id, title: `P${i}` })).id);
    ids.forEach((id, i) => saveReadingSpot(id, { top: i * 10, section: "abstract", fulltextOpen: false, at: 1000 + i }));
    await flushLocalReading();
    expect(await count("paper_reading_spots")).toBe(55);

    // 模拟重启：内存表从数据库重新读回。
    await repo.init();
    expect(Object.keys(loadReadingSpots())).toHaveLength(55);
    expect(loadReadingSpots()[ids[0]!]?.top).toBe(0);
  });

  it("同一篇论文多个小节的更正都保留；重新解析后旧版更正不再套用，但仍留在库里", async () => {
    const dom = await repo.createDomain({ name: "图", code: "G-01" });
    const p = await repo.createPaper({ domainId: dom.id, title: "GCN" });
    await repo.init();
    saveCorrection({ paperId: p.id, markdown: MD, sectionId: "ft-sec-1", sectionLabel: "§1", note: "a", fixed: "A" });
    saveCorrection({ paperId: p.id, markdown: MD, sectionId: "ft-sec-3", sectionLabel: "§3", note: "c", fixed: "C" });
    await flushLocalReading();
    expect(getCorrections(p.id, MD)?.corrections.map((c) => c.sectionId)).toEqual(["ft-sec-1", "ft-sec-3"]);
    expect(await count("parse_corrections", "paper_id = ?", [p.id])).toBe(2);

    removeCorrection(p.id, "ft-sec-1", MD);
    await flushLocalReading();
    expect(await count("parse_corrections", "paper_id = ?", [p.id])).toBe(1);

    const reparsed = `${MD}\n\n新解析多出的一段。`;
    expect(getCorrections(p.id, reparsed)).toBeNull();
    // 同一小节在新版里再更正一次：不能顶掉旧版那条。
    saveCorrection({ paperId: p.id, markdown: reparsed, sectionId: "ft-sec-3", sectionLabel: "§3", note: "b", fixed: "B" });
    await flushLocalReading();
    await repo.init(); // 模拟重启
    expect(getCorrections(p.id, reparsed)?.corrections.map((c) => c.fixed)).toEqual(["B"]);
    expect(getStaleCorrections(p.id, reparsed).map((c) => [c.sectionId, c.fixed])).toEqual([["ft-sec-3", "C"]]);

    clearCorrections(p.id, reparsed);
    await flushLocalReading();
    await repo.init();
    expect(getCorrections(p.id, reparsed)).toBeNull();
    // 全文换回原来那一版：当时的更正重新套用，再改也不会出现两条。
    expect(getCorrections(p.id, MD)?.corrections.map((c) => c.fixed)).toEqual(["C"]);
    saveCorrection({ paperId: p.id, markdown: MD, sectionId: "ft-sec-3", sectionLabel: "§3", note: "c", fixed: "C2" });
    await flushLocalReading();
    await repo.init();
    expect(getCorrections(p.id, MD)?.corrections.map((c) => c.fixed)).toEqual(["C2"]);
    expect(await count("parse_corrections", "paper_id = ?", [p.id])).toBe(1);
  });

  it("删论文时三张表级联清理；撤销删除与领域回收站恢复都原样放回", async () => {
    const dom = await repo.createDomain({ name: "强化学习", code: "RL-01" });
    const p = await repo.createPaper({ domainId: dom.id, title: "PPO" });
    await repo.init();
    saveReadingSpot(p.id, { top: 300, section: "ft-sec-1", fulltextOpen: true, at: 7 });
    readNextAdd(p.id);
    saveCorrection({ paperId: p.id, markdown: MD, sectionId: "ft-sec-2", sectionLabel: "§2", note: "n", fixed: "F" });
    await flushLocalReading();

    const undo = await capturePaperDelete([p.id], "PPO");
    await repo.deletePaper(p.id);
    for (const table of ["paper_reading_spots", "read_next", "parse_corrections"]) {
      expect(await count(table, "paper_id = ?", [p.id]), table).toBe(0);
    }
    await restoreDeleteUndo(undo);
    for (const table of ["paper_reading_spots", "read_next", "parse_corrections"]) {
      expect(await count(table, "paper_id = ?", [p.id]), table).toBe(1);
    }

    await repo.trashDomain(dom.id);
    await repo.deleteDomain(dom.id);
    expect(await count("parse_corrections", "paper_id = ?", [p.id])).toBe(0);
    await repo.restoreTrashedDomain(dom.id);
    for (const table of ["paper_reading_spots", "read_next", "parse_corrections"]) {
      expect(await count(table, "paper_id = ?", [p.id]), table).toBe(1);
    }

    readNextRemove(p.id);
    await flushLocalReading();
    expect(await count("read_next")).toBe(0);
  });
});
