import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listeners = vi.hoisted(() => new Set<(event: { payload: unknown }) => void>());
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (_name: string, run: (event: { payload: unknown }) => void) => {
    listeners.add(run);
    return () => listeners.delete(run);
  }),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("./lib/util", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/util")>()),
  isTauri: () => true,
}));
vi.mock("./lib/engine", () => ({ getEngine: async () => ({ execute: vi.fn(async () => undefined) }) }));
vi.mock("./lib/export", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/export")>()),
  exportDomain: vi.fn(async () => "/tmp/out"),
}));
vi.mock("./lib/repo", () => ({
  repo: {
    stats: vi.fn(async () => ({ read: 0, total: 3, openSource: 0, queued: 0, running: 0 })),
    listJobs: vi.fn(async () => []),
    listDomains: vi.fn(async () => []),
    listPapers: vi.fn(async () => []),
    listArchive: vi.fn(async () => []),
    listIntake: vi.fn(async () => []),
    getPaper: vi.fn(async () => null),
    getDomain: vi.fn(async () => ({ id: "d", name: "领域" })),
    pdfCount: vi.fn(async () => 0),
    importLocalPdfs: vi.fn(),
    papersForExport: vi.fn(),
  },
}));

import { NoticeCards } from "./components/Notices";
import { exportDomain } from "./lib/export";
import { repo } from "./lib/repo";
import { useField } from "./store";
import { getTasks, remainingMs, resetTasks, startTask } from "./tasks";
import { dismissAll } from "./toasts";

const emit = (payload: { job: string; done: number; total: number }) =>
  act(() => listeners.forEach((run) => run({ payload })));
const bar = () => screen.queryByRole("progressbar");
function gate<T>() {
  let open!: (value: T) => void;
  let fail!: (err: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => ((open = resolve), (fail = reject)));
  return { promise, open, fail };
}

beforeEach(() => {
  useField.setState(useField.getInitialState(), true);
  useField.setState({ mode: "field" });
  resetTasks();
  listeners.clear();
  invoke.mockReset();
  vi.mocked(exportDomain).mockReset().mockResolvedValue("/tmp/out");
});
afterEach(() => {
  dismissAll("manual");
  vi.useRealTimers();
});

describe("进度卡", () => {
  it("300ms 后才出现；先写正在估算，满 1 秒有数据才给剩余；结束后原地变成结果", async () => {
    vi.useFakeTimers();
    render(<NoticeCards />);
    const open = vi.fn();
    const task = startTask({ kind: "import", title: "正在导入 PDF", total: 4, cancel: { label: "停止导入", run: vi.fn() } });
    act(() => vi.advanceTimersByTime(299));
    expect(bar()).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    act(() => task.update({ done: 1, detail: "b.pdf" }));
    expect(screen.getByText("正在导入 PDF 1/4 · b.pdf")).toBeInTheDocument();
    expect(bar()).toHaveAttribute("aria-valuenow", "25");
    expect(screen.getByText("正在估算剩余时间")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.getByText(/预计剩余 \d+ 秒/)).toBeInTheDocument();
    await act(async () => void (await task.finish({ tone: "ok", text: "已导入 4 篇。", action: { label: "从第一篇开始读", run: open } })));
    expect(bar()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "从第一篇开始读" }));
    expect(open).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("已导入 4 篇。")).toBeNull();
  });

  it("对话框开着时进度只在对话框里，右下角一帧也不闪", async () => {
    vi.useFakeTimers();
    const { container } = render(
      <>
        <div role="dialog" aria-modal="true" />
        <NoticeCards />
      </>,
    );
    const seen: number[] = [];
    const observer = new MutationObserver(() => seen.push(container.querySelectorAll(".ef-task").length));
    observer.observe(container, { childList: true, subtree: true });
    startTask({ kind: "import", title: "正在导入 PDF", total: 4 });
    await act(async () => void (await vi.advanceTimersByTimeAsync(600)));
    observer.disconnect();
    expect(getTasks()[0]?.shown).toBe(true);
    expect(seen).toEqual([]);
  });

  it("很快就完成的不出现，由普通通知说结果", async () => {
    const task = startTask({ kind: "export", title: "正在读取论文" });
    expect(await task.finish({ tone: "ok", text: "好了" })).toBe(false);
    expect(getTasks()).toEqual([]);
  });

  it("剩余时间按平均速度估；没有数据就不猜", () => {
    const at = (done: number, doneAt: number) => ({ done, total: 4, startedAt: 0, doneAt });
    expect(remainingMs(at(1, 400), 500)).toBeNull();
    expect(remainingMs(at(0, 0), 5000)).toBeNull();
    expect(remainingMs(at(1, 2000), 2000)).toBe(6000);
    // 当前这一项还没完成时只往下走，不越等越长。
    expect(remainingMs(at(1, 2000), 3000)).toBe(5000);
    expect(remainingMs(at(1, 2000), 60_000)).toBe(1000);
  });
});

