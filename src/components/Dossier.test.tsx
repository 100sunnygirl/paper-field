import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { trackJob } from "../lib/activity";
import { setContextFolded } from "../lib/contextFold";
import { listReReads } from "../lib/reReads";
import { NOTE_HINT_QUESTIONS } from "../lib/noteHints";
import { NOTE_DISPLAY_ORDER, type NoteKind, type PaperDetail } from "../lib/types";
import { useField } from "../store";
import { ReadingStage } from "./Dossier";

function paper(filled: Partial<Record<NoteKind, string>>, abstract = "An abstract."): PaperDetail {
  const notes = Object.fromEntries(
    NOTE_DISPLAY_ORDER.map((kind) => [
      kind,
      { id: `n-${kind}`, paperId: "p1", kind, content: filled[kind] ?? "", source: "manual", userEdited: false },
    ]),
  ) as PaperDetail["notes"];
  return {
    id: "p1",
    domainId: "d1",
    title: "Visual Instruction Tuning",
    titleZh: null,
    abstract,
    year: 2023,
    venue: null,
    doi: null,
    arxivId: null,
    pdfUrl: null,
    pdfPath: null,
    codeUrl: null,
    codeOpenSource: "unknown",
    projectPage: null,
    readingStatus: "unread",
    readAt: null,
    createdAt: "2024-01-01T00:00:00.000Z",
    authors: [],
    notes,
    domain: { id: "d1", name: "多模态", code: "MM-01", summary: null, sortOrder: 0, createdAt: "2024-01-01T00:00:00.000Z" },
    parsedMarkdown: "",
  } as unknown as PaperDetail;
}

function renderStage() {
  return render(
    <ReadingStage
      focus={false}
      onToggleFocus={() => {}}
      listOpen={false}
      onToggleList={() => {}}
      contextOpen={false}
      onToggleContext={() => {}}
    />,
  );
}

beforeAll(() => {
  // jsdom 没有 IntersectionObserver / matchMedia；目录高亮与平滑滚动不在本测试范围。
  globalThis.IntersectionObserver ??= class {
    observe() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  window.matchMedia ??= (() => ({ matches: true })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollIntoView ??= () => {};
});

beforeEach(() => {
  useField.setState(useField.getInitialState(), true);
  localStorage.removeItem("paper-field.reading-spot");
});

describe("ReadingStage · 笔记与论文信息的入口不重复", () => {
  it("工具条不再有「写笔记」；笔记只在各自的块里就地编辑", () => {
    useField.setState({ mode: "field", paper: paper({ summary: "已写的总结" }) });
    renderStage();
    expect(screen.queryByRole("button", { name: "写笔记" })).toBeNull();
    // 有内容的块显示「编辑」，空块本身是「写…」入口，不再同时挂「编辑」。
    expect(screen.getByRole("button", { name: "编辑总结" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "编辑亮点" })).toBeNull();
    expect(screen.getByRole("button", { name: "写亮点" })).toBeInTheDocument();
  });

  it("点击空块的「写…」在原位打开该块的编辑框", () => {
    const setNoteDraft = vi.fn();
    useField.setState({ mode: "field", paper: paper({}), setNoteDraft });
    renderStage();
    fireEvent.click(screen.getByRole("button", { name: "写不足" }));
    expect(setNoteDraft).toHaveBeenCalledWith("p1", "weaknesses", "");
  });

  it("「更多操作」里的编辑论文信息写明改的是题录，不是笔记", () => {
    useField.setState({ mode: "field", paper: paper({}) });
    renderStage();
    fireEvent.click(screen.getByRole("button", { name: "更多操作" }));
    expect(screen.getByRole("button", { name: /编辑论文信息\s*标题、作者、摘要、PDF 与链接/ })).toBeInTheDocument();
  });

  it("文件名徽章紧挨标题，但不写进标题文本", () => {
    const row = paper({});
    row.title = "smoke";
    row.fieldSources = { title: "file" };
    useField.setState({ mode: "field", paper: row });
    renderStage();
    expect(document.getElementById("paper-title")?.textContent).toBe("smoke");
    expect(screen.getByText("文件名")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "认领标题" })).toBeInTheDocument();
  });

  it("摘要为空时直接给出编辑论文信息的入口", () => {
    useField.setState({ mode: "field", paper: paper({}, "") });
    renderStage();
    expect(screen.getByText(/摘要属于论文信息，不是笔记/)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "编辑论文信息" })[0]);
    expect(useField.getState().dialog).toBe("edit-paper");
  });
});

describe("ReadingStage · 专注模式极简翻页条", () => {
  function listItem(id: string) {
    return { id, title: `论文 ${id}`, domainId: "d1" } as never;
  }

  function renderFocusStage() {
    return render(
      <ReadingStage
        focus
        onToggleFocus={() => {}}
        listOpen={false}
        onToggleList={() => {}}
        contextOpen={false}
        onToggleContext={() => {}}
      />,
    );
  }

  it("专注模式显示翻页条：上一篇 / 位置 / 标已读 / 下一篇", () => {
    useField.setState({
      mode: "field",
      paper: paper({}),
      selectedPaperId: "p1",
      papers: [listItem("p0"), listItem("p1"), listItem("p2")],
    });
    renderFocusStage();
    const pager = screen.getByRole("navigation", { name: "专注模式翻页" });
    expect(pager).toBeInTheDocument();
    expect(within(pager).getByText("2 / 3")).toBeInTheDocument();
    // 第 2 / 3 篇：两侧都可翻
    expect(within(pager).getByRole("button", { name: "上一篇论文" })).toBeEnabled();
    expect(within(pager).getByRole("button", { name: "下一篇论文" })).toBeEnabled();
  });

  it("翻页按钮走 navigatePapers，标已读走 markRead（只有用户能标）", () => {
    const navigatePapers = vi.fn(async () => undefined);
    const markRead = vi.fn(async () => undefined);
    useField.setState({
      mode: "field",
      paper: paper({}),
      selectedPaperId: "p1",
      papers: [listItem("p0"), listItem("p1"), listItem("p2")],
      navigatePapers,
      markRead,
    });
    renderFocusStage();
    fireEvent.click(screen.getByRole("button", { name: "下一篇论文" }));
    expect(navigatePapers).toHaveBeenCalledWith(1);
    fireEvent.click(screen.getByRole("button", { name: "上一篇论文" }));
    expect(navigatePapers).toHaveBeenCalledWith(-1);
    fireEvent.click(screen.getByRole("button", { name: "标已读" }));
    expect(markRead).toHaveBeenCalledWith("p1");
  });

  it("第一篇时上一篇禁用；已读的论文标已读变为禁用的「已读」", () => {
    const read = paper({});
    (read as { readingStatus: "read" }).readingStatus = "read";
    useField.setState({
      mode: "field",
      paper: read,
      selectedPaperId: "p1",
      papers: [listItem("p1"), listItem("p2")],
    });
    renderFocusStage();
    expect(screen.getByRole("button", { name: "上一篇论文" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "已读" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "下一篇论文" })).toBeEnabled();
  });

  it("非专注模式不渲染翻页条", () => {
    useField.setState({ mode: "field", paper: paper({}), papers: [listItem("p1")] });
    renderStage();
    expect(screen.queryByRole("navigation", { name: "专注模式翻页" })).toBeNull();
  });
});

