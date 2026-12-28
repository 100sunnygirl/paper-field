/**
 * 左侧导航栏的本机偏好：展开 / 收成图标轨、展开时的宽度、「阅读」下的领域列表是否收起。
 * 只存 localStorage，不进文库。
 */
export interface SidebarPrefs {
  open: boolean;
  width: number;
  domainsFolded: boolean;
}

export const SIDEBAR_WIDTH = { min: 160, default: 184, max: 280 } as const;
/** 拖到比最窄还窄这么多，就收成图标轨。 */
const COLLAPSE_SLACK = 48;
/** 没有保存过偏好时：窗口够宽才默认展开，三栏之外还要给正文留够行长。 */
const OPEN_FROM = 1280;
const KEY = "paper-field.sidebar";

export function clampSidebarWidth(width: number): number {
  return Math.round(Math.min(SIDEBAR_WIDTH.max, Math.max(SIDEBAR_WIDTH.min, width)));
}

export function dragCollapses(width: number): boolean {
  return width < SIDEBAR_WIDTH.min - COLLAPSE_SLACK;
}

/** 宽度写在根元素上，不写在外壳上：外壳的行内样式归动效管，动完要清干净。 */
export function paintSidebarWidth(width: number): void {
  document.documentElement.style.setProperty("--pf-sidebar-width", `${width}px`);
}

/** 坏数据或读不到时当作没存过。 */
function readSaved(): Partial<SidebarPrefs> {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<SidebarPrefs> | null;
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

export function loadSidebar(): SidebarPrefs {
  const prefs: SidebarPrefs = {
    open: typeof window !== "undefined" && window.innerWidth >= OPEN_FROM,
    width: SIDEBAR_WIDTH.default,
    domainsFolded: false,
  };
  const value = readSaved();
  if (typeof value.open === "boolean") prefs.open = value.open;
  if (typeof value.width === "number" && Number.isFinite(value.width)) prefs.width = clampSidebarWidth(value.width);
  if (typeof value.domainsFolded === "boolean") prefs.domainsFolded = value.domainsFolded;
  return prefs;
}

let state = loadSidebar();
const listeners = new Set<() => void>();

export function subscribeSidebar(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getSidebar(): SidebarPrefs {
  return state;
}

export function setSidebar(patch: Partial<SidebarPrefs>): void {
  state = { ...state, ...patch };
  try {
    // 只存用户改过的项：没动过开合的人，默认值仍看窗口宽度。
    localStorage.setItem(KEY, JSON.stringify({ ...readSaved(), ...patch }));
  } catch {
    // 存不下（隐私模式等）：本会话仍生效。
  }
  for (const listener of listeners) listener();
}
