import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LlmJob, PaperDetail, PaperListItem } from "../lib/types";
import { resetActivity } from "../lib/activity";
import { drawFirstPage } from "../lib/pdfPage";
import { useField } from "../store";
import { IntakeView } from "./IntakeView";

vi.mock("../lib/pdfPage", () => ({ drawFirstPage: vi.fn(() => () => undefined) }));
vi.mock("../lib/mineru", async (load) => ({
  ...(await load<typeof import("../lib/mineru")>()),
  readLocalPdf: vi.fn(async () => new Uint8Array()),
  openLocalPdf: vi.fn(async () => undefined),
}));

const domains = [
  { id: "d-1", name: "多模态", code: "MM", summary: null, sortOrder: 1, createdAt: "2026-01-01T00:00:00.000Z" },
  { id: "d-2", name: "指令对齐", code: "IA", summary: null, sortOrder: 2, createdAt: "2026-01-01T00:00:00.000Z" },
];

function paper(id: string, extra: Partial<PaperListItem> = {}): PaperListItem {
  return {
    id,
    domainId: "d-1",
    title: `${id}.pdf`,
    titleZh: null,
    abstract: "",
    year: null,
    venue: null,
    pdfPath: `/x/${id}.pdf`,
    readingStatus: "unread",
    mineruStatus: "done",
    mineruError: null,
    fieldSources: { title: "file" },
    firstAuthor: null,
    authorCount: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  } as PaperListItem;
}

const job = (paperId: string): LlmJob =>
  ({ id: `j-${paperId}`, paperId, type: "mineruParse", status: "running", createdAt: "2026-01-01T00:00:00.000Z" }) as LlmJob;

let authors: Record<string, PaperDetail["authors"]>;
const savePaperPatch = vi.fn();
const saveAuthors = vi.fn();
const runRefreshLinks = vi.fn();

/** 选中与保存都落在这份假库上，页面读到的跟真实的一样会变。 */
function seed(items: PaperListItem[], extra: object = {}) {
  const detail = (id: string) => {
    const row = useField.getState().intake.find((item) => item.id === id);
    return row ? ({ ...row, authors: authors[id] ?? [] } as unknown as PaperDetail) : null;
  };
  savePaperPatch.mockImplementation(async (id: string, patch: Partial<PaperListItem>) => {
    useField.setState({
      intake: useField
        .getState()
        .intake.map((row) => (row.id === id ? { ...row, ...patch, fieldSources: { ...row.fieldSources, title: "user" } } : row)),
    });
    useField.setState({ paper: detail(id) });
  });
  useField.setState({
    mode: "intake",
    domains,
    intake: items,
    selectPaper: vi.fn(async (id: string | null) => {
      useField.setState({ selectedPaperId: id, paper: id ? detail(id) : null });
    }),
    savePaperPatch,
    saveAuthors,
    runRefreshLinks,
    ...extra,
  });
}

const title = () => screen.findByRole<HTMLTextAreaElement>("textbox", { name: "标题" });
const type = async (name: string, value: string) =>
  fireEvent.change(await screen.findByRole("textbox", { name }), { target: { value } });

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  authors = {};
  vi.mocked(drawFirstPage).mockImplementation(() => () => undefined);
  useField.setState(useField.getInitialState(), true);
  resetActivity();
});