describe("ReadingStage · 按论文记忆阅读位置与现场", () => {
  it("重新打开：恢复滚动位置、目录高亮该节、展开解析全文并出现浮标", async () => {
    localStorage.setItem(
      "paper-field.reading-spot",
      JSON.stringify({ p1: { top: 320, section: "note-highlights", fulltextOpen: true, at: Date.now() - 1000 } }),
    );
    useField.setState({ mode: "field", paper: paper({ summary: "已写" }), selectedPaperId: "p1" });
    renderStage();
    await waitFor(() => expect(document.getElementById("read-scroll")?.scrollTop).toBe(320));
    expect(screen.getByText(/已回到上次阅读位置/)).toBeInTheDocument();
    expect(document.getElementById("fulltext")).toHaveAttribute("open");
    // 目录高亮恢复到离开时的小节
    expect(document.querySelector('.ef-toc a[href="#note-highlights"]')).toHaveClass("is-active");
    // 回到顶部收起浮标并把滚动归零
    fireEvent.click(screen.getByRole("button", { name: "回到顶部" }));
    expect(document.getElementById("read-scroll")?.scrollTop).toBe(0);
    expect(screen.queryByText(/已回到上次阅读位置/)).toBeNull();
  });

  it("没有现场记录时不显示浮标、不滚动", async () => {
    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1" });
    renderStage();
    expect(screen.queryByText(/已回到上次阅读位置/)).toBeNull();
    expect(document.getElementById("read-scroll")?.scrollTop).toBe(0);
  });

  it("滚动时节流写入现场（含所在小节与全文展开状态）", async () => {
    useField.setState({ mode: "field", paper: paper({ summary: "已写" }), selectedPaperId: "p1" });
    renderStage();
    const root = document.getElementById("read-scroll")!;
    root.scrollTop = 480;
    fireEvent.scroll(root);
    await waitFor(() => {
      const saved = JSON.parse(localStorage.getItem("paper-field.reading-spot")!) as { p1: { top: number } };
      expect(saved.p1.top).toBe(480);
    });
    // 节流：400ms 内的第二次滚动不落盘
    root.scrollTop = 100;
    fireEvent.scroll(root);
    const saved = JSON.parse(localStorage.getItem("paper-field.reading-spot")!) as { p1: { top: number } };
    expect(saved.p1.top).toBe(480);
  });

  it("卸载（切论文 / 离开阅读页）时兜底保存最后的现场", async () => {
    useField.setState({ mode: "field", paper: paper({ summary: "内容" }), selectedPaperId: "p1" });
    const { unmount } = renderStage();
    const root = document.getElementById("read-scroll")!;
    root.scrollTop = 640;
    fireEvent.scroll(root);
    await waitFor(() => {
      const saved = JSON.parse(localStorage.getItem("paper-field.reading-spot")!) as { p1: { top: number } };
      expect(saved.p1.top).toBe(640);
    });
    // 之后又滚了一段但没触发新的落盘（节流窗口内）：卸载时兜底存最后一次位置
    root.scrollTop = 900;
    unmount();
    const saved = JSON.parse(localStorage.getItem("paper-field.reading-spot")!) as { p1: { top: number } };
    expect(saved.p1.top).toBe(900);
  });
});

describe("ReadingStage · 资料栏折叠记忆与标识符一键复制", () => {
  function richPaper(): PaperDetail {
    const base = paper({});
    return {
      ...base,
      arxivId: "2103.00020",
      doi: "10.5555/12345678",
      authors: [
        { id: "a1", name: "甲作者", affiliation: "MIT", lab: "Lab M", isCorresponding: false },
        { id: "a2", name: "乙作者", affiliation: null, lab: null, isCorresponding: true },
      ] as PaperDetail["authors"],
    } as PaperDetail;
  }

  let writeText: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    localStorage.removeItem("paper-field.context-fold");
    writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  });

  it("折叠资料与链接：内容收起、偏好写进本机 localStorage，展开恢复", () => {
    useField.setState({ mode: "field", paper: richPaper(), selectedPaperId: "p1" });
    renderStage();
    expect(screen.getByText("未提供代码仓库")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "折叠资料与链接" }));
    expect(screen.queryByText("未提供代码仓库")).toBeNull();
    expect(JSON.parse(localStorage.getItem("paper-field.context-fold")!).links).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "展开资料与链接" }));
    expect(screen.getByText("未提供代码仓库")).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("paper-field.context-fold")!).links).toBe(false);
  });

  it("重新挂载按本机偏好恢复折叠（本页目录）", () => {
    // 直接走 contextFold 外部 store（localStorage 写穿在 lib 测试里覆盖）
    setContextFolded("toc", true);
    useField.setState({ mode: "field", paper: richPaper(), selectedPaperId: "p1" });
    renderStage();
    expect(screen.queryByRole("navigation", { name: "本页目录" })).toBeNull();
    expect(screen.getByRole("button", { name: "展开本页目录" })).toHaveAttribute("aria-expanded", "false");
    // 其他区块不受影响
    expect(screen.getByText("未提供代码仓库")).toBeInTheDocument();
    setContextFolded("toc", false);
  });

  it("arXiv / DOI / 作者名单一键复制到剪贴板并给出提示", async () => {
    useField.setState({ mode: "field", paper: richPaper(), selectedPaperId: "p1" });
    renderStage();
    fireEvent.click(screen.getByRole("button", { name: "复制 arXiv 编号" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("2103.00020"));
    expect(useField.getState().flash?.text).toBe("已复制arXiv 编号。");

    fireEvent.click(screen.getByRole("button", { name: "复制 DOI" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("10.5555/12345678"));

    fireEvent.click(screen.getByRole("button", { name: "复制作者名单" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("甲作者, 乙作者"));
    expect(useField.getState().flash?.text).toBe("已复制作者名单。");
  });

  it("剪贴板不可用时降级提示，不抛错", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn(async () => Promise.reject(new Error("denied"))) },
      configurable: true,
    });
    useField.setState({ mode: "field", paper: richPaper(), selectedPaperId: "p1" });
    renderStage();
    fireEvent.click(screen.getByRole("button", { name: "复制 DOI" }));
    await waitFor(() => expect(useField.getState().flash?.tone).toBe("warn"));
    expect(useField.getState().flash?.text).toContain("复制失败");
  });
});

describe("ReadingStage · 正文阅读外观（A−/A+、行宽）", () => {
  function stageStyle(): CSSStyleDeclaration {
    return document.getElementById("stage")!.style;
  }

  beforeEach(() => {
    localStorage.removeItem("paper-field.read-appearance");
  });

  it("默认标准字号与行宽（缩放变量为 1）", () => {
    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1" });
    renderStage();
    expect(stageStyle().getPropertyValue("--pf-read-scale")).toBe("1");
    expect(stageStyle().getPropertyValue("--pf-read-width-scale")).toBe("1");
  });

  it("A+ 增大字号：舞台变量与本篇覆盖一起更新，A− 边界禁用", () => {
    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1" });
    renderStage();
    fireEvent.click(screen.getByRole("button", { name: "增大正文字号" }));
    expect(stageStyle().getPropertyValue("--pf-read-scale")).toBe("1.1");
    const persisted = JSON.parse(localStorage.getItem("paper-field.read-appearance")!) as {
      papers: Record<string, { fontStep: number }>;
    };
    expect(persisted.papers.p1.fontStep).toBe(3);
    // 调过之后出现「恢复默认」
    expect(screen.getByRole("button", { name: "恢复默认" })).toBeInTheDocument();
    // 顶格后 A+ 禁用；连续 A− 回到 0 后 A− 禁用
    fireEvent.click(screen.getByRole("button", { name: "增大正文字号" }));
    expect(screen.getByRole("button", { name: "增大正文字号" })).toBeDisabled();
    for (let i = 0; i < 4; i += 1) fireEvent.click(screen.getByRole("button", { name: "减小正文字号" }));
    expect(screen.getByRole("button", { name: "减小正文字号" })).toBeDisabled();
    expect(stageStyle().getPropertyValue("--pf-read-scale")).toBe("0.85");
  });

  it("行宽三段切换与「应用到所有论文」", () => {
    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1" });
    renderStage();
    const group = screen.getByRole("group", { name: "正文行宽" });
    fireEvent.click(within(group).getByRole("button", { name: "宽" }));
    expect(stageStyle().getPropertyValue("--pf-read-width-scale")).toBe("1.2");
    expect(within(group).getByRole("button", { name: "宽" })).toHaveAttribute("aria-pressed", "true");
    // 应用到所有论文：本机默认更新；恢复本篇默认后仍是大字号宽行（因为默认已变）
    fireEvent.click(screen.getByRole("button", { name: "应用到所有论文" }));
    fireEvent.click(screen.getByRole("button", { name: "恢复默认" }));
    expect(stageStyle().getPropertyValue("--pf-read-width-scale")).toBe("1.2");
    const persisted = JSON.parse(localStorage.getItem("paper-field.read-appearance")!) as {
      default: { width: string };
      papers: Record<string, unknown>;
    };
    expect(persisted.default.width).toBe("wide");
    expect(persisted.papers.p1).toBeUndefined();
  });
});

