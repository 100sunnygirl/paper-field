// 先改界面、再落库：真实 repo（sql.js 内存库），写入用闸门拖住或让它失败。
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestEngine, type TestEngineHandle } from "./test/helpers";
import type { SqlEngine } from "./lib/engine";

const holder = vi.hoisted(() => ({ engine: null as SqlEngine | null }));
vi.mock("./lib/engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/engine")>()),
  getEngine: () => Promise.resolve(holder.engine!),
}));

import { SaveMark } from "./components/SaveMark";
import { repo } from "./lib/repo";
import { useField } from "./store";
import { dismissAll, getToasts } from "./toasts";

let handle: TestEngineHandle;
let a: string;
let b: string;
let first: string;
let second: string;
const field = () => useField.getState();
const listed = (id: string) => field().papers.find((row) => row.id === id);

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

beforeEach(async () => {
  handle = await makeTestEngine();
  holder.engine = handle.engine;
  a = (await repo.createDomain({ name: "领域甲", code: "A-01" })).id;
  b = (await repo.createDomain({ name: "领域乙", code: "B-01" })).id;
  first = (await repo.createPaper({ domainId: a, title: "第一篇" })).id;
  second = (await repo.createPaper({ domainId: a, title: "第二篇" })).id;
  useField.setState(useField.getInitialState(), true);
  useField.setState({ mode: "field", selectedDomainId: a, selectedPaperId: first });
  await field().refresh();
});
afterEach(() => {
  vi.restoreAllMocks();
  dismissAll("manual");
  handle.close();
});

describe("单篇：马上变，失败退回", () => {
  it("阅读状态在列表、正文、顶部计数同时变，写入期间刷新也不闪回旧值", async () => {
    const wait = gate();
    const real = repo.setReadingStatus.bind(repo);
    vi.spyOn(repo, "setReadingStatus").mockImplementation(async (...args) => {
      await wait.promise;
      return real(...args);
    });
    const saving = field().setReadingStatus("read", first);
    expect(listed(first)?.readingStatus).toBe("read");
    expect(field().paper?.readingStatus).toBe("read");
    expect(field().stats.read).toBe(1);
    await field().refresh();
    expect(listed(first)?.readingStatus).toBe("read");
    wait.open();
    await saving;
    expect((await repo.getPaper(first))?.readingStatus).toBe("read");
    // 成功由带「撤销」的通知说一次，控件旁不再重复。
    expect(field().saveMarks[`reading:${first}`]).toBeUndefined();
    expect(field().flash?.action?.label).toBe("撤销");
  });

  it("没存成：各处退回原值，控件旁写「没有保存」，点重试就存上", async () => {
    vi.spyOn(repo, "setReadingStatus").mockRejectedValueOnce(new Error("磁盘已满"));
    render(<SaveMark id={`reading:${first}`} />);
    await act(async () => void (await field().setReadingStatus("read", first).catch(() => {})));
    expect(listed(first)?.readingStatus).toBe("unread");
    expect(field().paper?.readingStatus).toBe("unread");
    expect(field().stats.read).toBe(0);
    expect(screen.getByText("没有保存：磁盘已满")).toBeInTheDocument();
    expect(getToasts().filter((item) => item.tone === "error")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(getToasts().filter((item) => item.tone === "error")).toHaveLength(0);
    await waitFor(async () => expect((await repo.getPaper(first))?.readingStatus).toBe("read"));
    expect(listed(first)?.readingStatus).toBe("read");
    await waitFor(() => expect(screen.queryByText(/没有保存/)).toBeNull());
  });

  it("移动失败：回到原领域和原来那篇，通知里可以重试", async () => {
    vi.spyOn(repo, "updatePaper").mockRejectedValueOnce(new Error("数据库被锁定"));
    const moving = field().movePaper(b, first, { follow: true });
    expect(field().selectedDomainId).toBe(b);
    await moving.catch(() => {});
    expect(field()).toMatchObject({ selectedDomainId: a, selectedPaperId: first });
    expect(listed(first)).toBeDefined();
    expect(field().flash).toMatchObject({ tone: "error", action: { label: "重试" } });
    field().flash!.action!.run();
    await waitFor(async () => expect((await repo.getPaper(first))?.domainId).toBe(b));
  });
});

describe("批量", () => {
  it("中途失败：存成的留下，没存成的退回，并如实说各几篇", async () => {
    const real = repo.setReadingStatus.bind(repo);
    let calls = 0;
    vi.spyOn(repo, "setReadingStatus").mockImplementation(async (...args) => {
      calls += 1;
      if (calls === 2) throw new Error("磁盘已满");
      return real(...args);
    });
    useField.setState({ checkedPaperIds: [first, second] });
    const marking = field().setCheckedReadingStatus("read");
    expect([listed(first)?.readingStatus, listed(second)?.readingStatus]).toEqual(["read", "read"]);
    await marking.catch(() => {});
    expect([listed(first)?.readingStatus, listed(second)?.readingStatus]).toEqual(["read", "unread"]);
    expect(field().flash).toMatchObject({ tone: "error", text: "1 篇已标为已读，1 篇没有保存：磁盘已满。" });
    field().flash!.action!.run();
    await waitFor(async () => expect((await repo.getPaper(second))?.readingStatus).toBe("read"));
  });
});
