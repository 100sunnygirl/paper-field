import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/util", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/util")>()),
  isTauri: () => true,
}));
vi.mock("../lib/mineru", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/mineru")>()),
  openLocalPdf: vi.fn(),
  pickPdfFiles: vi.fn(),
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ listen: async () => () => undefined }),
}));

import { openLocalPdf, pickPdfFiles } from "../lib/mineru";
import { NOTE_DISPLAY_ORDER, type PaperDetail } from "../lib/types";
import { useField } from "../store";
import { ReadingStage } from "./Dossier";

function paper(id: string): PaperDetail {
  return {
    id,
    domainId: "d1",
    title: `论文 ${id}`,
    titleZh: null,
    abstract: "",
    year: null,
    venue: null,
    doi: null,
    arxivId: null,
    pdfUrl: null,
    pdfPath: `library/${id}.pdf`,
    codeUrl: null,
    codeOpenSource: "unknown",
    projectPage: null,
    readingStatus: "unread",
    readAt: null,
    createdAt: "2024-01-01T00:00:00.000Z",
    authors: [],
    notes: Object.fromEntries(
      NOTE_DISPLAY_ORDER.map((kind) => [kind, { id: kind, paperId: id, kind, content: "", source: "manual", userEdited: false }]),
    ),
    domain: { id: "d1", name: "多模态", code: "MM-01", summary: null, sortOrder: 0, createdAt: "2024-01-01T00:00:00.000Z" },
    parsedMarkdown: "",
  } as unknown as PaperDetail;
}

beforeAll(() => {
  globalThis.IntersectionObserver ??= class {
    observe() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  window.matchMedia ??= (() => ({ matches: true })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollIntoView ??= () => {};
});

beforeEach(() => {
  useField.setState(useField.getInitialState(), true);
  vi.mocked(openLocalPdf).mockReset();
  vi.mocked(pickPdfFiles).mockReset();
});

describe("ReadingStage · 打不开本地 PDF", () => {
  it("原因留在这篇论文上，可重新关联；换到别的论文不串", async () => {
    vi.mocked(openLocalPdf).mockRejectedValue(new Error("PDF 不存在"));
    vi.mocked(pickPdfFiles).mockResolvedValue(["/papers/found.pdf"]);
    const attachPaperPdf = vi.fn(async () => undefined);
    useField.setState({ mode: "field", paper: paper("p1"), selectedPaperId: "p1", attachPaperPdf });
    render(
      <ReadingStage
        focus={false}
        onToggleFocus={() => {}}
        listOpen={false}
        onToggleList={() => {}}
        contextOpen={false}
        onToggleContext={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /打开 PDF/ }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("打不开这篇论文的 PDF。");
    expect(alert).toHaveTextContent("PDF 不存在");
    expect(useField.getState().flash).toBeNull();

    act(() => useField.setState({ paper: paper("p2"), selectedPaperId: "p2" }));
    expect(screen.queryByRole("alert")).toBeNull();
    act(() => useField.setState({ paper: paper("p1"), selectedPaperId: "p1" }));

    fireEvent.click(screen.getByRole("button", { name: "重新关联" }));
    await waitFor(() => expect(attachPaperPdf).toHaveBeenCalledWith("p1", "/papers/found.pdf", { relink: true }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});
