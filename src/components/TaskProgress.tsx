import { useEffect, useState, useSyncExternalStore } from "react";
import { formatBytes } from "../lib/backup";
import { formatSpanShort } from "../lib/util";
import { LOADING_LONG_MS } from "../lib/wait";
import { cancelTask, getTasks, remainingMs, subscribeTasks, type Task, type TaskKind } from "../tasks";
import { announce } from "./Announcer";
import { Button } from "./ui";

export function useTasks(): Task[] {
  return useSyncExternalStore(subscribeTasks, getTasks);
}

/** 正在进行、且已经等够 300ms 的那一个；没有就是 null。 */
export function useRunningTask(kind: TaskKind): Task | null {
  return useTasks().find((task) => task.kind === kind && task.shown && !task.result) ?? null;
}

/**
 * 长操作的进度：数得清的写数量、已用与剩余时间，配真实比例的进度条；数不清的写正在做什么，
 * 超过约 10 秒再说明比平时久。行数固定，数字变化不会挤动别的内容。
 */
export function TaskProgress({
  title,
  detail,
  done,
  total,
  unit = "count",
  startedAt,
  doneAt,
  cancelLabel,
  cancelling = false,
  onCancel,
}: {
  title: string;
  detail?: string;
  done: number;
  total: number;
  unit?: Task["unit"];
  startedAt: number;
  doneAt: number;
  cancelLabel?: string;
  cancelling?: boolean;
  onCancel?: () => void;
}) {
  // 单个大文件耗时很长时数字不动，已用时间每秒走一格，看得出还在进行。
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  // 开始时念一次在做什么；之后的数字由进度条的值提供，不逐项打断。
  useEffect(() => {
    announce(title);
    return () => announce("");
  }, [title]);
  const at = Math.max(now, startedAt);
  const percent = total ? Math.min(100, Math.round((done / total) * 100)) : 0;
  const amount = !total ? "" : unit === "bytes" ? `${formatBytes(done)} / ${formatBytes(total)}` : `${done}/${total}`;
  const left = remainingMs({ done, total, startedAt, doneAt }, at);
  const spent = at - startedAt;
  const time = cancelling
    ? "正在停止，等当前这一项完成"
    : total
      ? left === null
        ? "正在估算剩余时间"
        : `已用 ${formatSpanShort(spent)} · 预计剩余 ${formatSpanShort(left)}`
      : spent >= LOADING_LONG_MS
        ? "比平时久。可以先去做别的，完成后会在右下角提示"
        : `已用 ${formatSpanShort(spent)}`;
  return (
    <div className="ef-task">
      <p className="ef-task-line">
        <span className="ef-task-title">{[amount ? `${title} ${amount}` : title, detail].filter(Boolean).join(" · ")}</span>
        {total ? <span className="mono">{percent}%</span> : null}
      </p>
      <div
        className={total ? "ef-task-bar" : "ef-task-bar is-open"}
        role="progressbar"
        aria-label={title}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={total ? percent : undefined}
        aria-valuetext={amount || undefined}
      >
        <i style={total ? { width: `${percent}%` } : undefined} />
      </div>
      <p className="ef-task-line">
        <span>{time}</span>
        {onCancel && cancelLabel ? (
          <Button type="button" size="sm" variant="text" busy={cancelling} onClick={onCancel}>
            {cancelLabel}
          </Button>
        ) : null}
      </p>
    </div>
  );
}

/** 读任务状态的版本：设置页和右下角的进度卡共用。 */
export function TaskView({ task }: { task: Task }) {
  return (
    <TaskProgress
      title={task.title}
      detail={task.detail}
      done={task.done}
      total={task.total}
      unit={task.unit}
      startedAt={task.startedAt}
      doneAt={task.doneAt}
      cancelLabel={task.cancelLabel}
      cancelling={task.cancelling}
      onCancel={task.cancelLabel ? () => cancelTask(task.id) : undefined}
    />
  );
}
