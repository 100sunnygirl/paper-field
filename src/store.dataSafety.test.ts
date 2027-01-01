// 用户写下的内容不能在保存、删除、撤销、移动之间丢掉：真实 repo（sql.js 内存库）。
import { readFileSync } from "node:fs";
import initSqlJs from "sql.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestEngine, type TestEngineHandle } from "./test/helpers";
import type { BatchStep, SqlEngine } from "./lib/engine";

const holder = vi.hoisted(() => ({ engine: null as SqlEngine | null }));
vi.mock("./lib/engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/engine")>()),
  getEngine: () => Promise.resolve(holder.engine!),
}));

import { clearDeleteUndo, DELETE_UNDO_TTL_MS, saveDeleteUndo } from "./lib/deleteUndo";
import { applySchema, SqlJsEngine } from "./lib/engine";
import { flushDrafts } from "./lib/noteDrafts";
import { repo } from "./lib/repo";
import { useField } from "./store";
import { dismissAll } from "./toasts";

let handle: TestEngineHandle;
let a: string;
let b: string;

const store = () => useField.getState();
const addPaper = async (domainId: string, title = "P") => (await repo.createPaper({ domainId, title })).id;
async function count(sql: string, params: unknown[] = []): Promise<number> {
  return Number((await holder.engine!.select<{ n: number }>(sql, params))[0]!.n);
}
const inTrash = (id: string) =>
  count("SELECT COUNT(*) AS n FROM app_meta WHERE key LIKE '%-trash:%' AND instr(value, ?) > 0", [id]);

/** 在第一次删除提交之前插进一次写入，模拟导入、解析、保存笔记刚好在这时完成。 */
function raceBeforeDelete(write: () => Promise<unknown>): void {
  const engine = holder.engine!;
  const real = engine.batch.bind(engine);
  let raced = false;
  engine.batch = async (steps: BatchStep[]) => {
    if (!raced && steps.some((step) => /^DELETE FROM (papers|domains)/.test(step.sql))) {
      raced = true;
      await write();
    }
    return real(steps);
  };
}

beforeEach(async () => {
  localStorage.clear();
  handle = await makeTestEngine();
  holder.engine = handle.engine;
  a = (await repo.createDomain({ name: "甲", code: "A" })).id;
  b = (await repo.createDomain({ name: "乙", code: "B" })).id;
  useField.setState(useField.getInitialState(), true);
  clearDeleteUndo();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  dismissAll("manual");
  handle.close();
});

describe("保存笔记", () => {
  it("保存期间继续输入：新内容留在草稿里，紧接着的第二次保存也会写进库", async () => {
    const id = await addPaper(a);
    store().setNoteDraft(id, "summary", "第一句");
    const first = store().saveNote(id, "summary", "第一句");
    store().setNoteDraft(id, "summary", "第一句，第二句");
    await first;
    expect(store().drafts[id]?.summary).toBe("第一句，第二句");

    const second = store().saveNote(id, "summary", "第一句，第二句");
    store().setNoteDraft(id, "summary", "第一句，第二句，第三句");
    const third = store().saveNote(id, "summary", "第一句，第二句，第三句");
    await Promise.all([second, third]);
    expect((await repo.getPaper(id))!.notes.summary.content).toBe("第一句，第二句，第三句");
    expect(store().drafts[id]).toBeUndefined();
  });

  it("前一次保存失败不拦住后一次；重试用的是现在的草稿", async () => {
    const id = await addPaper(a);
    vi.spyOn(repo, "updateNote").mockRejectedValueOnce(new Error("磁盘忙"));
    store().setNoteDraft(id, "summary", "旧");
    await expect(store().saveNote(id, "summary", "旧")).rejects.toThrow("磁盘忙");
    const retry = store().flash!.action!;
    store().setNoteDraft(id, "summary", "新");
    retry.run();
    await vi.waitFor(async () => expect((await repo.getPaper(id))!.notes.summary.content).toBe("新"));
  });

  it("论文已经删掉：不报告已保存", async () => {
    const id = await addPaper(a);
    await repo.deletePaper(id);
    await expect(repo.updateNote(id, "summary", "x")).rejects.toThrow();
    expect(await count("SELECT COUNT(*) AS n FROM notes WHERE paper_id = ?", [id])).toBe(0);
  });
});

