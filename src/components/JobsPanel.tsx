import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { getActivity, subscribeActivity } from "../lib/activity";
import {
  deriveJobsView,
  formatClock,
  formatElapsed,
  formatEta,
  formatSpan,
  jobProgress,
  jobTaskState,
  leadTask,
  summarizeDomains,
  type ActiveJobView,
  type BatchView,
  type HistoryItemView,
  type QueueItemView,
  type SegmentState,
  type TaskState,
} from "../lib/jobsView";
import { repo } from "../lib/repo";
import {
  JOURNAL_STATE_LABELS,
  exportJobJournal,
  listJobBatches,
} from "../lib/jobJournal";
import { exportStamp } from "../lib/export";
import { isTauri } from "../lib/util";
import {
  loadJobNotifyPrefs,
  requestSystemNotifyPermission,
  saveJobNotifyPrefs,
  type JobNotifyMode,
  type JobNotifyPrefs,
} from "../lib/notifyPrefs";
import type { PaperBrief } from "../lib/types";
import { pad2 } from "../lib/util";
import { useField } from "../store";
import { detailsMotion } from "../lib/motion";
import { jobsPanelMotion, useListMotion, useMotionRef, useRoomResize } from "./motion";
import { NoticeList } from "./Notices";
import { ScrollArea } from "./ScrollArea";
import { JobSilk } from "./JobSilk";
import { TaskGlyph } from "./TaskGlyph";
import { Button, Icon, Segmented, Switch } from "./ui";

/** 逐篇色块超过该数时改用连续分段条（色块太窄就失去「一篇一格」的意义）。 */
const SEGMENT_LIMIT = 48;
/** 排队列表默认展示条数，其余折叠为「还有 N 篇」。 */
const QUEUE_PREVIEW = 6;
const CARD_MOTION = { items: ".ef-jobcard" };

const SEGMENT_LABELS: Record<SegmentState, string> = {
  ok: "已完成",
  fail: "失败",
  cancelled: "已取消",
  skip: "已跳过",
  current: "处理中",
  pending: "排队",
  paused: "已暂停",
};

/** 逐篇列表里每一篇的动画；正在处理的那篇跟着作业的阶段走，取消和跳过的不放。 */
const SEGMENT_TASKS: Partial<Record<SegmentState, TaskState>> = {
  ok: "done",
  fail: "fail",
  pending: "wait",
  paused: "idle",
};

const taskOf = (job: ActiveJobView) => jobTaskState(job.type, job.status, job.stage);

const BATCH_STATE_LABELS: Record<BatchView["state"], string> = {
  waiting: "等待",
  running: "进行中",
  done: "已完成",
  halted: "已暂停",
};

/** 运行中每秒走一次表；空闲时停表，不做无意义的重渲染。 */
function useNow(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [ticking]);
  return now;
}

/**
 * 批次里排队论文的标题与领域：只查需要的列。store 每次刷新（jobs 换新数组）重查一次，
 * AI 补全把文件名换成真实标题后，面板随之更新。
 */
