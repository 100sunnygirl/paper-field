// 通知（notice）层：不是用户此刻引起的消息——后台批次结束、连续失败已暂停、启动时读不到设置。
// 与 toasts.ts 分工：toast 回应刚做的动作，几秒后消失；notice 留在屏幕上直到打开、处理或关闭，
// 并一直留在作业面板顶部的列表里，重启也在（localStorage，只存本机、不随备份走）。
//
// 动作只存「去哪里」而不是函数，重启后按钮仍然可用；跳转由 components/Notices.tsx 执行。
// 弹出、关闭、打开都写运行日志，不留「有弹窗、无日志」的盲区。
import { log } from "./lib/logger";

export type NoticeTone = "ok" | "warn" | "error";

/** 动作的去向。target 是论文 id（fulltext / fields / diff）或设置卡锚点（settings）。 */
export interface NoticeAction {
  label: string;
  to: "intake" | "jobs" | "settings" | "fulltext" | "fields" | "diff";
  target?: string;
}

export interface Notice {
  id: string;
  /** 同一件事只留最新一条（如「解析已暂停」）；处理完可按 key 撤下。 */
  key?: string;
  tone: NoticeTone;
  title: string;
  body: string;
  at: number;
  /** 需要用户决定或修复：从屏幕上关掉后仍计入未读，直到处理或从列表移除。 */
  needsDecision: boolean;
  read: boolean;
  /** 卡片还在屏幕上。 */
  onScreen: boolean;
  /** 最多两个，主要的在最后。 */
  actions: NoticeAction[];
}

export interface NoticeInput {
  key?: string;
  tone: NoticeTone;
  title: string;
  body: string;
  needsDecision?: boolean;
  /** 只进列表和未读数，不弹卡片（「完成时提醒我」关着时的失败）。 */
  silent?: boolean;
  actions?: NoticeAction[];
}

const KEY = "paper-field.notices";
/** 列表上限：先丢最旧的已读，再丢最旧的不需处理的。 */
export const MAX_NOTICES = 50;

function isNotice(value: unknown): value is Notice {
  const item = value as Partial<Notice> | null;
  return (
    Boolean(item) &&
    typeof item!.id === "string" &&
    typeof item!.title === "string" &&
    typeof item!.body === "string" &&
    typeof item!.at === "number" &&
    Array.isArray(item!.actions) &&
    (item!.tone === "ok" || item!.tone === "warn" || item!.tone === "error")
  );
}

function load(): Notice[] {
  try {
    const raw = localStorage.getItem(KEY);
    const value = raw ? (JSON.parse(raw) as unknown) : null;
    return Array.isArray(value) ? value.filter(isNotice) : [];
  } catch {
    return [];
  }
}

/** 新 → 旧。 */
let items: Notice[] = load();
const listeners = new Set<() => void>();

export function subscribeNotices(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 当前列表（新 → 旧）；内容不变时引用不变，可直接做 useSyncExternalStore 的快照。 */
export function getNotices(): Notice[] {
  return items;
}

export function unreadNotices(list: Notice[] = items): number {
  return list.filter((item) => !item.read).length;
}

function commit(next: Notice[]): void {
  items = next;
  try {
    if (next.length) localStorage.setItem(KEY, JSON.stringify(next));
    else localStorage.removeItem(KEY);
  } catch {
    // 存不下时本次会话内仍可用。
  }
  listeners.forEach((listener) => listener());
}

function patch(id: string, change: Partial<Notice>): void {
  commit(items.map((item) => (item.id === id ? { ...item, ...change } : item)));
}

function trim(list: Notice[]): Notice[] {
  const next = [...list];
  while (next.length > MAX_NOTICES) {
    const last = (test: (item: Notice) => boolean) => next.map(test).lastIndexOf(true);
    const read = last((item) => item.read);
    const info = last((item) => !item.needsDecision);
    next.splice(read >= 0 ? read : info >= 0 ? info : next.length - 1, 1);
  }
  return next;
}

export function pushNotice(input: NoticeInput): string {
  const notice: Notice = {
    id: crypto.randomUUID(),
    ...(input.key ? { key: input.key } : {}),
    tone: input.tone,
    title: input.title,
    body: input.body,
    at: Date.now(),
    needsDecision: input.needsDecision === true,
    read: false,
    onScreen: input.silent !== true,
    actions: (input.actions ?? []).slice(0, 2),
  };
  const rest = notice.key ? items.filter((item) => item.key !== notice.key) : items;
  commit(trim([notice, ...rest]));
  const line = `${notice.title}：${notice.body}`;
  if (notice.tone === "error") log.error("ui", line);
  else if (notice.tone === "warn") log.warn("ui", line);
  else log.info("ui", line);
  return notice.id;
}

/** 关掉屏幕上的卡片：普通消息算看过了；需要处理的留在列表里，仍计未读。 */
export function closeNotice(id: string): void {
  const item = items.find((entry) => entry.id === id);
  if (!item) return;
  patch(id, { onScreen: false, read: item.read || !item.needsDecision });
  log.info("ui", `通知卡片已关闭：${item.title}`);
}

/** 用了卡片上的按钮：算处理过，留在列表里可回看。 */
export function openNotice(id: string): void {
  const item = items.find((entry) => entry.id === id);
  if (!item) return;
  patch(id, { onScreen: false, read: true });
  log.info("ui", `通知已打开：${item.title}`);
}

/** 从列表里移除。 */
export function removeNotice(id: string): void {
  if (items.some((item) => item.id === id)) commit(items.filter((item) => item.id !== id));
}

/** 「全部清除」：需要处理且还没处理的留下。 */
export function clearNotices(): void {
  commit(items.filter((item) => item.needsDecision && !item.read).map((item) => ({ ...item, onScreen: false })));
}

/** 用户打开了列表：普通消息都算看过；卡片收起，需要处理的继续计数。 */
export function markNoticesSeen(): void {
  if (!items.some((item) => item.onScreen || (!item.read && !item.needsDecision))) return;
  commit(items.map((item) => ({ ...item, onScreen: false, read: item.read || !item.needsDecision })));
}

/** 问题已经解决（重试成功提交、设置读到了）：撤下对应的通知。 */
export function resolveNotice(key: string): void {
  if (items.some((item) => item.key === key)) commit(items.filter((item) => item.key !== key));
}

/** 测试专用：清空内存与本机记录。 */
export function resetNotices(): void {
  commit([]);
}

/** 测试专用：模拟重启，重新从本机读取。 */
export function reloadNotices(): void {
  items = load();
  listeners.forEach((listener) => listener());
}
