import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PremigrateList } from "./PremigrateList";

vi.mock("@tauri-apps/plugin-process", () => ({
  relaunch: vi.fn(async () => undefined),
}));

const sampleSnapshots = [
  {
    name: "paper-field.db.premigrate-v6-to-v7-1760000000000",
    kind: "upgrade",
    fromVersion: 6,
    toVersion: 7,
    createdMs: 1760000000000,
    bytes: 2 * 1024 * 1024,
    schemaVersion: 6,
    papers: 28,
  },
  {
    name: "paper-field.db.premigrate-1750000000000",
    kind: "upgrade",
    fromVersion: null,
    toVersion: null,
    createdMs: 1750000000000,
    bytes: 512 * 1024,
    schemaVersion: 5,
    papers: 12,
  },
  {
    name: "paper-field.db.premigrate-v98-to-v99-1770000000000",
    kind: "upgrade",
    fromVersion: 98,
    toVersion: 99,
    createdMs: 1770000000000,
    bytes: 4 * 1024 * 1024,
    schemaVersion: 98,
    papers: 40,
  },
];

beforeEach(() => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
});

afterEach(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

describe("PremigrateList · 升级前的备份列表", () => {
  it("展示版本跨度、篇数与大小；支持打开所在文件夹、确认后恢复并重启、二次确认删除；禁用高于当前版本的快照", async () => {
    const core = await import("@tauri-apps/api/core");
    const dialog = await import("@tauri-apps/plugin-dialog");
    const proc = await import("@tauri-apps/plugin-process");
    const invokeMock = vi.mocked(core.invoke);
    const askMock = vi.mocked(dialog.ask);
    const relaunchMock = vi.mocked(proc.relaunch);

    let list = [...sampleSnapshots];
    invokeMock.mockReset();
    askMock.mockReset();
    relaunchMock.mockReset();

    invokeMock.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "list_premigrate_backups") return [...list];
      if (cmd === "reveal_premigrate_backup") return undefined;
      if (cmd === "restore_premigrate_backup") return "/cfg/pre-restore-1";
      if (cmd === "delete_premigrate_backup") {
        const name = (args as { name: string }).name;
        list = list.filter((item) => item.name !== name);
        return undefined;
      }
      if (cmd === "db_close") return undefined;
      throw new Error(`unexpected ${cmd}`);
    });

    render(<PremigrateList />);

    await waitFor(() => {
      expect(screen.getByText(/v6 → v7/)).toBeInTheDocument();
    });
    expect(screen.getByText(/数据库 v5/)).toBeInTheDocument();
    expect(screen.getByText(/28 篇/)).toBeInTheDocument();

    // 高于当前应用版本的快照禁止回滚
    const futureRestoreBtn = screen.getByRole("button", {
      name: "恢复到 paper-field.db.premigrate-v98-to-v99-1770000000000",
    });
    expect(futureRestoreBtn).toBeDisabled();

    // 定位文件
    fireEvent.click(
      screen.getByRole("button", { name: "打开所在文件夹 paper-field.db.premigrate-v6-to-v7-1760000000000" }),
    );
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith("reveal_premigrate_backup", {
        name: "paper-field.db.premigrate-v6-to-v7-1760000000000",
      });
    });

    // 回滚到此快照：确认后调用 restore_premigrate_backup 并重启
    askMock.mockResolvedValueOnce(true);
    fireEvent.click(
      screen.getByRole("button", { name: "恢复到 paper-field.db.premigrate-v6-to-v7-1760000000000" }),
    );
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith("restore_premigrate_backup", {
        name: "paper-field.db.premigrate-v6-to-v7-1760000000000",
      });
      expect(relaunchMock).toHaveBeenCalledTimes(1);
    });

    // 删除快照：确认后从列表移除
    askMock.mockResolvedValueOnce(true);
    fireEvent.click(
      screen.getByRole("button", { name: "删除备份 paper-field.db.premigrate-1750000000000" }),
    );
    await waitFor(() => {
      expect(screen.queryByText(/数据库 v5/)).toBeNull();
    });
  });

  it("自救页模式（allowDelete=false）隐藏删除按钮，避免紧急恢复时误删快照", async () => {
    const core = await import("@tauri-apps/api/core");
    vi.mocked(core.invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "list_premigrate_backups") return [sampleSnapshots[0]];
      return undefined;
    });

    render(<PremigrateList allowDelete={false} />);
    await waitFor(() => {
      expect(screen.getByText("升级前的备份")).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: /删除快照/ })).toBeNull();
    expect(screen.getByRole("button", { name: /恢复到/ })).toBeInTheDocument();
  });

  it("自动备份与换下来的旧数据各成一组；旧数据只在自救页列出，且不给删除", async () => {
    const core = await import("@tauri-apps/api/core");
    const base = { fromVersion: null, toVersion: null, bytes: 1024, schemaVersion: 8 };
    vi.mocked(core.invoke).mockImplementation(async (cmd: string) =>
      cmd === "list_premigrate_backups"
        ? [
            { ...base, name: "paper-field.db.auto-v8-p7-1760000000000", kind: "auto", createdMs: 1760000000000, papers: 7 },
            { ...base, name: "pre-restore-1750000000000", kind: "replaced", createdMs: 1750000000000, papers: 5 },
          ]
        : undefined,
    );
    const { unmount } = render(<PremigrateList />);
    await screen.findByRole("heading", { name: "自动备份" });
    expect(screen.queryByText("换下来的旧数据")).toBeNull();
    expect(screen.getByRole("button", { name: /^删除备份/ })).toBeInTheDocument();
    unmount();

    render(<PremigrateList kinds={["auto", "replaced", "upgrade"]} />);
    await screen.findByRole("heading", { name: "换下来的旧数据" });
    expect(screen.getByRole("button", { name: "恢复到 pre-restore-1750000000000" })).toBeEnabled();
    expect(screen.getAllByRole("button", { name: /^删除备份/ })).toHaveLength(1);
  });
});
