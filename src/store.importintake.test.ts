import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./lib/repo", () => ({
  repo: {
    stats: vi.fn(async () => ({ read: 0, total: 0, openSource: 0, queued: 0, running: 0 })),
    listJobs: vi.fn(async () => []),
    listDomains: vi.fn(async () => []),
    listPapers: vi.fn(async () => []),
    listArchive: vi.fn(async () => []),
    listIntake: vi.fn(async () => []),
    getPaper: vi.fn(async (id: string) => ({ id })),
    importLocalPdfs: vi.fn(),
  },
}));
vi.mock("@tauri-apps/plugin-store", () => ({ load: vi.fn() }));

import { repo } from "./lib/repo";
import { useField } from "./store";
import { dismissAll, getToasts } from "./toasts";

const importLocalPdfs = repo.importLocalPdfs as unknown as ReturnType<typeof vi.fn>;

beforeEach(() => {
  dismissAll();
  importLocalPdfs.mockReset();
  useField.setState({
    selectedDomainId: "d-1",
    selectedPaperId: "p-reviewing",
    importSummary: null,
    mode: "intake",
    search: "",
    effectiveProvider: "local" as never,
    mineru: { ...useField.getState().mineru, configured: true },
    dialog: null,
  } as never);
});

describe("从入库页发起导入：留在入库页，不打断正在核对的论文", () => {
  it("不改页面和选中，通知带「开始阅读第一篇」动作", async () => {
    importLocalPdfs.mockResolvedValue({ created: [{ id: "p-new" }], skipped: [] });
    await useField.getState().importPdfs(["/x/new.pdf"]);

    expect(useField.getState().mode).toBe("intake");
    expect(useField.getState().selectedPaperId).toBe("p-reviewing");
    const toast = getToasts().find((t) => t.tone === "ok")!;
    expect(toast.action?.label).toBe("开始阅读第一篇");
  });

  it("有失败篇目时保留失败提示，动作仍是「开始阅读第一篇」", async () => {
    importLocalPdfs.mockImplementation(async (_d: string, [p]: string[]) => {
      if (p.endsWith("bad.pdf")) throw new Error("磁盘已满");
      return { created: [{ id: "p-ok" }], skipped: [] };
    });
    await useField.getState().importPdfs(["/x/ok.pdf", "/x/bad.pdf"]);

    expect(useField.getState().mode).toBe("intake");
    expect(useField.getState().selectedPaperId).toBe("p-reviewing");
    // 没进来的文件列在入库页，不再另出一张小结卡。
    expect(useField.getState().importSummary).toBeNull();
    // 失败原因在同页的「导入失败」清单里，短通知只报篇数。
    const toast = getToasts().at(-1)!;
    expect(toast.tone).toBe("warn");
    expect(toast.text).toContain("已导入 1 篇，1 篇失败");
    expect(useField.getState().importFailures[0]).toMatchObject({ name: "bad.pdf", message: "磁盘已满" });
    expect(toast.action?.label).toBe("开始阅读第一篇");
  });

  it("现场模式发起导入维持原有跳转（mode=field、无阅读动作）", async () => {
    useField.setState({ mode: "field" } as never);
    importLocalPdfs.mockResolvedValue({ created: [{ id: "p-f" }], skipped: [] });
    await useField.getState().importPdfs(["/x/f.pdf"]);

    expect(useField.getState().mode).toBe("field");
    expect(useField.getState().selectedPaperId).toBe("p-f");
    const toast = getToasts().find((t) => t.tone === "ok")!;
    expect(toast.action).toBeUndefined();
  });
});
