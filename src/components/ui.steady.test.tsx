import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Button } from "./ui";

/** jsdom 不排版：用一个可控的 ResizeObserver 告诉按钮「上一帧画了多大」。 */
let report: ((width: number, height: number) => void) | null = null;

class FakeResizeObserver {
  constructor(private callback: ResizeObserverCallback) {}
  observe(target: Element) {
    report = (width, height) =>
      this.callback(
        [{ target, borderBoxSize: [{ inlineSize: width, blockSize: height }] } as unknown as ResizeObserverEntry],
        this as unknown as ResizeObserver,
      );
  }
  unobserve() {}
  disconnect() {}
}

describe("Button busy · 忙碌期间尺寸不变", () => {
  beforeEach(() => vi.stubGlobal("ResizeObserver", FakeResizeObserver));
  afterEach(() => {
    vi.unstubAllGlobals();
    report = null;
  });

  it("按下前多大就保持多大，完成后放开；忙碌文案仍是可访问名称", () => {
    const { rerender } = render(<Button busy={false}>测试连接</Button>);
    report?.(92, 32);
    rerender(<Button busy>测试中…</Button>);
    const button = screen.getByRole("button", { name: "测试中…" });
    expect(button).toHaveStyle({ width: "92px", height: "32px" });
    expect(button).toHaveAttribute("aria-busy", "true");
    rerender(<Button busy={false}>测试连接</Button>);
    expect(button.style.width).toBe("");
    expect(button).not.toHaveAttribute("aria-busy", "true");
  });
});
