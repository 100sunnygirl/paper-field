import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { repo } from "../lib/repo";
import { useField } from "../store";
import type { NoteKind, PaperDetail } from "../lib/types";
import { ConfirmMetaDialog, ConfirmNotesDialog, EditPaperDialog } from "./Dialogs";

vi.mock("../lib/mineru", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/mineru")>();
  return { ...actual, pickPdfFiles: vi.fn(async () => null) };
});

function noteBlock(paperId: string, kind: NoteKind, content = ""): PaperDetail["notes"][NoteKind] {
  return { id: `n-${kind}`, paperId, kind, content, source: "manual", userEdited: false, revisedAt: null };
}

function fakeDetail(overrides: Partial<PaperDetail> = {}): PaperDetail {
  const id = "paper-1";
  return {
    id,
    domainId: "d-1",
    title: "Visual Instruction Tuning",
    titleZh: "视觉指令微调",
    abstract: "abstract text",
    year: 2023,
    venue: "NeurIPS",
    doi: "10.4/x",
    arxivId: "2304.08485",
    pdfUrl: "https://arxiv.org/pdf/2304.08485",
    pdfPath: "/local/llava.pdf",
    codeUrl: "https://github.com/haotian-liu/LLaVA",
    codeOpenSource: "open",
    projectPage: null,
    readingStatus: "reading",
    readAt: null,
    llmPreparedAt: null,
    notesDraftedByLlm: false,
    userNotesTouched: false,
    userMetaTouched: false,
    mineruStatus: null,
    mineruParseId: null,
    mineruDocRef: null,
    mineruError: null,
    mineruParseIds: [],
    mineruProvider: null,
    mineruCredFingerprint: null,
    tags: ["llava"],
    labs: [],
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    authors: [
      {
        id: "au-1",
        name: "Haotian Liu",
        nameZh: null,
        affiliation: "UW-Madison",
        lab: "Liu Lab",
        homepage: null,
        orcid: null,
        order: 0,
        isCorresponding: true,
      },
    ],
    notes: {
      remarks: noteBlock(id, "remarks"),
      summary: noteBlock(id, "summary"),
      highlights: noteBlock(id, "highlights"),
      weaknesses: noteBlock(id, "weaknesses"),
      implications: noteBlock(id, "implications"),
    },
    domain: { id: "d-1", name: "多模态", code: "MM-01", summary: null, sortOrder: 1, createdAt: "2024-01-01T00:00:00.000Z" },
    parsedMarkdown: "",
    ...overrides,
  };
}

function openWith(paper: PaperDetail) {
  useField.setState({
    dialog: "edit-paper",
    dialogPaperId: paper.id,
    paper,
    selectedPaperId: paper.id,
    savePaperPatch: vi.fn(async (_id: string, _patch: Parameters<typeof repo.updatePaper>[1]) => undefined),
    saveAuthors: vi.fn(async (_id: string, _authors: PaperDetail["authors"]) => undefined),
  });
}

function backdropOf(container: HTMLElement): HTMLElement {
  const el = container.querySelector<HTMLElement>(".ef-backdrop");
  expect(el).not.toBeNull();
  return el!;
}

beforeEach(() => {
  useField.setState(useField.getInitialState(), true);
});

afterEach(() => {
  window.removeEventListener("keydown", noopWindowKeydown);
});

let noopWindowKeydown = () => {};

describe("EditPaperDialog · 年份校验（F9：NaN 不落库）", () => {
  it('年份输入 "abc" 显示行内错误并禁用保存', () => {
    openWith(fakeDetail());
    render(<EditPaperDialog />);
    const year = screen.getByLabelText("年份");
    fireEvent.change(year, { target: { value: "abc" } });
    expect(year).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText(/年份需为数字，例如 2024。当前输入不会被保存。/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存论文信息" })).toBeDisabled();
  });

  it('改回 "2024" 后可保存且提交数字年份', async () => {
    const detail = fakeDetail();
    openWith(detail);
    render(<EditPaperDialog />);
    const year = screen.getByLabelText("年份");
    fireEvent.change(year, { target: { value: "abc" } });
    fireEvent.change(year, { target: { value: "2024" } });
    expect(screen.queryByText(/年份需为数字/)).toBeNull();
    const save = screen.getByRole("button", { name: "保存论文信息" });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(useField.getState().savePaperPatch).toHaveBeenCalledTimes(1));
    expect(vi.mocked(useField.getState().savePaperPatch).mock.calls[0]![1]).toMatchObject({ year: 2024 });
  });

  it("年份清空保存为 null（允许留空）", async () => {
    openWith(fakeDetail());
    render(<EditPaperDialog />);
    fireEvent.change(screen.getByLabelText("年份"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "保存论文信息" }));
    await waitFor(() => expect(useField.getState().savePaperPatch).toHaveBeenCalled());
    expect(vi.mocked(useField.getState().savePaperPatch).mock.calls[0]![1]).toMatchObject({ year: null });
  });
});

