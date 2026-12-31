import { useEffect, useRef, useState, type CSSProperties } from "react";
import { NOTE_LABELS, type NoteKind, type OpenSource, type PaperListItem } from "../lib/types";
import { repo } from "../lib/repo";
import { isArchiveStatsDismissed, readingStatsFrom, setArchiveStatsDismissed } from "../lib/readingStats";
import { readNextAdd, readNextList, readNextMove, readNextRemove } from "../lib/readNext";
import { shortcut } from "../lib/util";
import { domainAccentVar } from "../lib/domainExtras";
import { useField, type ArchiveSort, type ArchiveView } from "../store";
import { DomainMenu } from "./DomainMenu";
import { useReadPulse } from "./useReadPulse";
import { CheckSquare, PaperMatrix, PaperRow } from "./PaperMatrix";
import { PaperSearch } from "./PaperSearch";
import { stageMotion, useListMotion, useRoomResize, useSection } from "./motion";
import { ScrollArea } from "./ScrollArea";
import { Bone, PaperListSkeleton } from "./Skeleton";
import { useDelayedFlag } from "./useDelayedFlag";
import { detailsMotion } from "../lib/motion";
import { Button, Icon, LoadError } from "./ui";

/** 搜索只改列表。进度和「本领域论文」沿用未过滤的领域论文，换领域后若搜索还在则补一次无搜索词的读取。 */
let domainCensus: { domainId: string; items: PaperListItem[] } | null = null;
/** 看过的领域记住头部那几个数：再切回来时先照旧显示，列表到了再换成新的。 */
const domainHeads = new Map<string, { unread: number; reading: number; read: number }>();

const ARCHIVE_FILTERS: Array<{ value: OpenSource | "all"; label: string }> = [
  { value: "all", label: "不限" },
  { value: "open", label: "开源" },
  { value: "closed", label: "闭源" },
  { value: "request", label: "需申请" },
  { value: "unknown", label: "未知" },
];

const ARCHIVE_SORTS: Array<{ value: ArchiveSort; label: string }> = [
  { value: "recent-read", label: "最近已读" },
  { value: "oldest-read", label: "最早已读" },
  { value: "notes-recent", label: "最近改笔记" },
  { value: "year", label: "发表年份" },
  { value: "title", label: "标题" },
];

/** 「接下来读」的状态标签：解析进度一句话，未提交解析的不催。 */
export function parseStateLabel(paper: PaperListItem): string {
  if (!paper.pdfPath) return "无 PDF";
  switch (paper.mineruStatus) {
    case "done":
      return "解析完成";
    case "error":
      return "解析失败";
    case "queued":
    case "submitted":
    case "parsing":
      return "解析中";
    default:
      return "未解析";
  }
}

function timeOf(value: string | null | undefined): number {
  if (!value) return 0;
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? 0 : t;
}

/** 归档的客户端筛选：开源状态与搜索词走 SQL，这里补领域 / 年份 / 笔记完整度组合。 */
export function filterArchiveItems(items: PaperListItem[], view: ArchiveView): PaperListItem[] {
  return items.filter(
    (paper) =>
      (!view.domainId || paper.domainId === view.domainId) &&
      (view.year == null || paper.year === view.year) &&
      (!view.notesIncomplete || (paper.notesFilled ?? 0) < 5),
  );
}

/** 归档的多维排序：返回新数组，不动 SQL 结果。 */
export function sortArchiveItems(items: PaperListItem[], sort: ArchiveSort): PaperListItem[] {
  const sorted = [...items];
  const titleOf = (paper: PaperListItem) => paper.titleZh || paper.title;
  sorted.sort((a, b) => {
    if (sort === "oldest-read") {
      // 没有已读时间戳的排最后（旧库兜底序里可能是 updated_at 起的作用）。
      const keyOf = (paper: PaperListItem) => {
        const t = timeOf(paper.readAt);
        return t === 0 ? Number.POSITIVE_INFINITY : t;
      };
      return keyOf(a) - keyOf(b);
    }
    if (sort === "notes-recent") return timeOf(b.notesRevisedAt) - timeOf(a.notesRevisedAt);
    if (sort === "year") return (b.year ?? 0) - (a.year ?? 0) || titleOf(a).localeCompare(titleOf(b), "zh");
    if (sort === "title") return titleOf(a).localeCompare(titleOf(b), "zh");
    return timeOf(b.readAt) - timeOf(a.readAt);
  });
  return sorted;
}

/** 归档空态：不止陈述事实，给出「怎么标已读」三步与两个下一步入口。 */
export function ArchiveEmptyGuide() {
  const intake = useField((s) => s.intake);
  const papers = useField((s) => s.papers);
  const selectDomain = useField((s) => s.selectDomain);
  const selectPaper = useField((s) => s.selectPaper);
  const setMode = useField((s) => s.setMode);
  // 第一篇未读从全库里找，现场列表兜底。
  const first =
    intake.find((p) => p.readingStatus !== "read") ?? papers.find((p) => p.readingStatus !== "read") ?? null;
  return (
    <div className="ef-empty-guide">
      <p className="no-results">还没有已读论文</p>
      <div className="ef-guide-actions">
        <Button
          type="button"
          size="sm"
          variant="primary"
          disabled={!first}
          onClick={() => {
            if (!first) return;
            void (async () => {
              await selectDomain(first.domainId);
              await selectPaper(first.id);
            })();
          }}
        >
          去读第一篇
        </Button>
        <Button type="button" size="sm" onClick={() => void setMode("intake")}>
          去入库
        </Button>
      </div>
    </div>
  );
}

