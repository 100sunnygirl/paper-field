import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";

/** 写日志也走 invoke，只看备份这一条。 */
const backups = () => vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "auto_backup_database").length;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.mocked(invoke).mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

describe("每天的自动备份", () => {
  it("桌面版打开文库后做一次，一直开着时定期再问；重复启动不叠加", async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    vi.mocked(invoke).mockResolvedValue(null);
    const { startAutoBackup } = await import("./autoBackup");
    const failed = vi.fn();
    startAutoBackup(failed);
    startAutoBackup(failed);
    expect(backups()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(backups()).toBe(1);
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
    expect(backups()).toBe(2);
    expect(failed).not.toHaveBeenCalled();
  });

  it("没做成时把原因交给界面；浏览器预览不做", async () => {
    const { startAutoBackup } = await import("./autoBackup");
    const failed = vi.fn();
    startAutoBackup(failed);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(backups()).toBe(0);
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    vi.mocked(invoke).mockRejectedValue("磁盘空间不足，今天的自动备份没有做");
    startAutoBackup(failed);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(failed).toHaveBeenCalledWith("磁盘空间不足，今天的自动备份没有做");
  });
});
