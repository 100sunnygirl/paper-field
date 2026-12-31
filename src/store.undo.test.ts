// 删除/移动的限时撤销（先软删除的应用层快照）与移动去向选择：真实 repo（sql.js 内存库）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestEngine, type TestEngineHandle } from "./test/helpers";
import type { SqlEngine } from "./lib/engine";

const holder = vi.hoisted(() => ({ engine: null as SqlEngine | null }));
vi.mock("./lib/engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/engine")>()),
  getEngine: () => Promise.resolve(holder.engine!),
}));

vi.mock("./lib/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/settings")>()),
  completeChat: vi.fn(),
  cancelChat: vi.fn(async () => undefined),
}));

import { clearDeleteUndo } from "./lib/deleteUndo";
import { repo } from "./lib/repo";
import { useField } from "./store";
import { dismissAll, getToasts } from "./toasts";

let handle: TestEngineHandle;
let domainA: string;
let domainB: string;

async function makePaper(title: string, domainId: string): Promise<string> {
  const paper = await repo.createPaper({ domainId, title });
  return paper.id;
}

beforeEach(async () => {
  handle = await makeTestEngine();
  holder.engine = handle.engine;
  domainA = (await repo.createDomain({ name: "领域甲", code: "A-01" })).id;
  domainB = (await repo.createDomain({ name: "领域乙", code: "B-01" })).id;
  useField.setState(useField.getInitialState(), true);
  clearDeleteUndo();
});

afterEach(() => {
  dismissAll("manual");
  handle.close();
});