describe("ReadingStage · 资料栏「解析状态小卡」", () => {
  function parseCard() {
    return screen.getByRole("group", { name: "解析状态" }) as HTMLElement;
  }

  it("完成态：状态 / 上次用的源合并在一张小卡里", () => {
    const parsed = {
      ...paper({}),
      pdfPath: "/library/a.pdf",
      mineruStatus: "done",
      mineruProvider: "api",
      parsedMarkdown: "# 全文",
    } as PaperDetail;
    useField.setState({ mode: "field", paper: parsed, selectedPaperId: "p1" });
    renderStage();
    const card = parseCard();
    expect(within(card).getByText("已完成")).toBeInTheDocument();
    expect(within(card).getByText(/上次用 官方 API/)).toBeInTheDocument();
  });

  it("失败态：失败原因 + 下次将用的源 + 两个修复动作（重新解析 / 去设置测试连接）", () => {
    const failed = {
      ...paper({}),
      pdfPath: "/library/a.pdf",
      mineruStatus: "error",
      mineruProvider: "api",
      mineruError: "mineru.net 返回 -60018：当日额度已用尽",
    } as PaperDetail;
    const retryMineru = vi.fn(async () => undefined);
    const openSystemCard = vi.fn();
    useField.setState({
      mode: "field",
      paper: failed,
      selectedPaperId: "p1",
      retryMineru,
      openSystemCard,
      mineru: { ...useField.getState().mineru, local: { enabled: true, socketPath: "~/.mineru/doclib.sock" }, configured: true },
      effectiveProvider: "local",
    });
    renderStage();
    const card = parseCard();
    expect(within(card).getByText("解析失败")).toBeInTheDocument();
    expect(within(card).getByText(/-60018/)).toBeInTheDocument();
    expect(within(card).getByText(/下次将用：本地 CLI（按回退顺序重选）/)).toBeInTheDocument();
    fireEvent.click(within(card).getByRole("button", { name: "重新解析" }));
    expect(retryMineru).toHaveBeenCalledWith("p1");
    fireEvent.click(within(card).getByRole("button", { name: /去设置测试连接/ }));
    expect(openSystemCard).toHaveBeenCalledWith("mineru");
  });

  it("失败但全部源未通过探测：说明先测试连接，不再假装有下次源", () => {
    const failed = {
      ...paper({}),
      pdfPath: "/library/a.pdf",
      mineruStatus: "error",
      mineruError: "连接超时",
    } as PaperDetail;
    useField.setState({
      mode: "field",
      paper: failed,
      selectedPaperId: "p1",
      mineru: { ...useField.getState().mineru, local: { enabled: true, socketPath: "~/.mineru/doclib.sock" }, configured: true },
      effectiveProvider: null,
    });
    renderStage();
    expect(within(parseCard()).getByText(/按回退顺序重选（当前探测均未通过，可先测试连接）/)).toBeInTheDocument();
  });

  it("无 PDF 的论文不渲染小卡", () => {
    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1" });
    renderStage();
    expect(screen.queryByRole("group", { name: "解析状态" })).toBeNull();
  });
});

describe("ReadingStage · 解析中原位进度", () => {
  it("解析中：小卡显示阶段与页进度（与作业面板同源），可直达面板", () => {
    const parsing = {
      ...paper({}),
      pdfPath: "/library/a.pdf",
      mineruStatus: "parsing",
    } as PaperDetail;
    useField.setState({ mode: "field", paper: parsing, selectedPaperId: "p1" });
    // 模拟活动实况：该论文有解析作业在「解析」阶段、官方 API 回报页进度。
    trackJob("job-1", "p1", "parse", { provider: "api", pages: { done: 6, total: 24 } });
    useField.setState({ jobs: [{ id: "job-1", paperId: "p1", type: "mineruParse", status: "running", prompt: null, resultJson: null, error: null, createdAt: "2026-10-01T00:00:00Z", startedAt: null, finishedAt: null }] });
    renderStage();
    const card = screen.getByRole("group", { name: "解析状态" });
    expect(within(card).getByText(/正在解析…/)).toBeInTheDocument();
    expect(within(card).getByText(/第 6 \/ 24 页/)).toBeInTheDocument();
    expect(within(card).getByText(/官方 API/)).toBeInTheDocument();
    fireEvent.click(within(card).getByRole("button", { name: "查看作业面板" }));
    expect(useField.getState().jobsOpen).toBe(true);
  });

  it("不在解析中：不显示原位进度行", () => {
    const done = { ...paper({}), pdfPath: "/library/a.pdf", mineruStatus: "done" } as PaperDetail;
    useField.setState({ mode: "field", paper: done, selectedPaperId: "p1" });
    renderStage();
    expect(screen.queryByText(/正在解析…/)).toBeNull();
  });
});

describe("ReadingStage · 资料栏「本篇状态卡」", () => {
  function completePaper(filled: Partial<Record<NoteKind, string>>): PaperDetail {
    const base = paper(filled);
    return {
      ...base,
      year: 2021,
      venue: "ICLR",
      doi: "10.5555/12345678",
      authors: [{ id: "a1", name: "甲作者", affiliation: null, lab: null, isCorresponding: false }] as PaperDetail["authors"],
      pdfPath: "/library/a.pdf",
      parsedMarkdown: "# 全文\n\n一段正文。",
    } as PaperDetail;
  }

  function card() {
    return screen.getByRole("region", { name: "本篇状态" });
  }

  it("无 PDF 的论文：解析显示「未关联 PDF」，下一步「关联 PDF」打开编辑论文信息", () => {
    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1" });
    renderStage();
    expect(within(card()).getByText("未关联 PDF")).toBeInTheDocument();
    expect(within(card()).getByText("0 / 5")).toBeInTheDocument();
    fireEvent.click(within(card()).getByRole("button", { name: "关联 PDF" }));
    expect(useField.getState().dialog).toBe("edit-paper");
  });

  it("著录缺项且未配置 AI：下一步「补著录信息」，提示缺几项", () => {
    // 已解析但著录不全（摘要/年份有，出处/标识符/作者缺 → 2/5）
    const parsed = { ...paper({}), pdfPath: "/library/a.pdf", parsedMarkdown: "# 全文\n\n正文。" } as PaperDetail;
    useField.setState({ mode: "field", paper: parsed, selectedPaperId: "p1" });
    renderStage();
    expect(within(card()).getByText("2 / 5")).toBeInTheDocument();
    fireEvent.click(within(card()).getByRole("button", { name: "补著录信息" }));
    expect(useField.getState().dialog).toBe("edit-paper");
    expect(within(card()).getByText(/著录还缺 3 项/)).toBeInTheDocument();
  });

  it("解析完成且著录齐全：下一步指向第一块空笔记并跳转过去", () => {
    useField.setState({
      mode: "field",
      paper: completePaper({ summary: "总结已写" }),
      selectedPaperId: "p1",
    });
    renderStage();
    expect(within(card()).getByText("已完成")).toBeInTheDocument();
    expect(within(card()).getByText("5 / 5")).toBeInTheDocument(); // 著录齐全（笔记行是 1 / 5）
    // 状态卡 CTA 是「去补X」：与正文笔记块自身的「写X」入口区分——按钮可访问名按
    // 「包含」语义匹配，「去写总结」仍含「写总结」，「补」字避开全部块按钮名的子串。
    fireEvent.click(within(card()).getByRole("button", { name: "去补亮点" }));
    expect(document.querySelector('.ef-toc a[href="#note-highlights"]')).toHaveClass("is-active");
  });

  it("五块笔记写满且未读：下一步「标记已读」走 markRead", () => {
    const markRead = vi.fn(async () => undefined);
    useField.setState({
      mode: "field",
      paper: completePaper({ summary: "s", highlights: "h", weaknesses: "w", implications: "i", remarks: "r" }),
      selectedPaperId: "p1",
      markRead,
    });
    renderStage();
    fireEvent.click(within(card()).getByRole("button", { name: "标记已读" }));
    expect(markRead).toHaveBeenCalledWith("p1");
  });

  it("已读且五块写满：显示「本篇已完成」，不再给动作按钮", () => {
    const done = completePaper({ summary: "s", highlights: "h", weaknesses: "w", implications: "i", remarks: "r" });
    (done as { readingStatus: "read" }).readingStatus = "read";
    useField.setState({ mode: "field", paper: done, selectedPaperId: "p1" });
    renderStage();
    expect(within(card()).getByText("本篇已完成")).toBeInTheDocument();
    expect(within(card()).queryByRole("button")).toBeNull();
  });
});

