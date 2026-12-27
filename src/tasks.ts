// 长操作（task）层：导入、导出、备份、恢复、软件更新。能数清的给进度条、数量和剩余时间；
// 数不清的只写正在做什么。界面有两处：操作发起的地方（导入对话框、设置页），
// 离开那里之后在右下角的进度卡（components/Notices.tsx）。两处读同一份状态，不会对不上。
import { startWait } from "./lib/wait";
import { log } from "./lib/logger";
import type { ToastAction, ToastTone } from "./toasts";

export type TaskKind = "import" | "export" | "backup" | "restore" | "update";

export interface TaskResult {
  tone: ToastTone;
  text: string;
  action?: ToastAction;
}

export interface Task {
  id: string;
  kind: TaskKind;
  /** 正在做什么，如「正在导入 PDF」。 */
  title: string;
  /** 当前这一项的名字（文件名）。 */
  detail?: string;
  done: number;
  /** 0 = 数不出来。 */
  total: number;
  unit: "count" | "bytes";
  startedAt: number;
  /** 最近一次完成一项的时刻：估剩余时间只按已完成部分算。 */
  doneAt: number;
  /** 等够 300ms 才显示。 */
  shown: boolean;
  cancelLabel?: string;
  cancelling: boolean;
  /** 已经结束：卡片原地变成结果，留到打开或关闭。 */
  result?: TaskResult;
}

export interface TaskInput {
  kind: TaskKind;
  title: string;
  total?: number;
  unit?: Task["unit"];
  /** 能真正停下来的才给；没有就不显示取消。 */
  cancel?: { label: string; run: () => void };
}

export interface TaskHandle {
  update: (change: Partial<Pick<Task, "title" | "detail" | "done" | "total">>) => void;
  /** 取消按下去之后不再能停（例如已经写完）时收回取消。 */
  dropCancel: () => void;
  /**
   * 结束。给了 result 且卡片已经露过面：原地变成结果，返回 true；
   * 否则直接收起，返回 false，由调用方用普通通知说结果。
   */
  finish: (result?: TaskResult | null) => Promise<boolean>;
}

let items: Task[] = [];
let nextId = 1;
const cancels = new Map<string, () => void>();
const listeners = new Set<() => void>();

export function subscribeTasks(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 内容不变时引用不变，可直接做 useSyncExternalStore 的快照。 */
export function getTasks(): Task[] {
  return items;
}

function commit(next: Task[]): void {
  items = next;
  listeners.forEach((listener) => listener());
}

function patch(id: string, change: Partial<Task>): void {
  commit(items.map((item) => (item.id === id ? { ...item, ...change } : item)));
}

export function startTask(input: TaskInput): TaskHandle {
  const id = `task-${nextId++}`;
  const { cancel } = input;
  if (cancel) cancels.set(id, cancel.run);
  // 同类的上一条结果让位给这一次。
  commit([
    ...items.filter((item) => !(item.kind === input.kind && item.result)),
    {
      id,
      kind: input.kind,
      title: input.title,
      done: 0,
      total: input.total ?? 0,
      unit: input.unit ?? "count",
      startedAt: Date.now(),
      doneAt: Date.now(),
      shown: false,
      ...(cancel ? { cancelLabel: cancel.label } : {}),
      cancelling: false,
    },
  ]);
  const wait = startWait(() => patch(id, { shown: true }));
  let ended = false;
  return {
    update: (change) => {
      if (!ended) patch(id, change.done === undefined ? change : { ...change, doneAt: Date.now() });
    },
    dropCancel: () => {
      cancels.delete(id);
      patch(id, { cancelLabel: undefined });
    },
    finish: async (result) => {
      if (ended) return false;
      ended = true;
      cancels.delete(id);
      await wait.end();
      const shown = items.find((item) => item.id === id)?.shown ?? false;
      if (result && shown) {
        patch(id, { result, cancelLabel: undefined, cancelling: false });
        const line = `任务结束：${result.text}`;
        if (result.tone === "error") log.error("ui", line);
        else if (result.tone === "warn") log.warn("ui", line);
        else log.info("ui", line);
        return true;
      }
      commit(items.filter((item) => item.id !== id));
      return false;
    },
  };
}

/** 用户点了取消：当前这一项做完就停；按钮留着但不再响应。 */
export function cancelTask(id: string): void {
  const item = items.find((entry) => entry.id === id);
  const run = cancels.get(id);
  if (!item || item.cancelling || !run) return;
  patch(id, { cancelling: true });
  log.info("ui", `用户取消：${item.title}`);
  run();
}

/** 关掉或打开结果卡片。 */
export function dismissTask(id: string): void {
  commit(items.filter((item) => item.id !== id || !item.result));
}

/** 测试专用。 */
export function resetTasks(): void {
  cancels.clear();
  commit([]);
}

/** 有了超过这么久的数据才估剩余时间，之前写「正在估算」。 */
const ESTIMATE_AFTER_MS = 1000;

/**
 * 还剩多久：按已完成部分的平均速度估，两项之间只往下走，不会越等越长；数据不够返回 null。
 */
export function remainingMs(
  { done, total, startedAt, doneAt }: Pick<Task, "done" | "total" | "startedAt" | "doneAt">,
  now = Date.now(),
): number | null {
  if (!total || done <= 0 || now - startedAt < ESTIMATE_AFTER_MS) return null;
  const each = (doneAt - startedAt) / done;
  // 当前这一项超时也至少留一点，不显示成已经做完。
  return done >= total ? 0 : Math.max(1000, each * (total - done) - (now - doneAt));
}
