import { afterEach, describe, expect, it, vi } from "vitest";
import { afterPress } from "./press";

describe("afterPress · 按下期间不挪动版面", () => {
  afterEach(() => {
    window.dispatchEvent(new Event("pointerup"));
    vi.useRealTimers();
  });

  it("没有按着：立即执行", () => {
    const run = vi.fn();
    afterPress(run);
    expect(run).toHaveBeenCalledWith(false);
  });

  it("按着：等松手且 click 派发之后才执行，只执行一次", () => {
    vi.useFakeTimers();
    const order: string[] = [];
    window.dispatchEvent(new Event("pointerdown"));
    afterPress((deferred) => order.push(`run:${deferred}`));
    expect(order).toEqual([]);
    window.dispatchEvent(new Event("pointerup"));
    order.push("click");
    vi.runAllTimers();
    window.dispatchEvent(new Event("pointerup"));
    vi.runAllTimers();
    expect(order).toEqual(["click", "run:true"]);
  });

  it("指针被系统取消也会执行，不会把保存吞掉", () => {
    vi.useFakeTimers();
    const run = vi.fn();
    window.dispatchEvent(new Event("pointerdown"));
    afterPress(run);
    window.dispatchEvent(new Event("pointercancel"));
    vi.runAllTimers();
    expect(run).toHaveBeenCalledTimes(1);
  });
});
