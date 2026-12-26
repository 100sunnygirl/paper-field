import { beforeEach, describe, expect, it } from "vitest";
import {
  MAX_NOTICES,
  clearNotices,
  closeNotice,
  getNotices,
  markNoticesSeen,
  openNotice,
  pushNotice,
  reloadNotices,
  resetNotices,
  resolveNotice,
  unreadNotices,
} from "./notices";

const info = (title: string) => pushNotice({ tone: "ok", title, body: "正文" });
const todo = (title: string, key?: string) =>
  pushNotice({ tone: "error", title, body: "正文", needsDecision: true, ...(key ? { key } : {}) });

beforeEach(() => resetNotices());

describe("通知列表", () => {
  it("新的在前，重启后还在（含去向）", () => {
    info("甲");
    pushNotice({ tone: "error", title: "乙", body: "正文", actions: [{ label: "去入库", to: "intake" }] });
    reloadNotices();
    expect(getNotices().map((item) => item.title)).toEqual(["乙", "甲"]);
    expect(getNotices()[0]!.actions).toEqual([{ label: "去入库", to: "intake" }]);
  });

  it("关掉卡片：普通消息算看过；要处理的仍计未读，用了按钮才算处理", () => {
    const a = info("甲");
    const b = todo("乙");
    closeNotice(a);
    closeNotice(b);
    expect(getNotices().every((item) => !item.onScreen)).toBe(true);
    expect(unreadNotices()).toBe(1);
    openNotice(b);
    expect(unreadNotices()).toBe(0);
    expect(getNotices()).toHaveLength(2);
  });

  it("打开列表：普通消息已读，要处理的继续计数；全部清除也不丢它", () => {
    info("甲");
    todo("乙");
    markNoticesSeen();
    expect(unreadNotices()).toBe(1);
    clearNotices();
    expect(getNotices().map((item) => item.title)).toEqual(["乙"]);
  });

  it("同一件事只留最新一条；解决后按 key 撤下", () => {
    todo("暂停（旧）", "parse-paused");
    todo("暂停（新）", "parse-paused");
    expect(getNotices().map((item) => item.title)).toEqual(["暂停（新）"]);
    resolveNotice("parse-paused");
    expect(getNotices()).toEqual([]);
  });

  it("silent：只进列表和未读数，不上屏幕", () => {
    pushNotice({ tone: "error", title: "丙", body: "正文", silent: true });
    expect(getNotices()[0]!.onScreen).toBe(false);
    expect(unreadNotices()).toBe(1);
  });

  it("超过上限先丢不需处理的，要处理的留着", () => {
    todo("要处理");
    for (let i = 0; i < MAX_NOTICES + 5; i += 1) info(`消息 ${i}`);
    expect(getNotices()).toHaveLength(MAX_NOTICES);
    expect(getNotices().some((item) => item.title === "要处理")).toBe(true);
  });

  it("本机记录损坏时从空列表开始", () => {
    localStorage.setItem("paper-field.notices", '[{"id":1},"x"]');
    reloadNotices();
    expect(getNotices()).toEqual([]);
    localStorage.setItem("paper-field.notices", "{坏的");
    reloadNotices();
    expect(getNotices()).toEqual([]);
  });
});