describe("ReadingStage · 阅读状态三段条与「在读第 N 天」", () => {
  function steps() {
    return Array.from(document.querySelectorAll(".ef-read-steps span")).map((el) => ({
      text: el.textContent ?? "",
      current: el.classList.contains("is-current"),
      reached: el.classList.contains("is-reached"),
    }));
  }

  beforeEach(() => {
    localStorage.removeItem("paper-field.reading-since");
  });

  it("三段状态条高亮当前段：未读 / 在读 / 已读", () => {
    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1" });
    renderStage();
    expect(steps()).toEqual([
      { text: "未读", current: true, reached: false },
      { text: "在读", current: false, reached: false },
      { text: "已读", current: false, reached: false },
    ]);

    const reading = paper({});
    (reading as { readingStatus: "reading" }).readingStatus = "reading";
    act(() => {
      useField.setState({ paper: reading });
    });
    expect(steps()).toEqual([
      { text: "未读", current: false, reached: true },
      { text: "在读", current: true, reached: false },
      { text: "已读", current: false, reached: false },
    ]);

    const read = paper({});
    (read as { readingStatus: "read" }).readingStatus = "read";
    act(() => {
      useField.setState({ paper: read });
    });
    expect(steps()).toEqual([
      { text: "未读", current: false, reached: true },
      { text: "在读", current: false, reached: true },
      { text: "已读", current: true, reached: false },
    ]);
  });

  it("修改阅读状态仍走原生 select（表单语义不变）", () => {
    const setReadingStatus = vi.fn(async () => undefined);
    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1", setReadingStatus });
    renderStage();
    const select = screen.getByLabelText("修改阅读状态") as HTMLSelectElement;
    expect(select.tagName).toBe("SELECT");
    expect(select.value).toBe("unread");
    fireEvent.change(select, { target: { value: "reading" } });
    expect(setReadingStatus).toHaveBeenCalledWith("reading", "p1");
  });

  it("在读论文显示「在读第 N 天」（本机记录）或「入库第 N 天」（无记录回落）", () => {
    const reading = paper({});
    (reading as { readingStatus: "reading" }).readingStatus = "reading";
    useField.setState({ mode: "field", paper: reading, selectedPaperId: "p1" });
    renderStage();
    // 无本机记录：回落入库时间（夹具 createdAt 是 2024-01-01，远超一天 → 入库第 N 天）
    expect(screen.getByText(/入库第 \d+ 天/)).toBeInTheDocument();

    // 有本机记录：三天前开始读 → 在读第 4 天
    localStorage.setItem(
      "paper-field.reading-since",
      JSON.stringify({ p1: new Date(Date.now() - 3 * 86_400_000).toISOString() }),
    );
    const fresh = paper({});
    (fresh as { readingStatus: "reading" }).readingStatus = "reading";
    act(() => {
      useField.setState({ paper: fresh });
    });
    expect(screen.getByText("在读第 4 天")).toBeInTheDocument();
  });
});

describe("ReadingStage · 标题旁的笔记进度胶囊", () => {
  it("常驻显示 x/5：点击跳到下一块空笔记并就地打开编辑器", () => {
    useField.setState({ mode: "field", paper: paper({ summary: "已写的总结" }), selectedPaperId: "p1" });
    renderStage();
    const pill = screen.getByRole("button", { name: /本篇已完成 1 \/ 5 块笔记/ });
    expect(pill.textContent).toContain("笔记 1/5");
    expect(pill).not.toHaveClass("is-full");
    fireEvent.click(pill);
    // 下一块空笔记是亮点：就地打开编辑框
    expect(screen.getByLabelText("亮点内容")).toBeInTheDocument();
  });

  it("五块写满：胶囊带对勾、aria 标注已写满；点击只滚动到笔记区", () => {
    useField.setState({
      mode: "field",
      paper: paper({ summary: "s", highlights: "h", weaknesses: "w", implications: "i", remarks: "r" }),
      selectedPaperId: "p1",
    });
    renderStage();
    const pill = screen.getByRole("button", { name: "五块笔记已写满" });
    expect(pill).toHaveClass("is-full");
    fireEvent.click(pill);
    expect(screen.queryByLabelText(/内容/)).toBeNull();
    expect(document.querySelector('.ef-toc a[href="#note-summary"]')).toHaveClass("is-active");
  });
});

describe("ReadingStage · 五块笔记写满的轻量庆祝", () => {
  it("补上最后一块（4→5）时：弹一次提示、胶囊做庆祝动画", () => {
    useField.setState({
      mode: "field",
      paper: paper({ summary: "s", highlights: "h", weaknesses: "w", implications: "i" }),
      selectedPaperId: "p1",
    });
    renderStage();
    expect(useField.getState().flash).toBeNull();
    // 保存最后一块后 store 刷新出新的 paper 对象
    act(() => {
      useField.setState({ paper: paper({ summary: "s", highlights: "h", weaknesses: "w", implications: "i", remarks: "最后一块" }) });
    });
    expect(useField.getState().flash?.tone).toBe("ok");
    expect(useField.getState().flash?.text).toContain("五块阅读笔记都写满了");
    expect(screen.getByRole("button", { name: "五块笔记已写满" })).toHaveClass("is-celebrate");
  });

  it("打开一篇本来就写满的论文不庆祝", () => {
    useField.setState({
      mode: "field",
      paper: paper({ summary: "s", highlights: "h", weaknesses: "w", implications: "i", remarks: "r" }),
      selectedPaperId: "p1",
    });
    renderStage();
    expect(useField.getState().flash).toBeNull();
    expect(screen.getByRole("button", { name: "五块笔记已写满" })).not.toHaveClass("is-celebrate");
  });
});

describe("ReadingStage · 空笔记块的研究问题提示", () => {
  beforeEach(() => {
    localStorage.removeItem("paper-field.note-hints");
  });

  it("空块显示提示问题与「写…」入口；点「写总结」仍从空白开写", () => {
    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1" });
    renderStage();
    expect(screen.getByText(NOTE_HINT_QUESTIONS.summary)).toBeInTheDocument();
    expect(screen.getByText(NOTE_HINT_QUESTIONS.weaknesses)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "写总结" }));
    expect(screen.getByLabelText("总结内容")).toHaveValue("");
  });

  it("收起提示：当块隐藏并写进本机记忆，重新挂载不再出现", () => {
    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1" });
    const { unmount } = renderStage();
    fireEvent.click(screen.getByRole("button", { name: "收起总结的提示问题" }));
    expect(screen.queryByText(NOTE_HINT_QUESTIONS.summary)).toBeNull();
    // 其他块的提示不受影响
    expect(screen.getByText(NOTE_HINT_QUESTIONS.highlights)).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("paper-field.note-hints")!).summary).toBe(true);
    unmount();

    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1" });
    renderStage();
    expect(screen.queryByText(NOTE_HINT_QUESTIONS.summary)).toBeNull();
    expect(screen.getByText(NOTE_HINT_QUESTIONS.highlights)).toBeInTheDocument();
  });

  it("有内容或有草稿的块不显示提示", () => {
    useField.setState({ mode: "field", paper: paper({ summary: "已写" }), selectedPaperId: "p1" });
    renderStage();
    expect(screen.queryByText(NOTE_HINT_QUESTIONS.summary)).toBeNull();
    // Esc 收起留草稿的块也不算「空块」
    fireEvent.click(screen.getByRole("button", { name: "写亮点" }));
    fireEvent.change(screen.getByLabelText("亮点内容"), { target: { value: "写了一半" } });
    fireEvent.keyDown(screen.getByLabelText("亮点内容"), { key: "Escape", bubbles: true, cancelable: true });
    expect(screen.queryByText(NOTE_HINT_QUESTIONS.highlights)).toBeNull();
  });
});

