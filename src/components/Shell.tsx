import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { getActivity, subscribeActivity } from "../lib/activity";
import { deriveJobsView, jobTaskState, leadTask } from "../lib/jobsView";
import { intakeBoard, intakeTodo } from "../lib/intake";
import { hasUsableProvider } from "../lib/settings";
import { repo } from "../lib/repo";
import { domainAccentVar } from "../lib/domainExtras";
import {
  SIDEBAR_WIDTH,
  clampSidebarWidth,
  dragCollapses,
  getSidebar,
  paintSidebarWidth,
  setSidebar,
  subscribeSidebar,
} from "../lib/sidebarPrefs";
import {
  MINERU_PROVIDER_LABELS,
  MODE_LABELS,
  NOTE_DISPLAY_ORDER,
  NOTE_LABELS,
  type AppMode,
  type DomainCensus,
} from "../lib/types";
import { shortcut } from "../lib/util";
import { useField } from "../store";
import { useUnreadNotices } from "./Notices";
import { ScrollArea } from "./ScrollArea";
import { TaskGlyph } from "./TaskGlyph";
import { Icon } from "./ui";
import { panelUpRight, useMotionRef } from "./motion";
import { useReadPulse } from "./useReadPulse";

const MODE_ICONS: Record<AppMode, "grid" | "menu" | "archive" | "inbox" | "settings"> = {
  field: "grid",
  next: "menu",
  archive: "archive",
  intake: "inbox",
  system: "settings",
};

/**
 * 左侧导航栏。展开时是图标加文字的横排行：「阅读」下面列出各领域，点一下直接切过去；
 * 行尾的数字是点进去会看到多少篇。收起时是图标轨，窄屏是底栏，两者都不显示领域。
 */
export function Rail({ mode, open }: { mode: AppMode; open: boolean }) {
  const setMode = useField((s) => s.setMode);
  const domains = useField((s) => s.domains);
  const unread = useUnreadNotices();
  const { domainsFolded } = useSyncExternalStore(subscribeSidebar, getSidebar);
  const census = useDomainTotals();
  const intake = useField((s) => s.intake);
  const jobs = useField((s) => s.jobs);
  const deferred = useField((s) => s.deferredParses);
  const importFailures = useField((s) => s.importFailures);
  // 入库只数要动手的，做完就没有数字。
  const todo = useMemo(
    () => intakeTodo(intakeBoard(intake, jobs, deferred), importFailures),
    [intake, jobs, deferred, importFailures],
  );
  const counts: Partial<Record<AppMode, number>> = {
    ...(census ? { next: census.unfinished, archive: census.read } : {}),
    ...(todo ? { intake: todo } : {}),
  };
  const listed = open && domains.length > 0;

  const row = (id: AppMode) => (
    <button
      type="button"
      className="ef-mode"
      data-mode={id}
      aria-current={mode === id ? "page" : undefined}
      aria-describedby={open && counts[id] !== undefined ? `rail-count-${id}` : undefined}
      onClick={() => void setMode(id)}
    >
      <Icon name={MODE_ICONS[id]} />
      <span>{MODE_LABELS[id].zh}</span>
      {counts[id] !== undefined ? <RailCount id={`rail-count-${id}`} count={counts[id]} /> : null}
      {/* 窄屏没有状态条，未读数挂在入库上（作业面板的入口在那一页）。 */}
      {id === "intake" && unread ? <NoticeCount count={unread} narrow /> : null}
    </button>
  );

  return (
    <nav className="ef-rail" aria-label="主导航">
      <ScrollArea className="ef-rail-view" rootClassName="ef-rail-scroll">
        <div className="ef-rail-branch">
          {row("field")}
          {listed ? (
            <button
              type="button"
              className="ef-rail-fold"
              aria-expanded={!domainsFolded}
              aria-controls={domainsFolded ? undefined : "rail-domains"}
              aria-label={domainsFolded ? "展开领域列表" : "收起领域列表"}
              onClick={() => setSidebar({ domainsFolded: !domainsFolded })}
            >
              <Icon name="right" />
            </button>
          ) : null}
        </div>
        {listed && !domainsFolded ? <RailDomains mode={mode} totals={census?.byDomain} /> : null}
        {row("next")}
        {row("archive")}
        {row("intake")}
      </ScrollArea>
      <div className="ef-rail-foot">
        {row("system")}
        <button
          type="button"
          className="ef-rail-toggle"
          aria-expanded={open}
          aria-label={open ? "收起侧边栏" : "展开侧边栏"}
          data-tip={open ? "收起侧边栏" : "展开侧边栏"}
          data-tip-side="right"
          onClick={() => setSidebar({ open: !open })}
        >
          <Icon name="sidebar" />
        </button>
      </div>
      {open ? <RailEdge /> : null}
    </nav>
  );
}

