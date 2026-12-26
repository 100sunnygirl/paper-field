import { fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./lib/repo", () => ({
  repo: {
    stats: vi.fn(async () => ({ read: 0, total: 0, openSource: 0, queued: 0, running: 0 })),
    listJobs: vi.fn(async () => []),
    listDomains: vi.fn(async () => []),
    listPapers: vi.fn(async () => []),
    listArchive: vi.fn(async () => []),
    listIntake: vi.fn(async () => []),
    getPaper: vi.fn(async () => null),
    importLocalPdfs: vi.fn(),
    adoptManualPdf: vi.fn(),
    attachPdfToPaper: vi.fn(),
  },
}));
vi.mock("@tauri-apps/plugin-store", () => ({ load: vi.fn() }));

import { Toasts } from "./components/Toasts";
import { repo } from "./lib/repo";
import { resetImportFailures } from "./lib/importFailures";
import { IMPORT_REASON_MAX, shortReason, useField } from "./store";
import { dismissAll, getToasts, notify } from "./toasts";

const importLocalPdfs = repo.importLocalPdfs as unknown as ReturnType<typeof vi.fn>;

beforeEach(() => {
  dismissAll();
  importLocalPdfs.mockReset();
  resetImportFailures();
  useField.setState({
    selectedDomainId: "d-1",
    mode: "field",
    search: "",
    effectiveProvider: null,
    mineru: { ...useField.getState().mineru, configured: false },
    importFailures: [],
  } as never);
});

describe("import failure reasons are shortened", () => {
  it("keeps short reasons, cuts long ones to IMPORT_REASON_MAX with an ellipsis", () => {
    expect(shortReason("文件损坏")).toBe("文件损坏");
    const long = "无法读取 /Users/someone/" + "很长的路径/".repeat(20) + "a.pdf";
    const cut = shortReason(long);
    expect([...cut].length).toBe(IMPORT_REASON_MAX);
    expect(cut.endsWith("…")).toBe(true);
  });
});

describe("retry failed imports", () => {
  it("the toast counts the failures and leads to 入库; retrying there re-imports only the failed paths", async () => {
    importLocalPdfs.mockImplementation(async (_d: string, [p]: string[]) => {
      if (p.endsWith("bad.pdf")) throw new Error("磁盘已满");
      return { created: [{ id: p }], skipped: [] };
    });
    await useField.getState().importPdfs(["/x/ok.pdf", "/x/bad.pdf"]);
    const toast = getToasts().find((t) => t.text.includes("失败"))!;
    expect(toast.tone).toBe("warn");
    expect(toast.text).toMatch(/^已导入 1 篇，1 篇失败。/);
    expect(toast.action?.label).toBe("查看");

    importLocalPdfs.mockClear();
    importLocalPdfs.mockImplementation(async (_d: string, [p]: string[]) => ({ created: [{ id: p }], skipped: [] }));
    render(createElement(Toasts));
    fireEvent.click(screen.getByRole("button", { name: "查看" }));
    await vi.waitFor(() => expect(useField.getState().mode).toBe("intake"));
    expect(useField.getState().importFailures[0]).toMatchObject({ name: "bad.pdf", message: "磁盘已满" });
    await useField.getState().retryImportFailures();
    expect(importLocalPdfs).toHaveBeenCalledTimes(1);
    expect(importLocalPdfs).toHaveBeenCalledWith("d-1", ["/x/bad.pdf"]);
  });

  it("retry imports into the domain the failed import targeted, even after switching domains", async () => {
    importLocalPdfs.mockImplementation(async () => {
      throw new Error("坏文件");
    });
    await useField.getState().importPdfs(["/x/bad.pdf"]);
    useField.setState({ selectedDomainId: "d-2" } as never);
    importLocalPdfs.mockReset();
    importLocalPdfs.mockImplementation(async (_d: string, [p]: string[]) => ({ created: [{ id: p }], skipped: [] }));
    await useField.getState().retryImportFailures();
    expect(importLocalPdfs).toHaveBeenCalledTimes(1);
    expect(importLocalPdfs).toHaveBeenCalledWith("d-1", ["/x/bad.pdf"]);
  });

  it("several failures are counted in one toast", async () => {
    importLocalPdfs.mockImplementation(async () => {
      throw new Error("坏文件");
    });
    await useField.getState().importPdfs(["/x/a.pdf", "/x/b.pdf"]);
    expect(getToasts().map((t) => t.text)).toEqual(["2 篇失败。"]);
    expect(getToasts()[0]).toMatchObject({ tone: "error", action: { label: "查看" } });
  });

  it("toasts without an action keep their normal auto-dismiss duration", () => {
    notify("error", "普通错误");
    expect(getToasts().find((t) => t.text === "普通错误")?.durationMs).toBeUndefined();
  });
});

