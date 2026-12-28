import { afterEach, describe, expect, it, vi } from "vitest";
import { SIDEBAR_WIDTH, clampSidebarWidth, dragCollapses, loadSidebar, setSidebar } from "./sidebarPrefs";

const KEY = "paper-field.sidebar";

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("侧边栏偏好", () => {
  it("没存过时看窗口宽度决定展开", () => {
    vi.stubGlobal("innerWidth", 1440);
    expect(loadSidebar()).toEqual({ open: true, width: SIDEBAR_WIDTH.default, domainsFolded: false });
    vi.stubGlobal("innerWidth", 1100);
    expect(loadSidebar().open).toBe(false);
  });

  it("只改宽度不会把开合也固定下来", () => {
    setSidebar({ width: 220 });
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ width: 220 });
    vi.stubGlobal("innerWidth", 1440);
    expect(loadSidebar()).toMatchObject({ open: true, width: 220 });
  });

  it("坏数据回落默认，越界的宽度收回范围内", () => {
    localStorage.setItem(KEY, "{oops");
    expect(loadSidebar().width).toBe(SIDEBAR_WIDTH.default);
    localStorage.setItem(KEY, JSON.stringify({ width: 9999, open: "yes" }));
    expect(loadSidebar().width).toBe(SIDEBAR_WIDTH.max);
    expect(typeof loadSidebar().open).toBe("boolean");
  });

  it("拖得比最窄还窄一截才收起", () => {
    expect(clampSidebarWidth(130)).toBe(SIDEBAR_WIDTH.min);
    expect(dragCollapses(130)).toBe(false);
    expect(dragCollapses(100)).toBe(true);
  });
});