describe("论文不会去到看不见的地方", () => {
  it("删除论文之后领域被合并掉：撤销时重建领域，论文看得见", async () => {
    const id = await addPaper(a);
    await repo.updateNote(id, "summary", "手写");
    await store().deletePaper(id);
    await store().mergeDomains(a, b);
    await store().undoDelete();
    expect((await repo.getPaper(id))?.notes.summary.content).toBe("手写");
    expect((await repo.listDomains()).map((row) => row.id)).toContain(a);
    expect((await repo.listPapers(a)).map((row) => row.id)).toEqual([id]);
  });

  it("撤销快照里没有领域行、领域也不在了：撤销失败，回收站那份还在", async () => {
    const id = await addPaper(a);
    const entry = (await repo.deletePaper(id))!;
    await repo.deleteDomain(a);
    delete entry.data.domain; // 旧版本存下的快照
    await expect(repo.restoreDeleted(entry)).rejects.toThrow();
    expect(await inTrash(id)).toBe(1);
    await repo.restoreTrashedPapers([id]);
    expect(await repo.getPaper(id)).not.toBeNull();
  });

  it("移回、移动、新建到已经不在的领域都被拒绝，论文留在原处", async () => {
    const id = await addPaper(b);
    await repo.deleteDomain(a);
    await expect(store().movePaperBack(a, id)).rejects.toThrow("这个领域已经不在了");
    await expect(repo.movePapers([id], a)).rejects.toThrow("这个领域已经不在了");
    await expect(repo.createPaper({ domainId: a, title: "x" })).rejects.toThrow("这个领域已经不在了");
    await expect(repo.mergeDomains(b, a)).rejects.toThrow("这个领域已经不在了");
    expect((await repo.getPaper(id))?.domainId).toBe(b);
  });

  it("撤销批量移动：原领域不在的留在现在的领域并说明", async () => {
    const c = (await repo.createDomain({ name: "丙", code: "C" })).id;
    const one = await addPaper(a);
    const two = await addPaper(b);
    useField.setState({ mode: "field", selectedDomainId: a, batchMode: true, checkedPaperIds: [one, two] });
    await store().moveCheckedPapers(c);
    const undo = store().flash!.action!;
    await repo.deleteDomain(a);
    undo.run();
    await vi.waitFor(() => expect(store().flash?.text).toContain("1 篇的原领域已经不在"));
    expect((await repo.getPaper(one))?.domainId).toBe(c);
    expect((await repo.getPaper(two))?.domainId).toBe(b);
  });

  it("以前留下的看不见的论文：打开文库时找回；删除它们也进回收站", async () => {
    const id = await addPaper(a);
    const hide = () => holder.engine!.execute("UPDATE papers SET domain_id = 'gone' WHERE id = ?", [id]);
    await hide();
    await repo.deletePaper(id);
    expect(await inTrash(id)).toBe(1);
    await repo.restoreTrashedPapers([id]);
    await holder.engine!.execute("DELETE FROM domains WHERE id = 'x'");
    await hide();
    await repo.init();
    expect((await repo.listPapers("gone")).map((row) => row.id)).toEqual([id]);
  });

  it("旧库带级联外键：撤销删除领域不会连带删掉后来加进去的论文", async () => {
    const SQL = await initSqlJs();
    const db = new SQL.Database(readFileSync("tests/fixtures/schema/legacy-0.2.11.db"));
    const legacy = new SqlJsEngine(db, { persist: false });
    await applySchema(legacy);
    holder.engine = legacy;
    try {
      const domain = (await repo.listDomains())[0]!;
      const { undo } = await repo.deleteDomain(domain.id);
      await repo.restoreDeleted(undo!);
      const later = await addPaper(domain.id, "后来的");
      await repo.restoreDeleted(undo!);
      expect(await repo.getPaper(later)).not.toBeNull();
    } finally {
      holder.engine = handle.engine;
      db.close();
    }
  });
});

describe("删除与进回收站之间的写入", () => {
  it("删除领域时刚好导入一篇：新论文也进回收站", async () => {
    const old = await addPaper(a, "旧");
    let fresh = "";
    raceBeforeDelete(async () => {
      fresh = await addPaper(a, "刚导入");
    });
    expect((await repo.deleteDomain(a)).papers).toBe(2);
    expect(await repo.restoreTrashedDomain(a)).toBe(2);
    for (const id of [old, fresh]) expect(await repo.getPaper(id)).not.toBeNull();
  });

  it.each(["论文", "领域"])("删除%s时刚好保存一段笔记：回收站里是最后那版", async (kind) => {
    const id = await addPaper(a);
    await repo.updateNote(id, "summary", "前一版");
    raceBeforeDelete(() => repo.updateNote(id, "summary", "最后一句"));
    if (kind === "论文") {
      await repo.deletePaper(id);
      await repo.restoreTrashedPapers([id]);
    } else {
      await repo.deleteDomain(a);
      await repo.restoreTrashedDomain(a);
    }
    expect((await repo.getPaper(id))!.notes.summary.content).toBe("最后一句");
  });

  it("内容一直在变：放弃删除，论文还在", async () => {
    const id = await addPaper(a);
    const engine = holder.engine!;
    const real = engine.batch.bind(engine);
    let n = 0;
    engine.batch = async (steps) => {
      if (steps.some((step) => step.sql.startsWith("DELETE FROM papers"))) {
        await engine.execute("UPDATE notes SET content = ? WHERE paper_id = ?", [String((n += 1)), id]);
      }
      return real(steps);
    };
    await expect(repo.deletePaper(id)).rejects.toThrow("还在更新");
    expect(await repo.getPaper(id)).not.toBeNull();
    expect(await inTrash(id)).toBe(0);
  });
});