function RailCount({ id, count }: { id: string; count: number }) {
  return (
    <span className="ef-rail-count mono" aria-hidden="true">
      <span id={id}>{count}</span>
    </span>
  );
}

/** 各领域与全库的篇数。stats 每次刷新都是新对象，跟着它重读；读不到就不显示数字。 */
function useDomainTotals() {
  const domains = useField((s) => s.domains);
  const stats = useField((s) => s.stats);
  const [rows, setRows] = useState<DomainCensus[] | null>(null);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const next = await repo.domainCensus();
        if (alive) setRows(next);
      } catch {
        if (alive) setRows(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [domains, stats]);
  return useMemo(
    () =>
      rows && {
        read: rows.reduce((sum, row) => sum + row.read, 0),
        unfinished: rows.reduce((sum, row) => sum + row.total - row.read, 0),
        byDomain: new Map(rows.map((row) => [row.domainId, row.total])),
      },
    [rows],
  );
}

function RailDomains({ mode, totals }: { mode: AppMode; totals?: Map<string, number> }) {
  const domains = useField((s) => s.domains);
  const selectedDomainId = useField((s) => s.selectedDomainId);
  const setMode = useField((s) => s.setMode);
  const selectDomain = useField((s) => s.selectDomain);

  async function open(id: string) {
    // 设置页可能有没保存的修改：先走 setMode 的离开确认，被拦下就停在原处。
    if (mode === "system") {
      await setMode("field");
      if (useField.getState().mode !== "field") return;
    }
    if (useField.getState().selectedDomainId === id) {
      if (useField.getState().mode !== "field") await setMode("field");
      return;
    }
    // 切换失败时 store 已经弹出提示。
    await selectDomain(id).catch(() => {});
  }

  return (
    <ul id="rail-domains" className="ef-rail-domains" aria-label="研究领域">
      {domains.map((domain) => {
        const total = totals ? (totals.get(domain.id) ?? 0) : null;
        return (
          <li key={domain.id}>
            <button
              type="button"
              className="ef-rail-domain"
              aria-current={mode === "field" && domain.id === selectedDomainId ? "true" : undefined}
              aria-describedby={total === null ? undefined : `rail-count-${domain.id}`}
              onClick={() => void open(domain.id)}
            >
              <i style={{ background: domainAccentVar(domain.accent) ?? undefined }} aria-hidden="true" />
              <span data-tip={domain.name} data-tip-cut data-tip-side="right">
                {domain.name}
              </span>
              {total === null ? null : <RailCount id={`rail-count-${domain.id}`} count={total} />}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** 右边线：拖动改宽度，拖得很窄就收起，双击回到默认；聚焦后 ← → 也能调。 */
function RailEdge() {
  const { width } = useSyncExternalStore(subscribeSidebar, getSidebar);
  // 拖动中只改样式变量，松手才写偏好，整页不用跟着每一帧重渲染。
  const drag = useRef<{ x: number; width: number; want: number } | null>(null);

  return (
    <div
      className="ef-rail-edge"
      role="separator"
      aria-orientation="vertical"
      aria-label="侧边栏宽度"
      aria-valuemin={SIDEBAR_WIDTH.min}
      aria-valuemax={SIDEBAR_WIDTH.max}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, width, want: width };
      }}
      onPointerMove={(event) => {
        if (!drag.current) return;
        drag.current.want = drag.current.width + event.clientX - drag.current.x;
        paintSidebarWidth(clampSidebarWidth(drag.current.want));
      }}
      onPointerUp={() => {
        const held = drag.current;
        drag.current = null;
        if (!held || held.want === held.width) return;
        if (dragCollapses(held.want)) {
          paintSidebarWidth(held.width);
          setSidebar({ open: false });
        } else setSidebar({ width: clampSidebarWidth(held.want) });
      }}
      onPointerCancel={() => {
        if (drag.current) paintSidebarWidth(drag.current.width);
        drag.current = null;
      }}
      onDoubleClick={() => setSidebar({ width: SIDEBAR_WIDTH.default })}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        setSidebar({ width: clampSidebarWidth(width + (event.key === "ArrowRight" ? 8 : -8)) });
      }}
    />
  );
}

/**
 * 左上角的头像：一张折角的纸，长着 Bloub（MIT，https://github.com/meowsora/bloub）默认表情的两只眼睛，
 * 看向右边的论文。画成静态 SVG：原组件要常驻一块 WebGL 画布，还会在阅读时一直动。
 */
export function BrandAvatar() {
  return (
    <svg className="ef-mark" viewBox="0 0 32 32" aria-hidden="true">
      <path className="ef-mark-page" d="M5 3h16l6 6v20H5z" />
      <path className="ef-mark-fold" d="M21 3v6h6z" />
      <path className="ef-mark-eyes" d="m14.1 14.1.3 3.8M21.6 13.6l.2 3.8" />
    </svg>
  );
}

/**
 * 品牌格：导航栏顶端的一格，展开时带字标（窄屏是一条顶栏）。搜索与「添加论文」都作用于论文列表，
 * 放在列表栏里（PaperSearch / PaperNav 底部）。
 */
export function Dock() {
  return (
    <header className="ef-dock">
      <div className="ef-brand">
        <BrandAvatar />
        <strong>PAPER FIELD</strong>
      </div>
    </header>
  );
}

/** 未读通知数。narrow：只在窄屏显示（宽屏由状态条的作业入口显示）。 */
function NoticeCount({ count, narrow = false }: { count: number; narrow?: boolean }) {
  return (
    <b className={`ef-notice-count${narrow ? " is-narrow" : ""}`}>
      <span aria-hidden="true">{count > 99 ? "99+" : count}</span>
      <span className="sr-only">{count} 条未读通知</span>
    </b>
  );
}

/**
 * 状态条的作业入口：计数与作业面板同源（llm_jobs + 运行时实况），批次进行中时附一枚
 * 本批进度表；点击（或 ⌘J）展开作业面板，展开时入口亮起成「拉出的页签」。
 */
function JobsToggle() {
  const jobs = useField((s) => s.jobs);
  const jobsOpen = useField((s) => s.jobsOpen);
  const setJobsOpen = useField((s) => s.setJobsOpen);
  const unread = useUnreadNotices();
  const activity = useSyncExternalStore(subscribeActivity, getActivity);
  // 状态条只用计数与批次进度，不需要走表（now 只影响用时类字段）。
  const view = useMemo(() => deriveJobsView({ jobs, activity, now: 0 }), [jobs, activity]);
  const { running, queued } = view.counts;
  const batch = view.batch?.state === "running" ? view.batch : null;
  const lead = leadTask(view.active.map((job) => jobTaskState(job.type, job.status, job.stage))) ?? "wait";
  const label = running ? `作业运行中 ${running}` : queued ? `作业等待 ${queued}` : "队列空闲";
  const className = ["ef-status-jobs", running || queued ? "busy" : "", jobsOpen ? "is-open" : ""]
    .filter(Boolean)
    .join(" ");
  return (
    <span className={className}>
      <button
        id="jobs-toggle"
        type="button"
        aria-expanded={jobsOpen}
        aria-controls={jobsOpen ? "jobs-panel" : undefined}
        data-tip={`作业面板（${shortcut("J")}）`}
        onClick={() => setJobsOpen(!jobsOpen)}
      >
        {running || queued ? <TaskGlyph state={lead} /> : null}
        <span>{label}</span>
        {batch ? (
          <>
            <span className="ef-status-sep" aria-hidden="true">·</span>
            <span>
              {batch.label} <b>{batch.processed}</b>/{batch.total}
            </span>
            <span
              className="ef-status-meter"
              aria-hidden="true"
              style={{ "--pf-meter": `${batch.percent}%` } as CSSProperties}
            />
          </>
        ) : null}
        {unread ? <NoticeCount count={unread} /> : null}
        <Icon name={jobsOpen ? "down" : "up"} />
      </button>
    </span>
  );
}

/** 草稿预览的长度上限：够认出内容即可，不把整段草稿铺进状态条浮层。 */
const DRAFT_PREVIEW_CHARS = 40;

/**
 * 状态条的草稿入口：有未保存草稿时常驻显示「N 处草稿未保存」（列表行的小标记之外的
 * 全局信号），点击展开跨论文清单——论文 × 笔记块、草稿预览，支持逐项保存 / 放弃、
 * 按篇全部保存、一键全部保存，点论文标题直达该论文。草稿清空后入口自动收起。
 */
export function DraftsEntry() {
  const drafts = useField((s) => s.drafts);
  const [open, setOpen] = useState(false);
  const count = useMemo(
    () => Object.values(drafts).reduce((total, blocks) => total + Object.keys(blocks ?? {}).length, 0),
    [drafts],
  );
  // 清单开着时草稿被清空（保存 / 放弃完）自动收起。
  useEffect(() => {
    if (open && !count) setOpen(false);
  }, [open, count]);
  if (!count) return null;
  return (
    <span className={`ef-status-drafts${open ? " is-open" : ""}`}>
      <button
        id="drafts-toggle"
        type="button"
        aria-expanded={open}
        aria-controls={open ? "drafts-panel" : undefined}
        data-tip="查看未保存的笔记草稿（可逐项保存、放弃或一键全部保存）"
        onClick={() => setOpen((value) => !value)}
      >
        <span>
          <b>{count}</b> 处草稿未保存
        </span>
        <Icon name={open ? "down" : "up"} />
      </button>
      {open ? <DraftsPanel onClose={() => setOpen(false)} /> : null}
    </span>
  );
}

/**
 * 跨论文的未保存草稿清单（状态条上拉浮层，与作业面板同族的非模态面板）：
 * 打开时逐篇取标题；论文已不存在（如删除后遗留）也能放弃清理。
 */
function DraftsPanel({ onClose }: { onClose: () => void }) {
  const drafts = useField((s) => s.drafts);
  const saveNote = useField((s) => s.saveNote);
  const setNoteDraft = useField((s) => s.setNoteDraft);
  const saveAllNoteDrafts = useField((s) => s.saveAllNoteDrafts);
  const saveAllDrafts = useField((s) => s.saveAllDrafts);
  const selectDomain = useField((s) => s.selectDomain);
  const selectPaper = useField((s) => s.selectPaper);
  const rootRef = useRef<HTMLDivElement>(null);
  const paperIds = useMemo(() => Object.keys(drafts), [drafts]);
  const [titles, setTitles] = useState<Record<string, { title: string; domainId: string } | null>>({});

  // 打开与论文集变化时取一次标题；取不到（论文已删）记 null，行内给「放弃」清理入口。
  useEffect(() => {
    let cancelled = false;
    void Promise.all(paperIds.map(async (id) => [id, await repo.getPaper(id)] as const))
      .then((entries) => {
        if (cancelled) return;
        setTitles(
          Object.fromEntries(
            entries.map(([id, paper]) => [
              id,
              paper ? { title: paper.titleZh || paper.title, domainId: paper.domainId } : null,
            ]),
          ),
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [paperIds]);

  // Esc / 点在面板与入口之外收起；入口自身再点一次就是切换，不在这里重复处理。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const onDoc = (event: MouseEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target)) return;
      if (document.getElementById("drafts-toggle")?.contains(target)) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDoc);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDoc);
    };
  }, [onClose]);

  useEffect(() => {
    rootRef.current?.focus();
  }, []);

  const total = paperIds.reduce((sum, id) => sum + Object.keys(drafts[id] ?? {}).length, 0);

  async function jumpToPaper(paperId: string, domainId: string | null | undefined) {
    onClose();
    try {
      if (domainId) await selectDomain(domainId);
      await selectPaper(paperId);
    } catch {
      // selectDomain 失败已弹提示；直达不是关键路径，保持清单可用。
    }
  }

  const motionRef = useMotionRef(rootRef, panelUpRight);
  return (
    <div
      ref={motionRef}
      id="drafts-panel"
      className="ef-drafts"
      role="dialog"
      aria-label="未保存草稿清单"
      tabIndex={-1}
    >
      <header className="ef-drafts-head">
        <h2>
          未保存草稿
          <span className="ef-drafts-count mono">{total}</span>
        </h2>
        <span className="ef-drafts-spacer" />
        <button type="button" className="ef-drafts-save-all" onClick={() => void saveAllDrafts()}>
          全部保存
        </button>
        <button type="button" className="ef-drafts-close" aria-label="收起草稿清单" onClick={onClose}>
          <Icon name="close" />
        </button>
      </header>
      <ScrollArea className="ef-drafts-scroll" rootClassName="ef-fill">
        {paperIds.map((paperId) => {
          const meta = titles[paperId];
          const blocks = NOTE_DISPLAY_ORDER.filter((kind) => drafts[paperId]?.[kind] !== undefined);
          return (
            <section className="ef-drafts-group" key={paperId} aria-label={meta ? meta.title : "论文"}>
              <div className="ef-drafts-group-head">
                {meta ? (
                  <button
                    type="button"
                    className="ef-drafts-paper"
                    onClick={() => void jumpToPaper(paperId, meta.domainId)}
                  >
                    {meta.title}
                  </button>
                ) : meta === null ? (
                  <span className="ef-drafts-paper is-missing">论文已不存在（草稿残留）</span>
                ) : (
                  // 标题还没读到：只留位置，不说「已不存在」。
                  <span className="ef-drafts-paper" aria-hidden="true">
                    {"\u00a0"}
                  </span>
                )}
                <span className="ef-drafts-block-count mono">{blocks.length} 块</span>
                {meta !== null ? (
                  <button type="button" className="ef-drafts-group-save" disabled={!meta} onClick={() => void saveAllNoteDrafts(paperId)}>
                    保存本篇
                  </button>
                ) : null}
              </div>
              <ul className="ef-drafts-rows">
                {blocks.map((kind) => {
                  const value = drafts[paperId]?.[kind] ?? "";
                  const chars = [...value.replace(/\s+/g, " ").trim()];
                  const preview = chars.slice(0, DRAFT_PREVIEW_CHARS).join("");
                  return (
                    <li className="ef-drafts-row" key={kind}>
                      <span className="ef-drafts-kind">{NOTE_LABELS[kind].zh}</span>
                      <span className="ef-drafts-preview">
                        {preview || "（空白草稿）"}
                        {chars.length > DRAFT_PREVIEW_CHARS ? "…" : ""}
                      </span>
                      <span className="ef-drafts-row-actions">
                        {meta !== null ? (
                          <button
                            type="button"
                            disabled={!meta}
                            aria-label={`保存${NOTE_LABELS[kind].zh}草稿`}
                            onClick={() => void saveNote(paperId, kind, value)}
                          >
                            保存
                          </button>
                        ) : null}
                        <button
                          type="button"
                          aria-label={`放弃${NOTE_LABELS[kind].zh}草稿`}
                          data-tip="放弃这块草稿（不写库）"
                          onClick={() => setNoteDraft(paperId, kind, null)}
                        >
                          放弃
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </ScrollArea>
    </div>
  );
}

export function StatusStrip() {
  const stats = useField((s) => s.stats);
  const settings = useField((s) => s.settings);
  const mineru = useField((s) => s.mineru);
  const mineruHealth = useField((s) => s.mineruHealth);
  const effectiveProvider = useField((s) => s.effectiveProvider);
  const mineruProbing = useField((s) => s.mineruProbing);
  // 首次读取完成前不知道有多少篇：不写 0。
  const booting = useField((s) => s.pendingView === "boot");
  // 标已读时状态条的已读计数做一次轻量跳动（与领域进度条同一脉冲源）。
  const readPulse = useReadPulse();
  // 五态：未配置 / 尚未探测 / 探测中 / 可用 / 暂不可用。探测窗口期不再误显「不可用」。
  const mineruLabel = mineruProbing && mineru.configured
    ? "MinerU：正在检测解析源…"
    : effectiveProvider
      ? `MinerU：${MINERU_PROVIDER_LABELS[effectiveProvider]}`
      : mineru.configured
        ? mineruHealth.length
          ? "MinerU 不可用，可到设置页查看原因"
          : "MinerU：尚未探测"
        : "MinerU 未配置";
  // 计数按总数的位数留宽：1 → 10 时后面的条目不动。
  const digits = { minWidth: `${Math.max(2, String(stats.total).length)}ch` };
  return (
    <footer className="ef-status">
      <span>
        已读 <b className={readPulse ? "is-read-pulse" : ""} style={digits}>{booting ? "–" : stats.read}</b> / {booting ? "–" : stats.total}
      </span>
      <span className="ok">
        开源 <b style={digits}>{booting ? "–" : stats.openSource}</b>
      </span>
      <JobsToggle />
      <DraftsEntry />
      <span>{hasUsableProvider(settings) ? "AI 服务已配置" : "尚未配置 AI 服务"}</span>
      <span>{mineruLabel}</span>
      <span className="right">
        <span className="mono">{shortcut("K")}</span> 搜索
      </span>
    </footer>
  );
}