describe("删除论文的限时撤销", () => {
  it("删除后提示带「撤销删除」：点击后论文、笔记、解析与草稿原样恢复并选中", async () => {
    const id = await makePaper("Visual Instruction Tuning", domainA);
    await repo.updateNote(id, "summary", "写好的总结", "manual", true);
    useField.setState({ mode: "field", selectedDomainId: domainA, selectedPaperId: id });
    useField.getState().setNoteDraft(id, "highlights", "未保存的亮点草稿");

    await useField.getState().deletePaper(id);

    expect(await repo.getPaper(id)).toBeNull();
    const flash = useField.getState().flash;
    expect(flash?.text).toBe("「Visual Instruction Tuning」已删除，回收站保留 30 天。");
    expect(flash?.action?.label).toBe("撤销删除");

    await useField.getState().undoDelete();

    const restored = await repo.getPaper(id);
    expect(restored?.title).toBe("Visual Instruction Tuning");
    expect(restored?.notes.summary.content).toBe("写好的总结");
    expect(useField.getState().selectedPaperId).toBe(id);
    expect(useField.getState().selectedDomainId).toBe(domainA);
    // 未保存草稿原样放回
    expect(useField.getState().drafts[id]?.highlights).toBe("未保存的亮点草稿");
    expect(useField.getState().flash?.text).toContain("已撤销删除");
  });

  it("连着删两篇：两条提示各带自己的撤销，先删的那篇也撤得回来", async () => {
    const a = await makePaper("先删的", domainA);
    const b = await makePaper("后删的", domainA);
    useField.setState({ mode: "field", selectedDomainId: domainA });
    await useField.getState().deletePaper(a);
    await useField.getState().deletePaper(b);

    const undos = getToasts().filter((toast) => toast.action?.label === "撤销删除");
    expect(undos.map((toast) => toast.text)).toEqual(["「先删的」已删除，回收站保留 30 天。", "「后删的」已删除，回收站保留 30 天。"]);

    undos[0]!.action!.run();
    await vi.waitFor(async () => expect((await repo.getPaper(a))?.title).toBe("先删的"));
    expect(await repo.getPaper(b)).toBeNull();
    undos[1]!.action!.run();
    await vi.waitFor(async () => expect((await repo.getPaper(b))?.title).toBe("后删的"));
  });

  it("同名的两篇先后删除：不会并成一条提示", async () => {
    const a = await makePaper("同名", domainA);
    const b = await makePaper("同名", domainA);
    useField.setState({ mode: "field", selectedDomainId: domainA });
    await useField.getState().deletePaper(a);
    await useField.getState().deletePaper(b);
    const undos = getToasts().filter((toast) => toast.action?.label === "撤销删除");
    expect(undos).toHaveLength(2);
    undos[0]!.action!.run();
    await vi.waitFor(async () => expect(await repo.getPaper(a)).not.toBeNull());
    expect(await repo.getPaper(b)).toBeNull();
  });

  it("连着标记两篇已读：先出现的那条撤销仍然有效，只改自己那篇", async () => {
    const a = await makePaper("甲", domainA);
    const b = await makePaper("乙", domainA);
    await useField.getState().markRead(a);
    await useField.getState().markRead(b);
    const first = getToasts().find((toast) => toast.text.includes("甲"))!;
    first.action!.run();
    await vi.waitFor(async () => expect((await repo.getPaper(a))?.readingStatus).toBe("unread"));
    expect((await repo.getPaper(b))?.readingStatus).toBe("read");
  });

  it("撤销阅读状态之后不再给撤销，不会来回循环", async () => {
    const id = await makePaper("丙", domainA);
    await useField.getState().setReadingStatus("reading", id);
    getToasts().find((toast) => toast.action?.label === "撤销")!.action!.run();
    await vi.waitFor(() => expect(getToasts().at(-1)?.text).toContain("已撤销"));
    expect((await repo.getPaper(id))?.readingStatus).toBe("unread");
    expect(getToasts().some((toast) => toast.action)).toBe(false);
  });

  it("批量移动可撤销：各回各的领域", async () => {
    const a = await makePaper("移一", domainA);
    const b = await makePaper("移二", domainB);
    useField.setState({ mode: "field", selectedDomainId: domainA, batchMode: true, checkedPaperIds: [a, b] });
    await useField.getState().moveCheckedPapers(domainB);
    expect((await repo.getPaper(a))?.domainId).toBe(domainB);
    getToasts().find((toast) => toast.action?.label.startsWith("撤销"))!.action!.run();
    await vi.waitFor(async () => expect((await repo.getPaper(a))?.domainId).toBe(domainA));
    expect((await repo.getPaper(b))?.domainId).toBe(domainB);
  });

  it("批量删除同样可整批撤销", async () => {
    const a = await makePaper("甲篇", domainA);
    const b = await makePaper("乙篇", domainA);
    useField.setState({ mode: "field", selectedDomainId: domainA, batchMode: true, checkedPaperIds: [a, b] });

    await useField.getState().deleteCheckedPapers();
    expect(useField.getState().flash?.text).toContain("已删除 2 篇论文");
    expect(useField.getState().flash?.action?.label).toBe("撤销删除");

    await useField.getState().undoDelete();
    expect((await repo.getPaper(a))?.title).toBe("甲篇");
    expect((await repo.getPaper(b))?.title).toBe("乙篇");
  });

  it("撤销窗口已过（缓冲被清）时给出提示，不再恢复", async () => {
    const id = await makePaper("过期论文", domainA);
    useField.setState({ mode: "field", selectedDomainId: domainA, selectedPaperId: id });
    await useField.getState().deletePaper(id);
    clearDeleteUndo();

    await useField.getState().undoDelete();
    expect(await repo.getPaper(id)).toBeNull();
    expect(useField.getState().flash?.text).toContain("回收站恢复");
  });

  it("撤销领域删除后回收站不留旧备份：之后删掉的论文不会随它复活", async () => {
    const kept = await makePaper("留下", domainB);
    const later = await makePaper("之后删", domainB);
    useField.setState({ mode: "field", selectedDomainId: domainB });
    await useField.getState().deleteDomain();
    await useField.getState().undoDelete();
    expect(await repo.listTrashedDomains()).toEqual([]);
    await repo.deletePaper(later);
    await repo.purgeTrashedPapers([later]);
    useField.setState({ mode: "field", selectedDomainId: domainB });
    await useField.getState().deleteDomain();
    await repo.restoreTrashedDomain(domainB);
    expect(await repo.getPaper(kept)).not.toBeNull();
    expect(await repo.getPaper(later)).toBeNull();
  });

  it("撤销删除论文后回收站里也没有它", async () => {
    const id = await makePaper("来回", domainA);
    useField.setState({ mode: "field", selectedDomainId: domainA, selectedPaperId: id });
    await useField.getState().deletePaper(id);
    expect(await repo.listTrashedPapers()).toHaveLength(1);
    await useField.getState().undoDelete();
    expect(await repo.listTrashedPapers()).toEqual([]);
  });

  it("彻底删除后，还开着的「撤销删除」一起收起，不会带回没有 PDF 的论文", async () => {
    const id = await makePaper("彻底删", domainA);
    useField.setState({ mode: "field", selectedDomainId: domainA, selectedPaperId: id });
    await useField.getState().deletePaper(id);
    await useField.getState().purgeTrashedPapers([id]);
    expect(getToasts().some((toast) => toast.action?.label === "撤销删除")).toBe(false);
    await useField.getState().undoDelete();
    expect(await repo.getPaper(id)).toBeNull();
  });

  it("手动添加：放进选定的目标领域并切过去", async () => {
    useField.setState({ mode: "field", selectedDomainId: domainA, importTargetDomainId: domainB });
    await useField.getState().createManualPaper({ title: "手动的" });
    expect((await repo.listPapers(domainB)).map((paper) => paper.title)).toEqual(["手动的"]);
    expect(useField.getState().selectedDomainId).toBe(domainB);
    expect(useField.getState().papers.map((paper) => paper.title)).toEqual(["手动的"]);
  });

  it("编辑信息改领域：提示和移动一样，可以撤销", async () => {
    const id = await makePaper("改领域", domainA);
    useField.setState({ mode: "field", selectedDomainId: domainA, selectedPaperId: id });
    await useField.getState().savePaperPatch(id, { domainId: domainB });
    expect((await repo.getPaper(id))?.domainId).toBe(domainB);
    const { flash } = useField.getState();
    expect([flash?.secondary?.label, flash?.action?.label]).toEqual(["去看看", "撤销"]);
    flash!.action!.run();
    await vi.waitFor(async () => expect((await repo.getPaper(id))?.domainId).toBe(domainA));
  });

  it("合并领域可撤销", async () => {
    const id = await makePaper("并过去", domainA);
    useField.setState({ mode: "field", selectedDomainId: domainA });
    await useField.getState().mergeDomains(domainA, domainB);
    expect((await repo.getPaper(id))?.domainId).toBe(domainB);
    useField.getState().flash!.action!.run();
    await vi.waitFor(async () => expect((await repo.getPaper(id))?.domainId).toBe(domainA));
    expect((await repo.getDomain(domainA))?.name).toBe("领域甲");
  });

  it("删除领域可整域撤销：领域、论文与笔记一并恢复并回到该领域", async () => {
    const id = await makePaper("域内论文", domainB);
    await repo.updateNote(id, "summary", "域内笔记", "manual", true);
    useField.setState({ mode: "field", selectedDomainId: domainB, selectedPaperId: id });

    await useField.getState().deleteDomain();
    expect(await repo.getDomain(domainB)).toBeNull();
    expect(useField.getState().flash?.text).toContain("已删除领域「领域乙」与 1 篇论文");

    await useField.getState().undoDelete();
    expect((await repo.getDomain(domainB))?.name).toBe("领域乙");
    const restored = await repo.getPaper(id);
    expect(restored?.notes.summary.content).toBe("域内笔记");
    expect(useField.getState().selectedDomainId).toBe(domainB);
  });
});