describe("未保存的草稿", () => {
  it("随论文、领域进回收站，恢复时放回编辑框", async () => {
    const id = await addPaper(a);
    store().setNoteDraft(id, "summary", "未保存");
    await store().deletePaper(id);
    expect(store().drafts[id]).toBeUndefined();
    await store().restoreTrashedPapers([id]);
    expect(store().drafts[id]?.summary).toBe("未保存");

    useField.setState({ selectedDomainId: a, domains: await repo.listDomains() });
    await store().deleteDomain();
    expect(store().drafts[id]).toBeUndefined();
    await store().restoreTrashedDomain(a);
    expect(store().drafts[id]?.summary).toBe("未保存");
  });

  /** jsdom 不限容量：按总字符数模拟 localStorage 的上限。 */
  function limitStorage(max: number): void {
    const real = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
      let used = 0;
      for (let i = 0; i < this.length; i += 1) {
        const other = this.key(i)!;
        if (other !== key) used += other.length + this.getItem(other)!.length;
      }
      if (used + key.length + value.length > max) throw new DOMException("quota", "QuotaExceededError");
      real.call(this, key, value);
    });
  }
  const local = () => localStorage.getItem("paper-field.note-drafts");

  it("空间被撤销快照占满：挪走快照，草稿照样存下，撤销仍可用", async () => {
    const id = await addPaper(a);
    const big = await addPaper(b);
    await repo.saveParsedMarkdown(big, "x".repeat(8_000));
    limitStorage(10_000);
    const undoId = saveDeleteUndo((await repo.deletePaper(big))!);
    store().setNoteDraft(id, "summary", "写".repeat(4_000));
    expect(local()).toContain("写写写");
    await store().undoDelete(undoId);
    expect(await repo.getPaper(big)).not.toBeNull();
  });

  it("本机怎么都存不下：改存数据库，重启后读回；存回本机后数据库那份清掉", async () => {
    const id = await addPaper(a);
    limitStorage(1_000);
    const long = "写".repeat(4_000);
    store().setNoteDraft(id, "summary", "短");
    store().setNoteDraft(id, "summary", long);
    await flushDrafts();
    expect(local()).toBeNull();
    expect(await repo.withDatabaseDrafts({})).toEqual({ [id]: { summary: long } });
    // 本机还有同一块的草稿时，以本机的为准。
    expect(await repo.withDatabaseDrafts({ [id]: { summary: "更新的" } })).toEqual({ [id]: { summary: "更新的" } });
    store().setNoteDraft(id, "summary", "短了");
    await flushDrafts();
    expect(await repo.withDatabaseDrafts({})).toEqual({});
    expect(local()).toContain("短了");
  });

  it("两处都存不下：告诉用户先保存", async () => {
    const id = await addPaper(a);
    limitStorage(1_000);
    vi.spyOn(holder.engine!, "batch").mockRejectedValue(new Error("磁盘已满"));
    store().setNoteDraft(id, "summary", "写".repeat(4_000));
    await flushDrafts();
    expect(store().flash).toMatchObject({ tone: "error" });
    expect(store().flash?.text).toContain("草稿没能存到本机");
    vi.restoreAllMocks();
    store().setNoteDraft(id, "summary", null);
    await flushDrafts();
  });

  it("撤销快照过期后从 localStorage 清掉", async () => {
    const id = await addPaper(a);
    vi.useFakeTimers();
    saveDeleteUndo((await repo.deletePaper(id))!);
    expect(localStorage.getItem("paper-field.delete-undo")).not.toBeNull();
    await vi.advanceTimersByTimeAsync(DELETE_UNDO_TTL_MS + 1_000);
    expect(localStorage.getItem("paper-field.delete-undo")).toBeNull();
  });
});