describe("EditPaperDialog · dirty 关闭否决（F8）", () => {
  it("dirty 时点击 backdrop 不关闭并就地提示；第二次点击放行", async () => {
    openWith(fakeDetail());
    const { container } = render(<EditPaperDialog />);
    // 制造 dirty：修改英文标题
    fireEvent.change(screen.getByLabelText("英文标题"), { target: { value: "Changed Title" } });

    fireEvent.mouseDown(backdropOf(container));
    expect(useField.getState().dialog).toBe("edit-paper");
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    // 提示写在对话框里（短通知会被对话框的焦点圈挡住）。
    expect(screen.getByRole("alert")).toHaveTextContent("有修改尚未保存。可保存后关闭，或再按一次 Esc 放弃修改。");
    expect(useField.getState().flash).toBeNull();

    fireEvent.mouseDown(backdropOf(container));
    await waitFor(() => expect(useField.getState().dialog).toBeNull());
  });

  it("非 dirty 时点击 backdrop 直接关闭", async () => {
    openWith(fakeDetail());
    const { container } = render(<EditPaperDialog />);
    fireEvent.mouseDown(backdropOf(container));
    await waitFor(() => expect(useField.getState().dialog).toBeNull());
  });

  it("dirty 时 Esc 不关闭、不穿透 App 级关闭；第二次 Esc 放行", async () => {
    openWith(fakeDetail());
    const { container } = render(<EditPaperDialog />);
    fireEvent.change(screen.getByLabelText("英文标题"), { target: { value: "Changed Title" } });

    // 模拟 App.tsx:61-66 的 window 级无条件 closeDialog：若否决分支丢失
    // stopPropagation，这里会被触发导致对话框被外部关闭。
    const appLevelClose = vi.fn();
    window.addEventListener("keydown", appLevelClose);
    try {
      fireEvent.keyDown(document, { key: "Escape" });
    } finally {
      window.removeEventListener("keydown", appLevelClose);
    }

    expect(appLevelClose).not.toHaveBeenCalled();
    expect(useField.getState().dialog).toBe("edit-paper");
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("有修改尚未保存");

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(useField.getState().dialog).toBeNull());
  });

  it("非 dirty 时一次 Esc 即关闭", async () => {
    openWith(fakeDetail());
    render(<EditPaperDialog />);
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(useField.getState().dialog).toBeNull());
  });

  it("保存后 dirty 解除：Esc 一次即关闭（不再否决）", async () => {
    const detail = fakeDetail();
    const savePaperPatch = vi.fn(async (_id: string, _patch: Parameters<typeof repo.updatePaper>[1]) => undefined);
    // 模拟保存成功后 store.refresh 带回新 paper 的闭环。
    useField.setState({ dialog: "edit-paper", dialogPaperId: detail.id, paper: detail, selectedPaperId: detail.id, savePaperPatch });
    render(<EditPaperDialog />);
    fireEvent.change(screen.getByLabelText("英文标题"), { target: { value: "Saved Title" } });
    fireEvent.click(screen.getByRole("button", { name: "保存论文信息" }));
    await waitFor(() => expect(savePaperPatch).toHaveBeenCalledTimes(1));
    // 保存成功即清掉 dirty：一次 Esc 就关闭，不再误报「尚未保存」。
    // 让保存完成后的状态更新落地
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(useField.getState().dialog).toBeNull());
  });
});

