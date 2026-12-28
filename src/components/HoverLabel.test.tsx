import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HoverLabel } from "./HoverLabel";

const tip = () => document.getElementById("hover-label")!;
const shown = () => ("open" in tip().dataset ? tip().textContent : null);
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

function Bar() {
  return (
    <>
      <div data-tip-group="">
        <button type="button" aria-label="上移" data-tip="上移一位" />
        <button type="button" aria-describedby="note" data-tip="下移一位">
          下移
        </button>
        <button type="button">没有标签</button>
      </div>
      <p id="note">说明</p>
      <HoverLabel />
    </>
  );
}

describe("HoverLabel", () => {
  beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => void vi.useRealTimers());

  it("悬停 500ms 显示并关联 aria-describedby，收起后还原", () => {
    render(<Bar />);
    const down = screen.getByRole("button", { name: "下移" });
    fireEvent.pointerOver(down, { pointerType: "mouse" });
    wait(499);
    expect(shown()).toBeNull();
    wait(1);
    expect(shown()).toBe("下移一位");
    expect(down).toHaveAttribute("aria-describedby", "note hover-label");
    fireEvent.pointerOver(screen.getByText("说明"), { pointerType: "mouse" });
    expect(shown()).toBeNull();
    expect(down).toHaveAttribute("aria-describedby", "note");
  });

  it("移到组里没有标签的控件上：收起，不留着别人的说明", () => {
    render(<Bar />);
    fireEvent.pointerOver(screen.getByRole("button", { name: "上移" }), { pointerType: "mouse" });
    wait(500);
    fireEvent.pointerOver(screen.getByRole("button", { name: "没有标签" }), { pointerType: "mouse" });
    expect(shown()).toBeNull();
  });

  it("Tab 走到时立刻显示，Esc 收起", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<Bar />);
    await user.tab();
    expect(shown()).toBe("上移一位");
    await user.keyboard("{Escape}");
    expect(shown()).toBeNull();
  });

  it("触屏长按 500ms 显示，松手后停留 1500ms，松手的那次点击不触发按钮", () => {
    const onClick = vi.fn();
    render(
      <>
        <button type="button" data-tip="更多" onClick={onClick}>
          更多
        </button>
        <HoverLabel />
      </>,
    );
    const more = screen.getByRole("button", { name: "更多" });
    fireEvent.pointerDown(more, { pointerType: "touch", clientX: 10, clientY: 10 });
    wait(499);
    expect(shown()).toBeNull();
    wait(1);
    expect(shown()).toBe("更多");
    fireEvent.pointerUp(more, { pointerType: "touch", clientX: 10, clientY: 10 });
    fireEvent.pointerLeave(document.documentElement, { pointerType: "touch" });
    expect(shown()).toBe("更多");
    fireEvent.click(more);
    expect(onClick).not.toHaveBeenCalled();
    wait(1499);
    expect(shown()).toBe("更多");
    wait(1);
    expect(shown()).toBeNull();
  });

  it("焦点在元素之间移动时标签留着，窗口失焦才收起", () => {
    render(<Bar />);
    fireEvent.pointerOver(screen.getByRole("button", { name: "下移" }), { pointerType: "mouse" });
    wait(500);
    expect(shown()).toBe("下移一位");
    screen.getByRole("button", { name: "上移" }).focus();
    screen.getByRole("button", { name: "没有标签" }).focus();
    expect(shown()).toBe("下移一位");
    fireEvent.blur(window);
    expect(shown()).toBeNull();
  });
});
