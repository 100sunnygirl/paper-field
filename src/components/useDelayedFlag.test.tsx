import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDelayedFlag } from "./useDelayedFlag";

const tick = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("useDelayedFlag · 300 / 500", () => {
  it("300ms 内结束的等待从不显示", () => {
    const { result, rerender } = renderHook(({ on }) => useDelayedFlag(on), { initialProps: { on: true } });
    tick(299);
    rerender({ on: false });
    tick(2000);
    expect(result.current).toBe(false);
  });

  it("过了 300ms 才显示；出现后至少停留 500ms", () => {
    const { result, rerender } = renderHook(({ on }) => useDelayedFlag(on), { initialProps: { on: true } });
    tick(300);
    expect(result.current).toBe(true);
    tick(20);
    rerender({ on: false });
    tick(479);
    expect(result.current).toBe(true);
    tick(1);
    expect(result.current).toBe(false);
  });

  it("停留期间又开始等：不闪灭", () => {
    const { result, rerender } = renderHook(({ on }) => useDelayedFlag(on), { initialProps: { on: true } });
    tick(300);
    rerender({ on: false });
    tick(200);
    rerender({ on: true });
    tick(1000);
    expect(result.current).toBe(true);
  });
});