describe("EditPaperDialog · 作者编辑", () => {
  it("展示作者与机构，进入编辑可改机构并保存", async () => {
    const detail = fakeDetail();
    openWith(detail);
    render(<EditPaperDialog />);
    expect(screen.getByText(/Haotian Liu · 通讯/)).toBeInTheDocument();
    expect(screen.getByText(/UW-Madison \/ Liu Lab/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "编辑作者" }));
    const inputs = screen.getAllByLabelText("机构");
    fireEvent.change(inputs[0], { target: { value: "MIT" } });
    fireEvent.click(screen.getByRole("button", { name: "保存作者" }));
    await waitFor(() => expect(useField.getState().saveAuthors).toHaveBeenCalledTimes(1));
    const saved = vi.mocked(useField.getState().saveAuthors).mock.calls[0]![1];
    expect(saved[0].affiliation).toBe("MIT");
  });
});

describe("ConfirmMetaDialog · 覆盖顺序", () => {
  it("说明文献库查到的值优先，模型只补仍空的字段", () => {
    useField.setState({ dialog: "confirm-meta", dialogPaperId: "paper-1", paper: fakeDetail(), selectedPaperId: "paper-1" });
    render(<ConfirmMetaDialog />);
    expect(screen.getByRole("dialog").textContent).toContain("文献库查到的值优先，模型只补仍空的字段");
  });
});

describe("ConfirmMetaDialog · 字段级对照勾选", () => {
  function manualDetail(): PaperDetail {
    return fakeDetail({
      fieldSources: { title: "user", venue: "user", abstract: "llm" },
    });
  }

  it("列出手动字段与当前值，默认全部不勾选；勾选后按名单覆盖", () => {
    const runPrepareMeta = vi.fn(async () => undefined);
    useField.setState({
      dialog: "confirm-meta",
      dialogPaperId: "paper-1",
      paper: manualDetail(),
      selectedPaperId: "paper-1",
      runPrepareMeta,
    });
    render(<ConfirmMetaDialog />);
    // 手动字段逐项列出（含当前值），非手动字段（摘要）不在名单里。
    expect(screen.getByText("英文标题")).toBeInTheDocument();
    expect(screen.getByText("会议 / 期刊")).toBeInTheDocument();
    expect(screen.queryByText("摘要")).toBeNull();
    expect(screen.getByText(/已勾选 0 \/ 2 项/)).toBeInTheDocument();
    // 默认全不勾：点「保留我的修改」走 overwrite=false，不带名单。
    fireEvent.click(screen.getByRole("button", { name: "保留我的修改" }));
    expect(runPrepareMeta).toHaveBeenCalledWith("paper-1", false, false, { allowFields: undefined });

    // 重开对话框，勾选「会议 / 期刊」后按勾选覆盖。
    act(() => useField.setState({ dialog: "confirm-meta", dialogPaperId: "paper-1" }));
    fireEvent.click(screen.getByLabelText(/会议 \/ 期刊/));
    expect(screen.getByText(/已勾选 1 \/ 2 项/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "按勾选覆盖（1 / 2 项）" }));
    expect(runPrepareMeta).toHaveBeenLastCalledWith("paper-1", true, false, { allowFields: ["venue"] });
  });

  it("全选 / 全不选切换整批勾选", () => {
    useField.setState({
      dialog: "confirm-meta",
      dialogPaperId: "paper-1",
      paper: manualDetail(),
      selectedPaperId: "paper-1",
      runPrepareMeta: vi.fn(async () => undefined),
    });
    render(<ConfirmMetaDialog />);
    fireEvent.click(screen.getByRole("button", { name: "全选" }));
    expect(screen.getByText(/已勾选 2 \/ 2 项/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "全不选" }));
    expect(screen.getByText(/已勾选 0 \/ 2 项/)).toBeInTheDocument();
  });

  it("没有手动字段记录时退回整批语义说明", () => {
    useField.setState({
      dialog: "confirm-meta",
      dialogPaperId: "paper-1",
      paper: fakeDetail(),
      selectedPaperId: "paper-1",
    });
    render(<ConfirmMetaDialog />);
    expect(screen.getByText(/没有记录到具体的手动字段/)).toBeInTheDocument();
  });
});