describe("ReadingStage · 工作台无障碍", () => {
  it("跳转链接把焦点送到正文标题与笔记标题", () => {
    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1" });
    renderStage();
    const nav = screen.getByRole("navigation", { name: "跳转链接" });
    fireEvent.click(within(nav).getByRole("link", { name: "跳到正文" }));
    expect(document.activeElement?.id).toBe("paper-title");
    fireEvent.click(within(nav).getByRole("link", { name: "跳到笔记" }));
    expect(document.activeElement?.id).toBe("notes-heading");
  });

  it("正文滚动区可键盘到达并带 aria-label", () => {
    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1" });
    renderStage();
    const scroll = document.getElementById("read-scroll")!;
    expect(scroll.getAttribute("aria-label")).toBe("正文阅读区");
    expect(scroll.tabIndex).toBe(0);
  });

  it("切换论文时用 aria-live 播报第几篇与标题", () => {
    function listItem(id: string) {
      return { id, title: `论文 ${id}`, domainId: "d1" } as never;
    }
    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1", papers: [listItem("p1"), listItem("p2")] });
    renderStage();
    // 初始挂载不播报
    expect(document.querySelector(".ef-read .sr-only[role='status']")?.textContent).toBe("");
    const second = paper({});
    (second as { id: string }).id = "p2";
    (second as { titleZh: string }).titleZh = "第二篇论文";
    act(() => {
      useField.setState({ paper: second, selectedPaperId: "p2" });
    });
    expect(document.querySelector(".ef-read .sr-only[role='status']")?.textContent).toBe(
      "已切换到第 2 篇（共 2 篇）：《第二篇论文》",
    );
  });
});

describe("ReadingStage · 面包屑直达「移动到其他领域」", () => {
  it("点击工具条面包屑上的领域名直接打开移动对话框（目标锁定当前论文）", () => {
    const openDialog = vi.fn();
    useField.setState({ mode: "field", paper: paper({}), openDialog });
    renderStage();
    const crumb = screen.getByRole("button", { name: "移动到其他领域：多模态" });
    expect(crumb).toBeInTheDocument();
    fireEvent.click(crumb);
    expect(openDialog).toHaveBeenCalledWith("move-paper", "p1");
  });

  it("面包屑仍显示「论文详情 / 领域名」的层级文字", () => {
    useField.setState({ mode: "field", paper: paper({}) });
    renderStage();
    const crumb = screen.getByText("论文详情").closest(".ef-toolbar-crumb")!;
    expect(crumb.textContent).toContain("多模态");
  });
});

describe("ReadingStage · 拖入 PDF 关联（浏览器态降级）", () => {
  it("浏览器态拖入文件给出降级提示（拿不到本机路径），不抛错", () => {
    const setFlash = vi.fn();
    useField.setState({ mode: "field", paper: paper({}), setFlash });
    const { container } = renderStage();
    const stage = container.querySelector("#stage")!;
    fireEvent.drop(stage, { dataTransfer: { files: [{ name: "a.pdf" }] } });
    expect(setFlash).toHaveBeenCalledWith(
      expect.objectContaining({ tone: "warn", text: expect.stringContaining("浏览器预览拿不到本机文件路径") }),
    );
  });

  it("拖入没有文件载荷（纯文本等）不弹提示", () => {
    const setFlash = vi.fn();
    useField.setState({ mode: "field", paper: paper({}), setFlash });
    const { container } = renderStage();
    const stage = container.querySelector("#stage")!;
    fireEvent.drop(stage, { dataTransfer: { files: [] } });
    expect(setFlash).not.toHaveBeenCalled();
  });
});

describe("ReadingStage · 空领域第一步引导", () => {
  it("空领域显示三步引导与「导入 PDF…」，点击打开添加论文对话框", () => {
    const openDialog = vi.fn();
    useField.setState({ mode: "field", paper: null, search: "", selectedDomainId: "d1", openDialog });
    renderStage();
    expect(screen.getByText("从第一篇论文开始")).toBeInTheDocument();
    expect(screen.getByText("导入 PDF")).toBeInTheDocument();
    expect(screen.getByText("写五块笔记")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "导入 PDF…" }));
    expect(openDialog).toHaveBeenCalledWith("paper");
  });

  it("粘贴 arXiv 链接回车走快速建档；失败时行内提示", async () => {
    const createQuickEntry = vi.fn(async (raw: string) => {
      if (!raw.includes("arxiv")) throw new Error("不认识");
    });
    useField.setState({ mode: "field", paper: null, search: "", selectedDomainId: "d1", createQuickEntry });
    renderStage();
    const input = screen.getByLabelText("粘贴 arXiv 链接或 DOI 快速建档");
    fireEvent.change(input, { target: { value: "https://arxiv.org/abs/2401.12345" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(createQuickEntry).toHaveBeenCalledWith("https://arxiv.org/abs/2401.12345"));
    // 失败：行内错误可见，输入保留可修改
    fireEvent.change(input, { target: { value: "not-a-link" } });
    fireEvent.click(screen.getByRole("button", { name: "快速建档" }));
    await waitFor(() => expect(screen.getByText("不认识")).toBeInTheDocument());
  });

  it("搜索过滤下的空列表不显示引导，仍是「没有符合条件的论文」", () => {
    useField.setState({ mode: "field", paper: null, search: "不存在的词", selectedDomainId: "d1" });
    renderStage();
    expect(screen.queryByText("从第一篇论文开始")).toBeNull();
    expect(screen.getByText("没有符合条件的论文")).toBeInTheDocument();
  });
});

describe("ReadingStage · 复读记录（已读论文）", () => {
  beforeEach(() => {
    localStorage.removeItem("paper-field.re-reads");
  });

  function readPaper(): PaperDetail {
    const read = paper({});
    (read as { readingStatus: "read" }).readingStatus = "read";
    (read as { readAt: string | null }).readAt = "2025-06-01T00:00:00.000Z";
    return read;
  }

  it("已读论文显示首次读完与「记录一次复读」；未读论文不显示", () => {
    useField.setState({ mode: "field", paper: readPaper() });
    const { unmount } = renderStage();
    expect(screen.getByText(/首次读完 2025\.06\.01/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "记录一次复读" })).toBeInTheDocument();
    unmount();

    useField.setState({ mode: "field", paper: paper({}) });
    renderStage();
    expect(screen.queryByRole("button", { name: "记录一次复读" })).toBeNull();
  });

  it("记录一次复读（可带备注）：计数与备注列表更新、给提示，可清除", () => {
    useField.setState({ mode: "field", paper: readPaper() });
    renderStage();
    expect(screen.getByText(/尚未记录复读/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("复读备注"), { target: { value: "第二遍看消融" } });
    fireEvent.click(screen.getByRole("button", { name: "记录一次复读" }));
    expect(screen.getByText(/复读 1 次/)).toBeInTheDocument();
    expect(screen.getByText("第二遍看消融")).toBeInTheDocument();
    expect(useField.getState().flash?.text).toContain("已记录一次复读并保存备注");

    fireEvent.click(screen.getByRole("button", { name: "清除" }));
    expect(screen.getByText(/尚未记录复读/)).toBeInTheDocument();
    expect(listReReads("p1")).toEqual([]);
  });
});


describe("ReadingStage · AI 助手「先预览再写入」干跑开关", () => {
  beforeEach(() => {
    localStorage.removeItem("paper-field.ai-preview-first");
  });

  it("默认关闭：补全论文信息直接执行；开启后带 dryRun 并写进本机记忆", () => {
    const runPrepareMeta = vi.fn(async () => undefined);
    const settings = {
      version: 2 as const,
      usage: {},
      providers: [
        { id: "a", presetId: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", enabled: true, hasKey: true, requiresKey: true },
      ],
    };
    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1", settings, runPrepareMeta });
    renderStage();
    fireEvent.click(screen.getByRole("button", { name: "补全论文信息" }));
    expect(runPrepareMeta).toHaveBeenLastCalledWith("p1", false, false, undefined);

    fireEvent.click(screen.getByLabelText("先预览再写入"));
    expect(localStorage.getItem("paper-field.ai-preview-first")).toBe("1");
    fireEvent.click(screen.getByRole("button", { name: "补全论文信息" }));
    expect(runPrepareMeta).toHaveBeenLastCalledWith("p1", false, false, { dryRun: true });
    // 关掉开关恢复直接执行，本机记忆同步清除。
    fireEvent.click(screen.getByLabelText("先预览再写入"));
    expect(localStorage.getItem("paper-field.ai-preview-first")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "补全论文信息" }));
    expect(runPrepareMeta).toHaveBeenLastCalledWith("p1", false, false, undefined);
  });
});