/** 归档头部的阅读成果统计卡：本周/本月/连续阅读 + 今年已读与逐月分布（可安静关闭）。 */
export function ArchiveStatsCard({ items, onClose }: { items: PaperListItem[]; onClose: () => void }) {
  const stats = readingStatsFrom(items);
  const maxMonth = Math.max(1, ...stats.months);
  // 今年一篇都没读：没有可回顾的，不摆一排 0。
  if (!stats.year) return null;
  return (
    <div className="ef-archive-stats" aria-label="阅读统计">
      <div className="ef-archive-stats-main">
        <span>
          本周已读 <b className="mono">{stats.week}</b>
        </span>
        <span>
          本月已读 <b className="mono">{stats.month}</b>
        </span>
        <span>
          连续阅读 <b className="mono">{stats.streak}</b> 天
        </span>
        <button
          type="button"
          className="ef-stats-close"
          aria-label="不再显示统计"
          data-tip="不再显示统计"
          onClick={onClose}
        >
          <Icon name="close" />
        </button>
      </div>
      <div className="ef-archive-stats-year">
        <span>
          今年已读 <b className="mono">{stats.year}</b> 篇
          {stats.topDomain ? ` · 最常读 ${stats.topDomain}` : ""}
        </span>
        <span className="ef-stats-spark" aria-hidden="true">
          {stats.months.map((count, index) => (
            <i key={index} className={count ? "" : "is-zero"} style={{ height: `${Math.max(8, Math.round((count / maxMonth) * 100))}%` }} />
          ))}
        </span>
      </div>
    </div>
  );
}