describe("import failure list persistence", () => {
  it("导入失败的文件进入持久化清单（含目标领域与截断原因），成功的不进", async () => {
    importLocalPdfs.mockImplementation(async (_d: string, [p]: string[]) => {
      if (p.endsWith("bad.pdf")) throw new Error("磁盘已满");
      return { created: [{ id: p }], skipped: [] };
    });
    await useField.getState().importPdfs(["/x/ok.pdf", "/x/bad.pdf"]);
    const failures = useField.getState().importFailures;
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ path: "/x/bad.pdf", name: "bad.pdf", domainId: "d-1", message: "磁盘已满" });
  });

  it("确认重复（skipped）也算落定并移出清单", async () => {
    importLocalPdfs.mockImplementation(async (_d: string, [p]: string[]) => ({ created: [], skipped: [p] }));
    await useField.getState().importPdfs(["/x/dup.pdf"]);
    expect(useField.getState().importFailures).toEqual([]);
  });

  it("重试成功后清单自动清空；再失败则更新原因", async () => {
    importLocalPdfs.mockImplementation(async () => {
      throw new Error("磁盘已满");
    });
    await useField.getState().importPdfs(["/x/bad.pdf"]);
    expect(useField.getState().importFailures).toHaveLength(1);

    importLocalPdfs.mockImplementation(async (_d: string, [p]: string[]) => ({ created: [{ id: p }], skipped: [] }));
    await useField.getState().retryImportFailures();
    expect(useField.getState().importFailures).toEqual([]);

    importLocalPdfs.mockImplementation(async () => {
      throw new Error("另一个原因");
    });
    await useField.getState().importPdfs(["/x/bad.pdf"]);
    expect(useField.getState().importFailures[0]?.message).toBe("另一个原因");
  });

  it("retryImportFailures 按原目标领域分组重跑，切过领域也不改道", async () => {
    importLocalPdfs.mockImplementation(async () => {
      throw new Error("坏文件");
    });
    await useField.getState().importPdfs(["/x/a.pdf"]); // 目标 d-1
    await useField.getState().importPdfs(["/y/b.pdf"], undefined, "d-2");
    useField.setState({ selectedDomainId: "d-9" } as never);

    importLocalPdfs.mockClear();
    importLocalPdfs.mockImplementation(async (_d: string, [p]: string[]) => ({ created: [{ id: p }], skipped: [] }));
    await useField.getState().retryImportFailures();
    expect(importLocalPdfs).toHaveBeenCalledWith("d-1", ["/x/a.pdf"]);
    expect(importLocalPdfs).toHaveBeenCalledWith("d-2", ["/y/b.pdf"]);
    expect(importLocalPdfs).not.toHaveBeenCalledWith("d-9", expect.anything());
    expect(useField.getState().importFailures).toEqual([]);
  });

  it("清单为空时重试给提示不报错", async () => {
    await useField.getState().retryImportFailures();
    expect(getToasts().some((t) => t.text.includes("没有待重试的导入失败文件"))).toBe(true);
  });
});

describe("importSummary · 批量导入小结卡", () => {
  it("多文件导入后记录成功/跳过/失败小结；dismissImportSummary 清除", async () => {
    importLocalPdfs.mockImplementation(async (_d: string, [p]: string[]) => {
      if (p.endsWith("bad.pdf")) throw new Error("磁盘已满");
      if (p.endsWith("dup.pdf")) return { created: [], skipped: [p] };
      return { created: [{ id: p }], skipped: [] };
    });
    await useField.getState().importPdfsPerFile([
      { path: "/x/ok1.pdf", domainId: "d-1" },
      { path: "/x/ok2.pdf", domainId: "d-1" },
      { path: "/x/dup.pdf", domainId: "d-1" },
      { path: "/x/bad.pdf", domainId: "d-1" },
    ]);
    const summary = useField.getState().importSummary;
    expect(summary).not.toBeNull();
    expect(summary!.created).toBe(2);
    expect(summary!.skipped).toBe(1);
    expect(summary!.failed).toHaveLength(1);
    expect(summary!.failed[0]).toMatchObject({ name: "bad.pdf", message: "磁盘已满" });

    useField.getState().dismissImportSummary();
    expect(useField.getState().importSummary).toBeNull();
  });

  it("单篇成功导入不生成小结卡（不打扰），单篇失败生成", async () => {
    importLocalPdfs.mockImplementation(async (_d: string, [p]: string[]) => ({ created: [{ id: p }], skipped: [] }));
    await useField.getState().importPdfs(["/x/ok.pdf"]);
    expect(useField.getState().importSummary).toBeNull();

    importLocalPdfs.mockImplementation(async () => {
      throw new Error("坏文件");
    });
    await useField.getState().importPdfs(["/x/bad.pdf"]);
    expect(useField.getState().importSummary).not.toBeNull();
    expect(useField.getState().importSummary!.failed).toHaveLength(1);
  });
});

