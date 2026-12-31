import { beforeEach, describe, expect, it } from "vitest";
import { BACKUP_STALE_DAYS, daysSinceBackup, readLastBackup, restoreSummaryLines, writeLastBackup } from "./backup";

beforeEach(() => localStorage.clear());

describe("restoreSummaryLines", () => {
  const backup = { papers: 4, latestUpdatedAt: null, pdfs: 2, zipBytes: 3 * 1024 * 1024 };

  it("lists the backup size and the current library", () => {
    const text = restoreSummaryLines(backup, 4, 0).join("\n");
    expect(text).toContain("4 篇文献，2 个 PDF，3.0 MB");
    expect(text).toContain("最近更新：未知");
    expect(text).toContain("当前文库：4 篇文献");
    expect(text).not.toContain("会丢失");
  });

  it("warns when current papers are missing from the backup", () => {
    expect(restoreSummaryLines(backup, 10, 6).join("\n")).toContain("当前文库有 6 篇不在备份里");
  });

  it("warns even when both sides have the same number of papers", () => {
    expect(restoreSummaryLines(backup, 4, 4).join("\n")).toContain("当前文库有 4 篇不在备份里");
  });

  it("warns when the backup is larger but still misses current papers", () => {
    expect(restoreSummaryLines({ ...backup, papers: 9 }, 4, 2).join("\n")).toContain("当前文库有 2 篇不在备份里");
  });

  it("includes the notice about disabled settings", () => {
    expect(restoreSummaryLines({ ...backup, settingsNotice: "LLM AI 服务已全部停用" }, 4, 0)).toContain("LLM AI 服务已全部停用");
  });
});

describe("上次备份记录（localStorage）", () => {
  it("readLastBackup 在无记录或坏数据时返回 null", () => {
    expect(readLastBackup()).toBeNull();
    localStorage.setItem("paper-field.last-backup", "not-json{{");
    expect(readLastBackup()).toBeNull();
    localStorage.setItem("paper-field.last-backup", JSON.stringify({ at: "x" }));
    expect(readLastBackup()).toBeNull();
  });

  it("writeLastBackup 后可完整读回（时间 / 位置 / 规模）", () => {
    const record = { at: 1770000000000, where: "/Volumes/backup/paper-field-20261026.zip", papers: 12, pdfs: 9 };
    writeLastBackup(record);
    expect(readLastBackup()).toEqual(record);
  });

  it("daysSinceBackup 按整天计，不足一天为 0", () => {
    const now = Date.UTC(2026, 9, 27, 12, 0, 0);
    expect(daysSinceBackup(now - 3600_000, now)).toBe(0);
    expect(daysSinceBackup(now - 3 * 86400_000, now)).toBe(3);
    expect(BACKUP_STALE_DAYS).toBeGreaterThanOrEqual(1);
  });
});