describe("入库 · 逐篇核对", () => {
  it("只列标题没确认、也没在处理的论文；准备好的不出现", async () => {
    seed([paper("a1"), paper("ready", { fieldSources: { title: "api" } }), paper("busy", { mineruStatus: "parsing" })]);
    render(<IntakeView />);
    await title();
    const rows = within(screen.getByRole("list", { name: "要核对的论文" })).getAllByRole("button");
    expect(rows.map((row) => row.textContent)).toEqual(["a1.pdf要手动填"]);
  });

  it("确认后存成手动标题，自动到下一篇并把焦点放进标题；都做完给出去处", async () => {
    const setMode = vi.fn(async () => undefined);
    seed([paper("b1"), paper("b2")], { setMode });
    render(<IntakeView />);
    expect(await title()).toHaveValue("");
    expect(screen.getByRole("button", { name: "确认，下一篇" })).toBeDisabled();
    await type("标题", "Visual Instruction Tuning");
    await type("年份", "2023");
    fireEvent.click(screen.getByRole("button", { name: "确认，下一篇" }));
    await waitFor(() => expect(useField.getState().selectedPaperId).toBe("b2"));
    expect(savePaperPatch).toHaveBeenCalledWith("b1", { title: "Visual Instruction Tuning", year: 2023 }, { inline: true });
    expect(screen.getByText("已核对 1 / 2")).toBeInTheDocument();
    await waitFor(async () => expect(await title()).toHaveFocus());

    await type("标题", "Second paper title");
    fireEvent.keyDown(await title(), { key: "Enter" });
    expect(await screen.findByRole("heading", { name: "2 篇都核对完了" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "去接下来读" }));
    expect(setMode).toHaveBeenCalledWith("next");
  });

  it("可以直接删除当前这篇；删掉的不留在核对进度里", async () => {
    const openDialog = vi.fn();
    seed([paper("x1"), paper("x2")], { openDialog });
    render(<IntakeView />);
    await title();
    fireEvent.click(screen.getByRole("button", { name: "删除…" }));
    expect(openDialog).toHaveBeenCalledWith("delete-paper", "x1");
    await type("标题", "Kept for a moment");
    fireEvent.click(screen.getByRole("button", { name: "确认，下一篇" }));
    expect(await screen.findByText("已核对 1 / 2")).toBeInTheDocument();
    act(() => useField.setState({ intake: useField.getState().intake.filter((row) => row.id !== "x1") }));
    expect(screen.getByText("已核对 0 / 1")).toBeInTheDocument();
  });

  it("输入法选字的回车不提交", async () => {
    seed([paper("c1")]);
    render(<IntakeView />);
    await type("标题", "草图检索");
    fireEvent.keyDown(await title(), { key: "Enter", isComposing: true });
    expect(savePaperPatch).not.toHaveBeenCalled();
  });

  it("首页上读到的题名先填好，本人输入的优先", async () => {
    let report!: (result: { title: string | null }) => void;
    vi.mocked(drawFirstPage).mockImplementation((_data, _canvas, done) => {
      report = done;
      return () => undefined;
    });
    seed([paper("d1")]);
    render(<IntakeView />);
    await waitFor(() => expect(drawFirstPage).toHaveBeenCalled());
    act(() => report({ title: "Title On The Page" }));
    expect(await title()).toHaveValue("Title On The Page");
    expect(screen.getByText("标题：PDF 首页")).toBeInTheDocument();
    await type("标题", "Corrected title");
    act(() => report({ title: "Title On The Page" }));
    expect(await title()).toHaveValue("Corrected title");
  });

  it("首页显示不出来时说明，并能用系统阅读器打开", async () => {
    vi.mocked(drawFirstPage).mockImplementation((_data, _canvas, _done, failed) => {
      failed(new Error("InvalidPDFException"));
      return () => undefined;
    });
    seed([paper("e1")]);
    render(<IntakeView />);
    expect(await screen.findByText("首页显示不出来")).toBeInTheDocument();
    expect(await title()).toBeInTheDocument();
  });

  it("跳过不保存，输入留着，回来还在", async () => {
    seed([paper("f1"), paper("f2")]);
    render(<IntakeView />);
    await type("标题", "Half typed");
    fireEvent.click(screen.getByRole("button", { name: "跳过" }));
    await waitFor(() => expect(useField.getState().selectedPaperId).toBe("f2"));
    expect(savePaperPatch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /f1\.pdf/ }));
    await waitFor(async () => expect(await title()).toHaveValue("Half typed"));
  });

  it("按标题查文献库：先存标题再查，查完仍停在这一篇等确认", async () => {
    seed([paper("g1"), paper("g2")]);
    render(<IntakeView />);
    await type("标题", "Known paper title");
    fireEvent.click(screen.getByRole("button", { name: "按标题查文献库" }));
    await waitFor(() => expect(runRefreshLinks).toHaveBeenCalledWith("g1"));
    expect(savePaperPatch.mock.invocationCallOrder[0]).toBeLessThan(runRefreshLinks.mock.invocationCallOrder[0]!);
    expect(useField.getState().selectedPaperId).toBe("g1");
    expect(screen.getByText("已核对 0 / 2")).toBeInTheDocument();
    expect(await title()).toHaveValue("Known paper title");
  });

  it("改作者只动名单：认得的人保留机构；年份写错不保存", async () => {
    authors.h1 = [
      { id: "1", name: "A. Smith", nameZh: null, affiliation: "MIT", lab: null, homepage: null, orcid: null, order: 0, isCorresponding: true },
    ];
    seed([paper("h1", { fieldSources: { title: "file", authors: "api" }, firstAuthor: "A. Smith" })]);
    render(<IntakeView />);
    expect(await screen.findByText("作者：文献库")).toBeInTheDocument();
    await type("标题", "Some real title");
    await type("作者", "B. Lee, A. Smith");
    await type("年份", "23");
    fireEvent.click(screen.getByRole("button", { name: "确认" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("年份要写成四位数字");
    expect(saveAuthors).not.toHaveBeenCalled();
    await type("年份", "");
    fireEvent.click(screen.getByRole("button", { name: "确认" }));
    await waitFor(() => expect(saveAuthors).toHaveBeenCalled());
    expect(saveAuthors.mock.calls[0]![1]).toMatchObject([
      { name: "B. Lee", affiliation: null },
      { name: "A. Smith", affiliation: "MIT", isCorresponding: true },
    ]);
  });

  it("保存失败留在原处并说明原因", async () => {
    seed([paper("i1")]);
    savePaperPatch.mockRejectedValue(new Error("磁盘已满"));
    render(<IntakeView />);
    await type("标题", "Some real title");
    fireEvent.click(screen.getByRole("button", { name: "确认" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("磁盘已满");
    expect(await title()).toHaveValue("Some real title");
  });
});

describe("入库 · 不用核对的收在一行里", () => {
  const board = () => [
    paper("review"),
    paper("bad", { fieldSources: {}, mineruStatus: "error", mineruError: "A0202: invalid token" }),
    paper("busy", { fieldSources: {}, mineruStatus: "parsing" }),
    paper("raw", { fieldSources: {}, mineruStatus: "pending" }),
  ];

  it("有要核对的就收着，点开看清单；进行中的能取消、能在任务面板里找到", async () => {
    const cancelJob = vi.fn();
    const highlightJob = vi.fn();
    seed(board(), { jobs: [job("busy")], cancelJob, highlightJob });
    render(<IntakeView />);
    const toggle = screen.getByRole("button", { name: "正在处理 1 · 解析失败 1 · 没有解析 1" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    const busy = screen.getByRole("region", { name: "正在处理 1" });
    fireEvent.click(within(busy).getByRole("button", { name: "busy.pdf" }));
    expect(highlightJob).toHaveBeenCalledWith("j-busy");
    fireEvent.click(within(busy).getByRole("button", { name: "取消 busy.pdf" }));
    expect(cancelJob).toHaveBeenCalledWith("j-busy");
  });

  it("解析失败可以重试，也可以直接去读；去读之后不再算失败", async () => {
    const retryMineruPapers = vi.fn(async () => undefined);
    const openPaperFulltext = vi.fn(async () => undefined);
    seed(board().slice(1), { retryMineruPapers, openPaperFulltext });
    render(<IntakeView />);
    // 没有要核对的论文：清单直接摊开。
    const failed = screen.getByRole("region", { name: "解析失败 1" });
    expect(failed).toHaveTextContent("Token 问题：A0202: invalid token");
    fireEvent.click(within(failed).getByRole("button", { name: "直接去读 bad.pdf" }));
    expect(openPaperFulltext).toHaveBeenCalledWith("bad");
    expect(screen.queryByRole("region", { name: "解析失败 1" })).toBeNull();
    expect(screen.getByRole("region", { name: "没有解析 2" })).toHaveTextContent("bad.pdf");

    // 重新解析时收回「直接去读」，再失败会照常提醒。
    await act(() => useField.getState().parsePapers(["bad"]));
    expect(retryMineruPapers).toHaveBeenCalledWith(["bad"]);
    expect(useField.getState().deferredParses).toEqual([]);
  });

  it("导入失败的文件写明原因，可逐个重试或移除", () => {
    const retryImportFailures = vi.fn(async () => undefined);
    const removeImportFailure = vi.fn();
    seed([], {
      importFailures: [{ path: "/x/bad.pdf", name: "bad.pdf", domainId: "d-1", message: "磁盘已满", at: 1 }],
      retryImportFailures,
      removeImportFailure,
    });
    render(<IntakeView />);
    expect(screen.getByText("磁盘已满")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试 bad.pdf" }));
    expect(retryImportFailures).toHaveBeenCalledWith(["/x/bad.pdf"]);
    fireEvent.click(screen.getByRole("button", { name: "移除 bad.pdf" }));
    expect(removeImportFailure).toHaveBeenCalledWith("/x/bad.pdf");
  });

  it("什么都不用做时只说一句", () => {
    seed([]);
    render(<IntakeView />);
    expect(screen.getByRole("heading", { name: "没有要核对的论文" })).toBeInTheDocument();
    expect(document.querySelector(".ef-intake-tray")).toBeNull();
  });
});