describe("移动论文的撤销移回与去向选择", () => {
  it("选择「去目标领域」：提示只带「撤销」，点击后论文回到原领域", async () => {
    const id = await makePaper("要移动的论文", domainA);
    useField.setState({ mode: "field", selectedDomainId: domainA, selectedPaperId: id });

    await useField.getState().movePaper(domainB, id, { follow: true });
    expect((await repo.getPaper(id))?.domainId).toBe(domainB);
    expect(useField.getState().selectedDomainId).toBe(domainB);
    expect(useField.getState().flash?.text).toBe("论文已移动到「领域乙」。");
    expect(useField.getState().flash?.action?.label).toBe("撤销");
    expect(useField.getState().flash?.secondary).toBeUndefined();

    useField.getState().flash!.action!.run();
    await vi.waitFor(async () => {
      expect((await repo.getPaper(id))?.domainId).toBe(domainA);
      expect(useField.getState().flash?.text).toContain("已移回「领域甲」");
    });
    expect(useField.getState().selectedDomainId).toBe(domainA);
  });

  it("默认留在原处：论文移走后用户仍看原领域列表，可以去看看，撤销同样成立", async () => {
    const id = await makePaper("留在原领域", domainA);
    useField.setState({ mode: "field", selectedDomainId: domainA, selectedPaperId: id });

    await useField.getState().movePaper(domainB, id);
    expect((await repo.getPaper(id))?.domainId).toBe(domainB);
    expect(useField.getState().selectedDomainId).toBe(domainA);
    expect(useField.getState().flash?.secondary?.label).toBe("去看看");

    useField.getState().flash!.action!.run();
    // 等「已移回」提示出现：movePaperBack 的刷新与选中都已落地（不留悬挂的异步链）。
    await vi.waitFor(async () => {
      expect((await repo.getPaper(id))?.domainId).toBe(domainA);
      expect(useField.getState().flash?.text).toContain("已移回「领域甲」");
    });
    expect(useField.getState().selectedDomainId).toBe(domainA);
    expect(useField.getState().selectedPaperId).toBe(id);
  });

  it("移回目标与原领域相同（重复移动）不给撤销按钮", async () => {
    const id = await makePaper("原地不动", domainA);
    useField.setState({ mode: "field", selectedDomainId: domainA, selectedPaperId: id });
    await useField.getState().movePaper(domainA, id);
    expect(useField.getState().flash?.action).toBeUndefined();
  });
});
