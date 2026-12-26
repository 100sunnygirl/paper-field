import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { beginEdit, hasPendingEdits, pendingPatch } from "./instantEdits";
import type { Paper } from "./types";
import { startWait } from "./wait";

const saved = { id: "p", readingStatus: "unread", tags: ["旧"] } as unknown as Paper;

describe("beginEdit", () => {
  it("同一篇的写入排队；后改的先失败，退回到库里确认过的值", async () => {
    const first = beginEdit("p", { readingStatus: "reading" }, saved);
    const second = beginEdit("p", { readingStatus: "read" }, { ...saved, readingStatus: "reading" } as Paper);
    let started = false;
    void second.turn.then(() => (started = true));
    await first.turn;
    await Promise.resolve();
    expect(started).toBe(false);
    expect(pendingPatch("p")).toEqual({ readingStatus: "read" });
    first.saved();
    await second.turn;
    expect(second.failed()).toEqual({ readingStatus: "reading" });
    expect(hasPendingEdits()).toBe(false);
  });

  it("前一次失败不会把后一次的值盖回去；两次都失败才回到最初", () => {
    const first = beginEdit("p", { readingStatus: "reading", tags: ["新"] }, saved);
    const second = beginEdit("p", { readingStatus: "read" }, saved);
    expect(first.failed()).toEqual({ tags: ["旧"] });
    expect(second.failed()).toEqual({ readingStatus: "unread" });
    expect(hasPendingEdits()).toBe(false);
  });
});

describe("startWait", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("300ms 内结束就从不显示；显示了至少停 500ms", async () => {
    const show = vi.fn();
    await startWait(show).end();
    vi.advanceTimersByTime(1000);
    expect(show).not.toHaveBeenCalled();

    const slow = startWait(show);
    vi.advanceTimersByTime(299);
    expect(show).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(show).toHaveBeenCalledTimes(1);
    let ended = false;
    void slow.end().then(() => (ended = true));
    await vi.advanceTimersByTimeAsync(499);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(ended).toBe(true);
  });
});
