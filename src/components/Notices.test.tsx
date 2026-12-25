import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/repo", () => ({
  repo: { getPaper: vi.fn(async () => null) },
}));

import { repo } from "../lib/repo";
import { getNotices, pushNotice, resetNotices, unreadNotices } from "../notices";
import { useField } from "../store";
import { NoticeCards, NoticeList } from "./Notices";

const paused = {
  key: "parse-paused",
  tone: "error" as const,
  title: "MinerU 解析已暂停",
  body: "连续失败 3 篇，剩余 2 篇未处理。",
  needsDecision: true,
  actions: [
    { label: "去入库", to: "intake" as const },
    { label: "去设置", to: "settings" as const, target: "mineru" },
  ],
};

beforeEach(() => {
  resetNotices();
  useField.setState(useField.getInitialState(), true);
  document.title = "Paper Field / 论文现场";
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("NoticeCards", () => {
  it("后台消息留在屏幕上；到达时在常驻播报区念一次；标题带未读数", () => {
    render(<NoticeCards />);
    const region = screen.getByRole("status");
    expect(region).toBeEmptyDOMElement();
    act(() => void pushNotice(paused));
    expect(screen.getByRole("article", { name: "MinerU 解析已暂停" })).toBeInTheDocument();
    expect(region).toHaveTextContent("MinerU 解析已暂停。连续失败 3 篇");
    expect(document.title).toBe("(1) Paper Field / 论文现场");
    expect(document.body).toHaveFocus();
  });

  it("最多三张，其余进作业面板；面板开着时不重复弹", () => {
    render(<NoticeCards />);
    act(() => {
      for (let i = 1; i <= 7; i += 1) pushNotice({ tone: "ok", title: `消息 ${i}`, body: "正文" });
    });
    expect(screen.getAllByRole("article").map((card) => card.getAttribute("aria-label"))).toEqual([
      "消息 7",
      "消息 6",
      "消息 5",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "另有 4 条，在作业面板查看" }));
    expect(useField.getState().jobsOpen).toBe(true);
    expect(screen.queryAllByRole("article")).toHaveLength(0);
  });

  it("窄屏只露最新一张", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
    render(<NoticeCards />);
    act(() => {
      pushNotice({ tone: "ok", title: "旧", body: "正文" });
      pushNotice({ tone: "ok", title: "新", body: "正文" });
    });
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "另有 1 条，在作业面板查看" })).toBeInTheDocument();
  });

  it("按钮直达并算处理过；关闭只收起，要处理的仍计未读", async () => {
    const openSystemCard = vi.fn();
    useField.setState({ openSystemCard });
    render(<NoticeCards />);
    act(() => void pushNotice(paused));
    fireEvent.click(screen.getByRole("button", { name: "关闭通知：MinerU 解析已暂停" }));
    expect(screen.queryByRole("article")).toBeNull();
    expect(unreadNotices()).toBe(1);

    act(() => void pushNotice(paused));
    fireEvent.click(screen.getByRole("button", { name: "去设置" }));
    await waitFor(() => expect(openSystemCard).toHaveBeenCalledWith("mineru"));
    expect(unreadNotices()).toBe(0);
  });

  it("去的论文已删除：说明白，不打开空页面", async () => {
    vi.mocked(repo.getPaper).mockResolvedValue(null);
    render(<NoticeCards />);
    act(() => {
      pushNotice({ tone: "ok", title: "完成", body: "正文", actions: [{ label: "查看全文", to: "fulltext", target: "gone" }] });
    });
    fireEvent.click(screen.getByRole("button", { name: "查看全文" }));
    await waitFor(() => expect(useField.getState().flash?.text).toBe("这篇论文已不在库中。"));
  });

  it("模态对话框开着时等着，关掉再出现", async () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    document.body.append(dialog);
    render(<NoticeCards />);
    act(() => void pushNotice(paused));
    expect(screen.queryByRole("article")).toBeNull();
    act(() => dialog.remove());
    expect(await screen.findByRole("article")).toBeInTheDocument();
  });

  it("Esc 关闭有焦点的那张，焦点回到原处", () => {
    render(
      <>
        <button type="button">原处</button>
        <NoticeCards />
      </>,
    );
    act(() => void pushNotice(paused));
    act(() => screen.getByRole("button", { name: "原处" }).focus());
    const target = screen.getByRole("button", { name: "去入库" });
    act(() => target.focus());
    fireEvent.keyDown(target, { key: "Escape" });
    expect(screen.queryByRole("article")).toBeNull();
    expect(screen.getByRole("button", { name: "原处" })).toHaveFocus();
  });
});

describe("NoticeList", () => {
  it("没有通知时不占位置；打开即看过普通消息，要处理的标「待处理」", () => {
    const { unmount } = render(<NoticeList />);
    expect(screen.queryByRole("region", { name: "通知列表" })).toBeNull();
    unmount();
    pushNotice({ tone: "ok", title: "普通", body: "正文" });
    pushNotice(paused);
    render(<NoticeList />);
    const rows = within(screen.getByRole("region", { name: "通知列表" })).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("待处理");
    expect(unreadNotices()).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "全部清除" }));
    expect(getNotices().map((item) => item.title)).toEqual(["MinerU 解析已暂停"]);
    fireEvent.click(screen.getByRole("button", { name: "移除通知：MinerU 解析已暂停" }));
    expect(getNotices()).toEqual([]);
  });
});
