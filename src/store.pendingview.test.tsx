import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Domain, PaperListItem } from "./lib/types";

vi.mock("./lib/repo", () => ({
  repo: {
    stats: vi.fn(async () => ({ read: 1, total: 2, openSource: 0, queued: 0, running: 0 })),
    listJobs: vi.fn(async () => []),
    listDomains: vi.fn(async () => []),
    listPapers: vi.fn(async () => []),
    listArchive: vi.fn(async () => []),
    listIntake: vi.fn(async () => []),
    getPaper: vi.fn(async () => null),
    updateDomain: vi.fn(async () => undefined),
  },
}));
vi.mock("@tauri-apps/plugin-store", () => ({ load: vi.fn() }));

import { PaperNav } from "./components/FieldView";
import { ReadingStage } from "./components/Dossier";
import { repo } from "./lib/repo";
import { useField } from "./store";
import { dismissAll, getToasts } from "./toasts";

const domains = [
  { id: "d-1", name: "多模态", code: "MM", summary: null, sortOrder: 0, createdAt: "" },
  { id: "d-2", name: "指令对齐", code: "AL", summary: null, sortOrder: 1, createdAt: "" },
] as Domain[];
const row = (id: string, domainId: string) =>
  ({ id, domainId, title: id, readingStatus: "unread", createdAt: "2024-01-01", tags: [] }) as unknown as PaperListItem;
const listPapers = vi.mocked(repo.listPapers);

function gate<T>() {
  let open!: (value: T) => void;
  let fail!: (err: Error) => void;
  const promise = new Promise<T>((resolve, reject) => ((open = resolve), (fail = reject)));
  return { promise, open, fail };
}

const stage = (
  <ReadingStage focus={false} onToggleFocus={() => {}} listOpen={false} onToggleList={() => {}} contextOpen={false} onToggleContext={() => {}} />
);

beforeEach(async () => {
  dismissAll();
  useField.setState(useField.getInitialState(), true);
  vi.mocked(repo.listDomains).mockResolvedValue(domains);
  listPapers.mockReset().mockResolvedValue([row("a", "d-1")]);
  useField.setState({ domains, selectedDomainId: "d-1", mode: "field" });
  await useField.getState().refresh();
});
afterEach(() => vi.useRealTimers());

