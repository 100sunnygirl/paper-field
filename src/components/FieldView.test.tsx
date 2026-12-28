import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PaperListItem } from "../lib/types";
import { resetActivity, trackJob } from "../lib/activity";
import { repo } from "../lib/repo";
import { deferredPaperIds } from "../lib/deferredPapers";
import { readNextList } from "../lib/readNext";
import { useField } from "../store";
import { PaperNav } from "./FieldView";

function intakeItem(id: string, mineruStatus: PaperListItem["mineruStatus"]): PaperListItem {
  return {
    id,
    domainId: "d-1",
    title: `论文 ${id}`,
    titleZh: null,
    abstract: "",
    year: null,
    venue: null,
    doi: null,
    arxivId: null,
    pdfUrl: null,
    pdfPath: `/papers/${id}.pdf`,
    codeUrl: null,
    codeOpenSource: "unknown",
    projectPage: null,
    readingStatus: "unread",
    readAt: null,
    llmPreparedAt: null,
    notesDraftedByLlm: false,
    userNotesTouched: false,
    userMetaTouched: false,
    mineruStatus,
    mineruParseId: null,
    mineruDocRef: null,
    mineruError: null,
    mineruParseIds: [],
    mineruProvider: null,
    mineruCredFingerprint: null,
    tags: [],
    labs: [],
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    firstAuthor: null,
    authorCount: 0,
    domainName: "多模态",
    domainCode: "MM-01",
  };
}

beforeEach(() => {
  useField.setState(useField.getInitialState(), true);
  resetActivity();
});

describe("PaperNav · 入库文案", () => {
  it("只有标题，不写说明文字", () => {
    useField.setState({ mode: "intake", intake: [] });
    render(<PaperNav />);
    expect(screen.getByRole("heading", { name: "入库" })).toBeInTheDocument();
    expect(document.querySelector(".ef-nav-sum")).toBeNull();
    expect(screen.queryByText(/未读完/)).toBeNull();
  });
});

describe("PaperNav · 入库页导入目标常驻", () => {
  it("INTAKE 头部显示「将导入到：当前领域」并可就地切换", () => {
    useField.setState({
      mode: "intake",
      intake: [],
      domains: [
        { id: "d-1", name: "多模态", code: "MM-01", summary: null, sortOrder: 1, createdAt: "2024-01-01T00:00:00.000Z" },
        { id: "d-2", name: "指令对齐", code: "AL-02", summary: null, sortOrder: 2, createdAt: "2024-01-01T00:00:00.000Z" },
      ],
      selectedDomainId: "d-1",
    });
    render(<PaperNav />);
    expect(screen.getByText("「多模态」")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /将导入到/ }));
    fireEvent.click(screen.getByRole("option", { name: /指令对齐/ }));
    expect(useField.getState().importTargetDomainId).toBe("d-2");
    expect(screen.getByText("「指令对齐」")).toBeInTheDocument();
  });

  it("现场页头部不显示导入目标选择器", () => {
    useField.setState({ mode: "field", selectedDomainId: "d-1", domains: [] });
    render(<PaperNav />);
    expect(screen.queryByRole("button", { name: /将导入到/ })).toBeNull();
  });
});

describe("PaperNav · INTAKE 导入待重试清单", () => {
  const failures = [
    { path: "/x/bad.pdf", name: "bad.pdf", domainId: "d-1", message: "磁盘已满", at: 1 },
    { path: "/y/worse.pdf", name: "worse.pdf", domainId: "d-2", message: "PDF 不存在", at: 2 },
  ];

  it("列出失败文件与原因，「仅重试失败文件」触发重试，逐条可移除", () => {
    const retryImportFailures = vi.fn(async () => undefined);
    const removeImportFailure = vi.fn();
    useField.setState({
      mode: "intake",
      intake: [],
      importFailures: failures,
      retryImportFailures,
      removeImportFailure,
    });
    render(<PaperNav />);

    expect(screen.getByText("导入待重试 · 2 篇")).toBeInTheDocument();
    expect(screen.getByText("bad.pdf")).toBeInTheDocument();
    expect(screen.getByText("磁盘已满")).toBeInTheDocument();
    expect(screen.getByText("worse.pdf")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "仅重试失败文件" }));
    expect(retryImportFailures).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "放弃重试 bad.pdf" }));
    expect(removeImportFailure).toHaveBeenCalledWith("/x/bad.pdf");
  });

  it("清单为空时不显示区块", () => {
    useField.setState({ mode: "intake", intake: [], importFailures: [] });
    render(<PaperNav />);
    expect(screen.queryByText(/导入待重试/)).toBeNull();
  });
});

describe("PaperNav · INTAKE 漏斗统计与批量重试入口", () => {
  function todayItem(id: string, mineruStatus: PaperListItem["mineruStatus"]): PaperListItem {
    const now = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    return {
      ...intakeItem(id, mineruStatus),
      createdAt: `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}T09:00:00.000`,
    };
  }

  it("有解析失败论文时漏斗显示失败计数，「全部重试」打开影响预览对话框", () => {
    useField.setState({
      mode: "intake",
      intake: [intakeItem("a", "error"), intakeItem("b", "error"), intakeItem("c", "done")],
    });

    render(<PaperNav />);
    const funnel = document.querySelector(".ef-intake-funnel");
    expect(funnel?.textContent).toContain("解析中 0");
    expect(funnel?.textContent).toContain("待读 1");
    expect(funnel?.textContent).toContain("失败 2");
    expect(funnel?.textContent).toContain("全库待处理 3 · 当前命中 3");

    fireEvent.click(screen.getByRole("button", { name: "全部重试" }));
    expect(useField.getState().dialog).toBe("confirm-retry");
  });

  it("入库批量模式提供「重试所选」：只计勾选中解析失败/尚未提交的篇数并直接重试", async () => {
    const retryMineruPapers = vi.fn(async () => undefined);
    useField.setState({
      mode: "intake",
      intake: [intakeItem("a", "error"), intakeItem("b", "error"), intakeItem("c", "done"), intakeItem("d", "pending")],
      batchMode: true,
      checkedPaperIds: ["a", "c", "d"],
      retryMineruPapers,
    });
    render(<PaperNav />);
    // 勾选 a(error) c(done) d(pending)：可重试的是 a、d 两篇。
    const button = screen.getByRole("button", { name: "重试所选（2）" });
    fireEvent.click(button);
    await waitFor(() => {
      expect(retryMineruPapers).toHaveBeenCalledWith(["a", "d"]);
    });
  });

  it("漏斗计数可点即筛选：失败计数进入失败分组", () => {
    useField.setState({ mode: "intake", intake: [intakeItem("a", "error"), intakeItem("c", "done")] });
    const { rerender } = render(<PaperNav />);
    fireEvent.click(screen.getByRole("button", { name: "失败 1" }));
    rerender(<PaperNav />);
    expect(useField.getState().intakeStage).toBe("error");
    expect(document.querySelectorAll(".ef-row")).toHaveLength(1);
    expect(document.querySelector(".ef-intake-funnel")?.textContent).toContain("当前命中 1");
  });

  it("今日导入按本地自然日计数", () => {
    useField.setState({
      mode: "intake",
      intake: [todayItem("a", "done"), todayItem("b", "error"), intakeItem("old", "done")],
    });
    render(<PaperNav />);
    expect(document.querySelector(".ef-intake-funnel")?.textContent).toContain("今日导入 2");
  });

  it("没有失败论文时不显示「全部重试」", () => {
    useField.setState({
      mode: "intake",
      intake: [intakeItem("c", "done")],
    });

    render(<PaperNav />);
    expect(screen.queryByRole("button", { name: "全部重试" })).toBeNull();
  });
});