describe("ReadingStage · 查询落空的内联「补充标识符再查」", () => {
  it("落空且无标识符时展示表单；填 arXiv 后保存并跳过缓存重查", async () => {
    const savePaperPatch = vi.fn(async () => undefined);
    const runRefreshLinks = vi.fn(async () => undefined);
    useField.setState({
      mode: "field",
      paper: paper({}),
      selectedPaperId: "p1",
      lookupOutcome: { paperId: "p1", at: Date.now(), found: false },
      savePaperPatch,
      runRefreshLinks,
    });
    renderStage();
    expect(screen.getByText(/文献库没有查到这篇论文/)).toBeInTheDocument();
    // 预填当前标识符（本例没有）
    expect(screen.getByLabelText("arXiv 编号（重查用）")).toHaveValue("");
    fireEvent.change(screen.getByLabelText("arXiv 编号（重查用）"), { target: { value: "1706.03762" } });
    fireEvent.click(screen.getByRole("button", { name: "补充并重查" }));
    await waitFor(() => expect(savePaperPatch).toHaveBeenCalledWith("p1", { arxivId: "1706.03762" }, { inline: true }));
    await waitFor(() => expect(runRefreshLinks).toHaveBeenCalledWith("p1"));
  });

  it("查到过（found）或已有 DOI 时只在落空时出现；已有标识符预填", async () => {
    const savePaperPatch = vi.fn(async () => undefined);
    const runRefreshLinks = vi.fn(async () => undefined);
    const withDoi = { ...paper({}), doi: "10.4/x" } as PaperDetail;
    useField.setState({
      mode: "field",
      paper: withDoi,
      selectedPaperId: "p1",
      lookupOutcome: { paperId: "p1", at: Date.now(), found: false },
      savePaperPatch,
      runRefreshLinks,
    });
    renderStage();
    expect(screen.getByLabelText("DOI（重查用）")).toHaveValue("10.4/x");
    fireEvent.change(screen.getByLabelText("arXiv 编号（重查用）"), { target: { value: "2401.00001" } });
    fireEvent.click(screen.getByRole("button", { name: "补充并重查" }));
    await waitFor(() =>
      expect(savePaperPatch).toHaveBeenCalledWith("p1", { arxivId: "2401.00001", doi: "10.4/x" }, { inline: true }),
    );

    // 查到过：不出现表单。
    act(() => {
      useField.setState({ lookupOutcome: { paperId: "p1", at: Date.now(), found: true } });
    });
    expect(screen.queryByText(/文献库没有查到这篇论文/)).toBeNull();
  });

  it("两个输入都为空时给出提示、不发起重查", () => {
    const savePaperPatch = vi.fn(async () => undefined);
    const runRefreshLinks = vi.fn(async () => undefined);
    useField.setState({
      mode: "field",
      paper: paper({}),
      selectedPaperId: "p1",
      lookupOutcome: { paperId: "p1", at: Date.now(), found: false },
      savePaperPatch,
      runRefreshLinks,
    });
    renderStage();
    fireEvent.click(screen.getByRole("button", { name: "补充并重查" }));
    expect(screen.getByRole("alert")).toHaveTextContent("先填 arXiv 编号或 DOI");
    expect(useField.getState().flash).toBeNull();
    expect(savePaperPatch).not.toHaveBeenCalled();
    expect(runRefreshLinks).not.toHaveBeenCalled();
  });
});