describe("importPdfsPerFile · 逐文件目标领域", () => {
  it("每个文件按自己的目标领域入库，结果按文件计数", async () => {
    importLocalPdfs.mockImplementation(async (d: string, [p]: string[]) => ({ created: [{ id: `${d}:${p}` }], skipped: [] }));
    const outcome = await useField.getState().importPdfsPerFile([
      { path: "/x/a.pdf", domainId: "d-1" },
      { path: "/y/b.pdf", domainId: "d-2" },
    ]);
    expect(importLocalPdfs).toHaveBeenCalledWith("d-1", ["/x/a.pdf"]);
    expect(importLocalPdfs).toHaveBeenCalledWith("d-2", ["/y/b.pdf"]);
    expect(outcome).toMatchObject({ created: 2, skipped: 0 });
    expect(outcome.failed).toEqual([]);
  });

  it("同一路径出现两次只导一次（按首次目标领域）", async () => {
    importLocalPdfs.mockImplementation(async (_d: string, [p]: string[]) => ({ created: [{ id: p }], skipped: [] }));
    await useField.getState().importPdfsPerFile([
      { path: "/x/a.pdf", domainId: "d-1" },
      { path: "/x/a.pdf", domainId: "d-2" },
    ]);
    expect(importLocalPdfs).toHaveBeenCalledTimes(1);
    expect(importLocalPdfs).toHaveBeenCalledWith("d-1", ["/x/a.pdf"]);
  });

  it("没带目标领域的条目按失败记账（含原因），不影响其余文件", async () => {
    importLocalPdfs.mockImplementation(async (_d: string, [p]: string[]) => ({ created: [{ id: p }], skipped: [] }));
    const outcome = await useField.getState().importPdfsPerFile([
      { path: "/x/ok.pdf", domainId: "d-1" },
      { path: "/x/orphan.pdf", domainId: "" },
    ]);
    expect(importLocalPdfs).toHaveBeenCalledTimes(1);
    expect(outcome.created).toBe(1);
    expect(outcome.failed).toEqual([
      { name: "orphan.pdf", path: "/x/orphan.pdf", domainId: "", message: "未指定目标领域" },
    ]);
  });

  it("逐文件失败按各自目标领域进入待重试清单，重试不改道", async () => {
    importLocalPdfs.mockImplementation(async (d: string) => {
      if (d === "d-2") throw new Error("坏文件");
      return { created: [{ id: "ok" }], skipped: [] };
    });
    await useField.getState().importPdfsPerFile([
      { path: "/x/a.pdf", domainId: "d-1" },
      { path: "/y/b.pdf", domainId: "d-2" },
    ]);
    const failures = useField.getState().importFailures;
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ path: "/y/b.pdf", domainId: "d-2" });

    importLocalPdfs.mockClear();
    importLocalPdfs.mockImplementation(async (_d: string, [p]: string[]) => ({ created: [{ id: p }], skipped: [] }));
    await useField.getState().retryImportFailures();
    expect(importLocalPdfs).toHaveBeenCalledWith("d-2", ["/y/b.pdf"]);
    expect(useField.getState().importFailures).toEqual([]);
  });
});

describe("attachPdfToPaper · 为已有条目补充文件", () => {
  const adoptManualPdf = repo.adoptManualPdf as unknown as ReturnType<typeof vi.fn>;
  const attach = repo.attachPdfToPaper as unknown as ReturnType<typeof vi.fn>;
  const getPaper = repo.getPaper as unknown as ReturnType<typeof vi.fn>;

  it("复制进文库后挂到目标论文；无解析源时不排队只提示", async () => {
    adoptManualPdf.mockResolvedValue({ libraryPath: "library/a-1.pdf", originalPath: "/x/a.pdf" });
    attach.mockResolvedValue("attached");
    getPaper.mockResolvedValue({ id: "p-1", title: "Attention Is All You Need", titleZh: null, domainId: "d-1" });
    await useField.getState().attachPdfToPaper("p-1", "/x/a.pdf");
    expect(adoptManualPdf).toHaveBeenCalledWith("/x/a.pdf");
    expect(attach).toHaveBeenCalledWith("p-1", { libraryPath: "library/a-1.pdf", originalPath: "/x/a.pdf" });
    expect(getToasts().some((t) => t.text.includes("已把文件补充到「Attention Is All You Need」"))).toBe(true);
    expect(getToasts().some((t) => t.text.includes("没有可用的解析源"))).toBe(true);
  });

  it("目标论文已有关联 PDF 时不替换，给说明", async () => {
    adoptManualPdf.mockResolvedValue({ libraryPath: "library/a-1.pdf", originalPath: "/x/a.pdf" });
    attach.mockResolvedValue("has-pdf");
    await useField.getState().attachPdfToPaper("p-1", "/x/a.pdf");
    expect(getToasts().some((t) => t.text.includes("已有关联 PDF，未替换"))).toBe(true);
  });

  it("复制阶段被拦（文件已在库中）时错误上抛并通知", async () => {
    adoptManualPdf.mockRejectedValue(new Error("这个 PDF 已在库中"));
    await expect(useField.getState().attachPdfToPaper("p-1", "/x/a.pdf")).rejects.toThrow("这个 PDF 已在库中");
    expect(getToasts().some((t) => t.text.includes("补充文件失败"))).toBe(true);
  });
});
