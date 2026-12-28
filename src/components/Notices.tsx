import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { latestAiWrite } from "../lib/aiAudit";
import { repo } from "../lib/repo";
import { pad2 } from "../lib/util";
import {
  clearNotices,
  closeNotice,
  getNotices,
  markNoticesSeen,
  openNotice,
  removeNotice,
  subscribeNotices,
  unreadNotices,
  type Notice,
  type NoticeAction,
} from "../notices";
import { useField } from "../store";
import { useListMotion } from "./motion";
import { dismissTask, type Task } from "../tasks";
import { announce } from "./Announcer";
import { TaskView, useTasks } from "./TaskProgress";
import { useModalOpen, useTopLayer } from "./Toasts";
import { Button, Icon } from "./ui";

/** 屏幕上最多同时显示几张（窄屏只露最新一张），其余在作业面板的列表里。 */
const CARD_LIMIT = 3;
const STACK_MOTION = { stack: "bottom" } as const;
const NARROW = "(max-width: 700px)";

function subscribeNarrow(listener: () => void): () => void {
  const query = window.matchMedia?.(NARROW);
  query?.addEventListener("change", listener);
  return () => query?.removeEventListener("change", listener);
}

function useCardLimit(): number {
  const narrow = useSyncExternalStore(subscribeNarrow, () => window.matchMedia?.(NARROW).matches ?? false);
  return narrow ? 1 : CARD_LIMIT;
}

function useNotices(): Notice[] {
  return useSyncExternalStore(subscribeNotices, getNotices);
}

/** 未读数：状态条「作业」入口、窄屏「入库」与页面标题共用。 */
export function useUnreadNotices(): number {
  return unreadNotices(useNotices());
}

function noticeWhen(at: number): string {
  const d = new Date(at);
  const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return d.toDateString() === new Date().toDateString()
    ? time
    : `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${time}`;
}

async function follow(action: NoticeAction): Promise<void> {
  const state = useField.getState();
  // 浮动的作业面板会盖住要去的地方；钉住的不动。
  if (action.to !== "jobs" && !state.jobsPinned) state.setJobsOpen(false);
  if (action.to === "jobs") {
    state.setJobsOpen(true);
    return;
  }
  if (action.to === "intake") {
    await state.setMode("intake");
    return;
  }
  const target = action.target ?? "";
  if (action.to === "settings") {
    state.openSystemCard(target);
    return;
  }
  if (!(await repo.getPaper(target))) {
    state.setFlash({ tone: "warn", text: "这篇论文已不在库中。" });
    return;
  }
  if (action.to === "fields") state.openDialog("edit-paper", target);
  // 变更记录只在本次会话里；重启后退回到打开论文。
  else if (action.to === "diff" && latestAiWrite(target)) state.openDialog("ai-diff", target);
  else await state.openPaperFulltext(target);
}

function NoticeActions({ notice }: { notice: Notice }) {
  if (!notice.actions.length) return null;
  return (
    <span className="ef-notice-actions">
      {notice.actions.map((action, index) => (
        <Button
          key={action.label}
          type="button"
          size="sm"
          variant={index === notice.actions.length - 1 ? "secondary" : "text"}
          onClick={() => {
            openNotice(notice.id);
            void follow(action).catch(() => undefined);
          }}
        >
          {action.label}
        </Button>
      ))}
    </span>
  );
}

const SETTINGS_TASKS = new Set<Task["kind"]>(["backup", "restore", "update"]);

/** 进度卡：操作进行时是进度，结束后原地变成结果；整张结果卡点开就去看。 */
function TaskCard({ task, returnFocus }: { task: Task; returnFocus: () => void }) {
  const { result } = task;
  const spoken = result ? result.text : "";
  useEffect(() => {
    if (spoken) announce(spoken);
  }, [spoken]);
  if (!result) {
    return (
      <article className="ef-notice is-task" aria-label={task.title}>
        <TaskView task={task} />
      </article>
    );
  }
  const close = () => {
    dismissTask(task.id);
    returnFocus();
  };
  return (
    <article
      className={`ef-notice is-task is-${result.tone}`}
      aria-label={result.text}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        close();
      }}
    >
      <header>
        <strong>{result.text}</strong>
        <Button type="button" variant="text" className="ef-icon-btn" aria-label={`关闭通知：${result.text}`} onClick={close}>
          <Icon name="close" />
        </Button>
      </header>
      {result.action ? (
        <span className="ef-notice-actions">
          <Button
            type="button"
            size="sm"
            className="ef-task-open"
            onClick={() => {
              dismissTask(task.id);
              result.action!.run();
            }}
          >
            {result.action.label}
          </Button>
        </span>
      ) : null}
    </article>
  );
}

/**
 * 通知卡片：右下角、状态条之上，每页都在；不自动消失，直到打开、处理或关闭。
 * 作业面板开着时不重复弹（面板顶部就是同一份列表）；模态对话框开着时等它关掉再出现。
 */