describe("ReadingStage · 起草笔记的块级控制", () => {
  function usableSettings() {
    return {
      version: 2 as const,
      usage: {},
      providers: [
        { id: "a", presetId: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", enabled: true, hasKey: true, requiresKey: true },
      ],
    };
  }

  it("展开后显示输入范围（摘要/全文字数与截断提示）与参考范围开关", () => {
    const runDraftNotes = vi.fn(async () => undefined);
    const parsed = {
      ...paper({}),
      parsedMarkdown: "# 引言\n\n" + "字".repeat(12100),
    } as PaperDetail;
    useField.setState({
      mode: "field",
      paper: parsed,
      selectedPaperId: "p1",
      settings: usableSettings(),
      runDraftNotes,
    });
    renderStage();
    fireEvent.click(screen.getByRole("button", { name: "起草阅读笔记…" }));
    const controls = document.querySelector(".ef-draft-controls")!;
    expect(controls.textContent).toContain("本次输入：摘要 12 字");
    expect(controls.textContent).toContain("解析全文");
    expect(controls.textContent).toContain("只送前 12000 字");
    // 关掉「参考解析全文」：起草调用带 includeFulltext=false。
    fireEvent.click(screen.getByRole("checkbox", { name: "参考解析全文" }));
    fireEvent.click(screen.getByRole("button", { name: "起草选中 5 块" }));
    expect(runDraftNotes).toHaveBeenLastCalledWith("p1", false, expect.objectContaining({
      includeFulltext: false,
    }));
  });

  it("展开后默认全选；「只补空白块」只起草空块；取消勾选后按选中块起草", () => {
    const runDraftNotes = vi.fn(async () => undefined);
    useField.setState({
      mode: "field",
      paper: paper({ summary: "已有总结" }),
      selectedPaperId: "p1",
      settings: usableSettings(),
      runDraftNotes,
    });
    renderStage();
    fireEvent.click(screen.getByRole("button", { name: "起草阅读笔记…" }));
    expect(screen.getByText(/选择要起草的笔记块/)).toBeInTheDocument();
    // 只补空白块：跳过已有内容的总结。
    fireEvent.click(screen.getByRole("button", { name: "只补空白块" }));
    expect(runDraftNotes).toHaveBeenLastCalledWith("p1", false, expect.objectContaining({
      kinds: ["highlights", "weaknesses", "implications", "remarks"],
      includeFulltext: true,
    }));
    // 再展开（勾选状态保留：仍是全 5 块），取消「亮点」，起草选中的 4 块。
    fireEvent.click(screen.getByRole("button", { name: "起草阅读笔记…" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "起草亮点" }));
    fireEvent.click(screen.getByRole("button", { name: "起草选中 4 块" }));
    expect(runDraftNotes).toHaveBeenLastCalledWith("p1", false, expect.objectContaining({
      kinds: ["summary", "weaknesses", "implications", "remarks"],
      includeFulltext: true,
    }));
  });

  it("「先预览再写入」开启时起草带 dryRun（逐块 diff 采纳）", () => {
    const runDraftNotes = vi.fn(async () => undefined);
    localStorage.setItem("paper-field.ai-preview-first", "1");
    useField.setState({
      mode: "field",
      paper: paper({}),
      selectedPaperId: "p1",
      settings: usableSettings(),
      runDraftNotes,
    });
    renderStage();
    fireEvent.click(screen.getByRole("button", { name: "起草阅读笔记…" }));
    fireEvent.click(screen.getByRole("button", { name: "起草选中 5 块" }));
    expect(runDraftNotes).toHaveBeenLastCalledWith("p1", false, expect.objectContaining({
      includeFulltext: true,
      dryRun: true,
    }));
  });

  it("全部取消勾选时「起草选中」禁用", () => {
    const runDraftNotes = vi.fn(async () => undefined);
    useField.setState({
      mode: "field",
      paper: paper({}),
      selectedPaperId: "p1",
      settings: usableSettings(),
      runDraftNotes,
    });
    renderStage();
    fireEvent.click(screen.getByRole("button", { name: "起草阅读笔记…" }));
    for (const kind of ["总结", "亮点", "不足", "启示", "备注"]) {
      fireEvent.click(screen.getByRole("checkbox", { name: `起草${kind}` }));
    }
    expect(screen.getByRole("button", { name: "起草选中 0 块" })).toBeDisabled();
  });
});

describe("ReadingStage · AI 判断附原文段落锚点", () => {
  it("笔记里的（原文 §N.M）引用渲染为可点击锚点，跳回解析全文对应小节", () => {
    const parsed = "# 引言\n\n正文。\n\n## 方法\n\n内容。";
    const base = paper({ summary: "方法很稳（原文 §1.1）。" });
    useField.setState({ mode: "field", paper: { ...base, parsedMarkdown: parsed } as PaperDetail, selectedPaperId: "p1" });
    renderStage();
    // 引用被转成链接（无全文时保持纯文本）。
    const link = document.querySelector('.ef-note-text a[href="#ft-sec-1"]');
    expect(link).not.toBeNull();
    expect(link!.textContent).toContain("§1.1");
  });

  it("没有解析全文时引用保持纯文本", () => {
    const base = paper({ summary: "方法很稳（原文 §1.1）。" });
    useField.setState({ mode: "field", paper: base, selectedPaperId: "p1" });
    renderStage();
    expect(document.querySelector('.ef-note-text a[href="#ft-sec-1"]')).toBeNull();
    expect(document.querySelector(".ef-note-text")!.textContent).toContain("（原文 §1.1）");
  });
});

describe("ReadingStage · AI 的事前展示（提供商/模型/回退）", () => {
  function settingsWith(n: number) {
    const labels = ["DeepSeek", "Kimi", "智谱 GLM", "OpenAI"];
    return {
      version: 2 as const,
      usage: {},
      providers: labels.slice(0, n).map((label, index) => ({
        id: `p${index}`,
        presetId: null,
        label,
        baseUrl: `https://api.example.com/v${index}`,
        model: `model-${index}`,
        enabled: true,
        hasKey: true,
        requiresKey: true,
      })),
    };
  }

  it("已配置时按钮上方显示两类任务各自的「将用 + 首选（模型）+ 回退顺序」", () => {
    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1", settings: settingsWith(3) });
    renderStage();
    const zone = document.querySelector(".ef-ai-chain")!;
    expect(zone.textContent).toContain("补全论文信息：将用 DeepSeek");
    expect(zone.textContent).toContain("起草阅读笔记：将用 DeepSeek");
    expect(zone.textContent).toContain("model-0");
    expect(zone.textContent).toContain("失败时回退 Kimi、智谱 GLM");
  });

  it("只配一个提供商时显示「无回退」；未配置时不显示这一行", () => {
    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1", settings: settingsWith(1) });
    const { unmount } = renderStage();
    expect(document.querySelector(".ef-ai-chain")!.textContent).toContain("（无回退）");
    unmount();

    useField.setState({ settings: { version: 2, usage: {}, providers: [] } });
    renderStage();
    expect(document.querySelector(".ef-ai-chain")).toBeNull();
  });
});

describe("ReadingStage · 溯源徽章点开字段详情", () => {
  function sourcedPaper(): PaperDetail {
    const base = paper({});
    return {
      ...base,
      abstract: "一段摘要。",
      fieldSources: { abstract: "api", venue: "llm", doi: "user" },
      fieldProviders: { abstract: "crossref" },
      metaConfidence: 0.87,
      llmPreparedAt: "2024-06-01T08:00:00.000Z",
    } as PaperDetail;
  }

  it("点击徽章浮层显示来源库、置信度、补全时间与字段名；再点收起", () => {
    useField.setState({ mode: "field", paper: sourcedPaper(), selectedPaperId: "p1" });
    renderStage();
    const badge = screen.getByRole("button", { name: "数据库 · Crossref" });
    fireEvent.click(badge);
    const pop = screen.getByRole("dialog", { name: "摘要来源详情" });
    expect(pop.textContent).toContain("来源：数据库 · Crossref");
    expect(pop.textContent).toContain("0.87");
    expect(pop.textContent).toContain("2024.06.01");
    expect(pop.textContent).toContain("暂未保存历史记录");
    // 再点收起。
    fireEvent.click(badge);
    expect(screen.queryByRole("dialog", { name: "摘要来源详情" })).toBeNull();
  });

  it("模型来源徽章显示「模型」；无置信度/时间时诚实标注未记录", () => {
    useField.setState({ mode: "field", paper: sourcedPaper(), selectedPaperId: "p1" });
    renderStage();
    fireEvent.click(screen.getByRole("button", { name: "模型" }));
    const pop = screen.getByRole("dialog", { name: "来源来源详情" });
    expect(pop.textContent).toContain("来源：模型");
    expect(pop.textContent).toContain("0.87");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "来源来源详情" })).toBeNull();

    // 无置信度/补全时间的论文：标注「未记录」。
    const bare = { ...paper({}), fieldSources: { venue: "llm" } } as PaperDetail;
    useField.setState({ paper: bare });
    fireEvent.click(screen.getByRole("button", { name: "模型" }));
    expect(screen.getByRole("dialog", { name: "来源来源详情" }).textContent).toContain("未记录");
  });
});