describe("PaperNav · INTAKE 任务列表只显示进行中的作业", () => {
  function job(id: string, status: "queued" | "running" | "done" | "error" | "cancelled") {
    return {
      id,
      paperId: "p-1",
      type: "mineruParse" as const,
      status,
      prompt: null,
      resultJson: null,
      error: null,
      createdAt: "2024-01-01T00:00:00.000Z",
      startedAt: null,
      finishedAt: null,
    };
  }

  it("完成的作业不再堆在列表里，进行中的照常显示", () => {
    useField.setState({
      mode: "intake",
      intake: [],
      jobs: [
        job("j1", "done"),
        job("j2", "running"),
        job("j3", "queued"),
        job("j4", "error"),
        job("j5", "cancelled"),
      ],
    });

    render(<PaperNav />);
    expect(screen.getByText(/MinerU 解析 · 运行中/)).toBeInTheDocument();
    expect(screen.getByText(/MinerU 解析 · 等待/)).toBeInTheDocument();
    // 断言限定在作业列表里：头部漏斗行合法地包含「失败 N」计数。
    const jobList = document.querySelector<HTMLElement>(".ef-job-list")!;
    expect(within(jobList).queryByText(/完成/)).toBeNull();
    expect(within(jobList).queryByText(/失败/)).toBeNull();
    expect(within(jobList).queryByText(/已取消/)).toBeNull();
  });

  it("没有进行中作业时不显示作业行", () => {
    useField.setState({ mode: "intake", intake: [], jobs: [job("j1", "done")] });
    render(<PaperNav />);
    expect(document.querySelector(".ef-job-row")).toBeNull();
    expect(screen.getByRole("button", { name: /作业面板/ })).toBeInTheDocument();
  });

  it("作业行带论文标题与阶段一句话（与面板同口径），点击在面板高亮对应卡", () => {
    const highlightJob = vi.fn();
    trackJob("j1", "p-1", "parse", { provider: "api", pages: { done: 3, total: 10 } });
    useField.setState({
      mode: "intake",
      intake: [],
      highlightJob,
      jobs: [{ ...job("j1", "running"), paperTitle: "Attention Is All You Need", paperTitleZh: null }],
    });

    render(<PaperNav />);
    expect(screen.getByText("Attention Is All You Need")).toBeInTheDocument();
    // 阶段一句话与作业面板同一来源（含解析源与页进度）。
    expect(screen.getByText("已解析 3 / 10 页")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Attention Is All You Need/ }));
    expect(highlightJob).toHaveBeenCalledWith("j1");
  });

  it("进行中作业超过 6 条时可就地展开，不必跳作业面板", () => {
    useField.setState({
      mode: "intake",
      intake: [],
      jobs: Array.from({ length: 8 }, (_, i) => job(`j${i}`, "running")),
    });

    render(<PaperNav />);
    expect(screen.getByRole("button", { name: "另有 2 条进行中作业 · 就地展开" })).toBeInTheDocument();
    expect(document.querySelectorAll(".ef-job-row-main")).toHaveLength(6);

    fireEvent.click(screen.getByRole("button", { name: "另有 2 条进行中作业 · 就地展开" }));
    expect(document.querySelectorAll(".ef-job-row-main")).toHaveLength(8);
    expect(screen.getByRole("button", { name: "收起进行中作业" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "收起进行中作业" }));
    expect(document.querySelectorAll(".ef-job-row-main")).toHaveLength(6);
  });
});

