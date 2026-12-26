import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Announcer } from "./Announcer";
import { Button, SlowNote } from "./ui";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe("Button · busy", () => {
  it("文字不变、不丢焦点、按不动第二次；300ms 后才出现忙碌点，至少停 500ms", () => {
    const onClick = vi.fn();
    const ui = (busy: boolean) => (
      <>
        <Announcer />
        <Button type="button" busy={busy} onClick={onClick}>
          创建论文
        </Button>
      </>
    );
    const { rerender, container } = render(ui(false));
    const button = screen.getByRole("button", { name: "创建论文" });
    button.focus();
    fireEvent.click(button);
    rerender(ui(true));
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(button).toHaveFocus();
    expect(button).not.toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button).toHaveTextContent(/^创建论文$/);
    pass(299);
    expect(container.querySelector(".ef-pulse")).toBeNull();
    pass(1);
    expect(container.querySelector(".ef-pulse")).not.toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("正在处理：创建论文");
    rerender(ui(false));
    pass(499);
    expect(container.querySelector(".ef-pulse")).not.toBeNull();
    pass(1);
    expect(container.querySelector(".ef-pulse")).toBeNull();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("很快完成的操作不出现忙碌点；quiet 只拦按键，不出现忙碌点", () => {
    const { rerender, container } = render(<Button busy>保存</Button>);
    pass(200);
    rerender(<Button busy={false}>保存</Button>);
    pass(1000);
    expect(container.querySelector(".ef-pulse")).toBeNull();
    const onClick = vi.fn();
    rerender(
      <Button busy="quiet" onClick={onClick}>
        保存
      </Button>,
    );
    pass(1000);
    fireEvent.click(screen.getByRole("button"));
    expect(onClick).not.toHaveBeenCalled();
    expect(container.querySelector(".ef-pulse")).toBeNull();
  });

  it("超过 10 秒才说明比平时久", () => {
    render(<SlowNote active />);
    pass(9_999);
    expect(screen.queryByText(/比平时久/)).toBeNull();
    pass(1);
    expect(screen.getByText(/比平时久/)).toBeInTheDocument();
  });
});