describe("ReadingStage · AI 按钮置灰时浮层说明原因", () => {
  it("未配置 AI：点击置灰按钮给出原因与「去设置」入口", () => {
    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1" });
    renderStage();
    fireEvent.click(screen.getByRole("button", { name: /补全论文信息/ }));
    const pop = screen.getByRole("tooltip");
    expect(pop.textContent).toContain("尚未配置可用的 AI 服务");
    fireEvent.click(within(pop).getByRole("button", { name: /去设置/ }));
    expect(useField.getState().mode).toBe("system");
  });

  it("作业进行中：原因指向作业进行并给「查看作业面板」", () => {
    const settings = {
      version: 2 as const,
      usage: {},
      providers: [
        { id: "a", presetId: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", enabled: true, hasKey: true, requiresKey: true },
      ],
    };
    const jobs = [
      { id: "j1", paperId: "p1", type: "prepareMeta" as const, status: "running" as const, prompt: null, resultJson: null, error: null, createdAt: "", startedAt: null, finishedAt: null },
    ];
    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1", settings, jobs });
    renderStage();
    fireEvent.click(screen.getByRole("button", { name: /补全论文信息/ }));
    const pop = screen.getByRole("tooltip");
    expect(pop.textContent).toContain("AI 作业正在进行");
    fireEvent.click(within(pop).getByRole("button", { name: /查看作业面板/ }));
    expect(useField.getState().jobsOpen).toBe(true);
  });

  it("作业进行中时「起草阅读笔记…」同样给出原因浮层", () => {
    const settings = {
      version: 2 as const,
      usage: {},
      providers: [
        { id: "a", presetId: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", enabled: true, hasKey: true, requiresKey: true },
      ],
    };
    const jobs = [
      { id: "j1", paperId: "p1", type: "draftNotes" as const, status: "running" as const, prompt: null, resultJson: null, error: null, createdAt: "", startedAt: null, finishedAt: null },
    ];
    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1", settings, jobs });
    renderStage();
    fireEvent.click(screen.getByRole("button", { name: /起草阅读笔记/ }));
    expect(screen.getByRole("tooltip").textContent).toContain("AI 作业正在进行");
  });
});

describe("ReadingStage · 「重新查询文献库」更名与影响说明", () => {
  it("资料栏缓存行的「跳过缓存，立即重查」沿用 force 语义；AI 区按钮已并入免 Key 的「查询文献库」", () => {
    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1" });
    renderStage();
    // 更名后不再有「刷新链接」字样的按钮。
    expect(screen.queryByRole("button", { name: "刷新链接" })).toBeNull();
    // 免 Key 的「查询文献库」按钮带影响范围说明（更新哪些字段、保留哪些人工修改）。
    const button = screen.getByRole("button", { name: "查询文献库" });
    expect(button.getAttribute("title")).toContain("不需要配置 AI Key");
    expect(button.getAttribute("title")).toContain("你手动改过的字段不会被覆盖");
  });
});

describe("ReadingStage · 著录缓存可见与强制重查", () => {
  it("显示缓存说明、本会话查询时间与「跳过缓存，立即重查」；点击走 runRefreshLinks", async () => {
    const runRefreshLinks = vi.fn(async () => undefined);
    useField.setState({
      mode: "field",
      paper: paper({}),
      selectedPaperId: "p1",
      lookupOutcome: { paperId: "p1", at: 1700000000000, found: true },
      runRefreshLinks,
    });
    renderStage();
    const row = screen.getByText(/文献库结果本地缓存约一天/);
    expect(row.textContent).toContain("本会话上次查询");
    fireEvent.click(screen.getByRole("button", { name: "跳过缓存，立即重查" }));
    await waitFor(() => expect(runRefreshLinks).toHaveBeenCalledWith("p1"));
  });

  it("本会话没查过时标注「还没有查询过」；落空原因来自查询通知", () => {
    const runRefreshLinks = vi.fn(async () => undefined);
    useField.setState({
      mode: "field",
      paper: paper({}),
      selectedPaperId: "p1",
      runRefreshLinks,
      lookupHint: { paperId: "p1", notices: [{ source: "arxiv", code: "no_match", message: "arXiv 没有匹配的条目" }] },
    });
    renderStage();
    expect(screen.getByText(/本会话还没有查询过/)).toBeInTheDocument();
    // 落空原因同时出现在 AI 助手区的查询提示与缓存行（同一数据源，两处引用）。
    expect(screen.getAllByText("arXiv 没有匹配的条目").length).toBeGreaterThanOrEqual(1);
  });
});

describe("ReadingStage · 不依赖 AI Key 的「查询文献库」按钮", () => {
  it("未配置 AI 时按钮可用、排在动作区首位并说明不需要 Key", async () => {
    const runRefreshLinks = vi.fn(async () => undefined);
    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1", runRefreshLinks });
    renderStage();
    const lookup = screen.getByRole("button", { name: "查询文献库" });
    expect(lookup).toBeEnabled();
    expect(lookup.getAttribute("title")).toContain("不需要配置 AI Key");
    // 它是 AI 动作区的第一个按钮（排在需要 Key 的「补全论文信息」之前）。
    const zone = document.querySelector(".ef-ai-buttons")!;
    expect(zone.querySelector("button")!.textContent).toContain("查询文献库");
    fireEvent.click(lookup);
    await waitFor(() => expect(runRefreshLinks).toHaveBeenCalledWith("p1"));
  });
});

describe("ReadingStage · 未配置 AI 的「粘贴 Key 即测」引导卡", () => {
  it("显示服务选择与 Key 输入；保存调用 saveLlmSettings 且提供商启用、Key 传入", async () => {
    const saveLlmSettings = vi.fn(async (_input: import("../lib/settings").LlmSaveInput) => undefined);
    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1", saveLlmSettings });
    renderStage();
    expect(screen.getByText(/粘贴 Key 即测/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("选择 AI 服务"), { target: { value: "deepseek" } });
    fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "sk-test-123" } });
    fireEvent.click(screen.getByRole("button", { name: "保存并测试" }));
    await waitFor(() => expect(saveLlmSettings).toHaveBeenCalledTimes(1));
    const input = vi.mocked(saveLlmSettings).mock.calls[0]![0];
    const primary = input.providers[0]!;
    expect(primary.presetId).toBe("deepseek");
    expect(primary.enabled).toBe(true);
    expect(primary.apiKey).toBe("sk-test-123");
    expect(primary.model).toBeTruthy();
  });

  it("Key 为空时按钮禁用；已配置 AI 时不渲染引导卡", () => {
    const saveLlmSettings = vi.fn(async () => undefined);
    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1", saveLlmSettings });
    renderStage();
    expect(screen.getByRole("button", { name: "保存并测试" })).toBeDisabled();

    const configured = {
      version: 2 as const,
      usage: {},
      providers: [
        { id: "a", presetId: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", enabled: true, hasKey: true, requiresKey: true },
      ],
    };
    useField.setState({ settings: configured });
    renderStage();
    expect(screen.queryByText(/粘贴 Key 即测/)).toBeNull();
  });
});

describe("ReadingStage · AI 助手菜单标注影响与耗时", () => {
  it("三个动作各带一行说明：改什么 + 是否用 Key + 大致耗时", () => {
    const settings = {
      version: 2 as const,
      usage: {},
      providers: [
        { id: "a", presetId: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", enabled: true, hasKey: true, requiresKey: true },
      ],
    };
    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1", settings });
    renderStage();
    const zone = document.querySelector(".ef-ai-buttons")!;
    expect(zone.textContent).toContain("补标题、作者、标识符等著录 · 不用 Key · 大致几秒");
    expect(zone.textContent).toContain("文献库优先、模型只补空 · 用 Key · 大致几秒到一分钟");
    expect(zone.textContent).toContain("按所选块起草草稿 · 用 Key · 大致十几秒到两分钟（视全文长度）");
  });
});

describe("ReadingStage · 起草风格偏好与领域上下文", () => {
  function usableSettings() {
    return {
      version: 2 as const,
      usage: {},
      providers: [
        { id: "a", presetId: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", enabled: true, hasKey: true, requiresKey: true },
      ],
    };
  }

  beforeEach(() => {
    localStorage.removeItem("paper-field.note-style");
  });

  it("选择风格（本机记住）与预填领域简介（可删改）注入起草调用", () => {
    const runDraftNotes = vi.fn(async () => undefined);
    const domain = { id: "d1", name: "多模态", code: "MM-01", summary: "关注视觉指令对齐与幻觉抑制", sortOrder: 0, createdAt: "2024-01-01T00:00:00.000Z" };
    useField.setState({
      mode: "field",
      paper: paper({}),
      selectedPaperId: "p1",
      domains: [domain],
      settings: usableSettings(),
      runDraftNotes,
    });
    renderStage();
    fireEvent.click(screen.getByRole("button", { name: "起草阅读笔记…" }));
    // 领域上下文预填领域简介。
    expect(screen.getByLabelText("领域上下文")).toHaveValue("关注视觉指令对齐与幻觉抑制");
    fireEvent.change(screen.getByLabelText("起草风格"), { target: { value: "critical" } });
    expect(localStorage.getItem("paper-field.note-style")).toBe("critical");
    fireEvent.click(screen.getByRole("button", { name: "起草选中 5 块" }));
    expect(runDraftNotes).toHaveBeenLastCalledWith("p1", false, expect.objectContaining({
      styleNote: expect.stringContaining("批判性视角"),
      contextNote: "关注视觉指令对齐与幻觉抑制",
    }));
  });

  it("删空领域上下文后不注入；重开面板恢复预填", () => {
    const runDraftNotes = vi.fn(async () => undefined);
    const domain = { id: "d1", name: "多模态", code: "MM-01", summary: "关注视觉指令对齐", sortOrder: 0, createdAt: "2024-01-01T00:00:00.000Z" };
    useField.setState({
      mode: "field",
      paper: paper({}),
      selectedPaperId: "p1",
      domains: [domain],
      settings: usableSettings(),
      runDraftNotes,
    });
    renderStage();
    fireEvent.click(screen.getByRole("button", { name: "起草阅读笔记…" }));
    fireEvent.change(screen.getByLabelText("领域上下文"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "起草选中 5 块" }));
    expect(runDraftNotes).toHaveBeenLastCalledWith("p1", false, expect.not.objectContaining({ contextNote: expect.anything() }));
  });
});

describe("ReadingStage · 任务分别选模型的事前展示", () => {
  it("两类任务分别展示各自首选与回退；跟随全局时同一顺序", () => {
    localStorage.setItem("paper-field.task-primary.notes", "p2");
    const settings = {
      version: 2 as const,
      usage: {},
      providers: [
        { id: "p1", presetId: null, label: "DeepSeek", baseUrl: "u", model: "m1", enabled: true, hasKey: true, requiresKey: true },
        { id: "p2", presetId: null, label: "Kimi", baseUrl: "u", model: "m2", enabled: true, hasKey: true, requiresKey: true },
        { id: "p3", presetId: null, label: "智谱", baseUrl: "u", model: "m3", enabled: true, hasKey: true, requiresKey: true },
      ],
    };
    useField.setState({ mode: "field", paper: paper({}), selectedPaperId: "p1", settings });
    renderStage();
    const chain = screen.getByText(/补全论文信息：将用/);
    expect(chain.textContent).toContain("DeepSeek（m1）");
    expect(chain.textContent).toContain("失败时回退 Kimi、智谱");
    const notes = screen.getByText(/起草阅读笔记：将用/);
    expect(notes.textContent).toContain("Kimi（m2）");
    expect(notes.textContent).toContain("失败时回退 DeepSeek、智谱");
    localStorage.removeItem("paper-field.task-primary.notes");
  });
});