describe("PaperNav · 归档筛选、分组与排序", () => {
  function archiveItem(
    id: string,
    domainId: string,
    year: number | null,
    readAt: string | null,
    notesRevisedAt?: string,
  ): PaperListItem {
    return {
      ...intakeItem(id, null),
      domainId,
      readingStatus: "read" as const,
      readAt,
      year,
      notesRevisedAt: notesRevisedAt ?? null,
      domainName: domainId === "d-1" ? "多模态" : "指令对齐",
      domainCode: domainId === "d-1" ? "MM-01" : "IA-02",
      titleZh: null,
      title: `Paper ${id}`,
    };
  }

  const domains = [
    { id: "d-1", name: "多模态", code: "MM-01", summary: null, sortOrder: 1, createdAt: "2024-01-01T00:00:00.000Z" },
    { id: "d-2", name: "指令对齐", code: "IA-02", summary: null, sortOrder: 2, createdAt: "2024-01-01T00:00:00.000Z" },
  ];

  function archiveOf(): PaperListItem[] {
    return [
      archiveItem("a", "d-1", 2023, "2026-01-05T00:00:00.000Z", "2026-02-01T00:00:00.000Z"),
      archiveItem("b", "d-2", 2024, "2026-03-05T00:00:00.000Z"),
      archiveItem("c", "d-1", null, "2026-02-05T00:00:00.000Z", "2026-03-01T00:00:00.000Z"),
    ];
  }

  it("领域与年份组合筛选：只显示同时满足的行，计数跟随可见列表", () => {
    useField.setState({ mode: "archive", domains, archive: archiveOf() });
    const { rerender } = render(<PaperNav />);
    expect(document.querySelectorAll(".ef-row")).toHaveLength(3);

    fireEvent.change(screen.getByLabelText("按领域筛选归档"), { target: { value: "d-2" } });
    rerender(<PaperNav />);
    expect(document.querySelectorAll(".ef-row")).toHaveLength(1);
    expect(document.querySelector(".ef-count")?.textContent).toBe("1 篇");

    fireEvent.change(screen.getByLabelText("按发表年份筛选归档"), { target: { value: "2023" } });
    rerender(<PaperNav />);
    expect(screen.getByText("没有符合条件的论文")).toBeInTheDocument();
  });

  it("排序：标题 / 最近改笔记 / 标记最久各有正确顺序", () => {
    useField.setState({
      mode: "archive",
      domains,
      archive: [
        archiveItem("b", "d-1", 2023, "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"),
        archiveItem("a", "d-1", 2024, "2026-03-01T00:00:00.000Z"),
        archiveItem("c", "d-1", 2022, "2026-02-01T00:00:00.000Z", "2026-02-01T00:00:00.000Z"),
      ],
    });
    const { rerender } = render(<PaperNav />);
    const titles = () => [...document.querySelectorAll(".ef-row h3")].map((node) => node.textContent);

    // 默认按最近已读（readAt 降序）。
    expect(titles()).toEqual(["Paper a", "Paper c", "Paper b"]);

    fireEvent.change(screen.getByLabelText("归档排序方式"), { target: { value: "title" } });
    rerender(<PaperNav />);
    expect(titles()).toEqual(["Paper a", "Paper b", "Paper c"]);

    fireEvent.change(screen.getByLabelText("归档排序方式"), { target: { value: "notes-recent" } });
    rerender(<PaperNav />);
    expect(titles()).toEqual(["Paper c", "Paper b", "Paper a"]);

    fireEvent.change(screen.getByLabelText("归档排序方式"), { target: { value: "oldest-read" } });
    rerender(<PaperNav />);
    expect(titles()).toEqual(["Paper b", "Paper c", "Paper a"]);
  });

  it("按领域分组：组头带领域与已读数，点击折叠该组", () => {
    useField.setState({ mode: "archive", domains, archive: archiveOf() });
    const { rerender } = render(<PaperNav />);
    fireEvent.click(screen.getByRole("button", { name: "按领域分组" }));
    rerender(<PaperNav />);

    const head = screen.getByRole("button", { name: "折叠领域分组：多模态" });
    expect(head).toHaveTextContent("多模态");
    expect(head).toHaveTextContent("已读 2 篇");
    expect(screen.getByRole("button", { name: /折叠领域分组：指令对齐/ })).toHaveTextContent("已读 1 篇");
    expect(document.querySelectorAll(".ef-row")).toHaveLength(3);

    fireEvent.click(head);
    rerender(<PaperNav />);
    expect(screen.getByRole("button", { name: "展开领域分组：多模态" })).toBeInTheDocument();
    // 多模态组折叠后只剩指令对齐组的 1 行。
    expect(document.querySelectorAll(".ef-row")).toHaveLength(1);
  });
  it("归档批量模式提供「对照表」入口：少于两篇禁用，两篇起打开对照表对话框", () => {
    useField.setState({
      mode: "archive",
      archive: [archiveItem("a", "d-1", 2023, "2026-01-01T00:00:00.000Z"), archiveItem("b", "d-1", 2024, "2026-02-01T00:00:00.000Z")],
      batchMode: true,
    });
    const { rerender } = render(<PaperNav />);
    const compare = screen.getByRole("button", { name: "对照表" });
    expect(compare).toBeDisabled();

    useField.setState({ checkedPaperIds: ["a"] });
    rerender(<PaperNav />);
    expect(screen.getByRole("button", { name: "对照表" })).toBeDisabled();

    useField.setState({ checkedPaperIds: ["a", "b"] });
    rerender(<PaperNav />);
    fireEvent.click(screen.getByRole("button", { name: "对照表" }));
    expect(useField.getState().dialog).toBe("compare-notes");
    // 打开时冻结勾选集。
    expect(useField.getState().dialogPaperIds).toEqual(["a", "b"]);
  });

  it("「笔记未写满」筛选：只留五块未写满的行，行内显示笔记 x/5", () => {
    useField.setState({
      mode: "archive",
      domains,
      archive: [
        { ...archiveItem("a", "d-1", 2023, "2026-01-01T00:00:00.000Z"), notesFilled: 5 },
        { ...archiveItem("b", "d-1", 2024, "2026-02-01T00:00:00.000Z"), notesFilled: 3 },
      ],
    });
    const { rerender } = render(<PaperNav />);
    expect(document.querySelectorAll(".ef-row")).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: "笔记未写满" }));
    rerender(<PaperNav />);
    expect(useField.getState().archiveView.notesIncomplete).toBe(true);
    const rows = document.querySelectorAll(".ef-row");
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("笔记 3/5");
  });

  it("搜索范围开关「含笔记」：切换写入视图态，命中显示行内片段", async () => {
    const noteSpy = vi
      .spyOn(repo, "noteHitExcerpts")
      .mockResolvedValue([{ paperId: "a", kind: "highlights", snippet: "…独特的暗号…" }]);
    vi.spyOn(repo, "fulltextHitExcerpts").mockResolvedValue([]);
    useField.setState({
      mode: "archive",
      domains,
      archive: [archiveItem("a", "d-1", 2023, "2026-01-01T00:00:00.000Z")],
      search: "暗号",
    });
    render(<PaperNav />);
    // 默认关闭：不发片段查询。
    expect(noteSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "含笔记" }));
    expect(useField.getState().archiveView.searchNotes).toBe(true);
    await waitFor(
      () => {
        expect(screen.getByText("笔记命中 · 亮点：…独特的暗号…")).toBeInTheDocument();
      },
      { timeout: 4000 },
    );
  });

  it("归档行内「重新在读」快捷动作：不改选中直接切阅读状态", () => {
    const setReadingStatus = vi.fn(async () => undefined);
    const selectPaper = vi.fn(async () => undefined);
    useField.setState({
      mode: "archive",
      domains,
      archive: archiveOf(),
      setReadingStatus,
      selectPaper,
    });
    render(<PaperNav />);
    const buttons = screen.getAllByRole("button", { name: "重新在读" });
    expect(buttons.length).toBeGreaterThan(0);
    fireEvent.click(buttons[0]);
    expect(setReadingStatus).toHaveBeenCalledWith("reading", expect.any(String));
    // 快捷动作不打开论文。
    expect(selectPaper).not.toHaveBeenCalled();
  });

  it("归档批量模式「导出所选」：无勾选禁用，有勾选打开导出对话框并冻结勾选集", () => {
    useField.setState({
      mode: "archive",
      archive: [archiveItem("a", "d-1", 2023, "2026-01-01T00:00:00.000Z"), archiveItem("b", "d-1", 2024, "2026-02-01T00:00:00.000Z")],
      batchMode: true,
    });
    const { rerender } = render(<PaperNav />);
    expect(screen.getByRole("button", { name: "导出所选" })).toBeDisabled();

    useField.setState({ checkedPaperIds: ["a", "b"] });
    rerender(<PaperNav />);
    fireEvent.click(screen.getByRole("button", { name: "导出所选" }));
    expect(useField.getState().dialog).toBe("export-checked");
    expect(useField.getState().dialogPaperIds).toEqual(["a", "b"]);
  });

  it("现场模式批量工具栏不提供「对照表」", () => {
    useField.setState({ mode: "field", papers: [intakeItem("a", null)], batchMode: true });
    render(<PaperNav />);
    expect(screen.queryByRole("button", { name: "对照表" })).toBeNull();
  });
  it("归档行显示领域徽标与「在所属领域中打开」：徽标筛选该领域（再点取消），直达进入现场", async () => {
    const selectDomain = vi.fn(async () => undefined);
    const selectPaper = vi.fn(async () => undefined);
    useField.setState({ mode: "archive", domains, archive: archiveOf(), selectDomain, selectPaper });
    const { rerender } = render(<PaperNav />);

    const badge = screen.getAllByRole("button", { name: "只看领域 多模态 的已读论文" })[0];
    expect(badge).toHaveTextContent("MM-01");
    fireEvent.click(badge);
    rerender(<PaperNav />);
    expect(useField.getState().archiveView.domainId).toBe("d-1");
    expect(document.querySelectorAll(".ef-row")).toHaveLength(2);
    // 激活的徽标再点一次取消筛选，回到全部领域。
    fireEvent.click(screen.getAllByRole("button", { name: "只看领域 多模态 的已读论文" })[0]);
    rerender(<PaperNav />);
    expect(useField.getState().archiveView.domainId).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getAllByRole("button", { name: /在所属领域中打开/ })[0]);
    });
    // 默认按最近已读排序，第一行是 readAt 最新的 b（领域 d-2）。
    expect(selectDomain).toHaveBeenCalledWith("d-2");
    expect(selectPaper).toHaveBeenCalledWith("b");
    expect(useField.getState().flash?.text).toContain("已在所属领域中打开");
  });

  it("现场模式行不带领域徽标与直达入口", () => {
    useField.setState({ mode: "field", papers: [intakeItem("a", null)] });
    render(<PaperNav />);
    expect(screen.queryByRole("button", { name: /只看领域/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /在所属领域中打开/ })).toBeNull();
  });
});