function usePaperBriefs(ids: string[], refreshKey: unknown): Record<string, PaperBrief> {
  const key = [...new Set(ids)].sort().join(",");
  const [briefs, setBriefs] = useState<Record<string, PaperBrief>>({});
  useEffect(() => {
    if (!key) return;
    let alive = true;
    // Promise.resolve().then 把同步抛错也收进 catch：标题只是展示用，查不到就用短编号兜底。
    Promise.resolve()
      .then(() => repo.paperBriefs(key.split(",")))
      .then((rows) => {
        if (alive) setBriefs(Object.fromEntries(rows.map((row) => [row.id, row])));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [key, refreshKey]);
  return briefs;
}

export function JobsPanel() {
  const open = useField((s) => s.jobsOpen);
  return open ? <JobsPanelBody /> : null;
}

function JobsPanelBody() {
  const jobs = useField((s) => s.jobs);
  const setJobsOpen = useField((s) => s.setJobsOpen);
  const jobsPinned = useField((s) => s.jobsPinned);
  const setJobsPinned = useField((s) => s.setJobsPinned);
  const highlightJobId = useField((s) => s.highlightJobId);
  const selectDomain = useField((s) => s.selectDomain);
  const selectPaper = useField((s) => s.selectPaper);
  const activity = useSyncExternalStore(subscribeActivity, getActivity);
  const titleId = useId();
  const panelRef = useRef<HTMLElement>(null);

  // 入库页作业行的互跳高亮：几秒后自动淡出，不留永久状态。
  useEffect(() => {
    if (!highlightJobId) return;
    const timer = window.setTimeout(() => useField.setState({ highlightJobId: null }), 4000);
    return () => window.clearTimeout(timer);
  }, [highlightJobId]);

  const batchPaperIds = useMemo(() => activity.batches.flatMap((batch) => batch.paperIds), [activity.batches]);
  const briefs = usePaperBriefs(batchPaperIds, jobs);
  const ticking =
    jobs.some((job) => job.status === "queued" || job.status === "running") ||
    activity.batches.some((batch) => batch.state === "running" || batch.state === "waiting");
  const now = useNow(ticking);
  const view = useMemo(() => deriveJobsView({ jobs, activity, briefs, now }), [jobs, activity, briefs, now]);

  // 非模态浮层：打开时把焦点交给面板（读屏播报标题），关闭后还给状态条入口。
  useEffect(() => {
    const panel = panelRef.current;
    panel?.focus({ preventScroll: true });
    return () => {
      const active = document.activeElement;
      if (!active || active === document.body || panel?.contains(active)) {
        document.getElementById("jobs-toggle")?.focus({ preventScroll: true });
      }
    };
  }, []);

  async function jump(paperId: string, domainId: string | null) {
    if (domainId) await selectDomain(domainId);
    await selectPaper(paperId);
  }

  const idle = !view.active.length && !view.queue.length;
  const motionRef = useMotionRef(panelRef, jobsPanelMotion);
  const cardsRef = useRef<HTMLElement>(null);
  useListMotion(cardsRef, CARD_MOTION);

  return (
    <section
      ref={motionRef}
      id="jobs-panel"
      className={`ef-jobs${jobsPinned ? " is-pinned" : ""}`}
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      tabIndex={-1}
    >
      <header className="ef-jobs-head">
        <h2 id={titleId}>
          <Icon name="activity" />
          任务
        </h2>
        {view.busy ? (
          <span className="ef-jobs-state is-busy">
            <TaskGlyph state={leadTask(view.active.map(taskOf)) ?? "wait"} />
            进行中
          </span>
        ) : null}
        <span className="ef-jobs-spacer" />
        <Button
          type="button"
          variant="text"
          className={`ef-icon-btn${jobsPinned ? " is-on" : ""}`}
          aria-label={jobsPinned ? "取消固定" : "固定在右侧"}
          data-tip={jobsPinned ? "取消固定" : "固定在右侧"}
          onClick={() => setJobsPinned(!jobsPinned)}
        >
          <Icon name="pin" />
        </Button>
        <Button
          type="button"
          variant="text"
          className="ef-icon-btn"
          aria-label="关闭任务面板"
          onClick={() => setJobsOpen(false)}
        >
          <Icon name="close" />
        </Button>
      </header>

      <ScrollArea className="ef-jobs-scroll" rootClassName="ef-fill">
        <NoticeList />

        {view.batch ? <BatchCard batch={view.batch} active={view.active} onJump={jump} /> : null}
        {view.waitingBatches.count ? (
          <p className="ef-jobs-note">
            另有 {view.waitingBatches.count} 个批次（{view.waitingBatches.papers} 篇）排队
          </p>
        ) : null}

        <section ref={cardsRef} className="ef-jobs-section" aria-label="进行中的任务">
          {idle ? null : (
            <h3 className="ef-jobs-sub">
              进行中
              <span className="ef-count mono">{view.active.length}</span>
            </h3>
          )}
          {view.active.length ? (
            view.active.map((job) => (
              <JobCard
                key={job.id}
                job={job}
                onJump={jump}
                highlighted={job.id === highlightJobId}
              />
            ))
          ) : (
            <p className="ef-jobs-idle">{idle ? "没有进行中的任务" : "正在准备下一篇"}</p>
          )}
        </section>

        {view.queue.length ? <QueueList queue={view.queue} onJump={jump} /> : null}

        {view.history.length ? <HistoryList history={view.history} now={now} onJump={jump} /> : null}

        <JournalSection />

        <NotifyPrefsBar />
      </ScrollArea>
    </section>
  );
}

/** 本机批次记录的时间列：MM-DD HH:mm（最近 7 天，跨天才有意义）。 */
function journalWhen(at: number): string {
  const d = new Date(at);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * 本机批次记录：重启也能回看的批次清单与逐篇结果计数（localStorage，不随备份走——
 * 口径说明见 jobJournal.ts）。逐篇作业明细以「最近结束」（llm_jobs）为准。
 */
function JournalSection() {
  const setFlash = useField((s) => s.setFlash);
  useSyncExternalStore(subscribeActivity, getActivity);
  const entries = listJobBatches(7);
  if (!entries.length) return null;

  async function exportJournal() {
    const name = `paper-field-jobs-${exportStamp(new Date())}.txt`;
    const content = exportJobJournal(entries);
    try {
      if (isTauri()) {
        const { invoke } = await import("@tauri-apps/api/core");
        // 保存目录由系统对话框弹出；取消返回 null。
        const dir = await invoke<string | null>("export_files", {
          files: [{ relativePath: name, content }],
        });
        if (!dir) return;
        setFlash({ tone: "ok", text: `批次记录已保存到 ${dir}`, durationMs: 10_000 });
        return;
      }
      if (typeof URL.createObjectURL !== "function") {
        setFlash({ tone: "warn", text: "这里不能下载文件。" });
        return;
      }
      const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      URL.revokeObjectURL(url);
      setFlash({ tone: "ok", text: `批次记录已下载为 ${name}` });
    } catch (err) {
      setFlash({ tone: "warn", text: `保存批次记录失败：${err instanceof Error ? err.message : String(err)}` });
    }
  }

  return (
    <details ref={detailsMotion} className="ef-metadata-details ef-jobs-fold">
      <summary>
        <Icon name="right" />
        最近 7 天的批次
        <span className="ef-details-value mono">{entries.length}</span>
      </summary>
      <div>
      <ol className="ef-journal">
        {entries.map((entry) => {
          const ok = Object.values(entry.results).filter((result) => result === "ok").length;
          const fail = Object.values(entry.results).filter((result) => result === "fail").length;
          const elapsed =
            entry.startedAt !== null && entry.finishedAt !== null
              ? formatSpan(entry.finishedAt - entry.startedAt)
              : null;
          return (
            <li key={entry.id} className={`ef-journal-row is-${entry.state}`}>
              <b>{entry.kind === "mineru" ? "MinerU 解析" : "AI 补全"}</b>
              <span className="mono">{journalWhen(entry.queuedAt)}</span>
              <span>
                {entry.paperIds.length} 篇 · 成功 {ok}
                {fail ? ` · 失败 ${fail}` : ""}
              </span>
              <span>{elapsed ? `用时 ${elapsed}` : ""}</span>
              <span
                className={`ef-journal-state is-${entry.state}`}
              >
                {JOURNAL_STATE_LABELS[entry.state]}
              </span>
            </li>
          );
        })}
      </ol>
      <Button type="button" size="sm" variant="text" className="ef-journal-export" onClick={() => void exportJournal()}>
        导出记录
      </Button>
      </div>
    </details>
  );
}

const NOTIFY_MODES: Array<{ value: JobNotifyMode; label: string }> = [
  { value: "summary", label: "全部完成时" },
  { value: "failures", label: "只在失败时" },
  { value: "perItem", label: "每篇完成时" },
];

/** 完成提醒偏好：本机 localStorage 保存，批次收尾时即时生效（mineruRun 每次收尾现读）。 */
function NotifyPrefsBar() {
  const setFlash = useField((s) => s.setFlash);
  const [prefs, setPrefs] = useState(loadJobNotifyPrefs);

  function update(next: Partial<JobNotifyPrefs>) {
    setPrefs((prev) => {
      const merged = { ...prev, ...next };
      saveJobNotifyPrefs(merged);
      return merged;
    });
  }

  async function toggleSystem(on: boolean) {
    if (!on) {
      update({ system: false });
      return;
    }
    const permission = await requestSystemNotifyPermission();
    if (permission === "granted") {
      update({ system: true });
      return;
    }
    if (permission === "unsupported") {
      setFlash({ tone: "warn", text: "这里发不了系统通知，提醒只在应用内显示。" });
      return;
    }
    setFlash({ tone: "warn", text: "系统没有允许通知。请在系统设置里打开后再试。" });
  }

  return (
    <details ref={detailsMotion} className="ef-metadata-details ef-jobs-fold">
      <summary>
        <Icon name="right" />
        完成提醒
        <span className="ef-details-value">{prefs.enabled ? "开" : "关"}</span>
      </summary>
    <div className="ef-jobs-notify" role="group" aria-label="完成提醒">
      <div className="ef-notify-row">
        <Switch label="完成时提醒我" checked={prefs.enabled} onChange={(enabled) => update({ enabled })} />
        <span className="ef-notify-mode">
          <Segmented
            label="提醒时机"
            value={prefs.mode}
            options={NOTIFY_MODES}
            disabled={!prefs.enabled}
            onChange={(mode) => update({ mode })}
          />
        </span>
      </div>
      <Switch
        label="切到别的窗口时用系统通知"
        checked={prefs.system}
        disabled={!prefs.enabled}
        onChange={(on) => void toggleSystem(on)}
      />
    </div>
    </details>
  );
}

function BatchCard({
  batch,
  active,
  onJump,
}: {
  batch: BatchView;
  active: ActiveJobView[];
  onJump: (paperId: string, domainId: string | null) => Promise<void>;
}) {
  const stopMineruBatch = useField((s) => s.stopMineruBatch);
  const stopMineruBatchUnsubmitted = useField((s) => s.stopMineruBatchUnsubmitted);
  const pauseBatchAfterCurrent = useField((s) => s.pauseBatchAfterCurrent);
  const resumeHaltedBatch = useField((s) => s.resumeHaltedBatch);
  const [confirmStop, setConfirmStop] = useState(false);
  const actionsRef = useRef<HTMLDivElement>(null);
  useRoomResize(actionsRef, String(confirmStop), ":scope > *");
  const activity = useSyncExternalStore(subscribeActivity, getActivity);
  // 官方 API 回报的页进度：说明「可能已计入的页数」。
  const remotePages = (() => {
    const current = batch.currentPaperId;
    if (!current || batch.kind !== "mineru") return null;
    const live = Object.values(activity.jobs).find((job) => job.paperId === current);
    return live?.pages ?? null;
  })();
  /** 逐篇进度视图：色块（默认）/ 可键盘聚焦的文字列表。 */
  const [view, setView] = useState<"blocks" | "list">("blocks");
  // 关键阶段变化用文字播报（ polite live region）：处理到第几篇。
  const [announce, setAnnounce] = useState("");
  const prevProcessed = useRef(batch.processed);
  useEffect(() => {
    if (batch.processed === prevProcessed.current) return;
    prevProcessed.current = batch.processed;
    setAnnounce(`${batch.label}：已处理 ${batch.processed} / ${batch.total} 篇`);
  }, [batch.processed, batch.label, batch.total]);
  const running = batch.state === "running";
  const summary = [
    `成功 ${batch.ok}`,
    batch.fail ? `失败 ${batch.fail}` : null,
    batch.cancelled ? `取消 ${batch.cancelled}` : null,
    batch.skipped ? `跳过 ${batch.skipped}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const unfinished = batch.total - batch.processed;
  const hasWork = Boolean(batch.pending || batch.currentPaperId);
  const segmentTask = (segment: BatchView["segments"][number]) => {
    if (segment.state !== "current") return SEGMENT_TASKS[segment.state];
    const job = active.find((item) => item.paperId === segment.paperId);
    return job ? taskOf(job) : "wait";
  };
  const segmentLabel = (segment: BatchView["segments"][number], index: number) =>
    `${pad2(index + 1)} · ${segment.title} — ${SEGMENT_LABELS[segment.state]}${segment.note ? `：${segment.note}` : ""}`;
  return (
    <article className={`ef-batchcard is-${batch.state}`} aria-label={`${batch.label}批次`}>
      <header className="ef-batchcard-head">
        <h3>{batch.label}批次</h3>
        <span className="ef-batchcard-state">{BATCH_STATE_LABELS[batch.state]}</span>
        <span className="ef-batchcard-num mono">
          <b>{batch.processed}</b> / {batch.total} 篇
        </span>
      </header>

      <Segmented
        className="ef-batchcard-views"
        label="逐篇进度视图"
        value={view}
        options={[
          { value: "blocks", label: "概览" },
          { value: "list", label: "逐篇" },
        ]}
        onChange={setView}
      />

      {view === "list" ? (
        <ScrollArea as="ol" lane="list" className="ef-seglist" aria-label={`逐篇列表：已处理 ${batch.processed} / ${batch.total} 篇，${summary}`}>
          {batch.segments.map((segment, index) => {
            const task = segmentTask(segment);
            return (
              <li key={segment.paperId} className={`is-${segment.state}`}>
                <button
                  type="button"
                  className="ef-seglist-row"
                  onClick={() => void onJump(segment.paperId, null)}
                >
                  <span className="mono">{pad2(index + 1)}</span>
                  {task ? <TaskGlyph state={task} /> : <i className="ef-glyph" aria-hidden="true" />}
                  <span className="ef-seglist-title">{segment.title}</span>
                  <span className="ef-seglist-state">{SEGMENT_LABELS[segment.state]}</span>
                </button>
                {segment.note ? <span className="ef-seglist-note">{segment.note}</span> : null}
              </li>
            );
          })}
        </ScrollArea>
      ) : batch.total <= SEGMENT_LIMIT ? (
        <ol
          className="ef-segments" data-tip-group
          style={{ "--pf-seg-count": batch.total } as CSSProperties}
          aria-label={`逐篇进度：已处理 ${batch.processed} / ${batch.total} 篇，${summary}`}
        >
          {batch.segments.map((segment, index) => (
            <li key={segment.paperId} className={`is-${segment.state}`}>
              <button
                type="button"
                className="ef-segment-btn"
                aria-label={segmentLabel(segment, index)}
                data-tip={segmentLabel(segment, index)}
                onClick={() => void onJump(segment.paperId, null)}
              />
            </li>
          ))}
        </ol>
      ) : (
        <div
          className="ef-segbar"
          role="img"
          aria-label={`逐篇进度：已处理 ${batch.processed} / ${batch.total} 篇，${summary}`}
        >
          {(["ok", "fail", "cancelled", "skip"] as const).map((key) => {
            const count = batch.segments.filter((segment) => segment.state === key).length;
            return count ? (
              <i key={key} className={`is-${key}`} style={{ width: `${(count / batch.total) * 100}%` }} />
            ) : null;
          })}
          {batch.currentPaperId ? <i className="is-current" style={{ width: `${100 / batch.total}%` }} /> : null}
        </div>
      )}
      {/* 读屏播报：处理到第几篇（色块本身只有颜色，关键变化用文字补）。 */}
      <p className="sr-only" aria-live="polite">
        {announce}
      </p>

      <p className="ef-batchcard-stats">
        <span>{summary}</span>
        {running && batch.pending ? <span>排队 {batch.pending}</span> : null}
        <span className="mono">用时 {formatElapsed(batch.elapsedMs)}</span>
        {running ? (
          batch.etaMs !== null ? (
            <span>
              约还需 {formatEta(batch.etaMs)}
              {batch.etaInfo?.caveat ? "（可能不准）" : ""}
            </span>
          ) : (
            null
          )
        ) : null}
      </p>

      {batch.state === "halted" && unfinished > 0 ? (
        <>
          <p className="ef-batchcard-alert">
            已暂停，还剩 {unfinished} 篇
          </p>
          <div className="ef-batchcard-actions">
            <Button type="button" size="sm" onClick={() => void resumeHaltedBatch(batch.id)}>
              继续本批
            </Button>
          </div>
        </>
      ) : null}

      {running && hasWork ? (
        <div ref={actionsRef} className="ef-batchcard-actions">
          {confirmStop ? (
            <>
              <span>
                {batch.currentPaperId
                  ? `正在${batch.kind === "mineru" ? "解析" : "补全"}「${
                      batch.segments.find((segment) => segment.paperId === batch.currentPaperId)?.title ?? "当前一篇"
                    }」会取消`
                  : "正在处理的一篇会取消"}
                {batch.pending ? `，其余 ${batch.pending} 篇不再处理` : ""}。
              </span>
              {batch.kind === "mineru" ? (
                <p className="ef-batchcard-remote">
                  已经提交的解析撤不回来，仍可能计入额度。
                  {remotePages ? `已解析 ${remotePages.done} / ${remotePages.total} 页。` : null}
                </p>
              ) : null}
              {batch.kind === "mineru" && batch.pending ? (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    setConfirmStop(false);
                    void stopMineruBatchUnsubmitted(batch.id);
                  }}
                >
                  只停止排队的 {batch.pending} 篇
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                className="ef-btn-danger-solid"
                onClick={() => {
                  setConfirmStop(false);
                  void stopMineruBatch(batch.id);
                }}
              >
                确认停止
              </Button>
              <Button type="button" size="sm" variant="text" onClick={() => setConfirmStop(false)}>
                {batch.kind === "mineru" ? "继续解析" : "继续补全"}
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                size="sm"
                variant="text"
                onClick={() => pauseBatchAfterCurrent(batch.id)}
              >
                这篇完成后暂停
              </Button>
              <Button type="button" size="sm" variant="danger" onClick={() => setConfirmStop(true)}>
                停止…
              </Button>
            </>
          )}
        </div>
      ) : null}
    </article>
  );
}

function JobCard({
  job,
  onJump,
  highlighted,
}: {
  job: ActiveJobView;
  onJump: (paperId: string, domainId: string | null) => Promise<void>;
  /** 入库页作业行点击后的互跳高亮（数秒自动清除）。 */
  highlighted: boolean;
}) {
  const cancelJob = useField((s) => s.cancelJob);
  const cardRef = useRef<HTMLElement>(null);
  useEffect(() => {
    // jsdom 等环境没有实现 scrollIntoView：能滚才滚，高亮描边不依赖它。
    if (highlighted && typeof cardRef.current?.scrollIntoView === "function") {
      cardRef.current.scrollIntoView({ block: "nearest" });
    }
  }, [highlighted]);
  const isMineru = job.type === "mineruParse";
  const what = (
    <>
      <button type="button" className="ef-jobcard-title" onClick={() => void onJump(job.paperId, job.domainId)}>
        {job.title}
      </button>
      {job.domainName || job.batch || job.provider ? (
        <p className="ef-jobcard-meta">
          {[job.domainName, job.batch ? `第 ${job.batch.index}/${job.batch.total} 篇` : null, job.provider]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ) : null}
    </>
  );
  return (
    <article
      ref={cardRef}
      className={`ef-jobcard is-${job.status}${highlighted ? " is-highlight" : ""}`}
      aria-label={`${job.typeLabel}：${job.title}`}
    >
      <div className="ef-jobcard-top">
        <span className="ef-jobcard-type">
          <Icon name={isMineru ? "file" : "spark"} />
          {job.typeLabel}
        </span>
        <span className="ef-jobcard-time mono">
          {formatElapsed(job.elapsedMs)}
        </span>
        <Button type="button" size="sm" variant="text" onClick={() => void cancelJob(job.id)}>
          取消
        </Button>
      </div>
      {job.status === "running" ? <JobSilk progress={jobProgress(job.type, job.status, job)}>{what}</JobSilk> : what}

      <ol className="ef-steps" aria-label="任务阶段">
        {job.steps.map((step, i) => (
          <li
            key={step.key}
            className={`is-${step.state}`}
            aria-current={step.state === "current" ? "step" : undefined}
          >
            <span className="ef-step-mark mono" aria-hidden="true">
              {step.state === "done" ? (
                <Icon name="check" />
              ) : step.state === "current" ? (
                <TaskGlyph state={taskOf(job)} />
              ) : (
                pad2(i + 1)
              )}
            </span>
            <span className="ef-step-label">{step.label}</span>
          </li>
        ))}
      </ol>

      <p className="ef-jobcard-hint">
        <span>{job.stageHint}</span>
      </p>
    </article>
  );
}

/** 展开偏好存本机（localStorage）：下次打开面板仍然记住。读写失败（隐私模式等）静默忽略。 */
const QUEUE_EXPANDED_KEY = "paper-field.jobs-queue-expanded";

function readQueueExpanded(): boolean {
  try {
    return localStorage.getItem(QUEUE_EXPANDED_KEY) === "1";
  } catch {
    return false;
  }
}

function writeQueueExpanded(value: boolean): void {
  try {
    if (value) localStorage.setItem(QUEUE_EXPANDED_KEY, "1");
    else localStorage.removeItem(QUEUE_EXPANDED_KEY);
  } catch {
    // 存不下不影响功能：本次会话内仍然展开。
  }
}

const QUEUE_KIND_FILTERS: Array<{ value: "all" | "mineru" | "meta"; label: string }> = [
  { value: "all", label: "全部类型" },
  { value: "mineru", label: "待解析" },
  { value: "meta", label: "待补全" },
];

function QueueList({
  queue,
  onJump,
}: {
  queue: QueueItemView[];
  onJump: (paperId: string, domainId: string | null) => Promise<void>;
}) {
  const dequeueMineruPaper = useField((s) => s.dequeueMineruPaper);
  const reorderQueue = useField((s) => s.reorderQueue);
  const clearQueueRest = useField((s) => s.clearQueueRest);
  const [expanded, setExpanded] = useState(readQueueExpanded);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<"all" | "mineru" | "meta">("all");
  const [domain, setDomain] = useState("all");
  const [confirmClear, setConfirmClear] = useState(false);
  const listRef = useRef<HTMLOListElement>(null);
  const footRef = useRef<HTMLDivElement>(null);
  useListMotion(listRef);
  useRoomResize(footRef, String(confirmClear), ":scope > *");

  const q = query.trim().toLowerCase();
  const filtering = Boolean(q) || kind !== "all" || domain !== "all";
  const domains = useMemo(() => {
    const names = [...new Set(queue.map((item) => item.domainName?.trim()).filter(Boolean))] as string[];
    return names.sort((a, b) => a.localeCompare(b, "zh"));
  }, [queue]);
  const matched = queue.filter(
    (item) =>
      (kind === "all" || item.kind === kind) &&
      (domain === "all" || item.domainName === domain) &&
      (!q || item.title.toLowerCase().includes(q)),
  );
  // 筛选中直接列出全部命中（不受预览条数限制）；平时仍按偏好折叠。
  const shown = expanded || filtering ? matched : matched.slice(0, QUEUE_PREVIEW);
  const hidden = matched.length - shown.length;
  // 折叠的「还有 N 篇」带领域分布，先看全貌再决定要不要展开。
  const hiddenSummary = hidden > 0 && !filtering ? summarizeDomains(queue.slice(QUEUE_PREVIEW)) : null;
  // 各批次内排队项的实时位置：置顶 / 上移 / 下移按这个顺序换位（与本批处理顺序同一口径）。
  const pendingIndexOf = useMemo(() => {
    const index = new Map<string, number>();
    const size = new Map<number, number>();
    // queue 顺序 = 各批次 paperIds 的顺序：给每批的排队项按出现顺序编号。
    for (const item of queue) {
      const key = `${item.batchId}:${item.paperId}`;
      if (index.has(key)) continue;
      const next = size.get(item.batchId) ?? 0;
      index.set(key, next);
      size.set(item.batchId, next + 1);
    }
    return { index, size };
  }, [queue]);
  const firstBatchId = queue.find((item) => !item.waiting)?.batchId ?? queue[0]?.batchId;

  function toggleExpanded() {
    setExpanded((value) => {
      writeQueueExpanded(!value);
      return !value;
    });
  }

  return (
    <section className="ef-jobs-section" aria-label="排队中的论文">
      <h3 className="ef-jobs-sub">
        排队
        <span className="ef-count mono">{queue.length}</span>
      </h3>
      {queue.length > QUEUE_PREVIEW ? (
        <div className="ef-queue-tools">
          <input
            type="search"
            value={query}
            placeholder="搜索排队论文标题"
            aria-label="搜索排队论文标题"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setQuery("");
            }}
          />
          <select aria-label="排队类型筛选" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            {QUEUE_KIND_FILTERS.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
          {domains.length > 1 ? (
            <select aria-label="排队领域筛选" value={domain} onChange={(e) => setDomain(e.target.value)}>
              <option value="all">全部领域</option>
              {domains.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          ) : null}
          {filtering ? (
            <span className="ef-queue-match">
              {matched.length} / {queue.length} 篇
            </span>
          ) : null}
        </div>
      ) : null}
      {matched.length ? (
        <ol ref={listRef} className="ef-queue">
          {shown.map((item, index) => {
            const position = pendingIndexOf.index.get(`${item.batchId}:${item.paperId}`) ?? index;
            const batchPending = pendingIndexOf.size.get(item.batchId) ?? 1;
            const movable = batchPending > 1;
            return (
              <li key={item.paperId} className={`ef-queue-row${index === 0 && !item.waiting ? " is-next" : ""}`}>
                <span className="ef-queue-index mono">{pad2(index + 1)}</span>
                <TaskGlyph state="wait" />
                <button
                  type="button"
                  className="ef-queue-title"
                  onClick={() => void onJump(item.paperId, item.domainId)}
                >
                  {item.title}
                </button>
                <span className="ef-queue-meta">
                  {index === 0 && !item.waiting ? "下一篇" : item.waiting ? "下一批" : "排队"}
                  {item.kind === "mineru" ? " · 待解析" : " · 待补全"}
                </span>
                {movable ? (
                  <span className="ef-queue-move" data-tip-group>
                    {/* 三个按钮在首尾行也占着位置（停用）：连着点上移 / 下移时，指针底下一直是同一个按钮。 */}
                    <Button
                      type="button"
                      size="sm"
                      variant="text"
                      aria-label={`置顶到下一篇：${item.title}`}
                      data-tip="下一篇就处理它"
                      disabled={position === 0}
                      onClick={() => reorderQueue(item.batchId, item.paperId, "top")}
                    >
                      置顶
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="text"
                      aria-label={`上移一位：${item.title}`}
                      data-tip="上移一位"
                      disabled={position === 0}
                      onClick={() => reorderQueue(item.batchId, item.paperId, "up")}
                    >
                      <Icon name="up" />
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="text"
                      aria-label={`下移一位：${item.title}`}
                      data-tip="下移一位"
                      disabled={position >= batchPending - 1}
                      onClick={() => reorderQueue(item.batchId, item.paperId, "down")}
                    >
                      <Icon name="down" />
                    </Button>
                  </span>
                ) : null}
                {item.kind === "mineru" ? (
                  <button
                    type="button"
                    className="ef-queue-remove"
                    aria-label={`移出队列：${item.title}`}
                    data-tip="移出队列"
                    onClick={() => dequeueMineruPaper(item.batchId, item.paperId)}
                  >
                    <Icon name="close" />
                  </button>
                ) : null}
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="ef-jobs-empty">没有符合条件的论文</p>
      )}
      {hidden > 0 || expanded || queue.length > 1 ? (
        <div ref={footRef} className="ef-queue-foot">
          {hidden > 0 || expanded ? (
            <Button type="button" size="sm" variant="text" className="ef-queue-more" onClick={toggleExpanded}>
              {expanded ? "收起" : `还有 ${hidden} 篇`}
              <Icon name={expanded ? "up" : "down"} />
            </Button>
          ) : null}
          {hiddenSummary && !expanded ? <span className="ef-queue-domains">{hiddenSummary}</span> : null}
          {queue.length > 1 && firstBatchId !== undefined ? (
            confirmClear ? (
              <>
                <span className="ef-queue-clear-note">只留下一篇，其余移出。</span>
                <Button
                  type="button"
                  size="sm"
                  variant="danger"
                  onClick={() => {
                    setConfirmClear(false);
                    void clearQueueRest(firstBatchId);
                  }}
                >
                  确认清空
                </Button>
                <Button type="button" size="sm" variant="text" onClick={() => setConfirmClear(false)}>
                  取消
                </Button>
              </>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="text"
                className="ef-queue-clear"
                onClick={() => setConfirmClear(true)}
              >
                清空其余…
              </Button>
            )
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

const HISTORY_MARKS: Record<HistoryItemView["status"], "check" | "close" | "minus"> = {
  done: "check",
  error: "close",
  cancelled: "minus",
};

const HISTORY_STATUS: Record<HistoryItemView["status"], string> = {
  done: "完成",
  error: "失败",
  cancelled: "取消",
};

type HistoryFilter = "all" | "mineru" | "ai" | "failed";

const HISTORY_FILTERS: Array<{ value: HistoryFilter; label: string }> = [
  { value: "all", label: "全部" },
  { value: "mineru", label: "解析" },
  { value: "ai", label: "AI" },
  { value: "failed", label: "失败" },
];

/** AI 类失败 / 取消的就地重试文案（解析类沿用「重新解析」）。 */
const AI_RETRY_LABELS: Record<NonNullable<HistoryItemView["aiRetry"]>, string> = {
  prepareMeta: "重新补全",
  draftNotes: "重新起草",
  refreshLinks: "重新查询文献库",
};

/** 完成作业的结果直达入口：解析 → 自动展开全文；补全 → 字段编辑；起草 → 阅读页笔记区。 */
const RESULT_ENTRIES: Partial<Record<HistoryItemView["type"], { label: string; kind: "fulltext" | "fields" | "notes" }>> = {
  mineruParse: { label: "阅读全文", kind: "fulltext" },
  prepareMeta: { label: "查看字段", kind: "fields" },
  draftNotes: { label: "查看笔记", kind: "notes" },
};

function historyMatches(item: HistoryItemView, filter: HistoryFilter, query: string): boolean {
  if (filter === "mineru" && item.type !== "mineruParse") return false;
  if (filter === "ai" && item.type === "mineruParse") return false;
  if (filter === "failed" && item.status !== "error") return false;
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return `${item.typeLabel} ${item.title} ${item.note ?? ""}`.toLowerCase().includes(q);
}

function HistoryList({
  history,
  now,
  onJump,
}: {
  history: HistoryItemView[];
  now: number;
  onJump: (paperId: string, domainId: string | null) => Promise<void>;
}) {
  const retryMineru = useField((s) => s.retryMineru);
  const retryHistoryJob = useField((s) => s.retryHistoryJob);
  const retryMineruPapers = useField((s) => s.retryMineruPapers);
  const retryFailedMetaJobs = useField((s) => s.retryFailedMetaJobs);
  const openPaperFulltext = useField((s) => s.openPaperFulltext);
  const openDialog = useField((s) => s.openDialog);
  const listRef = useRef<HTMLOListElement>(null);
  useListMotion(listRef);
  const [filter, setFilter] = useState<HistoryFilter>("all");
  const [query, setQuery] = useState("");
  /** 「清除已完成」隐藏的作业 id（本次会话有效，重启后恢复全部）。 */
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());

  const visible = history.filter((item) => !dismissed.has(item.id));
  const matched = visible.filter((item) => historyMatches(item, filter, query));
  const filtering = filter !== "all" || Boolean(query.trim());
  const dismissable = visible.filter((item) => item.status === "done").map((item) => item.id);
  const parseRetryIds = matched.filter((item) => item.retryable).map((item) => item.paperId);
  const metaRetryIds = matched.filter((item) => item.aiRetry === "prepareMeta").map((item) => item.paperId);
  const setFlash = useField((s) => s.setFlash);

  /** 一键复制失败原因与作业 id：反馈求助时不用对着浮层手抄。 */
  async function copyFailure(item: HistoryItemView) {
    const text = [
      `任务类型：${item.typeLabel}`,
      `任务 ID：${item.id}`,
      `论文：${item.title}`,
      `失败原因：${item.note ?? "（无详细信息）"}`,
    ].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setFlash({ tone: "ok", text: "已复制错误信息。" });
    } catch {
      // 非安全上下文 / 无剪贴板权限时降级提示（与日志复制同口径）。
      setFlash({ tone: "warn", text: "没有复制成功：无法使用剪贴板。" });
    }
  }

  return (
    <section className="ef-jobs-section" aria-label="最近结束的任务">
      <h3 className="ef-jobs-sub">
        最近结束
        <span className="ef-count mono">{visible.length}</span>
      </h3>
      {history.length > 1 ? (
        <div className="ef-hist-tools">
          <Segmented label="结束任务类型" value={filter} options={HISTORY_FILTERS} onChange={setFilter} />
          <input
            type="search"
            value={query}
            placeholder="搜索标题 / 失败原因"
            aria-label="搜索结束任务"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setQuery("");
            }}
          />
          {filtering ? (
            <span className="ef-queue-match">
              {matched.length} / {visible.length} 条
            </span>
          ) : null}
          {dismissable.length ? (
            <Button
              type="button"
              size="sm"
              variant="text"
              className="ef-hist-clear"
              onClick={() => setDismissed((prev) => new Set([...prev, ...dismissable]))}
            >
              清除已完成
            </Button>
          ) : null}
        </div>
      ) : null}
      {matched.length ? (
          <ol ref={listRef} className="ef-history">
            {matched.map((item) => (
              <li key={item.id} className={`ef-hist-row is-${item.status}`}>
                <span className="ef-hist-mark" aria-hidden="true">
                  <Icon name={HISTORY_MARKS[item.status]} />
                </span>
                <div className="ef-hist-main">
                  <p className="ef-hist-line">
                    <span className="sr-only">{HISTORY_STATUS[item.status]}：</span>
                    <b>{item.typeLabel}</b>
                    <button
                      type="button"
                      className="ef-hist-title"
                      onClick={() => void onJump(item.paperId, item.domainId)}
                    >
                      {item.title}
                    </button>
                  </p>
                  {item.note ? (
                    <p className="ef-hist-note" data-tip={item.note} data-tip-cut>
                      {item.note}
                    </p>
                  ) : null}
                </div>
                <span className="ef-hist-side">
                  <span>{formatClock(item.finishedAt, now)}</span>
                  <span>{item.durationMs !== null ? `用时 ${formatSpan(item.durationMs)}` : "—"}</span>
                </span>
                <div className="ef-hist-actions">
                  {item.retryable ? (
                    <Button
                      type="button"
                      size="sm"
                      className="ef-hist-retry"
                      onClick={() => void retryMineru(item.paperId)}
                    >
                      重新解析
                    </Button>
                  ) : item.aiRetry ? (
                    <Button
                      type="button"
                      size="sm"
                      className="ef-hist-retry"
                      data-tip="不覆盖手动改过的内容"
                      onClick={() => void retryHistoryJob(item.paperId, item.aiRetry!)}
                    >
                      {AI_RETRY_LABELS[item.aiRetry]}
                    </Button>
                  ) : item.status === "done" && RESULT_ENTRIES[item.type] ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="text"
                      className="ef-hist-retry"
                      onClick={() => {
                        const entry = RESULT_ENTRIES[item.type]!;
                        if (entry.kind === "fulltext") void openPaperFulltext(item.paperId);
                        else if (entry.kind === "fields") openDialog("edit-paper", item.paperId);
                        else void onJump(item.paperId, item.domainId);
                      }}
                    >
                      {RESULT_ENTRIES[item.type]!.label}
                    </Button>
                  ) : null}
                  {item.status === "error" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="text"
                      onClick={() => void copyFailure(item)}
                    >
                      <Icon name="copy" />
                      复制错误信息
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ol>
      ) : (
        <p className="ef-jobs-empty">{filtering ? "没有符合条件的任务" : "已清空"}</p>
      )}
      {parseRetryIds.length > 1 || metaRetryIds.length > 1 ? (
        <div className="ef-hist-foot">
          {parseRetryIds.length > 1 ? (
            <Button type="button" size="sm" onClick={() => void retryMineruPapers(parseRetryIds)}>
              重新解析失败的 {parseRetryIds.length} 篇
            </Button>
          ) : null}
          {metaRetryIds.length > 1 ? (
            <Button type="button" size="sm" onClick={() => void retryFailedMetaJobs(metaRetryIds)}>
              重新补全失败的 {metaRetryIds.length} 篇
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