describe("导入：停止", () => {
  it("当前这篇导完就停，后面的不导，并如实说还剩几篇", async () => {
    const wait = gate<{ created: never[]; skipped: never[] }>();
    vi.mocked(repo.importLocalPdfs).mockReset().mockReturnValueOnce(wait.promise as never);
    render(<NoticeCards />);
    const running = useField.getState().importPdfsPerFile(
      ["a", "b", "c"].map((name) => ({ path: `/x/${name}.pdf`, domainId: "d" })),
    );
    fireEvent.click(await screen.findByRole("button", { name: "停止导入" }, { timeout: 1500 }));
    expect(screen.getByText("正在停止，等当前这一项完成")).toBeInTheDocument();
    await act(async () => {
      wait.open({ created: [], skipped: [] });
      await running;
    });
    expect(repo.importLocalPdfs).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("article", { name: /停止后有 2 篇没有导入/ })).toBeInTheDocument();
  });
});

describe("导出", () => {
  it("读库时可以取消：不再继续读，不打开选择框，也不报错", async () => {
    const next = gate<void>();
    vi.mocked(repo.papersForExport).mockImplementation(async (_id, onRead) => {
      onRead?.(1, 3);
      await next.promise;
      if (!onRead?.(2, 3)) throw new Error("EXPORT_CANCELLED");
      return [];
    });
    useField.setState({ selectedDomainId: "d" });
    render(<NoticeCards />);
    const running = useField.getState().exportCurrentDomain();
    fireEvent.click(await screen.findByRole("button", { name: "取消导出" }, { timeout: 1500 }));
    await act(async () => {
      next.open();
      await running;
    });
    expect(exportDomain).not.toHaveBeenCalled();
    expect(useField.getState().flash).toBeNull();
    expect(getTasks()).toEqual([]);
  });

  it("系统选择框开着时什么也不显示；选好之后才有进度", async () => {
    vi.mocked(repo.papersForExport).mockResolvedValue([]);
    const picker = gate<string>();
    vi.mocked(exportDomain).mockReturnValue(picker.promise);
    useField.setState({ selectedDomainId: "d" });
    render(<NoticeCards />);
    const running = useField.getState().exportCurrentDomain();
    await waitFor(() => expect(exportDomain).toHaveBeenCalled());
    await act(async () => void (await new Promise((done) => setTimeout(done, 400))));
    expect(bar()).toBeNull();
    emit({ job: "export", done: 1, total: 4 });
    await waitFor(() => expect(bar()).toHaveAttribute("aria-valuenow", "25"));
    await act(async () => {
      picker.open("/tmp/out");
      await running;
    });
    expect(screen.getByText("已导出 0 篇 · /tmp/out")).toBeInTheDocument();
  });
});

describe("备份", () => {
  it("选位置时不显示进度；选好后显示一处；取消后说明没有留下半截文件", async () => {
    const backup = gate<string>();
    invoke.mockImplementation((command: string) => {
      if (command === "create_library_backup") return backup.promise;
      if (command === "cancel_library_backup") backup.fail("BACKUP_CANCELLED");
      return Promise.resolve(null);
    });
    render(<NoticeCards />);
    const running = useField.getState().backupLibrary();
    await act(async () => void (await new Promise((done) => setTimeout(done, 400))));
    expect(bar()).toBeNull();
    emit({ job: "backup", done: 2, total: 8 });
    await waitFor(() => expect(bar()).toHaveAttribute("aria-valuenow", "25"));
    fireEvent.click(screen.getByRole("button", { name: "取消备份" }));
    await act(async () => void (await running));
    expect(invoke).toHaveBeenCalledWith("cancel_library_backup");
    expect(screen.getByText("已取消备份，没有留下未写完的文件。")).toBeInTheDocument();
    expect(useField.getState().backupRun.phase).toBe("idle");
  });

  it("没选位置就关掉：不算失败，也没有任何提示", async () => {
    invoke.mockResolvedValue(null);
    await useField.getState().backupLibrary();
    expect(useField.getState()).toMatchObject({ backupRun: { phase: "idle" }, flash: null });
  });
});