describe("PaperNav · 阅读成果统计卡与归档空态指引", () => {
  function readAtItem(id: string, readAt: string, domainName = "多模态"): PaperListItem {
    return { ...intakeItem(id, null), readingStatus: "read" as const, readAt, domainName };
  }

  function localIso(date: Date): string {
    const p = (n: number) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T09:00:00.000`;
  }

  it("显示本周 / 本月 / 连续阅读与今年回顾，可安静关闭（本机记住）", () => {
    localStorage.removeItem("paper-field.archive-stats-dismissed");
    const now = new Date();
    const daysAgo = (n: number) => {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - n, 9);
      return localIso(d);
    };
    useField.setState({
      mode: "archive",
      archive: [readAtItem("a", daysAgo(0)), readAtItem("b", daysAgo(1))],
    });
    render(<PaperNav />);
    const card = document.querySelector(".ef-archive-stats");
    expect(card).toBeTruthy();
    // 周界随星期几漂移，只断言标签；连续阅读（今天+昨天）与今年口径是确定的。
    expect(card?.textContent).toContain("本周已读");
    expect(card?.textContent).toContain("本月已读");
    expect(card?.textContent).toContain("连续阅读 2 天");
    expect(card?.textContent).toContain("今年已读 2 篇");
    expect(card?.textContent).toContain("最常读 多模态");
    expect(card?.querySelectorAll(".ef-stats-spark i")).toHaveLength(12);

    fireEvent.click(screen.getByRole("button", { name: "关闭阅读成果统计（不再显示）" }));
    expect(document.querySelector(".ef-archive-stats")).toBeNull();
    expect(localStorage.getItem("paper-field.archive-stats-dismissed")).toBe("1");
    localStorage.removeItem("paper-field.archive-stats-dismissed");
  });

  it("空归档给出三步指引与下一步入口：去读第一篇 / 去入库看看", async () => {
    localStorage.removeItem("paper-field.archive-stats-dismissed");
    const selectDomain = vi.fn(async () => undefined);
    const selectPaper = vi.fn(async () => undefined);
    const setMode = vi.fn(async () => undefined);
    useField.setState({
      mode: "archive",
      archive: [],
      intake: [intakeItem("p1", "done")],
      selectDomain,
      selectPaper,
      setMode,
    });
    render(<PaperNav />);
    expect(screen.getByText("还没有已读论文")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "去读第一篇" }));
    });
    expect(selectDomain).toHaveBeenCalledWith("d-1");
    expect(selectPaper).toHaveBeenCalledWith("p1");

    fireEvent.click(screen.getByRole("button", { name: "去入库看看" }));
    expect(setMode).toHaveBeenCalledWith("intake");
  });

  it("库里完全没有论文时「去读第一篇」禁用", () => {
    useField.setState({ mode: "archive", archive: [], intake: [], papers: [] });
    render(<PaperNav />);
    expect(screen.getByRole("button", { name: "去读第一篇" })).toBeDisabled();
  });
});

describe("PaperNav · 入库按解析状态分组（失败置顶）", () => {
  it("下拉带计数：选择只留该状态；失败永远排在最前", () => {
    useField.setState({
      mode: "intake",
      intake: [
        intakeItem("a", "done"),
        intakeItem("b", "error"),
        intakeItem("c", "parsing"),
        intakeItem("d", "queued"),
        intakeItem("e", "pending"),
        intakeItem("f", null),
      ],
    });
    const { rerender } = render(<PaperNav />);
    const stage = () => screen.getByLabelText("按解析状态筛选") as HTMLSelectElement;
    const options = [...stage().options].map((option) => option.textContent).join("|");
    expect(options).toContain("全部 6");
    expect(options).toContain("解析失败 1");
    expect(options).toContain("解析中 1");
    expect(options).toContain("排队中 1");
    expect(options).toContain("待解析 1");
    expect(options).toContain("已解析待读 2");

    // 失败置顶：error 行出现在 done 行之前。
    const titles = () => [...document.querySelectorAll(".ef-row h3")].map((n) => n.textContent);
    expect(titles().indexOf("论文 b")).toBeLessThan(titles().indexOf("论文 a"));

    // 点「已解析待读」：只剩 done 与无 PDF 条目。
    fireEvent.change(stage(), { target: { value: "ready" } });
    rerender(<PaperNav />);
    expect(document.querySelectorAll(".ef-row")).toHaveLength(2);
    expect(useField.getState().intakeStage).toBe("ready");

    // 空筛选给可行动文案。
    fireEvent.change(stage(), { target: { value: "queued" } });
    useField.setState({ intake: useField.getState().intake.filter((p) => p.mineruStatus !== "queued") });
    rerender(<PaperNav />);
    expect(screen.getByText("没有符合条件的论文")).toBeInTheDocument();
  });

  it("空入库不渲染分组行", () => {
    useField.setState({ mode: "intake", intake: [] });
    render(<PaperNav />);
    expect(screen.queryByLabelText("按解析状态筛选")).toBeNull();
  });
});

describe("PaperNav · 入库行组合状态标签", () => {
  function job(id: string, paperId: string, type: "prepareMeta", status: "running" | "queued" | "done") {
    return {
      id,
      paperId,
      type,
      status,
      prompt: null,
      resultJson: null,
      error: null,
      createdAt: "2024-01-01T00:00:00.000Z",
      startedAt: null,
      finishedAt: null,
    };
  }

  it("组合标签同时透出解析与补全两条流水线", () => {
    useField.setState({
      mode: "intake",
      intake: [
        { ...intakeItem("done-meta", "done"), llmPreparedAt: "2026-01-02T00:00:00.000Z" },
        intakeItem("done-wait", "done"),
        intakeItem("err", "error"),
        { ...intakeItem("noped", null), pdfPath: null },
      ],
      jobs: [job("j1", "done-wait", "prepareMeta", "running")],
    });
    render(<PaperNav />);
    expect(screen.getByText("解析完成 · 信息已补全")).toBeInTheDocument();
    expect(screen.getByText("解析完成 · 信息补全中")).toBeInTheDocument();
    expect(screen.getByText("解析失败 · 信息待补全")).toBeInTheDocument();
    expect(screen.getByText("无 PDF · 信息待补全")).toBeInTheDocument();
  });

  it("排队中的补全作业同样显示「信息补全中」", () => {
    useField.setState({
      mode: "intake",
      intake: [intakeItem("q", "done")],
      jobs: [job("j2", "q", "prepareMeta", "queued")],
    });
    render(<PaperNav />);
    expect(screen.getByText("解析完成 · 信息补全中")).toBeInTheDocument();
  });
});

describe("PaperNav · 失败原因可见与聚类", () => {
  function failedItem(id: string, error: string): PaperListItem {
    return { ...intakeItem(id, "error"), mineruError: error };
  }

  it("失败行显示类别与原因摘要（前 40 字），带单篇重试与查看解决办法", async () => {
    const retryMineru = vi.fn(async () => undefined);
    const openSystemCard = vi.fn();
    useField.setState({
      mode: "intake",
      intake: [failedItem("a", "A0202: invalid token"), intakeItem("ok", "done")],
      retryMineru,
      openSystemCard,
    });
    render(<PaperNav />);
    const reason = screen.getByText(/原因 · Token 问题：A0202: invalid token/);
    expect(reason).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => {
      expect(retryMineru).toHaveBeenCalledWith("a");
    });
    fireEvent.click(screen.getByRole("button", { name: "查看解决办法" }));
    expect(openSystemCard).toHaveBeenCalledWith("mineru");
  });

  it("失败计数可展开：按根因聚类分组，附建议、重试此类与查看解决办法", async () => {
    const retryMineruPapers = vi.fn(async () => undefined);
    const openSystemCard = vi.fn();
    useField.setState({
      mode: "intake",
      intake: [
        failedItem("a", "A0202: invalid token"),
        failedItem("b", "Token 过期"),
        failedItem("c", "error -60018 daily quota"),
      ],
      retryMineruPapers,
      openSystemCard,
    });
    render(<PaperNav />);
    expect(screen.queryByText(/Token 问题 · 2 篇/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "查看失败原因（3）" }));
    expect(screen.getByText("Token 问题 · 2 篇")).toBeInTheDocument();
    expect(screen.getByText("额度用尽 · 1 篇")).toBeInTheDocument();
    expect(screen.getByText(/Token 无效或已过期/)).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole("button", { name: "重试此类" })[0]);
    await waitFor(() => {
      expect(retryMineruPapers).toHaveBeenCalledWith(["a", "b"]);
    });
    fireEvent.click(screen.getAllByRole("button", { name: "查看解决办法" })[0]);
    expect(openSystemCard).toHaveBeenCalledWith("mineru");

    fireEvent.click(screen.getByRole("button", { name: "收起失败原因" }));
    expect(screen.queryByText(/Token 问题 · 2 篇/)).toBeNull();
  });
});

describe("PaperNav · 接下来读（建议与个人短队列）", () => {
  beforeEach(() => {
    localStorage.removeItem("paper-field.read-next");
  });

  function doneItem(id: string, createdAt: string): PaperListItem {
    return { ...intakeItem(id, "done"), createdAt };
  }

  it("下一篇建议 = 已解析完成里最早导入的一篇，可直接开始阅读", async () => {
    const openPaperFulltext = vi.fn(async () => undefined);
    useField.setState({
      mode: "intake",
      intake: [
        intakeItem("pending1", "pending"),
        doneItem("new", "2026-03-01T00:00:00.000Z"),
        doneItem("old", "2026-01-01T00:00:00.000Z"),
      ],
      openPaperFulltext,
    });
    render(<PaperNav />);
    expect(screen.getByText("下一篇建议")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "开始阅读" }));
    await waitFor(() => {
      expect(openPaperFulltext).toHaveBeenCalledWith("old");
    });
  });

  it("行内「+ 接下来读」入队，队列可置顶 / 移出，点标题开始阅读", async () => {
    const openPaperFulltext = vi.fn(async () => undefined);
    useField.setState({
      mode: "intake",
      intake: [doneItem("a", "2026-01-01T00:00:00.000Z"), doneItem("b", "2026-02-01T00:00:00.000Z"), doneItem("c", "2026-03-01T00:00:00.000Z")],
      openPaperFulltext,
    });
    render(<PaperNav />);
    // 建议卡一开始就有（论文都已解析），个人队列还没有。
    expect(screen.getByText("下一篇建议")).toBeInTheDocument();
    expect(screen.queryByText(/接下来读 · \d/)).toBeNull();

    fireEvent.click(screen.getAllByRole("button", { name: "+ 接下来读" })[0]);
    expect(localStorage.getItem("paper-field.read-next")).toContain('"a"');
    // a 入队后行内按钮变为「已在接下来读」，剩余 + 按钮的首个是 b。
    fireEvent.click(screen.getAllByRole("button", { name: "+ 接下来读" })[0]);
    // 队列 a, b；置顶 b 后 b, a。
    fireEvent.click(screen.getByRole("button", { name: "置顶 论文 b" }));
    expect(readNextList()).toEqual(["b", "a"]);
    fireEvent.click(screen.getByRole("button", { name: "移出 论文 b" }));
    expect(readNextList()).toEqual(["a"]);

    fireEvent.click(screen.getByRole("button", { name: "论文 a" }));
    await waitFor(() => {
      expect(openPaperFulltext).toHaveBeenCalledWith("a");
    });
    localStorage.removeItem("paper-field.read-next");
  });
});

describe("PaperNav · 失败论文暂缓处理", () => {
  beforeEach(() => {
    localStorage.removeItem("paper-field.intake-deferred");
  });

  it("失败行「暂缓处理」后移出主列表、折叠到次要区，可恢复", () => {
    useField.setState({
      mode: "intake",
      intake: [intakeItem("a", "error"), intakeItem("b", "done")],
    });
    const { rerender } = render(<PaperNav />);
    fireEvent.click(screen.getByRole("button", { name: "暂缓处理" }));
    expect(deferredPaperIds()).toEqual(["a"]);

    rerender(<PaperNav />);
    // 主列表只剩 done；折叠区显示暂缓篇目与恢复按钮。
    const titles = [...document.querySelectorAll(".ef-row h3")].map((n) => n.textContent);
    expect(titles).toEqual(["论文 b"]);
    expect(screen.getByText("暂缓处理 · 1 篇")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "恢复处理" }));
    expect(deferredPaperIds()).toEqual([]);
    rerender(<PaperNav />);
    expect([...document.querySelectorAll(".ef-row h3")].map((n) => n.textContent)).toEqual(["论文 a", "论文 b"]);
    localStorage.removeItem("paper-field.intake-deferred");
  });

  it("没有暂缓篇目时不渲染折叠区", () => {
    useField.setState({ mode: "intake", intake: [intakeItem("a", "error")] });
    render(<PaperNav />);
    expect(screen.queryByText(/暂缓处理 · /)).toBeNull();
  });
});

describe("PaperNav · 入库组合筛选（领域/日期/解析源）", () => {
  function createdItem(id: string, createdAt: string, provider: string | null): PaperListItem {
    return { ...intakeItem(id, "done"), createdAt, mineruProvider: provider };
  }

  const domains = [
    { id: "d-1", name: "多模态", code: "MM-01", summary: null, sortOrder: 1, createdAt: "2024-01-01T00:00:00.000Z" },
    { id: "d-2", name: "指令对齐", code: "IA-02", summary: null, sortOrder: 2, createdAt: "2024-01-01T00:00:00.000Z" },
  ];

  it("领域 / 日期 / 解析源组合筛选与一键清空", () => {
    const now = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    const today = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}T09:00:00.000`;
    const lastWeek = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate() - 10)}T09:00:00.000`;
    useField.setState({
      mode: "intake",
      domains,
      intake: [
        { ...createdItem("a", today, "local"), domainId: "d-1" },
        { ...createdItem("b", today, "api"), domainId: "d-2" },
        createdItem("c", lastWeek, null),
      ],
    });
    const { rerender } = render(<PaperNav />);
    expect(document.querySelectorAll(".ef-row")).toHaveLength(3);

    // d-1 有 a（今天）与 c（十天前）两篇。
    fireEvent.change(screen.getByLabelText("按领域筛选入库"), { target: { value: "d-1" } });
    rerender(<PaperNav />);
    expect(document.querySelectorAll(".ef-row")).toHaveLength(2);

    fireEvent.change(screen.getByLabelText("按入库日期筛选"), { target: { value: "today" } });
    fireEvent.change(screen.getByLabelText("按领域筛选入库"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("按解析源筛选"), { target: { value: "local" } });
    rerender(<PaperNav />);
    // 今天 + 本地 CLI → 只剩 a（c 十天前导入且无来源记录）。
    expect(document.querySelectorAll(".ef-row")).toHaveLength(1);

    // 清空条件回到全量（解析状态分组保留）。
    fireEvent.click(screen.getByRole("button", { name: "清空条件" }));
    rerender(<PaperNav />);
    expect(useField.getState().intakeView).toEqual({ domainId: null, period: "all", provider: "" });
    expect(document.querySelectorAll(".ef-row")).toHaveLength(3);
    // 没有条件时按钮不在；焦点留在筛选区，不掉回页面开头。
    expect(screen.queryByRole("button", { name: "清空条件" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText("按领域筛选入库"));
  });

  it("解析源下拉含「未记录来源」并可筛选", () => {
    useField.setState({
      mode: "intake",
      domains,
      intake: [createdItem("a", "2026-01-01T00:00:00.000Z", "local"), createdItem("b", "2026-01-02T00:00:00.000Z", null)],
    });
    const { rerender } = render(<PaperNav />);
    fireEvent.change(screen.getByLabelText("按解析源筛选"), { target: { value: "__none__" } });
    rerender(<PaperNav />);
    const titles = [...document.querySelectorAll(".ef-row h3")].map((n) => n.textContent);
    expect(titles).toEqual(["论文 b"]);
  });
});

describe("PaperNav · INTAKE 完成时刻与首次导入引导", () => {
  beforeEach(() => {
    localStorage.removeItem("paper-field.intake-guide-dismissed");
    localStorage.removeItem("paper-field.has-imported");
  });

  it("首次导入后给出入口：开始读第一篇 / 检查解析源 / 不再显示", () => {
    const openPaperFulltext = vi.fn(async () => undefined);
    const openSystemCard = vi.fn();
    useField.setState({
      mode: "intake",
      intake: [intakeItem("a", "done")],
      openPaperFulltext,
      openSystemCard,
    });
    const { rerender } = render(<PaperNav />);
    // 尚未导入过：不显示。
    expect(screen.queryByRole("button", { name: "开始读第一篇" })).toBeNull();

    localStorage.setItem("paper-field.has-imported", "1");
    rerender(<PaperNav />);

    fireEvent.click(screen.getByRole("button", { name: "开始读第一篇" }));
    expect(openPaperFulltext).toHaveBeenCalledWith("a");
    fireEvent.click(screen.getByRole("button", { name: "检查解析源" }));
    expect(openSystemCard).toHaveBeenCalledWith("mineru");

    fireEvent.click(screen.getByRole("button", { name: "不再显示" }));
    rerender(<PaperNav />);
    expect(screen.queryByRole("button", { name: "开始读第一篇" })).toBeNull();
    expect(localStorage.getItem("paper-field.intake-guide-dismissed")).toBe("1");
  });

  it("全部清空时显示「队列已清空」与「去看已读归档」出口", async () => {
    const setMode = vi.fn(async () => undefined);
    useField.setState({ mode: "intake", intake: [], jobs: [], setMode });
    render(<PaperNav />);
    expect(screen.getByText(/队列已清空/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "去看已读归档" }));
    expect(setMode).toHaveBeenCalledWith("archive");
  });

  it("有作业进行中时不显示清空空态", () => {
    useField.setState({
      mode: "intake",
      intake: [],
      jobs: [
        {
          id: "j1",
          paperId: "p1",
          type: "mineruParse" as const,
          status: "running" as const,
          prompt: null,
          resultJson: null,
          error: null,
          createdAt: "2024-01-01T00:00:00.000Z",
          startedAt: null,
          finishedAt: null,
        },
      ],
    });
    render(<PaperNav />);
    expect(screen.queryByText(/队列已清空/)).toBeNull();
  });
});

describe("PaperNav · 空闲区三类能力配置状态", () => {
  it("无进行中作业时逐行说明解析 / 文献库 / 模型的配置状态并链接设置卡", () => {
    const openSystemCard = vi.fn();
    useField.setState({
      mode: "intake",
      intake: [],
      jobs: [],
      mineru: { ...useField.getState().mineru, configured: true },
      biblio: { ...useField.getState().biblio, email: "" },
      settings: { version: 2, providers: [], usage: {} },
      openSystemCard,
    });
    render(<PaperNav />);
    const panel = document.querySelector(".ef-idle-capabilities")!;
    expect(panel.textContent).toContain("PDF 解析");
    expect(panel.textContent).toContain("本地 CLI");
    expect(panel.textContent).toContain("文献库查询未配置");
    expect(panel.textContent).toContain("AI 补全未配置");

    const buttons = [...panel.querySelectorAll("button")];
    fireEvent.click(buttons[1]!);
    expect(openSystemCard).toHaveBeenLastCalledWith("biblio");
  });

  it("有进行中作业时不渲染能力状态区", () => {
    useField.setState({
      mode: "intake",
      intake: [],
      jobs: [
        {
          id: "j1",
          paperId: "p1",
          type: "mineruParse" as const,
          status: "running" as const,
          prompt: null,
          resultJson: null,
          error: null,
          createdAt: "2024-01-01T00:00:00.000Z",
          startedAt: null,
          finishedAt: null,
        },
      ],
    });
    render(<PaperNav />);
    expect(document.querySelector(".ef-idle-capabilities")).toBeNull();
  });
});

describe("PaperNav · 领域计数不随搜索改写", () => {
  it("搜索过滤列表，阅读进度和本领域论文仍按未过滤领域计算", () => {
    const read = { ...intakeItem("a", null), readingStatus: "read" as const };
    const unread = intakeItem("b", null);
    useField.setState({
      mode: "field",
      selectedDomainId: "d-1",
      papers: [read, unread],
      search: "",
    });
    const { rerender } = render(<PaperNav />);
    expect(document.querySelector(".ef-progress-segments")?.textContent).toBe("未读 1在读 0已读 1");
    expect(document.querySelector(".ef-count")?.textContent).toBe("2 篇");

    useField.setState({ papers: [], search: "没有这篇文章xyz" });
    rerender(<PaperNav />);
    expect(screen.getByText("没有符合条件的论文")).toBeInTheDocument();
    expect(document.querySelector(".ef-progress-segments")?.textContent).toBe("未读 1在读 0已读 1");
    expect(document.querySelector(".ef-count")?.textContent).toBe("2 篇");

    useField.setState({ papers: [read], search: "视觉指令" });
    rerender(<PaperNav />);
    expect(document.querySelector(".ef-progress-segments")?.textContent).toBe("未读 1在读 0已读 1");
    expect(document.querySelector(".ef-count")?.textContent).toBe("2 篇");
  });

  it("空领域提示此领域还没有论文", () => {
    useField.setState({ mode: "field", papers: [], search: "" });
    render(<PaperNav />);
    expect(screen.getByText("还没有论文")).toBeInTheDocument();
  });
});

describe("PaperNav · 批量选择与批量删除", () => {
  it("列表非空时显示批量选择入口，空列表不显示", () => {
    useField.setState({ mode: "field", papers: [intakeItem("a", null)] });
    const { unmount } = render(<PaperNav />);
    expect(screen.getByRole("button", { name: "批量选择论文" })).toBeInTheDocument();
    unmount();

    useField.setState({ papers: [] });
    render(<PaperNav />);
    expect(screen.queryByRole("button", { name: "批量选择论文" })).toBeNull();
  });

  it("点击入口进入批量模式，行变为复选框；Esc 或「退出」退出并清空勾选", () => {
    useField.setState({ mode: "field", papers: [intakeItem("a", null), intakeItem("b", null)] });
    render(<PaperNav />);
    fireEvent.click(screen.getByRole("button", { name: "批量选择论文" }));
    expect(useField.getState().batchMode).toBe(true);
    expect(screen.getByRole("checkbox", { name: "全选" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /论文 a/ })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /论文 b/ })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(useField.getState().batchMode).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "批量选择论文" }));
    useField.getState().toggleCheckedPaper("a");
    fireEvent.click(screen.getByRole("button", { name: "退出" }));
    expect(useField.getState().batchMode).toBe(false);
    expect(useField.getState().checkedPaperIds).toEqual([]);
  });

  it("批量模式下点击行切换勾选，不再打开论文", () => {
    const selectPaper = vi.fn(async () => undefined);
    const toggleCheckedPaper = vi.fn();
    useField.setState({
      mode: "field",
      papers: [intakeItem("a", null)],
      batchMode: true,
      selectPaper,
      toggleCheckedPaper,
    });
    render(<PaperNav />);
    fireEvent.click(screen.getByRole("checkbox", { name: /论文 a/ }));
    expect(toggleCheckedPaper).toHaveBeenCalledWith("a");
    expect(selectPaper).not.toHaveBeenCalled();
  });

  it("只勾了一部分时，全选框显示为部分选中", () => {
    useField.setState({
      mode: "field",
      papers: [intakeItem("a", null), intakeItem("b", null)],
      batchMode: true,
      checkedPaperIds: ["a"],
    });
    render(<PaperNav />);
    expect(screen.getByRole("checkbox", { name: "全选" })).toBePartiallyChecked();
  });

  it("全选在「全部勾选 / 全部清空」间切换", () => {
    useField.setState({
      mode: "field",
      papers: [intakeItem("a", null), intakeItem("b", null)],
      batchMode: true,
    });
    render(<PaperNav />);
    fireEvent.click(screen.getByRole("checkbox", { name: "全选" }));
    expect(useField.getState().checkedPaperIds).toEqual(["a", "b"]);
    fireEvent.click(screen.getByRole("checkbox", { name: "全选" }));
    expect(useField.getState().checkedPaperIds).toEqual([]);
  });

  it("无勾选时删除禁用；有勾选时显示计数并打开确认对话框", () => {
    useField.setState({ mode: "field", papers: [intakeItem("a", null)], batchMode: true });
    const { rerender } = render(<PaperNav />);
    expect(screen.getByRole("button", { name: "删除" })).toBeDisabled();

    useField.setState({ checkedPaperIds: ["a"] });
    rerender(<PaperNav />);
    expect(screen.getByText("已选 1 / 1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    expect(useField.getState().dialog).toBe("delete-checked");
  });
});

describe("PaperNav · 领域标题与批量入口", () => {
  beforeEach(() => {
    useField.setState(useField.getInitialState(), true);
  });

  it("领域标题整行是切换按钮，chevron 只是图标；点击就地展开快捷切换下拉", () => {
    useField.setState({
      mode: "field",
      selectedDomainId: "d-1",
      domains: [
        {
          id: "d-1",
          name: "多模态",
          code: "MM-01",
          summary: "视觉",
          sortOrder: 1,
          createdAt: "2024-01-01T00:00:00.000Z",
        },
        {
          id: "d-2",
          name: "指令对齐",
          code: "AL-02",
          summary: null,
          sortOrder: 2,
          createdAt: "2024-01-02T00:00:00.000Z",
        },
      ],
      papers: [intakeItem("a", null)],
    });
    render(<PaperNav />);
    const picker = screen.getByRole("button", { name: "切换研究领域：多模态" });
    expect(picker).toHaveClass("ef-domain-picker");
    expect(picker.querySelector("h2")).toHaveTextContent("多模态");
    expect(picker.querySelector(".ef-domain-select")).toBeTruthy();
    expect(picker.querySelector("button")).toBeNull();
    // 点击展开快捷下拉：一步切换，不再先进领域选择对话框。
    fireEvent.click(picker);
    expect(screen.getByRole("listbox", { name: "切换研究领域" })).toBeInTheDocument();
    expect(useField.getState().dialog).toBeNull();
  });

  it("批量入口在图标旁显示「批量」", () => {
    useField.setState({ mode: "field", papers: [intakeItem("a", null)] });
    render(<PaperNav />);
    const toggle = screen.getByRole("button", { name: "批量选择论文" });
    expect(toggle).toHaveTextContent("批量");
  });
});

describe("PaperNav · 搜索与添加论文住在列表栏", () => {
  it.each(["field", "archive", "intake"] as const)("%s 模式在列表上方渲染搜索框", (mode) => {
    useField.setState({ mode });
    render(<PaperNav />);
    expect(screen.getByLabelText("搜索论文")).toBeInTheDocument();
  });

  it.each(["field", "intake"] as const)("%s 模式在列表底部提供「添加论文」，点击打开添加对话框", (mode) => {
    useField.setState({ mode });
    render(<PaperNav />);
    fireEvent.click(screen.getByRole("button", { name: /添加论文/ }));
    expect(useField.getState().dialog).toBe("paper");
  });

  it("归档页只列已读论文，不提供「添加论文」", () => {
    useField.setState({ mode: "archive" });
    render(<PaperNav />);
    expect(screen.queryByRole("button", { name: /添加论文/ })).toBeNull();
  });
});

describe("PaperNav · 标已读的 +1 微反馈", () => {
  it("readPulse 置位时：领域进度条与已读计数挂上脉冲类", () => {
    useField.setState({ mode: "field", papers: [intakeItem("p1", null), intakeItem("p2", null)], readPulse: 1 });
    render(<PaperNav />);
    expect(document.querySelector(".ef-progress")).toHaveClass("is-read-pulse");
    expect(document.querySelector(".ef-progress-segments .seg-read")).toHaveClass("is-read-pulse");
  });

  it("无脉冲时进度条不带脉冲类", () => {
    useField.setState({ mode: "field", papers: [intakeItem("p1", null)] });
    render(<PaperNav />);
    expect(document.querySelector(".ef-progress")).not.toHaveClass("is-read-pulse");
  });
});

describe("PaperNav · 搜索残留横幅与零命中清空", () => {
  it("切领域后旧词仍在过滤时显示横幅与一键清空；直接搜索不显示", async () => {
    useField.setState({
      mode: "field",
      selectedDomainId: "d-2",
      papers: [intakeItem("a", null)],
      search: "旧词",
      searchCarried: true,
    });
    render(<PaperNav />);
    const banner = screen.getByText(/「旧词」/);
    expect(banner).toBeInTheDocument();

    const clear = within(banner.closest(".ef-search-carry")!).getByRole("button", { name: "清空搜索" });
    fireEvent.click(clear);
    await waitFor(() => expect(useField.getState().search).toBe(""));

    useField.setState({ searchCarried: false });
    expect(screen.queryByText(/已切换领域/)).toBeNull();
  });

  it("零命中时无残留横幅也给「清空搜索查看全部」出口", async () => {
    useField.setState({
      mode: "field",
      selectedDomainId: "d-1",
      papers: [],
      search: "不存在的词",
      searchCarried: false,
    });
    render(<PaperNav />);
    expect(screen.getByText("没有符合条件的论文")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "清空搜索查看全部" }));
    await waitFor(() => expect(useField.getState().search).toBe(""));
  });
});

describe("PaperNav · INTAKE 标题待确认集中校对", () => {
  function fileTitleItem(id: string): PaperListItem {
    return {
      ...intakeItem(id, null),
      title: `${id}-filename-title`,
      fieldSources: { title: "file" },
    };
  }

  it("列出标题仍是文件名的论文，可重查著录与编辑标题", async () => {
    const runRefreshLinks = vi.fn(async () => undefined);
    useField.setState({
      mode: "intake",
      intake: [fileTitleItem("a"), intakeItem("b", null)],
      runRefreshLinks,
    });
    render(<PaperNav />);
    expect(screen.getByText("标题待确认 · 1 篇")).toBeInTheDocument();
    // 同名标题也会出现在上方论文列表里：把断言限定在校对区容器内
    const section = document.querySelector(".ef-import-retry.is-title-review")!;
    expect(section.textContent).toContain("a-filename-title");

    fireEvent.click(screen.getByRole("button", { name: "重查著录" }));
    expect(runRefreshLinks).toHaveBeenCalledWith("a");
  });

  it("没有这类论文时不显示区块", () => {
    useField.setState({ mode: "intake", intake: [intakeItem("b", null)] });
    render(<PaperNav />);
    expect(screen.queryByText(/标题待确认/)).toBeNull();
  });
});

describe("PaperNav · 批量导入小结卡", () => {
  const summary = {
    created: 2,
    skipped: 1,
    failed: [
      { name: "bad.pdf", path: "/x/bad.pdf", domainId: "d-1", message: "磁盘已满" },
    ],
    at: 1_700_000_000_000,
  };

  it("现场页与入库页显示小结：成功/跳过/失败与原因，可整批重试、可关闭", async () => {
    const retryImportFailures = vi.fn(async () => undefined);
    useField.setState({
      mode: "field",
      importSummary: summary,
      retryImportFailures,
    });
    const { unmount } = render(<PaperNav />);
    const card = document.querySelector(".ef-import-summary")!;
    expect(card.textContent).toContain("导入小结 · 成功 2 篇");
    expect(card.textContent).toContain("跳过 1 篇（已在库中）");
    expect(card.textContent).toContain("失败 1 篇");

    expect(screen.getByText("bad.pdf")).toBeInTheDocument();
    expect(screen.getByText("磁盘已满")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "仅重试失败篇" }));
    expect(retryImportFailures).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "关闭导入小结" }));
    expect(useField.getState().importSummary).toBeNull();
    unmount();
  });

  it("无小结时不显示区块；归档页不显示", () => {
    useField.setState({ mode: "intake", importSummary: null });
    const { unmount } = render(<PaperNav />);
    expect(screen.queryByText(/导入小结/)).toBeNull();
    unmount();

    useField.setState({ mode: "archive", importSummary: summary });
    render(<PaperNav />);
    expect(screen.queryByText(/导入小结/)).toBeNull();
  });
});

describe("PaperNav · 批量工具栏扩展（移动 / 标状态 / 标签 / 入库作业）", () => {
  it("批量模式提供移动、标为已读、标为在读、标签与删除；点击走对应动作或对话框", () => {
    const setCheckedReadingStatus = vi.fn(async () => undefined);
    useField.setState({
      mode: "field",
      papers: [intakeItem("a", null), intakeItem("b", null)],
      batchMode: true,
      checkedPaperIds: ["a"],
      setCheckedReadingStatus,
    });
    render(<PaperNav />);

    fireEvent.click(screen.getByRole("button", { name: "移动到领域" }));
    expect(useField.getState().dialog).toBe("move-checked");
    expect(useField.getState().dialogPaperIds).toEqual(["a"]);

    fireEvent.click(screen.getByRole("button", { name: "标为已读" }));
    expect(setCheckedReadingStatus).toHaveBeenCalledWith("read");
    fireEvent.click(screen.getByRole("button", { name: "标为在读" }));
    expect(setCheckedReadingStatus).toHaveBeenCalledWith("reading");

    fireEvent.click(screen.getByRole("button", { name: "标签…" }));
    expect(useField.getState().dialog).toBe("tag-checked");

    expect(screen.getByRole("button", { name: "删除" })).toBeInTheDocument();
  });

  it("无勾选时新动作与删除一样禁用", () => {
    useField.setState({
      mode: "field",
      papers: [intakeItem("a", null)],
      batchMode: true,
      checkedPaperIds: [],
    });
    render(<PaperNav />);
    expect(screen.getByRole("button", { name: "移动到领域" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "标为已读" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "标签…" })).toBeDisabled();
  });

  it("入库页批量工具栏额外提供「解析选中」「补全选中」；阅读页不提供", () => {
    const retryMineruPapers = vi.fn(async () => undefined);
    const retryFailedMetaJobs = vi.fn(async () => undefined);
    useField.setState({
      mode: "intake",
      intake: [intakeItem("a", "error")],
      batchMode: true,
      checkedPaperIds: ["a"],
      retryMineruPapers,
      retryFailedMetaJobs,
    });
    const { unmount } = render(<PaperNav />);
    fireEvent.click(screen.getByRole("button", { name: "解析选中" }));
    expect(retryMineruPapers).toHaveBeenCalledWith(["a"]);
    fireEvent.click(screen.getByRole("button", { name: "补全选中" }));
    expect(retryFailedMetaJobs).toHaveBeenCalledWith(["a"]);
    unmount();

    useField.setState({ mode: "field", papers: [intakeItem("a", null)], intake: [] });
    render(<PaperNav />);
    expect(screen.queryByRole("button", { name: "解析选中" })).toBeNull();
    expect(screen.queryByRole("button", { name: "补全选中" })).toBeNull();
  });
});

describe("PaperNav · 上次阅读一键续读", () => {
  it("显示领域内最近标记已读的论文（标题 + 日期），点击直达续读", () => {
    const selectPaper = vi.fn(async () => undefined);
    const older = { ...intakeItem("old", null), readingStatus: "read" as const, readAt: "2024-09-01T00:00:00.000Z", title: "Older Paper" };
    const newer = { ...intakeItem("new", null), readingStatus: "read" as const, readAt: "2024-10-05T00:00:00.000Z", title: "Newer Paper" };
    useField.setState({
      mode: "field",
      selectedDomainId: "d-1",
      papers: [older, newer, intakeItem("u", null)],
      selectPaper,
    });
    render(<PaperNav />);
    const lastRead = screen.getByRole("button", { name: /继续阅读/ });
    expect(lastRead.textContent).toContain("Newer Paper");
    fireEvent.click(lastRead);
    expect(selectPaper).toHaveBeenCalledWith("new");
  });

  it("领域内没有已读论文时不显示该行", () => {
    useField.setState({ mode: "field", selectedDomainId: "d-1", papers: [intakeItem("a", null)] });
    render(<PaperNav />);
    expect(screen.queryByRole("button", { name: /继续阅读/ })).toBeNull();
  });
});

describe("PaperNav · 领域关键问题提示", () => {
  it("领域设置了关键问题时在领域头显示一句话提示", () => {
    useField.setState({
      mode: "field",
      selectedDomainId: "d-1",
      domains: [
        {
          id: "d-1",
          name: "多模态",
          code: "MM-01",
          summary: null,
          keyQuestion: "视觉与语言在哪个粒度上对齐最有效？",
          sortOrder: 1,
          createdAt: "2024-01-01T00:00:00.000Z",
        },
      ],
    });
    render(<PaperNav />);
    expect(screen.getByText(/视觉与语言在哪个粒度上对齐最有效/)).toBeInTheDocument();
  });

  it("未设置时不显示提示行", () => {
    useField.setState({
      mode: "field",
      selectedDomainId: "d-1",
      domains: [
        { id: "d-1", name: "多模态", code: "MM-01", summary: null, sortOrder: 1, createdAt: "2024-01-01T00:00:00.000Z" },
      ],
    });
    render(<PaperNav />);
    expect(screen.queryByText("关键问题")).toBeNull();
  });
});

describe("PaperNav · 领域强调色归组", () => {
  it("领域设置强调色时导航头挂上对应 CSS 变量", () => {
    useField.setState({
      mode: "field",
      selectedDomainId: "d-1",
      domains: [
        { id: "d-1", name: "多模态", code: "MM-01", summary: null, accent: "teal", sortOrder: 1, createdAt: "2024-01-01T00:00:00.000Z" },
      ],
      papers: [intakeItem("a", null)],
    });
    render(<PaperNav />);
    expect(document.querySelector(".ef-nav-head")?.getAttribute("style")).toContain("--pf-domain-accent: var(--pf-accent-teal)");
  });

  it("未设置时不挂变量（回落默认墨色）", () => {
    useField.setState({
      mode: "field",
      selectedDomainId: "d-1",
      domains: [
        { id: "d-1", name: "多模态", code: "MM-01", summary: null, sortOrder: 1, createdAt: "2024-01-01T00:00:00.000Z" },
      ],
      papers: [intakeItem("a", null)],
    });
    render(<PaperNav />);
    expect(document.querySelector(".ef-nav-head")?.getAttribute("style") ?? "").not.toContain("--pf-domain-accent");
  });
});

describe("PaperNav · 恢复领域现场提示", () => {
  it("恢复了该领域上次的搜索词时显示提示行，点「清空条件」清掉搜索并撤销提示", async () => {
    const setSearch = vi.fn(async () => undefined);
    useField.setState({
      mode: "field",
      selectedDomainId: "d-1",
      search: "clip",
      restoredSearchFor: "d-1",
      setSearch,
    });
    render(<PaperNav />);
    expect(screen.getByText(/已恢复搜索「clip」/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "清空条件" }));
    expect(setSearch).toHaveBeenCalledWith("");
    expect(useField.getState().restoredSearchFor).toBeNull();
  });

  it("提示只对当前领域显示；其他领域不显示", () => {
    useField.setState({ mode: "field", selectedDomainId: "d-2", search: "clip", restoredSearchFor: "d-1" });
    render(<PaperNav />);
    expect(screen.queryByText(/已恢复搜索「clip」/)).toBeNull();
  });
});

describe("PaperNav · 领域头进度三段化与本周新增", () => {
  function iso(daysAgo: number): string {
    return new Date(Date.now() - daysAgo * 86400000).toISOString();
  }

  it("显示 未读/在读/已读 三段计数与本周新增 N 篇", () => {
    const fresh = { ...intakeItem("f", null), createdAt: iso(1) };
    const reading = { ...intakeItem("r", null), readingStatus: "reading" as const, createdAt: iso(20) };
    const read = { ...intakeItem("d", null), readingStatus: "read" as const, createdAt: iso(30) };
    useField.setState({
      mode: "field",
      selectedDomainId: "d-1",
      papers: [fresh, reading, read],
    });
    render(<PaperNav />);
    const segments = document.querySelector(".ef-progress-segments");
    expect(segments?.getAttribute("aria-label")).toBe("未读 1 篇，在读 1 篇，已读 1 篇");
    expect(segments?.textContent).toContain("未读 1");
    expect(segments?.textContent).toContain("在读 1");
    expect(segments?.textContent).toContain("已读 1");
    expect(screen.getByText("本周新增 1 篇")).toBeInTheDocument();
  });

  it("没有本周新增时不显示活跃度行", () => {
    const old = { ...intakeItem("o", null), createdAt: iso(30) };
    useField.setState({ mode: "field", selectedDomainId: "d-1", papers: [old] });
    render(<PaperNav />);
    expect(screen.queryByText(/本周新增/)).toBeNull();
    expect(document.querySelector(".ef-progress-segments")?.textContent).toContain("未读 1");
  });
});


describe("PaperNav · 批量补全空白信息", () => {
  it("勾选多篇后点「补全空白信息」：复用 AI 队列逐篇执行（retryFailedMetaJobs 收勾选集）", () => {
    const retryFailedMetaJobs = vi.fn(async () => undefined);
    useField.setState({
      mode: "field",
      papers: [intakeItem("a", null), intakeItem("b", null), intakeItem("c", null)],
      batchMode: true,
      checkedPaperIds: ["a", "c"],
      retryFailedMetaJobs,
    });
    render(<PaperNav />);
    const button = screen.getByRole("button", { name: /补全空白信息/ });
    expect(button.getAttribute("data-tip")).toContain("只补空白字段");
    fireEvent.click(button);
    expect(retryFailedMetaJobs).toHaveBeenCalledWith(["a", "c"]);
  });

  it("未勾选任何论文时按钮禁用", () => {
    const retryFailedMetaJobs = vi.fn(async () => undefined);
    useField.setState({
      mode: "field",
      papers: [intakeItem("a", null)],
      batchMode: true,
      checkedPaperIds: [],
      retryFailedMetaJobs,
    });
    render(<PaperNav />);
    expect(screen.getByRole("button", { name: /补全空白信息/ })).toBeDisabled();
    expect(retryFailedMetaJobs).not.toHaveBeenCalled();
  });
});

describe("PaperNav · ↑↓ 选中的论文滚进列表可视区", () => {
  it("只有 ↑↓ 会带动列表；直接选中不动，免得盖掉恢复的列表位置", async () => {
    const scrolled: string[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.querySelector("h3")?.textContent ?? "");
    };
    try {
      vi.spyOn(repo, "getPaper").mockResolvedValue(null);
      useField.setState({
        mode: "intake",
        intake: [intakeItem("a", null), intakeItem("b", null), intakeItem("c", null)],
        selectedPaperId: "a",
      });
      render(<PaperNav />);
      await act(() => useField.getState().selectPaper("c"));
      expect(scrolled).toEqual([]);
      await act(() => useField.getState().navigatePapers(-1));
      expect(scrolled).toEqual(["论文 b"]);
      expect(useField.getState().revealPaperId).toBeNull();
    } finally {
      vi.restoreAllMocks();
      if (original) Element.prototype.scrollIntoView = original;
      else delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
  });
});