describe("ConfirmNotesDialog · 逐块勾选覆盖", () => {
  function touchedDetail(): PaperDetail {
    const detail = fakeDetail({ userNotesTouched: true });
    return {
      ...detail,
      notes: {
        ...detail.notes,
        summary: { ...detail.notes.summary, content: "我的总结", userEdited: true },
        highlights: { ...detail.notes.highlights, content: "", userEdited: false },
      },
    };
  }

  it("改过的块默认保留、未改过的默认替换；按勾选名单起草", async () => {
    const runDraftNotes = vi.fn(async () => undefined);
    useField.setState({
      dialog: "confirm-notes",
      dialogPaperId: "paper-1",
      pendingDraftJob: "paper-1",
      paper: touchedDetail(),
      selectedPaperId: "paper-1",
      runDraftNotes,
    });
    render(<ConfirmNotesDialog />);
    expect(screen.getAllByText("你改过").length).toBeGreaterThan(0);
    expect(screen.getAllByText("未改过").length).toBe(4);
    // 默认：未改过的 4 块勾选，改过的「总结」不勾。
    expect(screen.getByText(/已勾选 4 \/ 5 块/)).toBeInTheDocument();
    expect(screen.getByText("我的总结")).toBeInTheDocument();
    // 勾上「总结」→ 5 块全替换。
    fireEvent.click(screen.getByLabelText(/总结/));
    expect(screen.getByText(/已勾选 5 \/ 5 块/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "按勾选覆盖（5 块）" }));
    await waitFor(() => expect(runDraftNotes).toHaveBeenCalledTimes(1));
    expect(runDraftNotes).toHaveBeenCalledWith("paper-1", true, { kinds: expect.arrayContaining(["summary", "highlights", "weaknesses", "implications", "remarks"]) });
  });

  it("全部保留后覆盖名单为空（没有任何块被替换）", async () => {
    const runDraftNotes = vi.fn(async () => undefined);
    useField.setState({
      dialog: "confirm-notes",
      dialogPaperId: "paper-1",
      pendingDraftJob: "paper-1",
      paper: touchedDetail(),
      selectedPaperId: "paper-1",
      runDraftNotes,
    });
    render(<ConfirmNotesDialog />);
    fireEvent.click(screen.getByRole("button", { name: "全部保留" }));
    expect(screen.getByText(/已勾选 0 \/ 5 块/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "按勾选覆盖（0 块）" }));
    await waitFor(() => expect(runDraftNotes).toHaveBeenCalledWith("paper-1", true, { kinds: [] }));
  });
});

describe("EditPaperDialog · 按打开快照保存（M7）", () => {
  it("只改标题时，后台补上的摘要不进入保存载荷", async () => {
    const detail = fakeDetail({ abstract: "", fieldSources: {} });
    openWith(detail);
    render(<EditPaperDialog />);
    fireEvent.change(screen.getByLabelText("英文标题"), { target: { value: "User Title" } });

    act(() => {
      useField.setState({
        paper: { ...detail, abstract: "filled by llm", fieldSources: { abstract: "llm" } },
      });
    });

    expect(screen.getByLabelText("英文标题")).toHaveValue("User Title");
    expect(screen.getByLabelText("摘要")).toHaveValue("filled by llm");
    fireEvent.click(screen.getByRole("button", { name: "保存论文信息" }));
    await waitFor(() => expect(useField.getState().savePaperPatch).toHaveBeenCalledTimes(1));
    const patch = vi.mocked(useField.getState().savePaperPatch).mock.calls[0]![1];
    expect(patch).toEqual({ title: "User Title" });
    expect(patch).not.toHaveProperty("abstract");
    expect(useField.getState().saveAuthors).not.toHaveBeenCalled();
  });

  it("刷新保留已改标题和脏标记，未改的摘要跟随库", async () => {
    const detail = fakeDetail({ abstract: "" });
    openWith(detail);
    const { container } = render(<EditPaperDialog />);
    fireEvent.change(screen.getByLabelText("英文标题"), { target: { value: "Dirty Title" } });

    act(() => {
      useField.setState({
        paper: { ...detail, abstract: "library abstract", updatedAt: "2024-06-01T00:00:00.000Z" },
      });
    });

    expect(screen.getByLabelText("英文标题")).toHaveValue("Dirty Title");
    expect(screen.getByLabelText("摘要")).toHaveValue("library abstract");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(useField.getState().dialog).toBe("edit-paper");
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("有修改尚未保存");
  });
});

