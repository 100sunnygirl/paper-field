import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestEngine, type TestEngineHandle } from "./test/helpers";
import type { SqlEngine } from "./lib/engine";
import { repo } from "./lib/repo";
import { useField } from "./store";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
const relaunch = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch }));

const holder = vi.hoisted(() => ({ engine: null as SqlEngine | null }));
vi.mock("./lib/engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/engine")>()),
  getEngine: () => Promise.resolve(holder.engine!),
}));

let handle: TestEngineHandle;
let domainId: string;
let paperId: string;

beforeEach(async () => {
  handle = await makeTestEngine();
  holder.engine = handle.engine;
  domainId = (await repo.createDomain({ name: "多模态", code: "MM-01" })).id;
  paperId = (await repo.createPaper({ domainId, title: "visual-instruction-tuning.pdf" })).id;
  useField.setState(useField.getInitialState(), true);
  useField.setState({
    selectedDomainId: domainId,
    selectedPaperId: paperId,
    paper: await repo.getPaper(paperId),
    dialog: "move-paper",
    dialogPaperId: paperId,
  });
});

afterEach(() => {
  handle.close();
  vi.unstubAllGlobals();
});

describe("reading holds on the store", () => {
  it("does not latch a note when the text did not change", async () => {
    await useField.getState().saveNote(paperId, "summary", "");
    const paper = (await repo.getPaper(paperId))!;
    expect(paper.notes.summary.userEdited).toBe(false);
    expect(paper.userNotesTouched).toBe(false);
    expect(paper.notes.summary.rev ?? 0).toBe(0);
  });

  it("creates a domain and moves the locked paper into it", async () => {
    await useField.getState().createDomainAndMove("对齐", undefined, { follow: true });
    const paper = (await repo.getPaper(paperId))!;
    const domains = await repo.listDomains();
    const created = domains.find((domain) => domain.name === "对齐");
    expect(created).toBeTruthy();
    expect(paper.domainId).toBe(created!.id);
    expect(useField.getState().selectedPaperId).toBe(paperId);
    expect(useField.getState().dialog).toBeNull();
  });

  it("undoes an accidental mark-read back to unread", async () => {
    useField.setState({ dialog: null, dialogPaperId: null });
    await useField.getState().markRead(paperId);
    expect((await repo.getPaper(paperId))!.readingStatus).toBe("read");
    const gen = useField.getState().pendingReadingUndos.at(-1)?.gen;
    expect(gen).toBeTypeOf("number");
    await useField.getState().undoMarkRead(gen!);
    const paper = (await repo.getPaper(paperId))!;
    expect(paper.readingStatus).toBe("unread");
    expect(paper.readAt).toBeNull();
  });

  it("restores a null stamp when 在读 was marked read", async () => {
    await repo.setReadingStatus(paperId, "reading");
    useField.setState({ dialog: null, dialogPaperId: null, paper: await repo.getPaper(paperId) });
    await useField.getState().markRead(paperId);
    expect((await repo.getPaper(paperId))!.readAt).not.toBeNull();
    await useField.getState().undoMarkRead(useField.getState().pendingReadingUndos.at(-1)!.gen);
    const paper = (await repo.getPaper(paperId))!;
    expect(paper.readingStatus).toBe("reading");
    expect(paper.readAt).toBeNull();
  });

  it("undoes a batch mark-read but keeps papers the reader changed afterwards", async () => {
    const firstReadAt = "2024-01-01T00:00:00.000Z";
    const add = async (title: string) => (await repo.createPaper({ domainId, title })).id;
    const [reading, alreadyRead, changedLater] = [await add("在读"), await add("已读"), await add("之后又改")];
    await repo.setReadingStatus(reading, "reading");
    await repo.setReadingStatus(alreadyRead, "read", firstReadAt);
    useField.setState({ checkedPaperIds: [paperId, reading, alreadyRead, changedLater] });

    await useField.getState().setCheckedReadingStatus("read");
    const undo = useField.getState().flash!.action!;
    expect(undo.label).toBe("撤销");
    await repo.setReadingStatus(changedLater, "reading");
    undo.run();
    await vi.waitFor(() => expect(useField.getState().flash?.text).toBe("已撤销 2 篇论文的阅读状态。"));

    const state = async (id: string) => {
      const paper = (await repo.getPaper(id))!;
      return [paper.readingStatus, paper.readAt];
    };
    expect(await state(paperId)).toEqual(["unread", null]);
    expect(await state(reading)).toEqual(["reading", null]);
    expect(await state(alreadyRead)).toEqual(["read", firstReadAt]);
    expect((await state(changedLater))[0]).toBe("reading");
  });

  it("offers no batch undo when nothing changed", async () => {
    await repo.setReadingStatus(paperId, "read");
    useField.setState({ checkedPaperIds: [paperId] });
    await useField.getState().setCheckedReadingStatus("read");
    expect(useField.getState().flash?.action).toBeUndefined();
  });

  it("shows venue and year on both sides of the restore preview", async () => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    await repo.updatePaper(paperId, { title: "LLaVA", venue: "NeurIPS", year: 2023 });
    invoke.mockImplementation(async (command: string) =>
      command === "restore_library_backup"
        ? { papers: 2 }
        : [
            { id: paperId, title: "LLaVA", titleZh: null, year: "2024", venue: "CVPR" },
            { id: "only-backup", title: "CLIP", titleZh: null, year: "2021", venue: null },
          ],
    );
    await useField.getState().restoreLibrary();
    const preview = useField.getState().restorePreview;
    if (preview.phase !== "previewed") throw new Error("no preview");
    expect(preview.diff.onlyBackup.rows.map((row) => row.label)).toEqual(["CLIP · 2021"]);
    expect(preview.diff.both.rows).toMatchObject([
      { label: "LLaVA · NeurIPS · 2023", backupLabel: "LLaVA · CVPR · 2024", renamed: true },
    ]);
  });
});