export function PaperNav({ onPaperChosen }: { onPaperChosen?: () => void }) {
  const mode = useField((s) => s.mode);
  const domains = useField((s) => s.domains);
  const selectedDomainId = useField((s) => s.selectedDomainId);
  const papers = useField((s) => s.papers);
  const archive = useField((s) => s.archive);
  // archive 是筛选 / 搜索之后的结果；「库里有没有已读」看总数，筛空了工具行也留在原处。
  const hasArchive = useField((s) => s.archive.length > 0 || s.stats.read > 0);
  const unread = useField((s) => s.unread);
  const intake = useField((s) => s.intake);
  const selectedPaperId = useField((s) => s.selectedPaperId);
  const selectPaper = useField((s) => s.selectPaper);
  const openDialog = useField((s) => s.openDialog);
  const openPaperFulltext = useField((s) => s.openPaperFulltext);
  const archiveFilter = useField((s) => s.archiveFilter);
  const setArchiveFilter = useField((s) => s.setArchiveFilter);
  const archiveView = useField((s) => s.archiveView);
  const setArchiveView = useField((s) => s.setArchiveView);
  const retryImportFailures = useField((s) => s.retryImportFailures);
  const importSummary = useField((s) => s.importSummary);
  const dismissImportSummary = useField((s) => s.dismissImportSummary);
  const search = useField((s) => s.search);
  const searchCarried = useField((s) => s.searchCarried);
  const setSearch = useField((s) => s.setSearch);
  const selectDomain = useField((s) => s.selectDomain);
  const setReadingStatus = useField((s) => s.setReadingStatus);
  const batchMode = useField((s) => s.batchMode);
  const checkedPaperIds = useField((s) => s.checkedPaperIds);
  const setBatchMode = useField((s) => s.setBatchMode);
  const toggleCheckedPaper = useField((s) => s.toggleCheckedPaper);
  const setCheckedPaperIds = useField((s) => s.setCheckedPaperIds);
  const setCheckedReadingStatus = useField((s) => s.setCheckedReadingStatus);
  const retryFailedMetaJobs = useField((s) => s.retryFailedMetaJobs);
  const restoredSearchFor = useField((s) => s.restoredSearchFor);
  const clearRestoredSearchHint = useField((s) => s.clearRestoredSearchHint);
  const restoreListTop = useField((s) => s.restoreListTop);
  const clearRestoreListTop = useField((s) => s.clearRestoreListTop);
  const revealPaperId = useField((s) => s.revealPaperId);
  const clearRevealPaper = useField((s) => s.clearRevealPaper);
  const pendingView = useField((s) => s.pendingView);
  const viewError = useField((s) => s.viewError);
  const refresh = useField((s) => s.refresh);
  // 列表还没到（首次读取 / 刚换领域）：占位，不把「还没读到」说成「还没有」。
  const listPending = pendingView === "boot" || (mode === "field" && pendingView === "domain");
  const listSkeleton = useDelayedFlag(listPending);
  const listWaiting = listPending || listSkeleton;
  // 旧结果留着，新条件的结果慢了才在计数行点一下。
  const queryPending = useDelayedFlag(pendingView === "query");
  const [censusEpoch, setCensusEpoch] = useState(0);
  // 列表挂载后应用一次「回到上次位置」：ref 兜住滚动容器，双 rAF 等列表行渲染完成。
  const listWrapRef = useRef<HTMLDivElement | null>(null);
  const section = useSection();
  const headRef = useRef<HTMLDivElement>(null);
  const groupsRef = useRef<HTMLElement>(null);
  const nextRef = useRef<HTMLOListElement>(null);
  useRoomResize(headRef, String(batchMode), ":scope > *", 20);
  useListMotion(groupsRef);
  useListMotion(nextRef);

  useEffect(() => {
    if (!restoreListTop) return;
    const target = restoreListTop;
    clearRestoreListTop();
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const el = listWrapRef.current?.querySelector(".ef-paper-list") as HTMLElement | null;
        if (el) el.scrollTop = target.top;
      }),
    );
  }, [restoreListTop, clearRestoreListTop]);

  // ↑↓ 选中的论文滚进可视区；已经看得见就不动。连按时要跟手，所以不做平滑滚动。
  useEffect(() => {
    if (!revealPaperId) return;
    listWrapRef.current?.querySelector('.ef-paper-list [aria-current="true"]')?.scrollIntoView?.({ block: "nearest" });
    clearRevealPaper();
  }, [revealPaperId, clearRevealPaper]);

  // 阅读成果统计卡：本机可安静关闭（关闭后不再出现）。
  const [statsDismissed, setStatsDismissed] = useState(() => isArchiveStatsDismissed());
  // 「接下来读」个人短队列（第 8 版起存在文库 read_next 表；version 触发重读缓存）。
  const [readNextVersion, setReadNextVersion] = useState(0);
  void readNextVersion;
  // 已读的不再占位置；搜索只筛上面的列表，队列照旧完整。
  const readNextById = new Map([...intake, ...unread].filter((p) => p.readingStatus !== "read").map((p) => [p.id, p]));
  const isLive = (id: string) => readNextById.has(id);
  const readNextIds = mode === "next" ? readNextList().filter(isLive) : [];
  const bumpReadNext = () => setReadNextVersion((v) => v + 1);
  // 下一篇建议：已解析完成里最早导入的一篇（先导入先读）；已在队列里的不再重复推荐。
  const readNextSuggestion =
    [...unread]
      .filter((p) => p.mineruStatus === "done" && !readNextIds.includes(p.id))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0] ?? null;

  if (mode === "field" && selectedDomainId && !search.trim() && !listPending) {
    domainCensus = { domainId: selectedDomainId, items: papers };
  }

  useEffect(() => {
    if (mode !== "field" || !selectedDomainId || !search.trim() || listPending) return;
    if (domainCensus?.domainId === selectedDomainId) return;
    let cancel = false;
    void repo
      .listPapers(selectedDomainId)
      .then((items) => {
        if (cancel) return;
        domainCensus = { domainId: selectedDomainId, items };
        setCensusEpoch((n) => n + 1);
      })
      .catch(() => {});
    return () => {
      cancel = true;
    };
  }, [mode, selectedDomainId, search, listPending]);

  const domain = domains.find((d) => d.id === selectedDomainId) ?? null;
  const list = mode === "archive" ? archive : mode === "next" ? unread : papers;
  // 归档客户端视图：领域 / 年份筛选 + 多维排序（开源状态与搜索仍由 SQL 完成）。
  const archiveItems =
    mode === "archive" ? sortArchiveItems(filterArchiveItems(archive, archiveView), archiveView.sort) : [];
  const visible = mode === "archive" ? archiveItems : list;
  // 收起时也看得见有几项筛选在起作用。
  const archiveActive = [
    archiveFilter !== "all",
    Boolean(archiveView.domainId),
    archiveView.year != null,
    archiveView.sort !== "recent-read",
    archiveView.groupByDomain,
    archiveView.notesIncomplete,
  ].filter(Boolean).length;
  // 按领域分组：只列归档里实际出现的领域（组头带已读数）。
  const archiveDomains = domains.filter((d) => d.id === archiveView.domainId || archive.some((p) => p.domainId === d.id));
  const archiveYears = [...new Set([...archive.map((p) => p.year), archiveView.year].filter((y): y is number => y != null))].sort(
    (a, b) => b - a,
  );
  const archiveGroups =
    mode === "archive" && archiveView.groupByDomain
      ? archiveDomains.map((domain) => {
          const papers = archiveItems.filter((p) => p.domainId === domain.id);
          return { domain, papers };
        })
      : [];
  const [collapsedGroups, setCollapsedGroups] = useState<string[]>([]);
  // 搜索范围扩展（含笔记 / 含全文）时的行内命中片段：按论文 id 记一块笔记命中 + 一条全文命中。
  const [hitLines, setHitLines] = useState<
    Record<string, { notes?: { kind: NoteKind; snippet: string }; fulltext?: string }>
  >({});
  const { searchNotes, searchFulltext } = archiveView;
  const hitIdsKey = archiveItems.map((p) => p.id).join(",");
  useEffect(() => {
    if (mode !== "archive" || !search.trim() || (!searchNotes && !searchFulltext)) {
      setHitLines({});
      return;
    }
    let cancelled = false;
    const ids = hitIdsKey ? hitIdsKey.split(",") : [];
    void Promise.all([
      searchNotes ? repo.noteHitExcerpts(search.trim(), ids) : Promise.resolve([]),
      searchFulltext ? repo.fulltextHitExcerpts(search.trim(), ids) : Promise.resolve([]),
    ])
      .then(([notes, fulltext]) => {
        if (cancelled) return;
        const map: Record<string, { notes?: { kind: NoteKind; snippet: string }; fulltext?: string }> = {};
        for (const hit of notes) {
          map[hit.paperId] = { ...map[hit.paperId], notes: { kind: hit.kind, snippet: hit.snippet } };
        }
        for (const hit of fulltext) map[hit.paperId] = { ...map[hit.paperId], fulltext: hit.snippet };
        setHitLines(map);
      })
      .catch(() => {
        // 片段只是辅助展示：读不到就安静略过（列表本身仍来自 SQL 结果）。
        if (!cancelled) setHitLines({});
      });
    return () => {
      cancelled = true;
    };
    // hitIdsKey 已把易变引用压平成字符串，避免每渲染都重查。
  }, [mode, search, searchNotes, searchFulltext, hitIdsKey]);
  function toggleArchiveGroup(domainId: string) {
    setCollapsedGroups((current) =>
      current.includes(domainId) ? current.filter((id) => id !== domainId) : [...current, domainId],
    );
  }
  /**
   * 归档行的次级操作区：领域短码徽标（点击筛选/再点取消该领域）与「在所属领域中打开」直达。
   * 直达后归档筛选保留在 store 里，切回归档即回到原筛选（列表滚动位置不保留）。
   */
  const archiveRowExtra = (paper: PaperListItem) => (
    <div className="ef-row-extra" data-tip-group>
      {hitLines[paper.id]?.notes ? (
        <p className="ef-row-hit">
          笔记 · {NOTE_LABELS[hitLines[paper.id]!.notes!.kind].zh}：{hitLines[paper.id]!.notes!.snippet}
        </p>
      ) : null}
      {hitLines[paper.id]?.fulltext ? (
        <p className="ef-row-hit">全文：{hitLines[paper.id]!.fulltext}</p>
      ) : null}
      <button
        type="button"
        className={`ef-row-domain-badge mono${archiveView.domainId === paper.domainId ? " is-active" : ""}`}
        data-tip={`只看「${paper.domainName}」`}
        aria-label={`只看领域 ${paper.domainName} 的已读论文`}
        aria-pressed={archiveView.domainId === paper.domainId}
        onClick={() =>
          setArchiveView({ domainId: archiveView.domainId === paper.domainId ? null : paper.domainId })
        }
      >
        {paper.domainCode || paper.domainName}
      </button>
      <button
        type="button"
        className="ef-row-domain-open"
        onClick={() => {
          void (async () => {
            await selectDomain(paper.domainId);
            await selectPaper(paper.id);
          })();
        }}
      >
        去领域里看
        <Icon name="right" />
      </button>
      {/* 重新在读：归档整理时不必打开资料栏 select 往返；首次已读时间戳由 repo 保护不重算。 */}
      <button
        type="button"
        className="ef-row-domain-open"
        onClick={() => void setReadingStatus("reading", paper.id)}
      >
        改回在读
      </button>
    </div>
  );
  /** 「接下来读」的行：解析进度 + 加入个人队列。 */
  const nextRowExtra = (paper: PaperListItem) => (
    <div className="ef-row-extra" data-tip-group>
      <span className="ef-row-combo">{parseStateLabel(paper)}</span>
      {readNextIds.includes(paper.id) ? (
        <span className="ef-row-inqueue">已加入</span>
      ) : (
        <button
          type="button"
          className="ef-row-domain-open"
          onClick={() => {
            readNextAdd(paper.id, isLive);
            bumpReadNext();
          }}
        >
          加入队列
        </button>
      )}
    </div>
  );
  const domainPapers =
    mode === "field" && domainCensus?.domainId === selectedDomainId ? domainCensus.items : papers;
  void censusEpoch;
  const domainRead = domainPapers.filter((p) => p.readingStatus === "read").length;
  const domainReading = domainPapers.filter((p) => p.readingStatus === "reading").length;
  const domainUnread = domainPapers.length - domainRead - domainReading;
  if (mode === "field" && selectedDomainId && !listPending) {
    domainHeads.set(selectedDomainId, { unread: domainUnread, reading: domainReading, read: domainRead });
  }
  const head = listPending
    ? (domainHeads.get(selectedDomainId ?? "") ?? null)
    : { unread: domainUnread, reading: domainReading, read: domainRead };
  const headTotal = head ? head.unread + head.reading + head.read : 0;
  const fill = head && headTotal ? head.read / headTotal : 0;
  // 全选以「可见列表」为准：客户端筛选（领域/年份）后勾选集里可能残留不可见项。
  const allChecked = visible.length > 0 && visible.every((p) => checkedPaperIds.includes(p.id));
  const someChecked = visible.some((p) => checkedPaperIds.includes(p.id));
  // 标已读（⌘R / 下拉）时：领域进度条 + 已读计数做一次 +1 微反馈。
  const readPulse = useReadPulse();
  // 上次阅读：领域内最近标记已读的那篇，点击直达续读（回到领域不必凭记忆找）。
  const lastRead = domainPapers
    .filter((p) => p.readingStatus === "read" && p.readAt)
    .reduce<PaperListItem | null>(
      (latest, paper) => (!latest || (paper.readAt ?? "") > (latest.readAt ?? "") ? paper : latest),
      null,
    );

  // 批量模式下 Esc 退出。对话框打开时 Dialog 的捕获层会拦截 Esc，不会误退批量模式。
  useEffect(() => {
    if (!batchMode) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setBatchMode(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [batchMode, setBatchMode]);

  return (
    <aside ref={stageMotion} className="ef-nav" aria-label="领域与论文列表">
      {mode === "field" ? (
        <div
          className="ef-nav-head"
          style={domainAccentVar(domain?.accent) ? ({ "--pf-domain-accent": domainAccentVar(domain!.accent) } as CSSProperties) : undefined}
        >
          <DomainMenu />
          {domain?.keyQuestion ? (
            <p className="ef-domain-question" data-tip={domain.keyQuestion} data-tip-cut>
              {domain.keyQuestion}
            </p>
          ) : null}
          {/* 三段化：未读 / 在读 / 已读一眼可见积压结构。 */}
          {head ? (
            <div
              className="ef-progress-segments"
              style={{ "--pf-count-ch": `${String(head.unread + head.reading + head.read).length}ch` } as CSSProperties}
              role="img"
              aria-label={`未读 ${head.unread} 篇，在读 ${head.reading} 篇，已读 ${head.read} 篇`}
            >
              <span className="seg-unread mono">未读 <b>{head.unread}</b></span>
              <span className="seg-reading mono">在读 <b>{head.reading}</b></span>
              <span className={`seg-read mono${readPulse ? " is-read-pulse" : ""}`}>已读 <b>{head.read}</b></span>
            </div>
          ) : (
            <div className="ef-progress-segments">
              <span>{listSkeleton ? <Bone width="150px" /> : "\u00a0"}</span>
            </div>
          )}
          <div className={`ef-progress${readPulse ? " is-read-pulse" : ""}`} aria-hidden="true">
            <i style={{ width: `${Math.round(fill * 100)}%` }} />
          </div>
          {lastRead ? (
            <button
              ref={section}
              type="button"
              className="ef-last-read"
              data-tip={`继续阅读：${lastRead.titleZh || lastRead.title}`}
              data-tip-cut
              onClick={() => void selectPaper(lastRead.id)}
            >
              <span className="ef-last-read-label">继续阅读</span>
              <span className="ef-last-read-title">{lastRead.titleZh || lastRead.title}</span>
            </button>
          ) : listPending && (!head || head.read > 0) ? (
            // 「继续阅读」多半会出现：先留好这一行，列表到了不往下推。
            <div className="ef-last-read is-waiting" aria-hidden="true" style={{ visibility: listSkeleton ? "visible" : "hidden" }}>
              <span className="ef-last-read-label">继续阅读</span>
              <span className="ef-last-read-title">
                <Bone width="70%" />
              </span>
            </div>
          ) : null}
        </div>
      ) : null}

      {mode === "archive" ? (
        <div className="ef-nav-head">
          <div className="ef-domain-picker">
            <h2>归档</h2>
          </div>
          {!statsDismissed && archive.length ? (
            <ArchiveStatsCard
              items={archive}
              onClose={() => {
                setArchiveStatsDismissed();
                setStatsDismissed(true);
              }}
            />
          ) : null}
        </div>
      ) : null}

      {mode === "next" ? (
        <div className="ef-nav-head">
          <div className="ef-domain-picker">
            <h2>接下来读</h2>
          </div>
        </div>
      ) : null}

      {/* 批量导入小结卡：导入后落在阅读页，常驻到用户关闭——
          成功 / 跳过（重复）/ 失败清单与原因，失败可整批「仅重试失败篇」。 */}
      {mode === "field" && importSummary ? (
        <div ref={section} className="ef-import-summary" aria-label="导入小结">
          <div className="ef-import-summary-head">
            <strong>
              已导入 {importSummary.created} 篇
              {importSummary.skipped ? ` · 跳过 ${importSummary.skipped} 篇（已在库中）` : ""}
              {importSummary.failed.length ? ` · 失败 ${importSummary.failed.length} 篇` : ""}
            </strong>
            <Button
              type="button"
              size="sm"
              variant="text"
              aria-label="关闭导入小结"
              onClick={dismissImportSummary}
            >
              关闭
            </Button>
          </div>
          {importSummary.failed.length ? (
            <>
              <ScrollArea as="ul" lane="list" className="ef-import-retry-list">
                {importSummary.failed.slice(0, 6).map((entry) => (
                  <li key={entry.path} data-tip={entry.message} data-tip-cut>
                    <span className="ef-import-retry-name">{entry.name}</span>
                    <em>{entry.message}</em>
                  </li>
                ))}
              </ScrollArea>
              {importSummary.failed.length > 6 ? (
                <p className="ef-nav-sum">另有 {importSummary.failed.length - 6} 个</p>
              ) : null}
              <div className="ef-import-summary-actions">
                <Button type="button" size="sm" onClick={() => void retryImportFailures()}>
                  重试失败的
                </Button>
              </div>
            </>
          ) : null}
        </div>
      ) : null}

      {mode === "archive" && hasArchive ? (
        <details ref={detailsMotion} className="ef-metadata-details ef-archive-filter">
          <summary>
            <Icon name="right" />
            筛选与排序
            {archiveActive ? <span className="ef-details-value">{archiveActive} 项生效</span> : null}
          </summary>
          <div className="ef-archive-tools" role="group" aria-label="归档筛选与排序">
            <label className="ef-tool-select">
              <span>代码</span>
              <select
                aria-label="按开源状态筛选"
                value={archiveFilter}
                onChange={(e) => void setArchiveFilter(e.target.value as OpenSource | "all")}
              >
                {ARCHIVE_FILTERS.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="ef-tool-select">
              <span>领域</span>
              <select
                aria-label="按领域筛选归档"
                value={archiveView.domainId ?? ""}
                onChange={(e) => setArchiveView({ domainId: e.target.value || null })}
              >
                <option value="">全部领域</option>
                {archiveDomains.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="ef-tool-select">
              <span>年份</span>
              <select
                aria-label="按发表年份筛选归档"
                value={archiveView.year ?? ""}
                onChange={(e) => setArchiveView({ year: e.target.value ? Number(e.target.value) : null })}
              >
                <option value="">全部年份</option>
                {archiveYears.map((year) => (
                  <option key={year} value={year}>
                    {year}
                  </option>
                ))}
              </select>
            </label>
            <label className="ef-tool-select">
              <span>排序</span>
              <select
                aria-label="归档排序方式"
                value={archiveView.sort}
                onChange={(e) => setArchiveView({ sort: e.target.value as ArchiveSort })}
              >
                {ARCHIVE_SORTS.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <div className="ef-tool-actions" data-tip-group>
              <Button
                type="button"
                size="sm"
                className={archiveView.groupByDomain ? "is-active" : ""}
                aria-pressed={archiveView.groupByDomain}
                onClick={() => setArchiveView({ groupByDomain: !archiveView.groupByDomain })}
              >
                按领域分组
              </Button>
              <Button
                type="button"
                size="sm"
                className={archiveView.notesIncomplete ? "is-active" : ""}
                aria-pressed={archiveView.notesIncomplete}
                data-tip="五块笔记没写完的"
                onClick={() => setArchiveView({ notesIncomplete: !archiveView.notesIncomplete })}
              >
                笔记未写满
              </Button>
            </div>
            {archiveActive ? (
              <Button
                type="button"
                size="sm"
                variant="text"
                className="ef-archive-reset"
                onClick={() => {
                  setArchiveView({ domainId: null, year: null, sort: "recent-read", groupByDomain: false, notesIncomplete: false });
                  if (archiveFilter !== "all") void setArchiveFilter("all");
                }}
              >
                清除筛选
              </Button>
            ) : null}
          </div>
        </details>
      ) : null}

      <div className="ef-nav-search">
        {restoredSearchFor && restoredSearchFor === selectedDomainId ? (
          <p ref={section} className="ef-restored-search" aria-live="polite">
            已恢复搜索「{search}」
            <button
              type="button"
              onClick={() => {
                clearRestoredSearchHint();
                void setSearch("");
              }}
            >
              清空
            </button>
          </p>
        ) : null}
        <PaperSearch />
        {mode === "archive" && search.trim() ? (
          <div ref={section} className="ef-tool-actions ef-search-extent" data-tip-group role="group" aria-label="搜索时同时匹配">
            <Button
              type="button"
              size="sm"
              className={archiveView.searchNotes ? "is-active" : ""}
              aria-pressed={archiveView.searchNotes}
              data-tip="也搜笔记内容"
              onClick={() => setArchiveView({ searchNotes: !archiveView.searchNotes })}
            >
              含笔记
            </Button>
            <Button
              type="button"
              size="sm"
              className={archiveView.searchFulltext ? "is-active" : ""}
              aria-pressed={archiveView.searchFulltext}
              data-tip="也搜全文内容"
              onClick={() => setArchiveView({ searchFulltext: !archiveView.searchFulltext })}
            >
              含全文
            </Button>
          </div>
        ) : null}
      </div>

      {/* 搜索残留横幅：切领域后旧词仍在过滤当前领域，明说出来并可一键清空。 */}
      {mode === "field" && search.trim() && searchCarried ? (
        <div ref={section} className="ef-search-carry" role="note">
          <span>
            「{search.trim()}」{list.length} 篇命中
          </span>
          <Button type="button" size="sm" variant="text" onClick={() => void setSearch("")}>
            清空搜索
          </Button>
        </div>
      ) : null}

      <div ref={headRef} className={`ef-list-head ${batchMode ? "is-batch" : ""}`.trim()}>
        {batchMode ? (
          <>
            <button
              type="button"
              className="ef-batch-all"
              role="checkbox"
              aria-checked={allChecked || (someChecked ? "mixed" : false)}
              onClick={() => setCheckedPaperIds(allChecked ? [] : visible.map((p) => p.id))}
            >
              {someChecked && !allChecked ? (
                <span className="ef-row-check is-on" aria-hidden="true">
                  <Icon name="minus" />
                </span>
              ) : (
                <CheckSquare on={allChecked} />
              )}
              全选
            </button>
            <span className="ef-batch-count mono" aria-live="polite">
              已选 {checkedPaperIds.length} / {visible.length}
            </span>
            <span className="ef-batch-actions" data-tip-group>
              {/* 批量不止删除：整理归属（移动）、推进阅读（标状态）、补全空白信息都可整批做。
                  移动/标签走对话框并预览将作用的篇数；状态与作业类就地执行（操作后仍留在批量模式）。 */}
              <Button
                type="button"
                size="sm"
                disabled={!checkedPaperIds.length}
                onClick={() => openDialog("move-checked")}
              >
                移动到领域
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!checkedPaperIds.length}
                onClick={() => void setCheckedReadingStatus("read")}
              >
                标为已读
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!checkedPaperIds.length}
                onClick={() => void setCheckedReadingStatus("reading")}
              >
                标为在读
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!checkedPaperIds.length}
                onClick={() => openDialog("tag-checked")}
              >
                标签…
              </Button>
              {mode === "archive" ? (
                <>
                  <Button
                    type="button"
                    size="sm"
                    disabled={checkedPaperIds.length < 2}
                    data-tip="至少勾选两篇"
                    onClick={() => openDialog("compare-notes")}
                  >
                    对照表
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={!checkedPaperIds.length}
                    onClick={() => openDialog("export-checked")}
                  >
                    导出所选
                  </Button>
                </>
              ) : null}
              <Button
                type="button"
                size="sm"
                disabled={!checkedPaperIds.length}
                data-tip="只填空白的，不改你写过的"
                onClick={() => void retryFailedMetaJobs(checkedPaperIds)}
              >
                <Icon name="spark" />
                补全信息
              </Button>
              <Button
                type="button"
                size="sm"
                variant="danger"
                disabled={!checkedPaperIds.length}
                onClick={() => openDialog("delete-checked")}
              >
                <Icon name="trash" />
                删除
              </Button>
              <Button type="button" size="sm" variant="text" onClick={() => setBatchMode(false)}>
                退出
              </Button>
            </span>
          </>
        ) : (
          <>
            <span className="ef-list-head-right">
              <span className="ef-count" aria-busy={queryPending || undefined}>
                {listWaiting ? "\u00a0" : `${mode === "field" ? domainPapers.length : visible.length} 篇`}
                {queryPending ? <i className="ef-pulse is-trailing" aria-hidden="true" /> : null}
              </span>
              {visible.length && !listWaiting ? (
                <Button
                  type="button"
                  size="sm"
                  variant="text"
                  className="ef-batch-toggle"
                  aria-label="批量选择论文"
                  onClick={() => setBatchMode(true)}
                >
                  <Icon name="batch" />
                  批量
                </Button>
              ) : null}
            </span>
          </>
        )}
      </div>

      {viewError ? (
        <LoadError
          text={`没能读取论文列表：${viewError}`}
          onRetry={() => void refresh({ reselect: true }).catch(() => undefined)}
        />
      ) : null}
      <div ref={listWrapRef} className={`ef-list-wrap${listWaiting ? ` is-waiting${headTotal ? "" : " is-filling"}` : ""}`}>
      {listWaiting ? (
        <PaperListSkeleton shown={listSkeleton} rows={headTotal || undefined} />
      ) : viewError && visible.length === 0 ? null : visible.length === 0 ? (
        mode === "archive" && !search.trim() && !hasArchive ? (
          <ArchiveEmptyGuide />
        ) : (
          <p className="no-results">
            {search.trim() ? (
              <>
                没有符合条件的论文
                <Button type="button" size="sm" variant="text" className="ef-carry-clear" onClick={() => void setSearch("")}>
                  清空搜索
                </Button>
              </>
            ) : mode === "archive" ? (
              hasArchive
                ? "没有符合条件的论文"
                : "还没有已读论文"
            ) : mode === "next" ? (
              "没有未读论文"
            ) : (
              "还没有论文"
            )}
          </p>
        )
      ) : mode === "archive" && archiveView.groupByDomain ? (
        <ScrollArea ref={groupsRef} className="ef-paper-list" data-tip-group rootClassName="ef-fill" aria-label="已读归档（按领域分组）">
          {archiveGroups.map((group) => {
            const collapsed = collapsedGroups.includes(group.domain.id);
            return (
              <section key={group.domain.id} className="ef-row-group">
                <button
                  type="button"
                  className="ef-row-group-head"
                  data-kubai-trigger
                  aria-expanded={!collapsed}
                  aria-label={`${collapsed ? "展开" : "折叠"}领域分组：${group.domain.name}`}
                  onClick={() => toggleArchiveGroup(group.domain.id)}
                >
                  <span className={`ef-row-group-caret${collapsed ? " is-collapsed" : ""}`} aria-hidden="true">
                    <Icon name="down" />
                  </span>
                  <b>{group.domain.name}</b>
                  <span className="ef-row-group-code mono">{group.domain.code}</span>
                  <span className="ef-row-group-count">
                    已读 {group.papers.length} 篇
                  </span>
                </button>
                {collapsed ? null : (
                  <div ref={section}>
                    {group.papers.map((paper) => (
                      <PaperRow
                        key={paper.id}
                        paper={paper}
                        selected={paper.id === selectedPaperId}
                        onSelect={() => {
                          void selectPaper(paper.id);
                          onPaperChosen?.();
                        }}
                        batch={batchMode}
                        checked={checkedPaperIds.includes(paper.id)}
                        onToggleCheck={() => toggleCheckedPaper(paper.id)}
                        extra={archiveRowExtra(paper)}
                      />
                    ))}
                  </div>
                )}
              </section>
            );
          })}
        </ScrollArea>
      ) : (
        <PaperMatrix
          papers={visible}
          selectedId={selectedPaperId}
          onSelect={(id) => {
            void selectPaper(id);
            onPaperChosen?.();
          }}
          batch={batchMode}
          checkedIds={checkedPaperIds}
          onToggleCheck={(id) => toggleCheckedPaper(id)}
          rowExtra={mode === "archive" ? archiveRowExtra : mode === "next" ? nextRowExtra : undefined}
        />
      )}
      </div>

      {/* 个人阅读安排。建议 = 已解析完成里
          最早导入的一篇；队列存在文库里、可手动排序；点标题直接进入阅读页。 */}
      {mode === "next" && (readNextSuggestion || readNextIds.length) ? (
        <div className="ef-readnext" aria-label="接下来读">
          {readNextSuggestion ? (
            <div className="ef-readnext-suggest">
              <span className="ef-readnext-label">建议先读</span>
              <button
                type="button"
                className="ef-readnext-title"
                onClick={() => void openPaperFulltext(readNextSuggestion.id)}
              >
                {readNextSuggestion.titleZh || readNextSuggestion.title}
              </button>
              <Button type="button" size="sm" onClick={() => void openPaperFulltext(readNextSuggestion.id)}>
                开始阅读
              </Button>
            </div>
          ) : null}
          {readNextIds.length ? (
            <div className="ef-readnext-queue">
              <span className="ef-readnext-label">接下来读 · {readNextIds.length}</span>
              <ol ref={nextRef}>
                {readNextIds.map((id, index) => {
                  const paper = readNextById.get(id);
                  if (!paper) return null;
                  return (
                    <li key={id}>
                      <span className="mono ef-readnext-index">{index + 1}</span>
                      <button
                        type="button"
                        className="ef-readnext-title"
                        onClick={() => void openPaperFulltext(id)}
                      >
                        {paper.titleZh || paper.title}
                      </button>
                      <span className="ef-readnext-actions" data-tip-group>
                        <button
                          type="button"
                          aria-label={`置顶 ${paper.titleZh || paper.title}`}
                          data-tip="置顶"
                          disabled={index === 0}
                          onClick={() => {
                            readNextMove(id, "top", isLive);
                            bumpReadNext();
                          }}
                        >
                          ⤒
                        </button>
                        <button
                          type="button"
                          aria-label={`上移 ${paper.titleZh || paper.title}`}
                          data-tip="上移"
                          disabled={index === 0}
                          onClick={() => {
                            readNextMove(id, "up", isLive);
                            bumpReadNext();
                          }}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          aria-label={`移出 ${paper.titleZh || paper.title}`}
                          data-tip="移出队列"
                          onClick={() => {
                            readNextRemove(id);
                            bumpReadNext();
                          }}
                        >
                          <Icon name="close" />
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ol>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 添加论文落进当前领域：只在看得见目标领域的阅读页提供（入库页有自己的入口）。
         领域切换走顶部领域名。 */}
      {mode === "field" ? (
        <div className="ef-nav-foot">
          <Button
            type="button"
            className="ef-add-paper"
            onClick={() => openDialog("paper")}
          >
            <Icon name="plus" />
            <span>添加论文</span>
            <kbd>{shortcut("N")}</kbd>
          </Button>
        </div>
      ) : null}
    </aside>
  );
}