describe("EditPaperDialog · 目标锁定与「完成」", () => {
  it("「完成」走未保存检查：有未保存修改时不直接关闭", () => {
    openWith(fakeDetail());
    render(<EditPaperDialog />);
    fireEvent.change(screen.getByLabelText("英文标题"), { target: { value: "改了没存" } });
    fireEvent.click(screen.getByRole("button", { name: "完成" }));
    expect(useField.getState().dialog).toBe("edit-paper");
    expect(screen.getByRole("alert")).toHaveTextContent("有修改尚未保存");
    fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
    expect(useField.getState().dialog).toBeNull();
  });

  it("保存失败：原因写在按钮旁，输入保留，重试成功后撤下", async () => {
    openWith(fakeDetail());
    const savePaperPatch = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error("磁盘只读。"));
    useField.setState({ savePaperPatch });
    render(<EditPaperDialog />);
    fireEvent.change(screen.getByLabelText("英文标题"), { target: { value: "没存上的标题" } });
    fireEvent.click(screen.getByRole("button", { name: "保存论文信息" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("没有保存：磁盘只读。输入已保留，可直接重试。");
    expect(screen.getByLabelText("英文标题")).toHaveValue("没存上的标题");
    savePaperPatch.mockResolvedValue(undefined);
    fireEvent.click(screen.getByRole("button", { name: "保存论文信息" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("打开后选中换成另一篇：保存仍写到打开时的那篇", async () => {
    const a = fakeDetail({ id: "paper-a", title: "A" });
    openWith(a);
    render(<EditPaperDialog />);
    fireEvent.change(screen.getByLabelText("英文标题"), { target: { value: "A 的新标题" } });
    // 后台刷新把选中改成 B（对话框目标仍是 A）
    vi.spyOn(repo, "getPaper").mockResolvedValue(a);
    act(() => useField.setState({ selectedPaperId: "paper-b", paper: fakeDetail({ id: "paper-b", title: "B" }) }));
    await waitFor(() => expect(screen.getByLabelText("英文标题")).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText("英文标题"), { target: { value: "A 的新标题" } });
    fireEvent.click(screen.getByRole("button", { name: "保存论文信息" }));
    await waitFor(() => expect(useField.getState().savePaperPatch).toHaveBeenCalled());
    expect(vi.mocked(useField.getState().savePaperPatch).mock.calls[0]![0]).toBe("paper-a");
  });
});

describe("EditPaperDialog · 选中被改走时保留未保存的修改", () => {
  it("后台导入改了选中：对话框不闪退，已输入的标题还在，保存仍写到原来那篇", async () => {
    const detail = fakeDetail();
    // 按 id 重读这篇时故意慢一拍，模拟读取期间的那几帧。
    let resolveLoad: (paper: PaperDetail) => void = () => undefined;
    const getPaper = vi.spyOn(repo, "getPaper").mockImplementation(
      () => new Promise<PaperDetail | null>((resolve) => (resolveLoad = resolve)),
    );
    openWith(detail);
    render(<EditPaperDialog />);
    fireEvent.change(screen.getByLabelText("英文标题"), { target: { value: "Unsaved Title" } });

    const other = fakeDetail({ id: "paper-2", title: "Imported Paper" });
    act(() => {
      useField.setState({ paper: other, selectedPaperId: other.id });
    });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByLabelText("英文标题")).toHaveValue("Unsaved Title");

    await act(async () => resolveLoad(detail));
    expect(getPaper).toHaveBeenCalledWith("paper-1");
    expect(screen.getByLabelText("英文标题")).toHaveValue("Unsaved Title");
    fireEvent.click(screen.getByRole("button", { name: "保存论文信息" }));
    await waitFor(() => expect(useField.getState().savePaperPatch).toHaveBeenCalledTimes(1));
    expect(vi.mocked(useField.getState().savePaperPatch).mock.calls[0]![0]).toBe("paper-1");
    getPaper.mockRestore();
  });
});

describe("EditPaperDialog · 保存全部并关闭", () => {
  it("一次提交著录与作者两处修改并关闭对话框", async () => {
    openWith(fakeDetail());
    render(<EditPaperDialog />);
    fireEvent.change(screen.getByLabelText("英文标题"), { target: { value: "New Title" } });
    fireEvent.click(screen.getByRole("button", { name: "编辑作者" }));
    fireEvent.change(screen.getByLabelText("作者 1"), { target: { value: "Alice Smith" } });

    fireEvent.click(screen.getByRole("button", { name: "保存全部并关闭" }));
    await waitFor(() => expect(useField.getState().dialog).toBeNull());
    expect(useField.getState().savePaperPatch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(useField.getState().savePaperPatch).mock.calls[0]![1]).toMatchObject({ title: "New Title" });
    expect(useField.getState().saveAuthors).toHaveBeenCalledTimes(1);
    expect(vi.mocked(useField.getState().saveAuthors).mock.calls[0]![1][0].name).toBe("Alice Smith");
  });

  it("年份非法时定位到年份字段：不保存、不关闭，作者也不动", async () => {
    openWith(fakeDetail());
    render(<EditPaperDialog />);
    fireEvent.change(screen.getByLabelText("英文标题"), { target: { value: "New Title" } });
    fireEvent.change(screen.getByLabelText("年份"), { target: { value: "abc" } });
    fireEvent.click(screen.getByRole("button", { name: "编辑作者" }));
    fireEvent.change(screen.getByLabelText("作者 1"), { target: { value: "Alice Smith" } });

    fireEvent.click(screen.getByRole("button", { name: "保存全部并关闭" }));
    await waitFor(() => expect(screen.getByLabelText("年份")).toHaveFocus());
    expect(useField.getState().dialog).toBe("edit-paper");
    expect(useField.getState().savePaperPatch).not.toHaveBeenCalled();
    expect(useField.getState().saveAuthors).not.toHaveBeenCalled();
  });

  it("没有修改时直接关闭，不触发任何保存", async () => {
    openWith(fakeDetail());
    render(<EditPaperDialog />);
    fireEvent.click(screen.getByRole("button", { name: "保存全部并关闭" }));
    await waitFor(() => expect(useField.getState().dialog).toBeNull());
    expect(useField.getState().savePaperPatch).not.toHaveBeenCalled();
    expect(useField.getState().saveAuthors).not.toHaveBeenCalled();
  });

  it("保存失败时留在对话框：成功的著录不重复提交，作者仍可重试", async () => {
    const detail = fakeDetail();
    useField.setState({
      dialog: "edit-paper",
      dialogPaperId: detail.id,
      paper: detail,
      selectedPaperId: detail.id,
      savePaperPatch: vi.fn(async () => undefined),
      saveAuthors: vi.fn(async () => {
        throw new Error("写入失败");
      }),
    });
    render(<EditPaperDialog />);
    fireEvent.change(screen.getByLabelText("英文标题"), { target: { value: "New Title" } });
    fireEvent.click(screen.getByRole("button", { name: "编辑作者" }));
    fireEvent.change(screen.getByLabelText("作者 1"), { target: { value: "Alice Smith" } });

    fireEvent.click(screen.getByRole("button", { name: "保存全部并关闭" }));
    await waitFor(() => expect(useField.getState().saveAuthors).toHaveBeenCalledTimes(1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(useField.getState().dialog).toBe("edit-paper");
    expect(useField.getState().savePaperPatch).toHaveBeenCalledTimes(1);
  });
});

describe("EditPaperDialog · 作者名单粘贴自动拆分", () => {
  it("粘贴整段名单拆分为逐项可校对的行（编号与括注机构剥掉）", async () => {
    openWith(fakeDetail());
    render(<EditPaperDialog />);
    fireEvent.click(screen.getByRole("button", { name: "编辑作者" }));
    fireEvent.click(screen.getByRole("button", { name: "粘贴整段名单…" }));

    fireEvent.change(screen.getByLabelText("粘贴作者名单"), {
      target: { value: "1. Alice Smith (MIT)\n（2）Bob Lee（北大）\n③ Carol Wu、张三" },
    });
    fireEvent.click(screen.getByRole("button", { name: "拆分为作者行" }));

    expect((screen.getByLabelText("作者 1") as HTMLInputElement).value).toBe("Alice Smith");
    expect((screen.getByLabelText("作者 2") as HTMLInputElement).value).toBe("Bob Lee");
    expect((screen.getByLabelText("作者 3") as HTMLInputElement).value).toBe("Carol Wu");
    expect((screen.getByLabelText("作者 4") as HTMLInputElement).value).toBe("张三");
    // 拆分即视为修改：直接保存作者会把新名单落库
    fireEvent.click(screen.getByRole("button", { name: "保存作者" }));
    await waitFor(() => expect(useField.getState().saveAuthors).toHaveBeenCalledTimes(1));
    const saved = vi.mocked(useField.getState().saveAuthors).mock.calls[0]![1];
    expect(saved.map((a) => a.name)).toEqual(["Alice Smith", "Bob Lee", "Carol Wu", "张三"]);
  });

  it("识别不到姓名时提示且不改动现有作者", async () => {
    openWith(fakeDetail());
    render(<EditPaperDialog />);
    fireEvent.click(screen.getByRole("button", { name: "编辑作者" }));
    fireEvent.click(screen.getByRole("button", { name: "粘贴整段名单…" }));
    fireEvent.change(screen.getByLabelText("粘贴作者名单"), { target: { value: "  、；, and " } });
    fireEvent.click(screen.getByRole("button", { name: "拆分为作者行" }));

    expect(screen.getByText(/没有识别到作者姓名/)).toBeInTheDocument();
    expect((screen.getByLabelText("作者 1") as HTMLInputElement).value).toBe("Haotian Liu");
  });

  it("拆分后逐行校对：上移 / 下移 / 删除后按新顺序保存", async () => {
    openWith(fakeDetail());
    render(<EditPaperDialog />);
    fireEvent.click(screen.getByRole("button", { name: "编辑作者" }));
    fireEvent.click(screen.getByRole("button", { name: "粘贴整段名单…" }));
    fireEvent.change(screen.getByLabelText("粘贴作者名单"), {
      target: { value: "Alice Smith, Bob Lee, Carol Wu" },
    });
    fireEvent.click(screen.getByRole("button", { name: "拆分为作者行" }));

    // 下移第一位 → [Bob, Alice, Carol]
    fireEvent.click(screen.getByRole("button", { name: "下移作者 1" }));
    expect((screen.getByLabelText("作者 1") as HTMLInputElement).value).toBe("Bob Lee");
    // 删除现在的第二位（Alice）
    fireEvent.click(screen.getByRole("button", { name: "删除作者 2" }));
    expect((screen.getByLabelText("作者 1") as HTMLInputElement).value).toBe("Bob Lee");
    expect((screen.getByLabelText("作者 2") as HTMLInputElement).value).toBe("Carol Wu");
    // 首位不能上移
    expect(screen.getByRole("button", { name: "上移作者 1" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "保存作者" }));
    await waitFor(() => expect(useField.getState().saveAuthors).toHaveBeenCalledTimes(1));
    expect(vi.mocked(useField.getState().saveAuthors).mock.calls[0]![1].map((a) => a.name)).toEqual([
      "Bob Lee",
      "Carol Wu",
    ]);
  });
});

describe("EditPaperDialog · 关联/替换本机 PDF", () => {
  function asTauri() {
    Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {}, configurable: true });
  }

  it("浏览器预览：字段保持只读并给出拖入舞台的指引，不显示选择按钮", () => {
    openWith(fakeDetail({ pdfPath: null }));
    render(<EditPaperDialog />);
    expect((screen.getByLabelText("本地 PDF") as HTMLInputElement).value).toBe("尚未关联本地 PDF");
    expect(screen.queryByRole("button", { name: "关联 PDF 文件…" })).toBeNull();
    expect(screen.getByText(/可在桌面应用中关联，或把文件拖进正文舞台/)).toBeInTheDocument();
  });

  it("已关联 PDF 的论文显示文件名与「替换 PDF 文件…」", () => {
    asTauri();
    openWith(fakeDetail());
    useField.setState({ attachPaperPdf: vi.fn(async () => undefined) });
    render(<EditPaperDialog />);
    expect((screen.getByLabelText("本地 PDF") as HTMLInputElement).value).toBe("/local/llava.pdf");
    expect(screen.getByRole("button", { name: "替换 PDF 文件…" })).toBeInTheDocument();
    expect(screen.getByText(/文件缺失时可点「替换 PDF 文件…」重新定位/)).toBeInTheDocument();
  });

  it("桌面端：选择文件后交给 attachPaperPdf（替换已有文件时按钮文案跟着变）", async () => {
    const { pickPdfFiles } = await import("../lib/mineru");
    asTauri();
    const attachPaperPdf = vi.fn(async () => undefined);
    openWith(fakeDetail({ pdfPath: null }));
    useField.setState({ attachPaperPdf });
    render(<EditPaperDialog />);
    fireEvent.click(screen.getByRole("button", { name: "关联 PDF 文件…" }));
    await waitFor(() => expect(pickPdfFiles).toHaveBeenCalledWith(false));
    vi.mocked(pickPdfFiles).mockResolvedValueOnce(["/papers/llava-v2.pdf"]);
    fireEvent.click(screen.getByRole("button", { name: "关联 PDF 文件…" }));
    await waitFor(() => expect(attachPaperPdf).toHaveBeenCalledWith("paper-1", "/papers/llava-v2.pdf"));
  });

});