describe("restore on the store", () => {
  const summary = { papers: 0, latestUpdatedAt: null, pdfs: 0, zipBytes: 10 };
  const commands = () => invoke.mock.calls.map(([command]) => command);

  beforeEach(() => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    relaunch.mockClear();
    invoke.mockReset();
    invoke.mockImplementation(async (command: string) => {
      if (command === "restore_library_backup") return summary;
      if (command === "restore_staged_titles") return [];
    });
  });

  it("previews the paper loss, then commits before relaunching", async () => {
    relaunch.mockImplementation(async () => expect(commands()).toContain("restore_commit_preview"));
    await useField.getState().restoreLibrary();
    expect(useField.getState().dialog).toBe("restore-diff");
    expect(useField.getState().restorePreview).toMatchObject({
      phase: "previewed",
      summary: expect.arrayContaining([expect.stringContaining("当前文库有 1 篇不在备份里")]),
    });
    expect(relaunch).not.toHaveBeenCalled();
    await useField.getState().confirmRestore();
    expect(commands()).toEqual(["restore_library_backup", "restore_staged_titles", "restore_commit_preview"]);
    expect(relaunch).toHaveBeenCalledTimes(1);
  });

  it("warns about the current papers the backup lacks, even with equal counts", async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === "restore_library_backup") return { ...summary, papers: 1 };
      if (command === "restore_staged_titles") return [{ id: "other", title: "Another paper", titleZh: null, year: null, venue: null }];
    });
    await useField.getState().restoreLibrary();
    expect(useField.getState().restorePreview).toMatchObject({
      phase: "previewed",
      summary: expect.arrayContaining([expect.stringContaining("当前文库有 1 篇不在备份里")]),
    });
  });

  it("does not warn when the backup holds every current paper", async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === "restore_library_backup") return { ...summary, papers: 1 };
      if (command === "restore_staged_titles") return [{ id: paperId, title: "visual-instruction-tuning.pdf", titleZh: null, year: null, venue: null }];
    });
    await useField.getState().restoreLibrary();
    const preview = useField.getState().restorePreview;
    expect(preview.phase).toBe("previewed");
    expect(preview.phase === "idle" ? [] : preview.summary).not.toEqual(
      expect.arrayContaining([expect.stringContaining("会丢失")]),
    );
  });

  it("abandons the staged copy on cancel and never relaunches", async () => {
    await useField.getState().restoreLibrary();
    await useField.getState().cancelRestore();
    expect(commands().at(-1)).toBe("restore_abandon");
    expect(useField.getState()).toMatchObject({ dialog: null, restorePreview: { phase: "idle" } });
    await useField.getState().confirmRestore();
    expect(relaunch).not.toHaveBeenCalled();
  });

  it("does nothing when the file dialog is cancelled", async () => {
    invoke.mockResolvedValue(null);
    await useField.getState().restoreLibrary();
    expect(commands()).toEqual(["restore_library_backup"]);
    expect(useField.getState().restorePreview.phase).toBe("idle");
  });

  it("stays on the current library when the commit fails", async () => {
    await useField.getState().restoreLibrary();
    invoke.mockRejectedValue(new Error("marker locked"));
    await useField.getState().confirmRestore();
    expect(relaunch).not.toHaveBeenCalled();
    expect(useField.getState().restorePreview.phase).toBe("previewed");
  });
});