describe("换领域的等待", () => {
  it("不把上一个领域的论文列在新领域名下，也不说「还没有论文」", async () => {
    const wait = gate<PaperListItem[]>();
    listPapers.mockReturnValue(wait.promise);
    const switching = useField.getState().selectDomain("d-2");
    expect(useField.getState()).toMatchObject({ papers: [], pendingView: "domain" });
    render(
      <>
        <PaperNav />
        {stage}
      </>,
    );
    expect(screen.queryByText("还没有论文")).toBeNull();
    expect(screen.queryByText("从第一篇论文开始")).toBeNull();
    // 300ms 内没有占位条，过了才有。
    expect(document.querySelector(".ef-row.is-skeleton")).toBeNull();
    await waitFor(() => expect(document.querySelectorAll(".ef-row.is-skeleton").length).toBeGreaterThan(3), { timeout: 900 });

    wait.open([row("b", "d-2")]);
    await act(async () => void (await switching));
    expect(useField.getState()).toMatchObject({ pendingView: null, papers: [{ id: "b" }] });
    await waitFor(() => expect(document.querySelector(".ef-row.is-skeleton")).toBeNull(), { timeout: 900 });
  });

  it("真的没有论文时，读完才给第一步引导", async () => {
    listPapers.mockResolvedValue([]);
    await useField.getState().selectDomain("d-2");
    render(stage);
    expect(screen.getByText("从第一篇论文开始")).toBeInTheDocument();
  });

  it("读取失败留在列表原位，重试就地恢复", async () => {
    listPapers.mockRejectedValueOnce(new Error("数据库被锁定"));
    await expect(useField.getState().selectDomain("d-2")).rejects.toThrow("数据库被锁定");
    render(
      <>
        <PaperNav />
        {stage}
      </>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("没能读取论文列表：数据库被锁定");
    expect(screen.queryByText("还没有论文")).toBeNull();
    expect(screen.queryByText("从第一篇论文开始")).toBeNull();
    listPapers.mockResolvedValue([row("b", "d-2")]);
    await act(async () => screen.getByRole("button", { name: "重试" }).click());
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(useField.getState().papers).toHaveLength(1);
  });
});

describe("其他等待", () => {
  it("搜索时旧结果留在原处，只标记 query", async () => {
    const wait = gate<PaperListItem[]>();
    listPapers.mockReturnValue(wait.promise);
    useField.setState({ paper: { id: "a" } as never });
    const searching = useField.getState().setSearch("x");
    await waitFor(() => expect(useField.getState().pendingView).toBe("query"));
    expect(useField.getState().papers).toHaveLength(1);
    wait.open([]);
    await searching;
    expect(useField.getState().pendingView).toBeNull();
  });

  it("空领域里的后台刷新不把第一步引导换成占位", async () => {
    listPapers.mockResolvedValue([]);
    await useField.getState().selectDomain("d-2");
    const wait = gate<PaperListItem[]>();
    listPapers.mockReturnValue(wait.promise);
    const refreshing = useField.getState().refresh();
    expect(useField.getState().pendingView).toBeNull();
    wait.open([]);
    await refreshing;
  });

  it("写入成功、重读失败：提示如实说已保存，不抛「数据未改动」", async () => {
    listPapers.mockRejectedValue(new Error("数据库被锁定"));
    await useField.getState().updateDomain({ name: "新名字" } as never);
    const texts = getToasts().map((toast) => toast.text).join();
    expect(texts).toContain("改动已保存，但界面没有更新：数据库被锁定。");
    expect(texts).not.toContain("数据未改动");
  });
});

describe("换论文的等待", () => {
  const detail = (id: string) =>
    ({
      ...row(id, "d-1"),
      titleZh: "", abstract: "", authors: [], labs: [], parsedMarkdown: "", fieldSources: {}, fieldProviders: {},
      notes: Object.fromEntries(
        ["remarks", "summary", "highlights", "weaknesses", "implications"].map((kind) => [kind, { content: "", source: "manual" }]),
      ),
      domain: domains[0],
    }) as never;

  beforeEach(async () => {
    vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
    vi.mocked(repo.getPaper).mockImplementation(async (id) => detail(id));
    await useField.getState().selectPaper("a");
  });
  afterEach(() => {
    // 先卸载再撤替身：慢机器上目录高亮的副作用会拖到卸载时才执行，那时替身得还在。
    cleanup();
    vi.unstubAllGlobals();
    vi.mocked(repo.getPaper).mockReset().mockResolvedValue(null);
  });

  it("先撤下旧论文，慢了才放骨架，读到后换成新论文", async () => {
    render(stage);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("a");
    const wait = gate<never>();
    vi.mocked(repo.getPaper).mockReturnValue(wait.promise);
    let selecting!: Promise<void>;
    act(() => void (selecting = useField.getState().selectPaper("b")));
    await waitFor(() => expect(screen.queryByRole("heading", { level: 1 })).toBeNull(), { interval: 10 });
    expect(document.querySelector(".ef-bone")).toBeNull();
    await waitFor(() => expect(document.querySelector(".ef-context .ef-bone")).not.toBeNull());
    wait.open(detail("b"));
    await act(async () => void (await selecting));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("b"));
    expect(document.querySelector(".ef-bone")).toBeNull();
  });

  it("读得快时直接换，不经过空白", async () => {
    render(stage);
    await act(() => useField.getState().selectPaper("b"));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("b");
  });

  it("读取失败时回到原来那篇，并说明原因", async () => {
    render(stage);
    vi.mocked(repo.getPaper).mockRejectedValueOnce(new Error("磁盘读取失败"));
    await act(() => expect(useField.getState().selectPaper("b")).rejects.toThrow("磁盘读取失败"));
    expect(useField.getState()).toMatchObject({ selectedPaperId: "a", pendingPaperId: null });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("a");
    expect(getToasts().some((toast) => toast.text.includes("没能打开这篇论文"))).toBe(true);
  });
});
