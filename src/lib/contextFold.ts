/**
 * 资料栏区块的折叠偏好（本机 localStorage 记忆）：
 * toc（本页目录）/ sections（目录里的全文小节）/ links（资料与链接）/ ai（AI 助手）/ appearance（阅读外观）。
 * 阅读状态与本篇状态不参与折叠——它们是常驻信息。
 * 资料栏在右栏与窄屏抽屉里可能同时挂两份实例，用外部store保持同步。
 */

export type ContextBlockId = "toc" | "sections" | "links" | "ai" | "appearance";

/** 没动过折叠开关时的样子：读论文时一直用的展开，偶尔用一次的收起。 */
export const CONTEXT_FOLD_DEFAULTS: Record<ContextBlockId, boolean> = {
  toc: false,
  sections: true,
  links: false,
  ai: true,
  appearance: true,
};

export const CONTEXT_BLOCK_IDS = Object.keys(CONTEXT_FOLD_DEFAULTS) as ContextBlockId[];

export interface ContextFoldState {
  folded: Partial<Record<ContextBlockId, boolean>>;
}

const KEY = "paper-field.context-fold";

function normalize(value: unknown): ContextFoldState {
  const folded: Partial<Record<ContextBlockId, boolean>> = {};
  if (value && typeof value === "object") {
    for (const id of CONTEXT_BLOCK_IDS) {
      const flag = (value as Record<string, unknown>)[id];
      if (typeof flag === "boolean") folded[id] = flag;
    }
  }
  return { folded };
}

function load(): ContextFoldState {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(KEY);
    return raw ? normalize(JSON.parse(raw) as unknown) : { folded: {} };
  } catch {
    return { folded: {} };
  }
}

let state: ContextFoldState = load();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** useSyncExternalStore 的订阅入口。 */
export function subscribeContextFold(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** useSyncExternalStore 的快照（引用稳定：只在变更时换新对象）。 */
export function getContextFold(): ContextFoldState {
  return state;
}

/** 展开 / 折叠一个区块：更新内存快照并写穿到 localStorage。 */
export function setContextFolded(id: ContextBlockId, folded: boolean): void {
  state = { folded: { ...state.folded, [id]: folded } };
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(KEY, JSON.stringify(state.folded));
  } catch {
    // 存不下（隐私模式等）：本会话仍生效。
  }
  emit();
}