export function NoticeCards() {
  const notices = useNotices();
  const tasks = useTasks();
  const onSettings = useField((s) => s.mode === "system");
  const jobsOpen = useField((s) => s.jobsOpen);
  const setJobsOpen = useField((s) => s.setJobsOpen);
  const pending = notices.filter((item) => item.onScreen);
  // 备份、恢复、更新的进度在设置页里已经显示着；离开设置页才到这里来。
  const running = tasks.filter(
    (task) => task.shown && (task.result || !(onSettings && SETTINGS_TASKS.has(task.kind))),
  );
  // 任务一开始就看有没有对话框，不等到 300ms 露面时：否则卡片会在对话框后面闪一下。
  const modalOpen = useModalOpen(pending.length > 0 || tasks.length > 0);
  const taskCards = modalOpen ? [] : running;
  const limit = useCardLimit();
  const cards = jobsOpen || modalOpen ? [] : pending.slice(0, limit);
  const more = cards.length ? pending.length - cards.length : 0;
  const unread = unreadNotices(notices);
  const hostRef = useRef<HTMLDivElement>(null);
  /** 焦点进卡片之前在哪：关掉后还回去。 */
  const returnTo = useRef<HTMLElement | null>(null);
  useTopLayer(hostRef);
  useListMotion(hostRef, STACK_MOTION);

  // 播报区常驻，只换文字；每条到达时念一次。启动时已经在屏幕上的不重念。
  const [arrival, setArrival] = useState("");
  const newestId = notices[0]?.id ?? null;
  const announced = useRef(newestId);
  const announceNewest = useEffectEvent(() => {
    const newest = notices[0];
    if (!newest || newest.id === announced.current) return;
    announced.current = newest.id;
    if (newest.onScreen) setArrival(`${newest.title}。${newest.body}`);
  });
  useEffect(() => {
    announceNewest();
  }, [newestId]);

  // 页面标题带未读数：标签页在后台也看得到。
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\) /, "");
    document.title = unread ? `(${unread}) ${base}` : base;
  }, [unread]);

  function close(id: string) {
    closeNotice(id);
    if (returnTo.current?.isConnected) returnTo.current.focus({ preventScroll: true });
  }

  return (
    <>
      <p className="sr-only" role="status">
        {arrival}
      </p>
      <div
        ref={hostRef}
        className="ef-notices"
        role="region"
        aria-label="通知"
        hidden={cards.length === 0 && taskCards.length === 0}
        onFocusCapture={(event) => {
          const from = event.relatedTarget;
          if (from instanceof HTMLElement && !event.currentTarget.contains(from)) returnTo.current = from;
        }}
      >
        {cards.map((notice) => (
          <article
            key={notice.id}
            className={`ef-notice is-${notice.tone}`}
            aria-label={notice.title}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.stopPropagation();
              close(notice.id);
            }}
          >
            <header>
              <strong>{notice.title}</strong>
              <time className="mono" dateTime={new Date(notice.at).toISOString()}>
                {noticeWhen(notice.at)}
              </time>
              <Button
                type="button"
                variant="text"
                className="ef-icon-btn"
                aria-label={`关闭通知：${notice.title}`}
                onClick={() => close(notice.id)}
              >
                <Icon name="close" />
              </Button>
            </header>
            <p>{notice.body}</p>
            <NoticeActions notice={notice} />
          </article>
        ))}
        {taskCards.map((task) => (
          <TaskCard key={task.id} task={task} returnFocus={() => returnTo.current?.focus({ preventScroll: true })} />
        ))}
        {more > 0 ? (
          <Button type="button" size="sm" className="ef-notices-more" onClick={() => setJobsOpen(true)}>
            另有 {more} 条，在作业面板查看
          </Button>
        ) : null}
      </div>
    </>
  );
}

/** 作业面板顶部的通知列表：卡片关掉后在这里还找得到。 */
export function NoticeList() {
  const notices = useNotices();
  // 打开面板就算看过普通消息；需要处理的继续计数，直到处理或移除。
  useEffect(() => {
    markNoticesSeen();
  }, []);
  const listRef = useRef<HTMLOListElement>(null);
  useListMotion(listRef);
  if (!notices.length) return null;
  const unread = unreadNotices(notices);
  const clearable = notices.some((item) => item.read || !item.needsDecision);
  return (
    <section className="ef-jobs-section" aria-label="通知列表">
      <h3 className="ef-jobs-sub">
        通知
        <span className="ef-count mono">{pad2(notices.length)}</span>
      </h3>
      <ol ref={listRef} className="ef-notice-list">
        {notices.map((notice) => (
          <li key={notice.id} className={`ef-notice is-${notice.tone}${notice.read ? " is-read" : ""}`}>
            <header>
              <strong>{notice.title}</strong>
              {notice.needsDecision && !notice.read ? <span className="ef-notice-todo">待处理</span> : null}
              <time className="mono" dateTime={new Date(notice.at).toISOString()}>
                {noticeWhen(notice.at)}
              </time>
              <Button
                type="button"
                variant="text"
                className="ef-icon-btn"
                aria-label={`移除通知：${notice.title}`}
                data-tip="从列表移除"
                onClick={() => removeNotice(notice.id)}
              >
                <Icon name="close" />
              </Button>
            </header>
            <p>{notice.body}</p>
            <NoticeActions notice={notice} />
          </li>
        ))}
      </ol>
      {clearable ? (
        <Button
          type="button"
          size="sm"
          variant="text"
          className="ef-journal-export"
          data-tip={unread ? "待处理的会留下" : undefined}
          onClick={clearNotices}
        >
          全部清除
        </Button>
      ) : null}
    </section>
  );
}
