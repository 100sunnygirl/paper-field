import { Fragment, useEffect, useEffectEvent, useId, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { getActivity, subscribeActivity, type JobStage } from "../lib/activity";
import { jobProgress, jobTaskState } from "../lib/jobsView";
import { currentKeymap, eventMatchesBinding } from "../lib/keymap";
import {
  FONT_STEPS,
  FONT_STEP_LABELS,
  WIDTH_SCALES,
  WIDTH_STEP_LABELS,
  clearPaperAppearance,
  getAppearance,
  hasPaperAppearance,
  loadAppearanceStore,
  setDefaultAppearance,
  setPaperAppearance,
  type AppearanceStore,
  type ReadWidthStep,
  type ReadingAppearance,
} from "../lib/readingAppearance";
import {
  CONTEXT_FOLD_DEFAULTS,
  setContextFolded,
  subscribeContextFold,
  getContextFold,
  type ContextBlockId,
} from "../lib/contextFold";
import {
  appendExcerpt,
  assignFulltextAnchors,
  buildExcerptMarkdown,
  buildSectionCitation,
  extractFulltextHeadings,
  linkSectionRefs,
  headingForSelection,
  highlightFulltextMatches,
  insertQuoteAtCursor,
  selectionInRoot,
  type FulltextSelection,
} from "../lib/fulltext";
import { onMarkdownClick, renderMarkdown } from "../lib/markdown";
import { loadNoteStyle, loadPreviewFirst, noteStylePrompt, saveNoteStyle, savePreviewFirst, taskChainFor, type AiTask, type NoteStyle, NOTE_STYLE_LABELS } from "../lib/aiPrefs";
import { draftInputScope } from "../lib/prompts";
import { providerLabel } from "../lib/mineruPlan";
import { checkParseQuality } from "../lib/parseQuality";
import {
  applyCorrections,
  clearCorrections,
  getCorrections,
  removeCorrection,
  saveCorrection,
} from "../lib/parseCorrections";
import { clearReparseSnapshot, fulltextStats, getReparseRecord } from "../lib/reparse";
import { repo } from "../lib/repo";
import { NOTE_HINT_QUESTIONS } from "../lib/noteHints";
import { loadNoteLayout, moveNoteKind as moveNoteKindInOrder, saveNoteLayout, type NoteLayout } from "../lib/noteLayout";
import { loadReadingSpots, saveReadingSpot } from "../lib/readingSpot";
import { clearReReads, listReReads, recordReRead } from "../lib/reReads";
import { daysInto, readingSinceFor } from "../lib/readingSince";
import { log } from "../lib/logger";
import { openLocalPdf, pickPdfFiles } from "../lib/mineru";
import {
  JOB_STATUS_LABELS,
  JOB_TYPE_LABELS,
  MINERU_STATUS_LABELS,
  NOTE_DISPLAY_ORDER,
  NOTE_LABELS,
  READING_STATUS_LABELS,
  noteSourceLabel,
  type NoteKind,
  type OpenSource,
  type PaperDetail,
  type ReadingStatus,
} from "../lib/types";
import { hasUsableProvider, LLM_PRESETS } from "../lib/settings";
import type { LlmSettings } from "../lib/types";
import { arxivAbsUrl, arxivPdfUrl, doiUrl, normalizeArxivId, normalizeDoi, openExternal, safeHttpUrl } from "../lib/urls";
import { formatDate, isTauri } from "../lib/util";
import { detailsMotion, menuEntrance } from "../lib/motion";
import { diffStage, type StageField } from "../lib/readingHolds";
import { fulltextLandmarks, fulltextMatchMarks } from "../lib/fulltextTrack";
import { scrollTrackFor } from "../lib/scrollTrack";
import {
  StageGlide,
  chipMotion,
  pagerMotion,
  paperMotion,
  PaperTurn,
  menuDownLeft,
  splitMotion,
  stageMotion,
  toolbarMotion,
  useOverlayToggle,
  useRoomResize,
  useSection,
  veilMotion,
} from "./motion";
import { afterPress } from "../lib/press";
import { currentList, useField } from "../store";
import { TitlePendingBadge, titleStillFromFile } from "./PaperMatrix";
import { announce } from "./Announcer";
import { GateButton, GateGroup } from "./GateCard";
import { SaveMark } from "./SaveMark";
import { ScrollArea, useWideBlocks } from "./ScrollArea";
import { JobSilk } from "./JobSilk";
import { TaskGlyph } from "./TaskGlyph";
import { Bone, ContextSkeleton, PaperPageSkeleton } from "./Skeleton";
import { useDelayedFlag } from "./useDelayedFlag";
import {
  Button,
  Dialog,
  Empty,
  ExternalResource,
  focusMenu,
  Icon,
  moveInMenu,
  Segmented,
  SourceBadge,
  Switch,
  usePopup,
  type Choice,
  type IconName,
} from "./ui";

/** 本页目录里解析全文章节二级项的显示上限：更长的全文只列前若干节并注明其余节数。 */
const TOC_SECTION_LIMIT = 30;

/**
 * 复读记录块（已读论文的资料栏）：首次读完来自库里的 read_at（往返不重算），
 * 之后每次「记录一次复读」+ 可选备注持久化于 SQLite paper_rereads（未接数据库的纯组件夹具退回内存/localStorage）。
 */
function ReReadBlock({
  paperId,
  firstReadAt,
  dbReReads,
}: {
  paperId: string;
  firstReadAt: string | null;
  dbReReads?: ReturnType<typeof listReReads>;
}) {
  const setFlash = useField((s) => s.setFlash);
  const recordPaperReRead = useField((s) => s.recordPaperReRead);
  const clearPaperReReads = useField((s) => s.clearPaperReReads);
  const persistedInDb = dbReReads !== undefined;
  const [records, setRecords] = useState(() => dbReReads ?? listReReads(paperId));
  const [note, setNote] = useState("");
  useEffect(() => {
    setRecords(dbReReads ?? listReReads(paperId));
    setNote("");
  }, [paperId, dbReReads]);

  const last = records[records.length - 1];
  return (
    <details ref={detailsMotion} className="ef-metadata-details ef-reread">
      <summary>
        <Icon name="right" />
        <span>复读记录</span>
        <span className="ef-details-value">{records.length ? `${records.length} 次` : "无"}</span>
      </summary>
      <div className="ef-details-body">
        <p className="ef-reread-summary">
          {firstReadAt ? `首次读完 ${formatDate(firstReadAt)}` : "首次读完时间未知"}
          {records.length ? ` · 复读 ${records.length} 次（最近 ${formatDate(last!.at)}）` : ""}
        </p>
        <div className="ef-reread-actions">
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="复读备注"
            aria-label="复读备注"
          />
          {/* 「清除」插在前面：备注框让出宽度，「记录一次复读」留在原处，可以连着点。 */}
          {records.length ? (
            <Button
              type="button"
              size="sm"
              variant="text"
              onClick={() => {
                if (persistedInDb) {
                  void clearPaperReReads(paperId).then(() => setRecords([]));
                  return;
                }
                clearReReads(paperId);
                setRecords([]);
              }}
            >
              清除
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            onClick={() => {
              if (persistedInDb) {
                const currentNote = note;
                setNote("");
                void recordPaperReRead(paperId, currentNote).then(setRecords);
                return;
              }
              setRecords(recordReRead(paperId, note));
              setNote("");
              setFlash({ tone: "ok", text: note.trim() ? "已记录一次复读并保存备注。" : "已记录一次复读。" });
            }}
          >
            记录一次复读
          </Button>
        </div>
        {records.length ? (
          <ul className="ef-reread-list">
            {records
              .slice()
              .reverse()
              .map((record, idx) => (
                <li key={`${record.at}:${idx}`}>
                  <span className="mono">{formatDate(record.at)}</span>
                  {record.note ? <span>{record.note}</span> : null}
                </li>
              ))}
          </ul>
        ) : null}
      </div>
    </details>
  );
}

/** 解析作业的阶段一句话（与作业面板 stageHint 同口径的简化版）。 */
const PARSE_STAGE_LABELS: Record<JobStage, string> = {
  queue: "排队等待解析…",
  submit: "正在上传 PDF 并提交解析…",
  parse: "正在解析…",
  fetch: "解析完成，正在取回全文…",
  request: "请求模型…",
  apply: "写入结果…",
};

/** 把区段锚点 id 转成浮标 / 提示里可读的中文标签。 */
function spotSectionLabel(section: string, headings: ReturnType<typeof extractFulltextHeadings>): string {
  if (section === "abstract") return "摘要";
  if (section === "fulltext") return "解析全文";
  if (section.startsWith("note-")) {
    const kind = section.slice(5) as NoteKind;
    return NOTE_LABELS[kind]?.zh ?? section;
  }
  if (section.startsWith("ft-sec-")) {
    const heading = headings.find((item) => item.id === section);
    return heading ? `§${heading.number} ${heading.text}` : "解析全文";
  }
  return section;
}

/**
 * 「在读第 N 天」的文案：优先库里的 reading_since（纯组件夹具退回本机记录）；
 * 没有记录（功能上线前就在读、或未记录起点）诚实回落入库时间——措辞用「入库第 N 天」，不冒充在读时长。
 */
function readingDayLine(paperId: string, createdAt: string, dbReadingSince?: string | null): string {
  const since = dbReadingSince !== undefined ? dbReadingSince : readingSinceFor(paperId);
  const days = daysInto(since);
  if (since && days) return `在读第 ${days} 天`;
  const fromCreated = daysInto(createdAt);
  return fromCreated ? `入库第 ${fromCreated} 天` : "阅读状态由你手动标记";
}

function NoteEditor({
  kind,
  paper,
  proseText,
  changed,
  onStart,
  onSavedNext,
  fulltextPick,
  collapsed,
  onToggleCollapsed,
  onMove,
  canMoveUp,
  canMoveDown,
}: {
  kind: NoteKind;
  paper: PaperDetail;
  proseText: string;
  changed: boolean;
  onStart: () => void;
  /** ⌘Enter 保存成功后跳到下一块空笔记继续写。 */
  onSavedNext: () => void;
  /** 解析全文里最近一次选中的片段：供「引用解析全文」插入光标处。 */
  fulltextPick: FulltextSelection | null;
  /** 本机记住的折叠偏好；编辑中不可折叠（折叠开关隐藏）。 */
  collapsed: boolean;
  onToggleCollapsed: () => void;
  /** 上移 / 下移这块笔记的显示顺序（本机记住）。 */
  onMove: (direction: "up" | "down") => void;
  canMoveUp: boolean;
  canMoveDown: boolean;
}) {
  const saveNote = useField((s) => s.saveNote);
  const setNoteDraft = useField((s) => s.setNoteDraft);
  const setFlash = useField((s) => s.setFlash);
  // 草稿存在 store 里（按论文、按块）：切换论文、搜索、后台刷新都不会丢，切回来编辑框还在。
  const draft = useField((s) => s.drafts[paper.id]?.[kind]);
  const hasDraft = draft !== undefined;
  // Esc 只收起编辑器：草稿原样保留（本地 + store），再点「继续编辑」可接着写。
  const [dismissed, setDismissed] = useState(false);
  const editing = hasDraft && !dismissed;
  const block = paper.notes[kind];
  const value = editing ? draft : proseText;
  const noteHeadings = useMemo(() => extractFulltextHeadings(paper.parsedMarkdown), [paper.parsedMarkdown]);
  const [saving, setSaving] = useState(false);
  const [autosaving, setAutosaving] = useState(false);
  const showSaving = useDelayedFlag(saving || autosaving);
  const [failed, setFailed] = useState<string | null>(null);
  // 保存成功后块头显示「已保存」（不弹通知）；再次编辑时收起。
  const [autosaved, setAutosaved] = useState(false);
  // 点「引用解析全文」却没选中段落：提示写在编辑框下方。
  const [needsPick, setNeedsPick] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const proseRef = useRef<HTMLDivElement>(null);
  useWideBlocks(proseRef);

  useEffect(() => {
    if (editing) {
      textareaRef.current?.focus();
      setAutosaved(false);
    } else {
      setFailed(null);
      setNeedsPick(false);
    }
  }, [editing]);

  useEffect(() => {
    // 草稿落库（保存 / 放弃）后收起状态复位，下次进入编辑从干净状态开始。
    if (!hasDraft) setDismissed(false);
  }, [hasDraft]);

  const label = NOTE_LABELS[kind];

  async function commit(): Promise<boolean> {
    if (saving) return false;
    setSaving(true);
    setFailed(null);
    try {
      await saveNote(paper.id, kind, value, { quiet: true, inline: true });
      setAutosaved(true);
      announce(`${label.zh}已保存`);
      return true;
    } catch (err) {
      setFailed(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setSaving(false);
    }
  }

  /**
   * 失焦自动落库（快捷键保存的兜底而非替代）：点出块外 / 切换块时自动保存；
   * 一个字没改的草稿安静收起（不写库、不弹提示）；失败则草稿保留可重试。
   * 编辑框内自己的按钮（放弃修改 / 引用解析全文 / 保存笔记）先按住焦点再动作，
   * 不触发这次自动保存。
   */
  async function autosaveOnBlur() {
    const current = useField.getState().drafts[paper.id]?.[kind];
    if (saving || current === undefined) return;
    if (current === block.content) {
      setNoteDraft(paper.id, kind, null);
      return;
    }
    setAutosaving(true);
    setFailed(null);
    try {
      await saveNote(paper.id, kind, current, { quiet: true, inline: true });
      setAutosaved(true);
    } catch (err) {
      // 草稿保留，编辑框仍在：失败写在编辑框下方，旁边的按钮就是重试。
      setFailed(err instanceof Error ? err.message : String(err));
    } finally {
      setAutosaving(false);
    }
  }

  function cancel() {
    setFailed(null);
    setNoteDraft(paper.id, kind, null);
  }

  /** 把解析全文里当前选中的段落作为引用插入光标处（无选中时给出指引）。 */
  function quoteFromFulltext() {
    if (!fulltextPick) {
      setNeedsPick(true);
      return;
    }
    setNeedsPick(false);
    const quote = buildExcerptMarkdown(fulltextPick.text, fulltextPick.heading);
    const position = textareaRef.current?.selectionStart ?? value.length;
    setNoteDraft(paper.id, kind, insertQuoteAtCursor(value, position, quote));
    setFlash({
      tone: "ok",
      text: fulltextPick.heading
        ? `已插入引用（§${fulltextPick.heading.number} ${fulltextPick.heading.text}），锚点可跳回原文。`
        : "已插入原文引用。",
    });
  }

  function onEditorKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Escape") {
      // 首次 Esc 只收起编辑器：草稿留在 store 与本地，不丢弃。
      event.preventDefault();
      event.stopPropagation();
      setDismissed(true);
      setFlash({ tone: "ok", text: `已收起${label.zh}编辑器，草稿已保留。` });
      return;
    }
    if (eventMatchesBinding(event.nativeEvent, currentKeymap().saveNote)) {
      event.preventDefault();
      event.stopPropagation();
      void commit();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      void commit().then((ok) => {
        if (ok) onSavedNext();
      });
    }
  }

  const sectionRef = useRef<HTMLElement>(null);
  // 正文 ↔ 编辑器 ↔ 折叠：块高平滑过渡，下面的笔记一起移动；焦点仍然立刻进编辑器。
  useRoomResize(
    sectionRef,
    editing ? "edit" : collapsed ? "folded" : value.trim() ? "text" : "empty",
    ":scope > :not(.ef-note-head)",
  );

  return (
    <section
      ref={sectionRef}
      className={["ef-note", editing ? "is-editing" : "", value.trim() ? "" : "is-empty"].filter(Boolean).join(" ")}
      id={`note-${kind}`}
      data-saved-change={changed ? "true" : undefined}
    >
      <div className="ef-note-head">
        {/* 编辑中不可折叠：留着开关的位置，标题不左移。 */}
        {editing ? (
          <span className="ef-note-fold is-placeholder" aria-hidden="true" />
        ) : (
          <button
            type="button"
            className="ef-note-fold"
            aria-expanded={!collapsed}
            aria-label={collapsed ? `展开${label.zh}` : `折叠${label.zh}`}
            data-tip={collapsed ? `展开${label.zh}` : `折叠${label.zh}`}
            onClick={onToggleCollapsed}
          >
            <Icon name="down" />
          </button>
        )}
        <h3>{label.zh}</h3>
        {/* Esc 收起后草稿仍在：块头常驻一枚提示，避免忘掉没写完的内容。 */}
        {hasDraft && !editing ? <span className="ef-note-draft-chip">草稿保留中</span> : null}
        {autosaved && !hasDraft ? <span className="ef-note-saved">已保存</span> : null}
        {/* 来源标签只对写了内容的块有意义；空块不标「手动笔记」。 */}
        {value.trim() ? <span className={`ef-note-source is-${block.source}`}>{noteSourceLabel(block)}</span> : null}
        {editing ? null : hasDraft ? (
          <button
            type="button"
            className="ef-note-edit"
            aria-label={`继续编辑${label.zh}`}
            onClick={() => {
              setDismissed(false);
              onStart();
            }}
          >
            <Icon name="edit" />
            继续编辑
          </button>
        ) : value.trim() ? (
          <button type="button" className="ef-note-edit" onClick={onStart} aria-label={`编辑${label.zh}`}>
            <Icon name="edit" />
            编辑
          </button>
        ) : null}
        <span className="ef-note-move" data-tip-group>
          <button
            type="button"
            aria-label={`上移${label.zh}`}
            data-tip={`上移${label.zh}`}
            disabled={!canMoveUp}
            onClick={() => onMove("up")}
          >
            <Icon name="up" />
          </button>
          <button
            type="button"
            aria-label={`下移${label.zh}`}
            data-tip={`下移${label.zh}`}
            disabled={!canMoveDown}
            onClick={() => onMove("down")}
          >
            <Icon name="down" />
          </button>
        </span>
      </div>
      {editing ? (
        <>
          <textarea
            ref={textareaRef}
            value={value}
            onChange={(e) => setNoteDraft(paper.id, kind, e.target.value)}
            onKeyDown={onEditorKeyDown}
            onBlur={(e) => {
              // 按着鼠标点到别处时，等松手（click 已送达）再保存收起：
              // 按下那一刻就收起，下面的按钮会从指针底下滑走，这一下就点空了。
              const field = e.currentTarget;
              afterPress((deferred) => {
                // 那一下点的又是这个编辑框：继续写，不收起。
                if (deferred && document.activeElement === field) return;
                void autosaveOnBlur();
              });
            }}
            aria-label={`${label.zh}内容`}
            placeholder={NOTE_HINT_QUESTIONS[kind]}
          />
          <div className="ef-edit-actions">
            <span
              className={failed && !showSaving ? "ef-edit-hint is-error" : "ef-edit-hint"}
              role={needsPick || failed ? "alert" : undefined}
            >
              {showSaving
                ? "保存中"
                : failed
                  ? `没有保存，输入已保留。原因：${failed}`
                  : needsPick && !fulltextPick
                    ? "先在解析全文中选中要引用的段落，再点「引用解析全文」。"
                    : "编辑中 · 尚未保存"}
            </span>
            {/* 按住焦点再动作（onMouseDown preventDefault）：这三个按钮不触发失焦自动保存，
                「放弃修改」才能真正丢掉未保存的内容，插入引用也不会被自动保存清掉。 */}
            {/* 写到一半解析才完成时，这个按钮出现在空白一侧，不推动右边两个。 */}
            {paper.parsedMarkdown.trim() ? (
              <Button type="button" size="sm" onMouseDown={(e) => e.preventDefault()} onClick={quoteFromFulltext} disabled={saving}>
                引用解析全文
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              data-tip="放弃这次未保存的修改，恢复原内容"
              onMouseDown={(e) => e.preventDefault()}
              onClick={cancel}
              disabled={saving}
            >
              放弃修改
            </Button>
            <Button
              type="button"
              size="sm"
              variant="primary"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void commit()}
              busy={saving}
            >
              {failed ? "重新保存" : "保存笔记"}
            </Button>
          </div>
        </>
      ) : collapsed ? (
        // 折叠态只留块头：一行字数提示，点折叠开关展开。
        <p className="ef-note-collapsed-hint">
          {value.trim() ? `${[...value.trim()].length} 字` : "未写"}
        </p>
      ) : value.trim() ? (
        <div
          ref={proseRef}
          className="ef-note-text ef-md"
          onClick={onMarkdownClick}
          dangerouslySetInnerHTML={{ __html: renderMarkdown(linkSectionRefs(value, noteHeadings)) }}
        />
      ) : (
        // 空块本身就是入口：点这里就地开写，不必去工具条或右上角找按钮。
        <button type="button" className="ef-note-start" onClick={onStart}>
          <Icon name="plus" />
          写{label.zh}
        </button>
      )}
    </section>
  );
}

/**
 * 重新解析的两版对照：新结果完成后在解析全文顶部展示新旧统计对照，由用户决定
 * 采用哪一版（快照存本机，见 lib/reparse）。解析进行中先说明「当前仍是上一版」。
 */
function ReparseCompareNote({ paper }: { paper: PaperDetail }) {
  const setFlash = useField((s) => s.setFlash);
  const refresh = useField((s) => s.refresh);
  const [record, setRecord] = useState(() => getReparseRecord(paper.id));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setRecord(getReparseRecord(paper.id));
  }, [paper.id, paper.parsedMarkdown]);

  if (!record) return null;
  const prevStats = fulltextStats(record.prev.markdown);

  function adoptNew() {
    clearReparseSnapshot(paper.id);
    setRecord(null);
  }

  async function restoreOld() {
    if (busy) return;
    setBusy(true);
    try {
      await repo.saveParsedMarkdown(paper.id, record!.prev.markdown);
      clearReparseSnapshot(paper.id);
      setRecord(null);
      await refresh();
      setFlash({ tone: "ok", text: "已恢复上一版解析全文。" });
    } catch (err) {
      setFlash({
        tone: "error",
        text: `恢复旧版失败：${err instanceof Error ? err.message : String(err)}，新版保持不变。`,
      });
    } finally {
      setBusy(false);
    }
  }

  if (!record.next) {
    // 重解析还在进行：旧版全文就是当前显示的内容，先给一句确定性。
    return (
      <p className="ef-reparse-note" role="note">
        正在重新解析
      </p>
    );
  }
  return (
    <div className="ef-reparse-note is-compare" role="note" aria-label="新旧版本对照">
      <p>
        <b>重新解析完成</b>
        <br />
        旧版（{providerLabel(record.prev.provider)}）约 {prevStats.chars.toLocaleString("zh-Hans-CN")} 字 ·{" "}
        {prevStats.sections} 节 → 新版（{providerLabel(record.next.provider)}）约{" "}
        {record.next.chars.toLocaleString("zh-Hans-CN")} 字 · {record.next.sections} 节
        {prevStats.chars === record.next.chars && prevStats.sections === record.next.sections ? " · 两版统计一致" : ""}
      </p>
      <p className="ef-reparse-actions">
        <Button type="button" size="sm" busy={busy} onClick={() => void restoreOld()}>
          恢复旧版
        </Button>
        <Button type="button" size="sm" variant="primary" onClick={adoptNew}>
          采用新版
        </Button>
      </p>
    </div>
  );
}

/**
 * 解析全文的渲染容器：渲染后按小节补锚点（消毒层剥掉了外部 id），
 * 选中文字后浮出「摘到笔记」条，一键把引用写入对应笔记块并保留跳回锚点。
 */
function FulltextDoc({
  paper,
  onPick,
}: {
  paper: PaperDetail;
  /** 选中变化时上报（笔记编辑器的「引用解析全文」用最后一次选中）；选区收起不上报，保留最近一次。 */
  onPick: (pick: FulltextSelection) => void;
}) {
  const setNoteDraft = useField((s) => s.setNoteDraft);
  const mineru = useField((s) => s.mineru);
  // 解析完成的静态质量提示：空页 / 表格公式疑似丢失 / 以标题为主。只在首次看到这版全文时出现（可关闭，本机记忆该版本）。
  const qualityKey = `paper-field.parse-quality-dismissed:${paper.id}:${[...paper.parsedMarkdown].length}`;
  const [qualityDismissed, setQualityDismissed] = useState(() => {
    try {
      return localStorage.getItem(qualityKey) === "1";
    } catch {
      return false;
    }
  });
  const qualityWarnings = useMemo(
    () =>
      checkParseQuality(paper.parsedMarkdown, {
        pageRange: mineru.pageRange,
        enableFormula: mineru.api.enableFormula,
        enableTable: mineru.api.enableTable,
      }),
    [paper.parsedMarkdown, mineru.pageRange, mineru.api.enableFormula, mineru.api.enableTable],
  );
  const shownWarnings = qualityDismissed ? [] : qualityWarnings;

  function dismissQuality() {
    setQualityDismissed(true);
    try {
      localStorage.setItem(qualityKey, "1");
    } catch {
      // 存不住就本次会话内不再出现。
    }
  }
  const setFlash = useField((s) => s.setFlash);
  // 人工校正层（第 8 版起存在文库数据库 parse_corrections，随备份走）：原始解析结果不动，只改展示。
  const [correctionRecord, setCorrectionRecord] = useState(() => getCorrections(paper.id, paper.parsedMarkdown));
  useEffect(() => {
    setCorrectionRecord(getCorrections(paper.id, paper.parsedMarkdown));
  }, [paper.id, paper.parsedMarkdown]);
  const shownMarkdown = useMemo(
    () => applyCorrections(paper.parsedMarkdown, correctionRecord),
    [paper.parsedMarkdown, correctionRecord],
  );
  // 编辑中的校正（小节锚点 + 草稿）。
  const [editingCorrection, setEditingCorrection] = useState<{ sectionId: string; note: string; fixed: string } | null>(null);

  function startCorrection(heading: (typeof headings)[number]) {
    const existing = correctionRecord?.corrections.find((item) => item.sectionId === heading.id);
    setEditingCorrection({
      sectionId: heading.id,
      note: existing?.note ?? "",
      fixed: existing?.fixed ?? "",
    });
  }

  function saveCorrectionDraft() {
    if (!editingCorrection) return;
    const heading = headings.find((item) => item.id === editingCorrection.sectionId);
    saveCorrection({
      paperId: paper.id,
      markdown: paper.parsedMarkdown,
      sectionId: editingCorrection.sectionId,
      sectionLabel: heading ? `§${heading.number} ${heading.text}` : editingCorrection.sectionId,
      note: editingCorrection.note,
      fixed: editingCorrection.fixed,
    });
    setCorrectionRecord(getCorrections(paper.id, paper.parsedMarkdown));
    setEditingCorrection(null);
    setFlash({ tone: "ok", text: "已保存校正：存在文库里、随备份走，只改展示层，原始解析结果保留；重新解析后自动作废。" });
  }

  function deleteCorrection(sectionId: string) {
    removeCorrection(paper.id, sectionId);
    setCorrectionRecord(getCorrections(paper.id, paper.parsedMarkdown));
    setEditingCorrection(null);
    setFlash({ tone: "ok", text: "已删除这条校正，恢复显示原始解析结果。" });
  }
  const section = useSection();
  const rootRef = useRef<HTMLDivElement>(null);
  const headings = useMemo(() => extractFulltextHeadings(paper.parsedMarkdown), [paper.parsedMarkdown]);
  const [bar, setBar] = useState<{ pick: FulltextSelection; top: number; left: number } | null>(null);
  // 全文内检索：输入即高亮 + 命中计数 + 上一处/下一处跳转。
  const [searchQuery, setSearchQuery] = useState("");
  const [hitIndex, setHitIndex] = useState(-1);
  const [hitCount, setHitCount] = useState(0);
  useWideBlocks(rootRef);
  const scrollNextHit = useRef(false);

  // innerHTML 每次更新后重新挂锚点；无依赖（幂等），渲染多少次都安全。
  useEffect(() => {
    assignFulltextAnchors(rootRef.current, headings);
  });

  // 输入或跳转后重新高亮；导航（上一处/下一处）时才滚动到当前命中。
  useEffect(() => {
    const scroll = scrollNextHit.current;
    scrollNextHit.current = false;
    const count = highlightFulltextMatches(rootRef.current, searchQuery, hitIndex, { scroll });
    setHitCount(count);
    if (hitIndex >= count) setHitIndex(count ? count - 1 : -1);
  }, [searchQuery, hitIndex, paper.parsedMarkdown]);

  // 滚动轨道：检索命中与小节。跟在高亮之后跑，拿到的是这一轮的 mark。
  useEffect(() => {
    const root = rootRef.current;
    if (root) scrollTrackFor(root)?.setMarks("match", fulltextMatchMarks(root, hitIndex, setHitIndex));
  }, [searchQuery, hitIndex, hitCount, shownMarkdown]);
  useEffect(() => {
    const root = rootRef.current;
    const track = scrollTrackFor(root);
    if (!root || !track) return;
    track.setMarks("landmark", fulltextLandmarks(root, headings));
    return () => {
      track.setMarks("landmark", []);
      track.setMarks("match", []);
    };
  }, [headings, shownMarkdown]);

  function searchNext(direction: 1 | -1) {
    if (!hitCount) return;
    scrollNextHit.current = true;
    setHitIndex((index) => (index + direction + hitCount) % hitCount);
  }

  useEffect(() => {
    const report = () => {
      const found = selectionInRoot(rootRef.current);
      if (!found) {
        setBar(null);
        return;
      }
      const heading = headingForSelection(rootRef.current!, headings, found.node);
      const pick: FulltextSelection = { text: found.text, heading };
      onPick(pick);
      const selection = document.getSelection();
      const rect = selection && selection.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : null;
      setBar({ pick, top: rect?.top ?? 0, left: (rect?.left ?? 0) + (rect?.width ?? 0) / 2 });
    };
    // 容器滚动后浮条会漂离选中位置：跟随收起（选区本身不受影响）。
    const hide = () => setBar(null);
    // 单栏时滚的是 .ef-read-scroll；并读时滚的是面板正文，两处都听。
    const scrollers = [
      rootRef.current?.closest(".ef-read-scroll"),
      rootRef.current?.closest(".ef-fulltext-panel-body"),
    ].filter((node): node is Element => Boolean(node));
    document.addEventListener("selectionchange", report);
    scrollers.forEach((node) => node.addEventListener("scroll", hide, { passive: true }));
    return () => {
      document.removeEventListener("selectionchange", report);
      scrollers.forEach((node) => node.removeEventListener("scroll", hide));
    };
  }, [headings, onPick]);

  function excerptTo(kind: NoteKind) {
    if (!bar) return;
    // 追加而非覆盖：块里已有的内容保留，引用另起一段。
    const base = useField.getState().drafts[paper.id]?.[kind] ?? paper.notes[kind].content;
    setNoteDraft(paper.id, kind, appendExcerpt(base, buildExcerptMarkdown(bar.pick.text, bar.pick.heading)));
    setFlash({
      tone: "ok",
      text: bar.pick.heading
        ? `已摘录到「${NOTE_LABELS[kind].zh}」（§${bar.pick.heading.number}），引用锚点可跳回原文。`
        : `已摘录到「${NOTE_LABELS[kind].zh}」。`,
    });
    setBar(null);
  }

  async function copyCitation() {
    if (!bar) return;
    const title = paper.titleZh || paper.title;
    const quote = bar.pick.text.replace(/\s+/g, " ").trim();
    const text = bar.pick.heading
      ? `${buildSectionCitation(title, bar.pick.heading)}：${quote}`
      : `《${title}》：${quote}`;
    try {
      await navigator.clipboard.writeText(text);
      setFlash({ tone: "ok", text: "已复制「论文+小节」引用。" });
    } catch {
      // 非安全上下文 / 无剪贴板权限时降级提示（与作业面板复制失败同口径）。
      setFlash({ tone: "warn", text: "复制失败：当前环境无法访问剪贴板。" });
    }
    setBar(null);
  }

  return (
    <>
      <ReparseCompareNote paper={paper} />
      {shownWarnings.length ? (
        <div ref={section} className="ef-quality-note" role="note" aria-label="解析质量提示">
          {shownWarnings.map((warning) => (
            <p key={warning.kind}>{warning.message}</p>
          ))}
          <button
            type="button"
            aria-label="收起质量提示"
            data-tip="收起（这版全文不再提示）"
            onClick={dismissQuality}
          >
            <Icon name="close" />
          </button>
        </div>
      ) : null}
      <div className="ef-ft-search" data-tip-group role="search">
        <Icon name="search" />
        <input
          type="search"
          value={searchQuery}
          placeholder="检索全文…"
          aria-label="检索解析全文"
          onChange={(e) => {
            setSearchQuery(e.target.value);
            setHitIndex(e.target.value.trim() ? 0 : -1);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              searchNext(1);
            }
          }}
        />
        {/* 计数与上一处 / 下一处一直占着位置，没有检索词时隐去：输入框不会一打字就变窄。 */}
        <span className="ef-ft-search-hits" style={searchQuery.trim() ? undefined : { visibility: "hidden" }}>
          <span className="ef-ft-search-count mono" aria-live="polite">
            {!searchQuery.trim() ? "" : hitCount ? `第 ${hitIndex < 0 ? 0 : hitIndex + 1} / ${hitCount} 处` : "0 处"}
          </span>
          <button
            type="button"
            aria-label="上一处命中"
            data-tip="上一处命中"
            disabled={!hitCount}
            onClick={() => searchNext(-1)}
          >
            <Icon name="up" />
          </button>
          <button
            type="button"
            aria-label="下一处命中"
            data-tip="下一处命中"
            disabled={!hitCount}
            onClick={() => searchNext(1)}
          >
            <Icon name="down" />
          </button>
        </span>
      </div>
      {/* 校正层生效时展示校正后文本；原文随时可对照（applyCorrections 只替换小节正文）。 */}
      <div
        ref={rootRef}
        className={`ef-note-text ef-md${correctionRecord?.corrections.length ? " is-corrected" : ""}`}
        onClick={onMarkdownClick}
        dangerouslySetInnerHTML={{ __html: renderMarkdown(shownMarkdown) }}
      />
      {/* 校正层状态条：有几条校正、如何回到原文。 */}
      {correctionRecord?.corrections.length ? (
        <p ref={section} className="ef-corrections-bar" role="note" aria-label="人工校正层">
          人工校正 {correctionRecord.corrections.length} 处（
          {correctionRecord.corrections.map((item) => item.sectionLabel).join("、")}）
          <Button
            type="button"
            size="sm"
            variant="text"
            onClick={() => {
              clearCorrections(paper.id);
              setCorrectionRecord(null);
              setFlash({ tone: "ok", text: "已放弃全部人工校正，恢复原始解析结果。" });
            }}
          >
            放弃全部校正
          </Button>
        </p>
      ) : null}
      {/* 校正编辑器：从下方小节菜单进入，针对一个小节记录「哪里错 + 正确内容」。 */}
      {editingCorrection ? (
        <div ref={section} className="ef-correction-editor" role="form" aria-label="编辑人工校正">
          {(() => {
            const heading = headings.find((item) => item.id === editingCorrection.sectionId);
            return <b>{heading ? `校正 §${heading.number} ${heading.text}` : "校正该小节"}</b>;
          })()}
          <input
            value={editingCorrection.note}
            placeholder="哪里解析有误（如：表 2 数字错位）"
            aria-label="校正说明"
            onChange={(e) => setEditingCorrection({ ...editingCorrection, note: e.target.value })}
          />
          <textarea
            value={editingCorrection.fixed}
            placeholder="该小节的正确内容（留空 = 仅标记有误，不改正文）"
            aria-label="校正后的内容"
            rows={4}
            onChange={(e) => setEditingCorrection({ ...editingCorrection, fixed: e.target.value })}
          />
          <div className="ef-correction-actions">
            <Button type="button" size="sm" onClick={() => setEditingCorrection(null)}>
              取消
            </Button>
            {correctionRecord?.corrections.some((item) => item.sectionId === editingCorrection.sectionId) ? (
              <Button type="button" size="sm" variant="danger" onClick={() => deleteCorrection(editingCorrection.sectionId)}>
                删除这条校正
              </Button>
            ) : null}
            <Button type="button" size="sm" variant="primary" onClick={saveCorrectionDraft}>
              保存校正
            </Button>
          </div>
        </div>
      ) : null}
      {bar ? (
        <div
          ref={toolbarMotion}
          className="ef-excerpt-bar"
          role="toolbar"
          aria-label="摘录到笔记"
          style={{ top: bar.top, left: bar.left }}
        >
          <i className="ef-excerpt-surface" aria-hidden="true" />
          <div className="ef-excerpt-items">
            {NOTE_DISPLAY_ORDER.map((kind) => (
              <button key={kind} type="button" onClick={() => excerptTo(kind)}>
                摘到{NOTE_LABELS[kind].zh}
              </button>
            ))}
            <button type="button" className="ef-excerpt-copy" onClick={() => void copyCitation()}>
              复制引用
            </button>
            {bar.pick.heading ? (
              <button type="button" onClick={() => startCorrection(bar.pick.heading!)}>
                标记解析有误…
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}

/**
 * 资料栏的可折叠区块：右栏与窄屏抽屉可能同时挂两份实例，折叠状态走外部
 * store（contextFold，localStorage 记忆本机偏好）保证两处同步。
 */
function ContextBlock({
  id,
  title,
  icon,
  note,
  className = "",
  children,
}: {
  id: ContextBlockId;
  title: string;
  icon?: IconName;
  /** 收起时标题行右侧的一句现状：不展开也知道里面是什么。 */
  note?: string;
  className?: string;
  children: ReactNode;
}) {
  const folded = useSyncExternalStore(subscribeContextFold, getContextFold).folded[id] ?? CONTEXT_FOLD_DEFAULTS[id];
  const section = useSection();
  return (
    <section className={`ef-context-block${folded ? " is-folded" : ""}${className ? ` ${className}` : ""}`.trim()}>
      <div className="ef-context-block-head">
        <h2 className="ef-context-title">
          {icon ? <Icon name={icon} /> : null}
          {title}
        </h2>
        {folded && note ? <span className="ef-context-note">{note}</span> : null}
        <button
          type="button"
          className="ef-context-fold"
          aria-expanded={!folded}
          aria-label={folded ? `展开${title}` : `折叠${title}`}
          data-tip={folded ? `展开${title}` : `折叠${title}`}
          onClick={() => setContextFolded(id, !folded)}
        >
          <Icon name="down" />
        </button>
      </div>
      {folded ? null : <div ref={section}>{children}</div>}
    </section>
  );
}

/**
 * 查询文献库的唯一入口：按钮、本会话上次查询时间、查询通知和落空后的补救表单放在一起。
 * 查询总是跳过约一天的本地缓存。缓存的写入时间由桌面端（Rust）持有、不回报前端，
 * 这里只报本会话的查询记录，不冒充缓存时间。
 */
function BiblioLookup({ paper, disabled }: { paper: PaperDetail; disabled: boolean }) {
  const lookupOutcome = useField((s) => s.lookupOutcome);
  const lookupHint = useField((s) => s.lookupHint);
  const runRefreshLinks = useField((s) => s.runRefreshLinks);
  const setMode = useField((s) => s.setMode);
  const mine = lookupOutcome?.paperId === paper.id ? lookupOutcome : null;
  const notices = lookupHint?.paperId === paper.id ? lookupHint.notices : [];
  const section = useSection();
  return (
    <div className="ef-biblio-lookup">
      <div className="ef-biblio-lookup-row">
        <Button
          type="button"
          size="sm"
          disabled={disabled}
          data-tip="只查文献库补著录（arXiv/DOI/年份/出处/摘要），不需要配置 AI Key；你手动改过的字段不会被覆盖"
          onClick={() => void runRefreshLinks(paper.id)}
        >
          查询文献库
        </Button>
        {mine ? <span>上次查询 {new Date(mine.at).toLocaleTimeString()}</span> : null}
      </div>
      {notices.length ? (
        <div ref={section} className="ef-lookup-hint">
          {notices.map((notice) => (
            <p key={`${notice.source}-${notice.code}`}>{notice.message}</p>
          ))}
          <button type="button" onClick={() => void setMode("system")}>
            设置 → 文献库
          </button>
        </div>
      ) : null}
      {mine && !mine.found ? <LookupRetryForm paper={paper} rootSection={section} /> : null}
    </div>
  );
}

/**
 * 查询落空时的内联补救：补充或更正 arXiv / DOI 后立即跳过缓存重查一次。
 * 输入预填现有标识符（更正错误 id 与补新 id 是同一条恢复路径）。
 */
function LookupRetryForm({
  paper,
  rootSection,
}: {
  paper: PaperDetail;
  /** 由外层决定要不要展开：随资料栏一起出现时直接就位。 */
  rootSection: (el: HTMLElement | null) => void | (() => void);
}) {
  const lookupOutcome = useField((s) => s.lookupOutcome);
  const savePaperPatch = useField((s) => s.savePaperPatch);
  const runRefreshLinks = useField((s) => s.runRefreshLinks);
  const [error, setError] = useState<string | null>(null);
  const section = useSection();
  const [arxivId, setArxivId] = useState(paper.arxivId ?? "");
  const [doi, setDoi] = useState(paper.doi ?? "");
  const [busy, setBusy] = useState(false);
  // 查询落空之后用户改了论文（换了目标或重查成功）：表单随最新状态重置。
  const resetForm = useEffectEvent(() => {
    setArxivId(paper.arxivId ?? "");
    setDoi(paper.doi ?? "");
  });
  useEffect(() => {
    resetForm();
  }, [paper.id, lookupOutcome?.at]);

  async function retry() {
    if (busy) return;
    const patch: { arxivId?: string; doi?: string } = {};
    const arxiv = normalizeArxivId(arxivId) ?? arxivId.trim();
    const doiNorm = normalizeDoi(doi) ?? doi.trim();
    if (arxiv) patch.arxivId = arxiv;
    if (doiNorm) patch.doi = doiNorm;
    if (!Object.keys(patch).length) {
      setError("先填 arXiv 编号或 DOI，再点「补充并重查」。");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await savePaperPatch(paper.id, patch, { inline: true });
      // 刷新链接跳过约一天的本地缓存，立即重查。
      await runRefreshLinks(paper.id);
    } catch (err) {
      setError(`没有保存：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div ref={rootSection} className="ef-lookup-retry">
      <p>文献库没有查到这篇论文</p>
      <div className="ef-lookup-retry-fields">
        <label>
          arXiv
          <input
            value={arxivId}
            onChange={(e) => setArxivId(e.target.value)}
            placeholder="1706.03762"
            aria-label="arXiv 编号（重查用）"
            disabled={busy}
          />
        </label>
        <label>
          DOI
          <input
            value={doi}
            onChange={(e) => setDoi(e.target.value)}
            placeholder="10.1038/…"
            aria-label="DOI（重查用）"
            disabled={busy}
          />
        </label>
        <Button type="button" size="sm" busy={busy} onClick={() => void retry()}>
          补充并重查
        </Button>
      </div>
      {error ? (
        <p ref={section} className="ef-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** 依赖 AI 的动作：没有配置服务或已有作业时变灰，原因和下一步在共用的卡片里（GateCard）。 */
function AiGateButton({
  gated,
  reason,
  showConfigure,
  action,
  children,
}: {
  gated: boolean;
  reason: string;
  /** 置灰原因为「未配置」时提供去设置的入口。 */
  showConfigure: boolean;
  action: () => void;
  children: ReactNode;
}) {
  if (!gated) {
    return (
      <Button type="button" onClick={action}>
        {children}
      </Button>
    );
  }
  const link = showConfigure
    ? { label: "去设置", arrow: true, run: () => void useField.getState().setMode("system") }
    : { label: "查看作业面板", run: () => useField.getState().setJobsOpen(true) };
  return <GateButton content={{ reason, link }}>{children}</GateButton>;
}

/**
 * 未配置 AI 时的一步式引导卡：选服务 → 粘贴 Key → 保存即测。
 * 保存走 saveLlmSettings（桌面端 Key 进系统钥匙串），保存成功即「已配置」，
 * 后续补全/起草入口自然解锁；不冒充「测试连接」，结果以保存后的状态提示为准。
 */
function AiOnboardingCard() {
  const saveLlmSettings = useField((s) => s.saveLlmSettings);
  const providers = useField((s) => s.settings.providers);
  const [presetId, setPresetId] = useState(LLM_PRESETS[0]?.id ?? "openai");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const preset = LLM_PRESETS.find((item) => item.id === presetId) ?? LLM_PRESETS[0];
  const keyable = LLM_PRESETS.filter((item) => item.requiresKey);

  async function saveAndTest() {
    if (busy || !apiKey.trim() || !preset) return;
    setBusy(true);
    try {
      // 复用已有提供商（保留用户改过的地址/模型），否则按预设新建一个。
      const existing = providers.find((provider) => provider.presetId === preset.id);
      await saveLlmSettings({
        providers: [
          {
            id: existing?.id ?? `${preset.id}-default`,
            presetId: preset.id,
            label: preset.label,
            baseUrl: existing?.baseUrl || preset.baseUrl,
            model: existing?.model || preset.models[0] || "",
            enabled: true,
            requiresKey: preset.requiresKey,
            apiKey: apiKey,
          },
          ...providers
            .filter((provider) => provider.presetId !== preset.id)
            .map((provider) => ({
              id: provider.id,
              presetId: provider.presetId,
              label: provider.label,
              baseUrl: provider.baseUrl,
              model: provider.model,
              enabled: false,
              requiresKey: provider.requiresKey,
              apiKey: null,
            })),
        ],
      });
      setApiKey("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ef-ai-onboard">
      <div className="ef-ai-onboard-row">
        <select
          aria-label="选择 AI 服务"
          value={presetId}
          onChange={(e) => setPresetId(e.target.value)}
          disabled={busy}
        >
          {keyable.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
        <input
          type="password"
          value={apiKey}
          placeholder="sk-…"
          aria-label="API Key"
          autoComplete="off"
          disabled={busy}
          onChange={(e) => setApiKey(e.target.value)}
        />
        <Button type="button" size="sm" variant="primary" busy={busy} disabled={!apiKey.trim()} onClick={() => void saveAndTest()}>
          保存并测试
        </Button>
      </div>
    </div>
  );
}

/**
 * AI 动作的事前展示：发请求前就能看到将用哪个提供商/模型、失败时按什么顺序回退
 * （与设置页「回退顺序」同源）。实际命中的提供商由桌面端执行，暂不回报前端。
 */
function AiChainPlan({ settings }: { settings: LlmSettings }) {
  const chain = settings.providers.filter(
    (provider) => provider.enabled && (!provider.requiresKey || provider.hasKey),
  );
  if (!chain.length) return null;
  // 两类任务分别解析回退链：任务首选置顶，其余按全局顺序补齐（跟随全局时两行相同）。
  const describe = (task: AiTask, name: string): string => {
    const ordered = [...chain].sort(
      (a, b) => (taskChainFor(task, chain)?.indexOf(a.id) ?? 0) - (taskChainFor(task, chain)?.indexOf(b.id) ?? 0),
    );
    const primary = ordered[0];
    const rest = ordered.slice(1, 3).map((provider) => provider.label);
    return `${name}：将用 ${primary.label}${primary.model ? `（${primary.model}）` : ""}${
      ordered.length > 1 ? `；失败时回退 ${rest.join("、")}${ordered.length > 3 ? " 等" : ""}` : "（无回退）"
    }`;
  };
  return (
    <div className="ef-ai-chain">
      <p>{describe("meta", "补全论文信息")}</p>
      <p>{describe("notes", "起草阅读笔记")}</p>
    </div>
  );
}

/**
 * 起草阅读笔记的块级控制：展开后可只起草选中的笔记块（如只要总结），
 * 配合「先预览再写入」逐块 diff 采纳；不展开则按旧语义起草全部五块。
 */
function DraftNotesControls({ paper, disabled, previewFirst }: { paper: PaperDetail; disabled: boolean; previewFirst: boolean }) {
  const runDraftNotes = useField((s) => s.runDraftNotes);
  const configured = hasUsableProvider(useField((s) => s.settings));
  const section = useSection();
  const [open, setOpen] = useState(false);
  const gated = !configured || disabled;
  const gateReason = !configured
    ? "尚未配置可用的 AI 服务：需要启用提供商并填写 API Key（免 Key 本地服务也可以）。"
    : "这篇论文有 AI 作业正在进行：等它结束或取消后再发起新的。";
  // 勾选要起草的块：默认全部（与旧语义一致）；空块快捷入口只勾空块。
  const [kinds, setKinds] = useState<Set<NoteKind>>(() => new Set(NOTE_DISPLAY_ORDER));
  // 参考范围：默认摘要 + 解析全文；关掉后草稿只依据摘要与题录。
  const [includeFulltext, setIncludeFulltext] = useState(true);
  // 起草风格（本机偏好）与领域上下文（展开时预填领域简介，发送前可删改）。
  const [style, setStyle] = useState<NoteStyle>(() => loadNoteStyle());
  const [context, setContext] = useState("");
  const [contextTouched, setContextTouched] = useState(false);
  const scope = useMemo(() => draftInputScope(paper), [paper]);
  const domainSummary = useField((s) => s.domains.find((domain) => domain.id === paper.domainId)?.summary ?? "");
  function toggle(kind: NoteKind, on: boolean) {
    setKinds((prev) => {
      const next = new Set(prev);
      if (on) next.add(kind);
      else next.delete(kind);
      return next;
    });
  }
  function start(onlyEmpty: boolean) {
    const target = onlyEmpty
      ? NOTE_DISPLAY_ORDER.filter((kind) => !(paper.notes[kind]?.content ?? "").trim())
      : [...kinds];
    if (!target.length) return;
    setOpen(false);
    // 领域上下文：预填领域简介（未手改时），发送前可删改——已删空就不注入。
    const contextNote = contextTouched ? context.trim() : domainSummary.trim();
    saveNoteStyle(style);
    // 干跑开关开启时逐块预览采纳；否则走确认对话框保护语义。
    void runDraftNotes(paper.id, false, {
      kinds: target,
      includeFulltext,
      styleNote: noteStylePrompt(style),
      ...(contextNote ? { contextNote } : {}),
      ...(previewFirst ? { dryRun: true } : {}),
    });
  }
  return (
    <>
      <div className="ef-ai-action">
        <AiGateButton gated={gated} reason={gateReason} showConfigure={!configured} action={() => setOpen((value) => !value)}>
          <Icon name="edit" />
          起草阅读笔记…
        </AiGateButton>
      </div>
      {open ? (
        <div ref={section} className="ef-draft-controls">
          <p>
            本次输入：摘要 {scope.abstractChars} 字
            {paper.parsedMarkdown.trim()
              ? ` · 解析全文 ${scope.fulltextChars} 字${scope.truncated ? "（超出上限，只送前 12000 字）" : ""}`
              : " · 未解析全文"}
          </p>
          <div className="ef-draft-kinds">
            {NOTE_DISPLAY_ORDER.map((kind) => (
              <label key={kind}>
                <input
                  type="checkbox"
                  checked={kinds.has(kind)}
                  onChange={(e) => toggle(kind, e.target.checked)}
                  aria-label={`起草${NOTE_LABELS[kind].zh}`}
                />
                {NOTE_LABELS[kind].zh}
                {(paper.notes[kind]?.content ?? "").trim() ? <em>已有内容</em> : null}
              </label>
            ))}
          </div>
          <div className="ef-draft-style">
            <div className="ef-draft-row">
              <span aria-hidden="true">风格</span>
              <Segmented
                label="起草风格"
                value={style}
                options={(Object.keys(NOTE_STYLE_LABELS) as NoteStyle[]).map((value) => ({ value, label: NOTE_STYLE_LABELS[value] }))}
                onChange={(next) => {
                  setStyle(next);
                  saveNoteStyle(next);
                }}
              />
            </div>
            <label>
              领域上下文
              <textarea
                aria-label="领域上下文"
                value={contextTouched ? context : domainSummary}
                placeholder="留空则不注入；可写研究问题或关注点"
                rows={2}
                onChange={(e) => {
                  setContext(e.target.value);
                  setContextTouched(true);
                }}
              />
            </label>
          </div>
          {paper.parsedMarkdown.trim() ? (
            <label className="ef-draft-fulltext" data-tip="关闭后草稿只依据摘要与题录，不读解析全文">
              <input
                type="checkbox"
                checked={includeFulltext}
                onChange={(e) => setIncludeFulltext(e.target.checked)}
                aria-label="参考解析全文"
              />
              参考解析全文
            </label>
          ) : null}
          <div className="ef-draft-actions" data-tip-group>
            <Button
              type="button"
              size="sm"
              disabled={!NOTE_DISPLAY_ORDER.some((kind) => !(paper.notes[kind]?.content ?? "").trim())}
              data-tip="只起草当前为空的块（空块被填不覆盖任何手写内容）"
              onClick={() => start(true)}
            >
              只补空白块
            </Button>
            <Button type="button" size="sm" variant="primary" disabled={!kinds.size} onClick={() => start(false)}>
              起草选中 {kinds.size} 块
            </Button>
          </div>
        </div>
      ) : null}
    </>
  );
}

const OPEN_SOURCE_CHOICES: ReadonlyArray<Choice<OpenSource>> = [
  { value: "unknown", label: "未知" },
  { value: "open", label: "开源" },
  { value: "closed", label: "闭源" },
  { value: "request", label: "需申请" },
];

/** 全文并读面板的「小节」菜单：选一节就滚过去，面板正停在哪一节，哪一节打勾。 */
function SectionMenu({ headings, onJump }: { headings: Array<{ id: string; number: string; text: string }>; onJump: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<HTMLElement>(null);
  usePopup(rootRef, open, () => setOpen(false));
  useEffect(() => {
    if (open) focusMenu(viewRef.current);
  }, [open]);

  function show() {
    const body = rootRef.current?.closest(".ef-fulltext-panel")?.querySelector(".ef-fulltext-panel-body");
    const line = (body?.getBoundingClientRect().top ?? 0) + 24;
    const passed = headings.filter((heading) => {
      const el = body?.querySelector(`#${heading.id}`);
      return el ? el.getBoundingClientRect().top <= line : false;
    });
    setCurrent(passed[passed.length - 1]?.id ?? null);
    setOpen(true);
  }

  return (
    <div className="ef-menu-wrap" ref={rootRef}>
      <Button
        type="button"
        size="sm"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : show())}
      >
        小节
        <Icon name="down" />
      </Button>
      {open ? (
        <ScrollArea
          ref={viewRef}
          rootRef={menuDownLeft}
          rootClassName="ef-action-menu ef-section-menu"
          className="ef-section-menu-view"
          lane="menu"
          role="menu"
          aria-label="跳到小节"
          onKeyDown={moveInMenu}
        >
          {headings.map((heading) => (
            <button
              key={heading.id}
              type="button"
              role="menuitemradio"
              aria-checked={heading.id === current}
              tabIndex={-1}
              onClick={() => {
                setOpen(false);
                rootRef.current?.querySelector<HTMLElement>("[aria-haspopup]")?.focus();
                onJump(heading.id);
              }}
            >
              <span className="ef-pick-tick" aria-hidden="true">
                {heading.id === current ? <Icon name="check" /> : null}
              </span>
              <span>
                §{heading.number} {heading.text}
              </span>
            </button>
          ))}
        </ScrollArea>
      ) : null}
    </div>
  );
}

/** 溯源徽章的点开详情（字段名 + 全局补全时间/置信度；单字段小史暂未记录）。 */
function badgeDetail(paper: PaperDetail, fieldLabel: string) {
  return { fieldLabel, preparedAt: paper.llmPreparedAt, confidence: paper.metaConfidence };
}

/**
 * 目录里的小节行。论文标题常自带编号（「2.1 Architecture」），解析时又按层级另编一套，
 * 两个号并排会互相打架：只要有一节自带编号，就全部用论文自己的编号，没有编号的留空。
 */
function tocSectionRows(headings: ReturnType<typeof extractFulltextHeadings>) {
  const own = headings.map((heading) => /^(\d{1,2}(?:\.\d{1,2})*)\.?\s+(\S.*)$/.exec(heading.text));
  const numbered = own.some(Boolean);
  const top = Math.min(...headings.map((heading) => heading.level));
  return headings.map((heading, index) => {
    const match = own[index];
    if (match) return { heading, number: match[1], text: match[2], depth: match[1].split(".").length - 1 };
    return { heading, number: numbered ? "" : heading.number, text: heading.text, depth: numbered ? 0 : heading.level - top };
  });
}

function ContextPanel({
  paper,
  activeSection,
  onJump,
  noteOrder,
  appearance,
  appearanceOverride,
  onChangeAppearance,
  onResetAppearance,
  onApplyAppearanceDefault,
}: {
  paper: PaperDetail;
  activeSection: string;
  onJump: (id: string) => void;
  /** 笔记块的自定义显示顺序（本页目录与正文保持一致）。 */
  noteOrder: NoteKind[];
  /** 本篇生效的阅读外观（字号/行宽档位）。 */
  appearance: ReadingAppearance;
  /** 本篇是否有覆盖档位（「恢复默认」的可见依据）。 */
  appearanceOverride: boolean;
  onChangeAppearance: (next: ReadingAppearance) => void;
  onResetAppearance: () => void;
  onApplyAppearanceDefault: () => void;
}) {
  const settings = useField((s) => s.settings);
  const jobs = useField((s) => s.jobs);
  const setOpenSource = useField((s) => s.setOpenSource);
  const setReadingStatus = useField((s) => s.setReadingStatus);
  const runPrepareMeta = useField((s) => s.runPrepareMeta);
  const retryMineru = useField((s) => s.retryMineru);
  const stageHold = useField((s) => s.stageHold);
  const mineru = useField((s) => s.mineru);
  const effectiveProvider = useField((s) => s.effectiveProvider);
  const openSystemCard = useField((s) => s.openSystemCard);
  const cancelJob = useField((s) => s.cancelJob);
  const setMode = useField((s) => s.setMode);
  const lookupOutcome = useField((s) => s.lookupOutcome);
  const openDialog = useField((s) => s.openDialog);
  const setFlash = useField((s) => s.setFlash);
  const markRead = useField((s) => s.markRead);
  const setJobsOpen = useField((s) => s.setJobsOpen);
  // 「先预览再写入」：补全论文信息的干跑开关（本机记忆）。
  const [previewFirst, setPreviewFirst] = useState(loadPreviewFirst);
  const section = useSection();
  // 右栏与抽屉可能同时挂两份，标题 id 不能写死。
  const statusId = useId();
  const active = jobs.filter(
    (job) => job.paperId === paper.id && (job.status === "running" || job.status === "queued"),
  );
  // 解析进行中的实况（阶段 / 解析源 / 页进度）：正文侧原位同步作业面板的信息。
  const activity = useSyncExternalStore(subscribeActivity, getActivity);
  const liveParse = useMemo(() => {
    const parseJob = active.find((job) => job.type === "mineruParse");
    if (!parseJob) return null;
    return activity.jobs[parseJob.id] ?? null;
  }, [active, activity]);
  // 解析全文的小节标题 → 本页目录的二级导航；过长时截断显示并注明其余节数。
  const fulltextHeadings = useMemo(() => extractFulltextHeadings(paper.parsedMarkdown), [paper.parsedMarkdown]);
  const tocRows = useMemo(() => tocSectionRows(fulltextHeadings.slice(0, TOC_SECTION_LIMIT)), [fulltextHeadings]);
  const sectionsFolded =
    useSyncExternalStore(subscribeContextFold, getContextFold).folded.sections ?? CONTEXT_FOLD_DEFAULTS.sections;

  // ---- 本篇状态卡：解析 / 著录 / 笔记三条进度 + 推荐的下一步 ----
  const parseDone = paper.parsedMarkdown.trim().length > 0;
  const parseRunning =
    paper.mineruStatus === "queued" || paper.mineruStatus === "submitted" || paper.mineruStatus === "parsing";
  const parseFailed = paper.mineruStatus === "error" || paper.mineruStatus === "cancelled";
  const metaFlags = [
    Boolean(paper.abstract.trim()),
    paper.year != null,
    Boolean(paper.venue),
    Boolean(paper.doi || paper.arxivId),
    paper.authors.length > 0,
  ];
  const metaDone = metaFlags.filter(Boolean).length;
  const notesWritten = NOTE_DISPLAY_ORDER.filter((kind) => paper.notes[kind].content.trim()).length;
  const parseLabel = parseDone
    ? "已完成"
    : parseFailed
      ? "解析失败"
      : parseRunning
        ? "解析中"
        : paper.pdfPath
          ? mineru.configured
            ? "待解析"
            : "未配置解析源"
          : paper.pdfUrl
            ? "在线 PDF"
            : "未关联 PDF";
  const nextEmptyKind = noteOrder.find((kind) => !paper.notes[kind].content.trim());
  let nextAction: { label: string; run: () => void } | null;
  if (!paper.pdfPath && !paper.pdfUrl) {
    nextAction = { label: "关联 PDF", run: () => openDialog("edit-paper", paper.id) };
  } else if (parseFailed && mineru.configured) {
    nextAction = { label: "重新解析", run: () => void retryMineru(paper.id) };
  } else if (parseRunning) {
    nextAction = { label: "查看作业进度", run: () => setJobsOpen(true) };
  } else if (!parseDone && paper.pdfPath && !mineru.configured) {
    nextAction = { label: "配置解析源", run: () => void setMode("system") };
  } else if (!parseDone && paper.pdfPath) {
    nextAction = { label: "发送到 MinerU 解析", run: () => void retryMineru(paper.id) };
  } else if (metaDone < metaFlags.length) {
    nextAction = hasUsableProvider(settings)
      ? {
          label: "补全论文信息",
          run: () => {
            // 与 AI 助手同规则：手改过的论文信息先经确认对话框，不静默覆盖。
            if (paper.userMetaTouched) openDialog("confirm-meta", paper.id);
            else void runPrepareMeta(paper.id, false);
          },
        }
      : { label: "补著录信息", run: () => openDialog("edit-paper", paper.id) };
  } else if (nextEmptyKind) {
    // 「去补…」与笔记块自身的「写…」按钮区分开。可访问名按包含匹配：
    // 「去写总结」仍包含「写总结」，读屏和按名点击会同时命中就地编辑和只跳锚点的两个按钮。
    nextAction = { label: `去补${NOTE_LABELS[nextEmptyKind].zh}`, run: () => onJump(`note-${nextEmptyKind}`) };
  } else if (paper.readingStatus !== "read") {
    nextAction = { label: "标记已读", run: () => void markRead(paper.id) };
  } else {
    nextAction = null;
  }

  async function copySectionCitation(heading: (typeof fulltextHeadings)[number]) {
    const title = paper.titleZh || paper.title;
    try {
      await navigator.clipboard.writeText(buildSectionCitation(title, heading));
      setFlash({ tone: "ok", text: `已复制章节引用：§${heading.number} ${heading.text}` });
    } catch {
      // 非安全上下文 / 无剪贴板权限时降级提示（与摘录条复制同口径）。
      setFlash({ tone: "warn", text: "复制失败：当前环境无法访问剪贴板。" });
    }
  }

  /** 标识符一键复制（arXiv / DOI / 作者名单）：与摘录条复制同一降级口径。 */
  async function copyIdentifier(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setFlash({ tone: "ok", text: `已复制${label}。` });
    } catch {
      setFlash({ tone: "warn", text: "复制失败：当前环境无法访问剪贴板。" });
    }
  }

  const prose = stageHold?.paperId === paper.id ? stageHold.prose : null;
  const margin = prose ? diffStage(prose, paper) : [];
  const mark = (field: StageField) => (margin.includes(field) ? "true" : undefined);
  const doi = prose ? prose.doi || null : paper.doi;
  const arxivId = prose ? prose.arxivId || null : paper.arxivId;
  const codeUrl = prose ? prose.codeUrl || null : paper.codeUrl;
  const projectPage = prose ? prose.projectPage || null : paper.projectPage;
  const venue = prose ? prose.venue || null : paper.venue;
  const yearLabel = prose ? prose.year : paper.year;
  const codeHref = codeUrl && safeHttpUrl(codeUrl) ? codeUrl : null;
  const projectHref = projectPage && safeHttpUrl(projectPage) ? projectPage : null;
  const authorCount = prose ? prose.authors.split(",").filter((name) => name.trim()).length : paper.authors.length;
  const openSourceLabel = OPEN_SOURCE_CHOICES.find((choice) => choice.value === paper.codeOpenSource)?.label ?? "未知";
  // 每个字段的出处集中成一张表：核对时才看，不夹在字段名和值中间。
  const sources = (
    [
      ["venue", "发表"],
      ["arxivId", "arXiv"],
      ["doi", "DOI"],
      ["authors", "作者"],
      ["codeUrl", "代码仓库"],
      ["projectPage", "项目主页"],
    ] as const
  ).filter(([field]) => paper.fieldSources?.[field]);
  const aiReady = hasUsableProvider(settings);

  return (
    <aside className="ef-context" aria-label="论文资料与目录">
      <ScrollArea className="ef-context-view" rootClassName="ef-fill">
        {/* 第一层：读到哪了、还差什么、下一步。常驻，不参与折叠。 */}
        <div className="ef-overview">
          <section aria-labelledby={statusId}>
            <div className="ef-overview-head">
              <h2 className="ef-context-title" id={statusId}>
                阅读状态
                <SaveMark id={`reading:${paper.id}`} />
              </h2>
              {paper.readingStatus === "read" && paper.readAt ? (
                <p className="ef-read-date">{`标记于 ${formatDate(paper.readAt)}`}</p>
              ) : paper.readingStatus === "reading" ? (
                <p className="ef-read-date">{readingDayLine(paper.id, paper.createdAt, paper.readingSince)}</p>
              ) : null}
            </div>
          <Segmented
            label="阅读状态"
            value={paper.readingStatus}
            options={(Object.keys(READING_STATUS_LABELS) as ReadingStatus[]).map((status) => ({
              value: status,
              label: READING_STATUS_LABELS[status],
            }))}
            onChange={(status) => void setReadingStatus(status, paper.id)?.catch(() => {})}
          />
          </section>
          <section className="ef-card" aria-label="本篇状态">
            <ul className="ef-card-progress">
              <li>
                <span>全文解析</span>
                <b className={parseDone ? "is-done" : parseFailed ? "is-failed" : ""}>{parseLabel}</b>
              </li>
              <li>
                <span>著录</span>
                <b>
                  {metaDone} / {metaFlags.length}
                </b>
              </li>
              <li>
                <span>笔记</span>
                <b>
                  {notesWritten} / {NOTE_DISPLAY_ORDER.length}
                </b>
              </li>
            </ul>
            {/* 解析失败的原因和进行中的进度紧挨着下一步；解析完就不再占地方。 */}
            {paper.pdfPath && (parseFailed || parseRunning) ? (
              <div ref={section} className={`ef-parse-card${parseFailed ? " is-failed" : ""}`} role="group" aria-label="解析状态">
                {paper.mineruError ? <p className="ef-parse-reason">{paper.mineruError}</p> : null}
              {parseRunning && liveParse ? (
                <p className="ef-parse-live" aria-live="polite">
                  {PARSE_STAGE_LABELS[liveParse.stage]}
                  {liveParse.pages ? ` · 第 ${liveParse.pages.done} / ${liveParse.pages.total} 页` : ""}
                  {liveParse.provider ? ` · ${providerLabel(liveParse.provider)}` : ""}
                </p>
              ) : null}
                {parseFailed ? (
                  <p className="ef-parse-next">
                    下次将用：
                    {mineru.configured
                      ? effectiveProvider
                        ? providerLabel(effectiveProvider)
                        : "暂无可用解析源"
                      : "尚未配置解析源"}
                  </p>
                ) : null}
                {parseFailed && mineru.configured ? (
                  <Button type="button" variant="link" onClick={() => openSystemCard("mineru")}>
                    去设置测试连接
                    <Icon name="right" />
                  </Button>
                ) : null}
              </div>
            ) : null}
            <div className="ef-card-next">
              {nextAction ? (
                <>
                  <span>下一步</span>
                  <button type="button" onClick={nextAction.run}>
                    {nextAction.label}
                    <Icon name="right" />
                  </button>
                </>
              ) : (
                <b className="is-done">
                  <Icon name="check" />
                  本篇已完成
                </b>
              )}
            </div>
          </section>
          {active.map((job) => (
            <div ref={section} key={job.id} className="ef-job-row">
              {job.status === "running" ? (
                <JobSilk className="is-row" progress={jobProgress(job.type, job.status, activity.jobs[job.id])}>
                  <TaskGlyph state={jobTaskState(job.type, job.status, activity.jobs[job.id]?.stage)} />
                  <b>{JOB_TYPE_LABELS[job.type]}</b>
                  <small>{JOB_STATUS_LABELS[job.status]}</small>
                </JobSilk>
              ) : (
                <span>
                  <TaskGlyph state={jobTaskState(job.type, job.status, activity.jobs[job.id]?.stage)} />
                  {JOB_TYPE_LABELS[job.type]} · {JOB_STATUS_LABELS[job.status]}
                </span>
              )}
              <Button type="button" size="sm" onClick={() => void cancelJob(job.id)}>
                取消
              </Button>
            </div>
          ))}
          {paper.readingStatus === "read" ? <ReReadBlock paperId={paper.id} firstReadAt={paper.readAt} dbReReads={paper.reReads} /> : null}
        </div>

        <ContextBlock id="toc" title="本页目录">
          {/* 与正文同序：摘要、笔记、全文。全文的小节多，默认收在「解析全文」下面。 */}
          <nav className="ef-toc" data-tip-group aria-label="本页目录">
            <a
              href="#abstract"
              className={activeSection === "abstract" ? "is-active" : ""}
              onClick={(e) => {
                e.preventDefault();
                onJump("abstract");
              }}
            >
              摘要
            </a>
            {noteOrder.map((kind) => (
              <a
                key={kind}
                href={`#note-${kind}`}
                className={activeSection === `note-${kind}` ? "is-active" : ""}
                onClick={(e) => {
                  e.preventDefault();
                  onJump(`note-${kind}`);
                }}
              >
                {NOTE_LABELS[kind].zh}
              </a>
            ))}
            <div className="ef-toc-fulltext">
            <a
              href="#fulltext"
              className={activeSection === "fulltext" || (sectionsFolded && activeSection.startsWith("ft-sec-")) ? "is-active" : ""}
              onClick={(e) => {
                e.preventDefault();
                onJump("fulltext");
              }}
            >
              解析全文
            </a>
              {tocRows.length ? (
                <button
                  type="button"
                  className="ef-toc-expand"
                  aria-expanded={!sectionsFolded}
                  aria-label={sectionsFolded ? "展开全文小节" : "收起全文小节"}
                  onClick={() => setContextFolded("sections", !sectionsFolded)}
                >
                  {fulltextHeadings.length} 节
                  <Icon name="down" />
                </button>
              ) : null}
            </div>
            {tocRows.length && !sectionsFolded ? (
              <div ref={section} className="ef-toc-sections">
                {tocRows.map(({ heading, number, text, depth }) => (
                  <div className={`ef-toc-section-row${depth ? " is-sub" : ""}`} key={heading.id}>
                    <a
                      href={`#${heading.id}`}
                      className={activeSection === heading.id ? "is-active" : ""}
                      data-tip={`${number ? `${number} ` : ""}${text}`}
                      data-tip-cut
                      onClick={(e) => {
                        e.preventDefault();
                        onJump(heading.id);
                      }}
                    >
                      {number ? <span className="mono">{number}</span> : null}
                      <span className="ef-toc-text">{text}</span>
                    </a>
                    <button
                      type="button"
                      className="ef-toc-copy"
                      aria-label={`复制引用：§${heading.number} ${heading.text}`}
                      data-tip="复制「论文+小节」引用"
                      onClick={() => void copySectionCitation(heading)}
                    >
                      <Icon name="copy" />
                    </button>
                  </div>
                ))}
                {fulltextHeadings.length > TOC_SECTION_LIMIT ? (
                  <p className="ef-toc-more">另有 {fulltextHeadings.length - TOC_SECTION_LIMIT} 节</p>
                ) : null}
              </div>
            ) : null}
          </nav>
        </ContextBlock>

        <ContextBlock
          id="links"
          title="资料与链接"
          note={
            lookupOutcome?.paperId === paper.id && !lookupOutcome.found
              ? "文献库没有查到"
              : [venue, yearLabel].filter(Boolean).join(" ") || undefined
          }
        >
          {codeHref || projectHref ? (
            <div className="ef-resources">
              {codeHref ? (
                <ExternalResource href={codeHref} icon="code">
                  代码仓库
                </ExternalResource>
              ) : null}
              {projectHref ? (
                <ExternalResource href={projectHref} icon="link">
                  项目主页
                </ExternalResource>
              ) : null}
            </div>
          ) : null}
          <dl className="ef-facts">
            <dt>发表</dt>
            <dd data-saved-change={mark("venue") || mark("year")}>
              <span className={venue || yearLabel ? undefined : "is-missing"}>
                {[venue, yearLabel].filter(Boolean).join(" ") || "未提供"}
              </span>
            </dd>
            <dt>arXiv</dt>
            <dd data-saved-change={mark("arxivId")}>
              {arxivAbsUrl(arxivId) ? (
                <button type="button" className="ef-id-link" aria-label={`打开 arXiv：${arxivId}`} onClick={() => void openExternal(arxivAbsUrl(arxivId))}>
                  {arxivId}
                </button>
              ) : (
                <span className={arxivId ? undefined : "is-missing"}>{arxivId || "未提供"}</span>
              )}
              {arxivId ? (
                <button
                  type="button"
                  className="ef-id-copy"
                  aria-label="复制 arXiv 编号"
                  data-tip="复制 arXiv 编号"
                  onClick={() => void copyIdentifier(arxivId, "arXiv 编号")}
                >
                  <Icon name="copy" />
                </button>
              ) : null}
            </dd>
            <dt>DOI</dt>
            <dd data-saved-change={mark("doi")}>
              {doiUrl(doi) ? (
                <button type="button" className="ef-id-link" aria-label={`打开 DOI：${doi}`} onClick={() => void openExternal(doiUrl(doi))}>
                  {doi}
                </button>
              ) : (
                <span className={doi ? undefined : "is-missing"}>{doi || "未提供"}</span>
              )}
              {doi ? (
                <button
                  type="button"
                  className="ef-id-copy"
                  aria-label="复制 DOI"
                  data-tip="复制 DOI"
                  onClick={() => void copyIdentifier(doi, "DOI")}
                >
                  <Icon name="copy" />
                </button>
              ) : null}
            </dd>
          </dl>
          {codeHref && projectHref ? null : (
            <p className="ef-missing" data-saved-change={mark("codeUrl") || mark("projectPage")}>
              未提供{[codeHref ? null : "代码仓库", projectHref ? null : "项目主页"].filter(Boolean).join("、")}
            </p>
          )}
          <BiblioLookup paper={paper} disabled={Boolean(active.length)} />
          <div className="ef-details-group">
            <details ref={detailsMotion} className="ef-metadata-details" data-saved-change={mark("authors")}>
              <summary>
                <Icon name="right" />
                <span>作者与机构</span>
                <span className="ef-details-value">{authorCount ? `${authorCount} 人` : "待补充"}</span>
              </summary>
              <div className="ef-details-body ef-author-details">
              {prose ? (
                <p>{prose.authors || "作者信息待补充"}</p>
              ) : paper.authors.length ? (
                <>
                  <div className="ef-author-copy-row">
                    <button
                      type="button"
                      className="ef-id-copy ef-id-copy-text"
                      onClick={() => void copyIdentifier(paper.authors.map((author) => author.name).join(", "), "作者名单")}
                    >
                      <Icon name="copy" />
                      复制作者名单
                    </button>
                  </div>
                  {paper.authors.map((author) => (
                    <p key={author.id}>
                      <strong>
                        {author.name}
                        {author.isCorresponding ? " · 通讯" : ""}
                      </strong>
                      <br />
                      {[author.affiliation, author.lab].filter(Boolean).join(" · ") || "机构待补充"}
                    </p>
                  ))}
                </>
              ) : (
                <p>作者信息待补充</p>
              )}
              </div>
            </details>
            <details ref={detailsMotion} className="ef-metadata-details">
              <summary>
                <Icon name="right" />
                <span>开源状态</span>
                <SaveMark id={`open:${paper.id}`} />
                <span className="ef-details-value">{openSourceLabel}</span>
              </summary>
              <div className="ef-details-body">
            <Segmented
              label="开源状态"
              value={paper.codeOpenSource}
              options={OPEN_SOURCE_CHOICES}
              onChange={(value) => void setOpenSource(value, paper.id).catch(() => {})}
            />
              </div>
            </details>
            {sources.length || (parseDone && paper.mineruProvider) ? (
              <details ref={detailsMotion} className="ef-metadata-details">
                <summary>
                  <Icon name="right" />
                  <span>信息来源</span>
                </summary>
                <dl className="ef-details-body ef-facts">
                  {sources.map(([field, label]) => (
                    <Fragment key={field}>
                      <dt>{label}</dt>
                      <dd>
                        <SourceBadge source={paper.fieldSources?.[field]} provider={paper.fieldProviders?.[field]} detail={badgeDetail(paper, label)} />
                      </dd>
                    </Fragment>
                  ))}
                  {parseDone && paper.mineruProvider ? (
                    <>
                      <dt>全文</dt>
                      <dd>MinerU · {providerLabel(paper.mineruProvider)}</dd>
                    </>
                  ) : null}
                </dl>
              </details>
            ) : null}
          </div>
        </ContextBlock>

        <ContextBlock id="ai" title="AI 助手" icon="spark" className="ef-ai-context" note={aiReady ? undefined : "未配置"}>
          <GateGroup>
            <div className="ef-ai-buttons">
              <AiGateButton
                gated={!hasUsableProvider(settings) || Boolean(active.length)}
                reason={
                  !hasUsableProvider(settings)
                    ? "尚未配置可用的 AI 服务：需要启用提供商并填写 API Key（免 Key 本地服务也可以）。"
                    : "这篇论文有 AI 作业正在进行：等它结束或取消后再发起新的。"
                }
                showConfigure={!hasUsableProvider(settings)}
                action={() => {
                  // AI 不会静默覆盖：手动改过的论文信息先经确认对话框选择保留或覆盖。
                  if (paper.userMetaTouched) {
                    openDialog("confirm-meta", paper.id);
                    return;
                  }
                  // 干跑开关：先查询与生成，预览确认后才写库。
                  void runPrepareMeta(paper.id, false, false, previewFirst ? { dryRun: true } : undefined);
                }}
              >
                <Icon name="file" />
                补全论文信息
              </AiGateButton>
              <DraftNotesControls paper={paper} disabled={Boolean(active.length)} previewFirst={previewFirst} />
              <Switch
                label="先预览再写入"
                tip="开启后先查询与生成并展示将写入的字段，确认后才写库（不会多花一次模型请求）"
                checked={previewFirst}
                onChange={(on) => {
                  setPreviewFirst(on);
                  savePreviewFirst(on);
                }}
              />
            </div>
          </GateGroup>
          {aiReady ? (
            <details ref={detailsMotion} className="ef-metadata-details">
              <summary>
                <Icon name="right" />
                <span>使用的模型</span>
              </summary>
              <div className="ef-details-body">
                <AiChainPlan settings={settings} />
              </div>
            </details>
          ) : null}
          {hasUsableProvider(settings) ? null : (
            <div ref={section}>
              <AiOnboardingCard />
              <Button type="button" variant="link" onClick={() => void setMode("system")}>
                更多服务
                <Icon name="right" />
              </Button>
            </div>
          )}
        </ContextBlock>

        <ContextBlock
          id="appearance"
          title="阅读外观"
          note={`字号${FONT_STEP_LABELS[appearance.fontStep]} · 行宽${WIDTH_STEP_LABELS[appearance.width]}`}
        >
          <div className="ef-appearance">
            <div className="ef-appearance-row" data-tip-group role="group" aria-label="正文字号">
              <span className="ef-appearance-label">字号</span>
              <button
                type="button"
                className="ef-appearance-step mono"
                aria-label="减小正文字号"
                data-tip="减小正文字号"
                disabled={appearance.fontStep <= 0}
                onClick={() => onChangeAppearance({ ...appearance, fontStep: Math.max(0, appearance.fontStep - 1) })}
              >
                A−
              </button>
              <span className="ef-appearance-value" aria-live="polite">
                {FONT_STEP_LABELS[appearance.fontStep]}
              </span>
              <button
                type="button"
                className="ef-appearance-step mono"
                aria-label="增大正文字号"
                data-tip="增大正文字号"
                disabled={appearance.fontStep >= FONT_STEPS.length - 1}
                onClick={() =>
                  onChangeAppearance({ ...appearance, fontStep: Math.min(FONT_STEPS.length - 1, appearance.fontStep + 1) })
                }
              >
                A+
              </button>
            </div>
            <div className="ef-appearance-row" data-tip-group>
              <span className="ef-appearance-label" aria-hidden="true">行宽</span>
              <Segmented
                label="正文行宽"
                value={appearance.width}
                options={(Object.keys(WIDTH_SCALES) as ReadWidthStep[]).map((step) => ({ value: step, label: WIDTH_STEP_LABELS[step] }))}
                onChange={(width) => onChangeAppearance({ ...appearance, width })}
              />
            </div>
            <div className="ef-appearance-actions">
              {appearanceOverride ? (
                <button type="button" onClick={onResetAppearance}>
                  恢复默认
                </button>
              ) : null}
              <button type="button" onClick={onApplyAppearanceDefault}>
                应用到所有论文
              </button>
            </div>
          </div>
        </ContextBlock>
      </ScrollArea>
    </aside>
  );
}

const ACTION_MENU_MOTION = menuEntrance("down", "right");

/** 换论文时旧内容最多多留这么久：再短会让几毫秒的读取多渲染一次空白。 */
const TURN_WAIT_MS = 80;

export function ReadingStage({
  focus,
  onToggleFocus,
  listOpen,
  onToggleList,
  contextOpen,
  onToggleContext,
}: {
  focus: boolean;
  onToggleFocus: () => void;
  listOpen: boolean;
  onToggleList: () => void;
  contextOpen: boolean;
  onToggleContext: () => void;
}) {
  const paper = useField((s) => s.paper);
  const stageHold = useField((s) => s.stageHold);
  const claimFileTitle = useField((s) => s.claimFileTitle);
  const mode = useField((s) => s.mode);
  const search = useField((s) => s.search);
  const openDialog = useField((s) => s.openDialog);
  const setNoteDraft = useField((s) => s.setNoteDraft);
  const setFlash = useField((s) => s.setFlash);
  const saveAllNoteDrafts = useField((s) => s.saveAllNoteDrafts);
  const navigatePapers = useField((s) => s.navigatePapers);
  const markRead = useField((s) => s.markRead);
  const drafts = useField((s) => s.drafts);
  const papers = useField((s) => s.papers);
  const archive = useField((s) => s.archive);
  const unread = useField((s) => s.unread);
  const pendingView = useField((s) => s.pendingView);
  const viewError = useField((s) => s.viewError);
  // 正文还没到：先占位。「从第一篇论文开始」只在确认这个领域真的没有论文时出现。
  // 换论文：本机读取通常几毫秒就到，直接换；超过 TURN_WAIT_MS 就先抹去旧的，再慢才放骨架。
  const turnPending = useField(
    (s) => Boolean(s.paper) && s.pendingPaperId !== null && s.pendingPaperId === s.selectedPaperId && s.pendingPaperId !== s.paper!.id,
  );
  const turnSlow = useDelayedFlag(turnPending, TURN_WAIT_MS, 0);
  const stagePending = turnPending || (!paper && pendingView !== null && pendingView !== "query");
  const stageSkeleton = useDelayedFlag(stagePending);
  const stageBlank = stageSkeleton || (turnSlow && turnPending);
  const stageWaiting = stagePending || stageSkeleton;
  const [menuOpen, setMenuOpen] = useState(false);
  const actionMenuRef = useRef<HTMLDivElement>(null);
  useOverlayToggle(actionMenuRef, menuOpen, ACTION_MENU_MOTION);
  const section = useSection();
  const [activeSection, setActiveSection] = useState("abstract");
  // 空领域第一步引导：粘贴 arXiv / DOI 快速建档的输入与状态。
  const createQuickEntry = useField((s) => s.createQuickEntry);
  const [quickRaw, setQuickRaw] = useState("");
  const [quickBusy, setQuickBusy] = useState(false);
  const [quickError, setQuickError] = useState<string | null>(null);
  // 解析全文里最近一次选中：供「摘到笔记」浮条与笔记编辑器的「引用解析全文」共享。
  const [fulltextPick, setFulltextPick] = useState<FulltextSelection | null>(null);
  // 五块笔记的显示布局（顺序 + 折叠）：本机偏好，改动即存。
  const [noteLayout, setNoteLayout] = useState<NoteLayout>(() => loadNoteLayout());
  // 正文阅读外观（字号/行宽）：本机默认 + 按论文覆盖，改动即存（lib 写穿 localStorage）。
  const [appearanceStore, setAppearanceStore] = useState<AppearanceStore>(() => loadAppearanceStore());
  // 全文并读（半高分屏）：上半屏解析全文、下半屏摘要与笔记，边读全文边写笔记。
  const [fulltextSplit, setFulltextSplit] = useState(false);
  // 正文真正在页面上时才有值：滚动现场、目录高亮都要等它挂载。
  const paperId = stageBlank ? null : (paper?.id ?? null);
  const parsedMarkdown = paper?.parsedMarkdown ?? "";
  const fulltextHeadings = useMemo(() => extractFulltextHeadings(parsedMarkdown), [parsedMarkdown]);
  const scrollRef = useRef<HTMLElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // 拖入本机 PDF 关联当前论文：桌面端走 Tauri 的拖放事件（dragDropEnabled 默认开启，
  // HTML5 drop 不触发）；拖拽悬停时舞台显示落点提示。
  const [pdfDragOver, setPdfDragOver] = useState(false);
  // 本地 PDF 打不开：原因留在这篇论文上，直到重新关联或打开成功。
  const attachPaperPdf = useField((s) => s.attachPaperPdf);
  const [pdfProblem, setPdfProblem] = useState<{ paperId: string; reason: string } | null>(null);
  const [relinking, setRelinking] = useState(false);

  async function openPaperPdf(target: PaperDetail) {
    try {
      await openLocalPdf(target.pdfPath!);
      setPdfProblem(null);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err ?? "");
      log.error("ui", "打开本地 PDF 失败", reason);
      setPdfProblem({ paperId: target.id, reason: reason || "无法打开 PDF" });
    }
  }

  async function relinkPdf(target: PaperDetail) {
    if (relinking) return;
    setRelinking(true);
    try {
      const picked = await pickPdfFiles(false);
      if (!picked?.[0]) return;
      await attachPaperPdf(target.id, picked[0], { relink: true });
      setPdfProblem(null);
    } catch (err) {
      setPdfProblem({ paperId: target.id, reason: err instanceof Error ? err.message : String(err) });
    } finally {
      setRelinking(false);
    }
  }

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    let offs: Array<() => void> = [];
    void import("@tauri-apps/api/webview")
      .then(async ({ getCurrentWebview }) => {
        const webview = getCurrentWebview();
        return Promise.all([
          webview.listen<{ paths: string[] }>("tauri://drag-drop", (event: { payload: { paths: string[] } }) => {
            setPdfDragOver(false);
            const paths = event.payload?.paths ?? [];
            const pdf = paths.find((path: string) => /\.pdf$/i.test(path));
            if (!pdf) {
              if (paths.length) setFlash({ tone: "warn", text: "只支持 PDF 文件：拖入的内容里没有 .pdf 文件。" });
              return;
            }
            const current = useField.getState().paper;
            if (!current) {
              setFlash({ tone: "warn", text: "先选择一篇论文，再把 PDF 拖进来关联。" });
              return;
            }
            void useField.getState().attachPaperPdf(current.id, pdf);
          }),
          webview.listen("tauri://drag-enter", () => setPdfDragOver(true)),
          webview.listen("tauri://drag-leave", () => setPdfDragOver(false)),
        ]);
      })
      .then((fns: Array<() => void>) => {
        if (cancelled) fns.forEach((off) => off());
        else offs = fns;
      })
      .catch(() => {
        // 拖放事件不可用（旧桌面端等）：不影响阅读，其余关联入口照常。
      });
    return () => {
      cancelled = true;
      offs.forEach((off) => off());
    };
  }, [setFlash]);

  // 浏览器预览：HTML5 drop 拿得到 File 对象但没有本机路径，诚实降级提示（并阻止浏览器直接打开 PDF）。
  function onStageDrop(event: React.DragEvent) {
    event.preventDefault();
    if (!event.dataTransfer?.files?.length) return;
    setFlash({
      tone: "warn",
      text: "浏览器预览拿不到本机文件路径；请在桌面应用中拖入 PDF，或在论文信息里填写公开 PDF 链接。",
    });
  }

  useEffect(() => {
    saveNoteLayout(noteLayout);
  }, [noteLayout]);

  // ---- 每篇论文的阅读现场：滚动位置 / 所在小节 / 解析全文展开状态 ----
  // spotRef 由滚动监听与目录高亮共同维护；离开（切论文 / 卸载）时兜底存一次。
  const spotRef = useRef<{ top: number; section: string }>({ top: 0, section: "abstract" });
  // 恢复现场后短暂显示「已回到上次阅读位置」浮标（回到顶部 / 关闭，8 秒自动收起）。
  const [spotChip, setSpotChip] = useState(false);
  // 五块笔记写满的一次性轻庆祝（同篇只在 4→5 的转变时触发，重开已写满的论文不庆祝）。
  const [noteCelebration, setNoteCelebration] = useState(false);
  const lastNotesSeen = useRef<{ paperId: string | null; written: number }>({ paperId: null, written: -1 });
  // ↑↓ / 点击切换论文时的读屏播报：第几篇、共几篇、标题。
  const [paperAnnounce, setPaperAnnounce] = useState("");
  const lastAnnouncedPaper = useRef<string | null>(null);

  useEffect(() => {
    const id = paper?.id ?? null;
    const prev = lastAnnouncedPaper.current;
    lastAnnouncedPaper.current = id;
    if (!id || !paper || !prev || prev === id) return;
    const state = useField.getState();
    const list = currentList(state);
    const index = list.findIndex((item) => item.id === id);
    const title = paper.titleZh || paper.title;
    setPaperAnnounce(
      index >= 0 ? `已切换到第 ${index + 1} 篇（共 ${list.length} 篇）：《${title}》` : `已切换论文：《${title}》`,
    );
  }, [paper]);

  /** 跳转链接的落点：移动焦点并滚动到目标（键盘与读屏共用同一路径）。 */
  function skipTo(target: "paper-title" | "notes-heading") {
    const el = document.getElementById(target);
    if (!el) return;
    el.focus();
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
  }

  useEffect(() => {
    spotRef.current.section = activeSection;
  }, [activeSection]);

  // 滚动时节流记现场（400ms 一次，不做逐帧写 localStorage）。
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || !paperId) return;
    let lastSave = 0;
    const persist = (force: boolean) => {
      const now = Date.now();
      if (!force && now - lastSave < 400) return;
      lastSave = now;
      saveReadingSpot(paperId, {
        top: root.scrollTop,
        section: spotRef.current.section,
        fulltextOpen: Boolean(document.getElementById("fulltext")?.hasAttribute("open")),
        at: now,
      });
    };
    const onScroll = () => {
      spotRef.current.top = root.scrollTop;
      persist(false);
    };
    root.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      root.removeEventListener("scroll", onScroll);
      // 离开这篇论文前兜底存一次（切论文 / 切模式 / 关窗前的最后一次位置）。
      persist(true);
    };
  }, [paperId]);

  // 打开论文：恢复上次的滚动位置与小节（目录高亮该节），并短暂提示可回到顶部。
  useEffect(() => {
    setSpotChip(false);
    if (!paperId) return;
    const spot = loadReadingSpots()[paperId];
    if (!spot) return;
    spotRef.current = { top: spot.top, section: spot.section };
    const root = scrollRef.current;
    const frame = requestAnimationFrame(() => {
      if (root && spot.top > 0) root.scrollTop = spot.top;
      if (spot.fulltextOpen) document.getElementById("fulltext")?.setAttribute("open", "");
      setActiveSection(spot.section);
      if (spot.top > 0) setSpotChip(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [paperId]);

  // 浮标 8 秒后自动收起（不依赖 timer 的显式按钮路径见渲染处）。
  useEffect(() => {
    if (!spotChip) return;
    const timer = window.setTimeout(() => setSpotChip(false), 8000);
    return () => window.clearTimeout(timer);
  }, [spotChip]);

  // 五块笔记写满的轻庆祝：只有「同一篇论文内补上最后一块」这一次转变触发
  // （打开一篇本来就写满的论文不算——那不是刚完成的喜悦）。
  useEffect(() => {
    const id = paper?.id ?? null;
    if (!paper) {
      lastNotesSeen.current = { paperId: null, written: -1 };
      return;
    }
    const written = NOTE_DISPLAY_ORDER.filter((kind) => paper.notes[kind].content.trim()).length;
    const last = lastNotesSeen.current;
    const samePaper = last.paperId === id;
    if (
      samePaper &&
      last.written >= 0 &&
      last.written < NOTE_DISPLAY_ORDER.length &&
      written === NOTE_DISPLAY_ORDER.length
    ) {
      setNoteCelebration(true);
      setFlash({ tone: "ok", text: "五块阅读笔记都写满了——这一篇被你完整读过。" });
      const timer = window.setTimeout(() => setNoteCelebration(false), 1200);
      lastNotesSeen.current = { paperId: id, written };
      return () => window.clearTimeout(timer);
    }
    lastNotesSeen.current = { paperId: id, written };
  }, [paper, setFlash]);

  function backToTop() {
    setSpotChip(false);
    const root = scrollRef.current;
    if (!root) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // jsdom 等无布局环境没有 Element.scrollTo：退化为直接置顶。
    if (typeof root.scrollTo === "function") root.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
    else root.scrollTop = 0;
    setActiveSection("abstract");
  }

  function toggleNoteCollapsed(kind: NoteKind) {
    setNoteLayout((prev) => ({
      ...prev,
      collapsed: { ...prev.collapsed, [kind]: !prev.collapsed[kind] },
    }));
  }

  function moveNoteBlock(kind: NoteKind, direction: "up" | "down") {
    setNoteLayout((prev) => ({ ...prev, order: moveNoteKindInOrder(prev.order, kind, direction) }));
  }

  function changeAppearance(next: ReadingAppearance) {
    if (!paper) return;
    setAppearanceStore((prev) => setPaperAppearance(prev, paper.id, next));
  }

  function resetAppearance() {
    if (!paper) return;
    setAppearanceStore((prev) => clearPaperAppearance(prev, paper.id));
  }

  function applyAppearanceDefault() {
    setAppearanceStore((prev) => setDefaultAppearance(prev, getAppearance(prev, paper?.id)));
  }

  useEffect(() => {
    setMenuOpen(false);
    setActiveSection("abstract");
    setFulltextPick(null);
  }, [paper?.id]);

  usePopup(menuRef, menuOpen, () => setMenuOpen(false));
  useEffect(() => {
    if (menuOpen) focusMenu(actionMenuRef.current);
  }, [menuOpen]);

  /** 菜单动作：先收起并把焦点还给「⋯」，对话框关掉后焦点才有地方回。 */
  function runMenuAction(dialog: "edit-paper" | "move-paper" | "delete-paper") {
    setMenuOpen(false);
    menuRef.current?.querySelector<HTMLElement>("[aria-haspopup]")?.focus();
    openDialog(dialog, paper?.id);
  }

  useEffect(() => {
    const root = scrollRef.current;
    if (!root || !paperId) return;
    const nodes = Array.from(root.querySelectorAll<HTMLElement>(".ef-abstract, .ef-fulltext, .ef-note"));
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setActiveSection(entry.target.id);
            break;
          }
        }
      },
      { root, rootMargin: "-2% 0px -70% 0px", threshold: 0 },
    );
    nodes.forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, [paperId]);

  // 滚动动态：仅当阅读滚动越过 0 时在 .ef-read 上写 data-scrolled（跨界才写，
  // 不做逐帧 DOM 写入），工具条据此提白加深分隔线。passive 监听，无滚动逻辑负担。
  useEffect(() => {
    const root = scrollRef.current;
    const stage = root?.closest(".ef-read");
    if (!root || !stage) return;
    const setScrolled = (scrolled: boolean) => {
      if (scrolled) stage.setAttribute("data-scrolled", "true");
      else stage.removeAttribute("data-scrolled");
    };
    let scrolled = root.scrollTop > 0;
    setScrolled(scrolled);
    const onScroll = () => {
      const next = root.scrollTop > 0;
      if (next === scrolled) return;
      scrolled = next;
      setScrolled(next);
    };
    root.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      root.removeEventListener("scroll", onScroll);
      setScrolled(false);
    };
  }, [paperId]);

  function jump(id: string) {
    // 跳到解析全文的某一节：折叠着的时候先展开，锚点才可见可滚。
    if (id.startsWith("ft-sec-")) document.getElementById("fulltext")?.setAttribute("open", "");
    const root = scrollRef.current;
    const target = root?.querySelector<HTMLElement>(`#${id}`);
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    target?.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
    setActiveSection(id);
    if (contextOpen) onToggleContext();
  }

  function startEdit(kind: NoteKind) {
    if (!paper) return;
    const held = useField.getState().stageHold;
    const fromProse = held?.paperId === paper.id ? held.prose.notes[kind] : undefined;
    if (useField.getState().drafts[paper.id]?.[kind] === undefined) {
      setNoteDraft(paper.id, kind, fromProse ?? paper.notes[kind].content);
    }
    requestAnimationFrame(() => jump(`note-${kind}`));
  }

  /** ⌘Enter 保存成功后：跳到当前块之后的下一块空笔记（写完的块不再打扰）。 */
  function startNextEmptyNote(fromKind: NoteKind) {
    if (!paper) return;
    const order = noteLayout.order;
    const start = order.indexOf(fromKind);
    for (let step = 1; step <= order.length; step += 1) {
      const kind = order[(start + step) % order.length];
      const content = useField.getState().drafts[paper.id]?.[kind] ?? paper.notes[kind].content;
      if (!content.trim()) {
        startEdit(kind);
        return;
      }
    }
  }

  /** 空领域引导的快速建档入口：arXiv / DOI / 标题三种输入都从这里进。 */
  async function submitQuickEntry() {
    if (quickBusy || !quickRaw.trim()) return;
    setQuickError(null);
    setQuickBusy(true);
    try {
      await createQuickEntry(quickRaw);
      setQuickRaw("");
    } catch (err) {
      setQuickError(err instanceof Error ? err.message : String(err));
    } finally {
      setQuickBusy(false);
    }
  }

  if (!paper || stageBlank) {
    const searching = mode === "field" && search.trim().length > 0;
    const emptyDomain = mode === "field" && !searching;
    return (
      <section
        ref={stageMotion}
        className={stageWaiting ? "ef-read has-context" : "ef-read"}
        id="stage"
        aria-labelledby={stageWaiting ? undefined : "read-empty"}
        aria-label={stageWaiting ? "论文" : undefined}
        aria-busy={stageWaiting || undefined}
      >
        <PaperTurn key="turn" shown={stageSkeleton ? "skeleton" : stageWaiting ? "blank" : "empty"} paper={false} />
        <div className="ef-toolbar" data-tip-group>
          <Button
            type="button"
            variant="text"
            className="ef-list-back"
            aria-expanded={listOpen}
            onClick={onToggleList}
          >
            <Icon name="menu" />
            论文列表
          </Button>
          {stageSkeleton ? (
            <>
              <Bone width="56px" />
              <span className="ef-toolbar-spacer" />
              <Bone width="184px" />
            </>
          ) : null}
        </div>
        <ScrollArea className="ef-read-scroll" rootClassName="ef-read-area">
          <div className="ef-reading-grid">
            {stageWaiting ? (
              stageSkeleton ? <PaperPageSkeleton /> : null
            ) : viewError ? null : emptyDomain ? (
              <div className="ef-first-steps pf-enter" aria-label="空领域第一步引导">
                <h2 id="read-empty">从第一篇论文开始</h2>
                <div className="ef-first-steps-actions">
                  <Button variant="primary" type="button" onClick={() => openDialog("paper")}>
                    <Icon name="plus" />
                    导入 PDF…
                  </Button>
                </div>
                <div className="ef-first-steps-paste">
                  <input
                    value={quickRaw}
                    onChange={(e) => {
                      setQuickRaw(e.target.value);
                      setQuickError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && quickRaw.trim()) {
                        e.preventDefault();
                        void submitQuickEntry();
                      }
                    }}
                    placeholder="arXiv 链接 / DOI"
                    aria-label="粘贴 arXiv 链接或 DOI 快速建档"
                  />
                  <Button type="button" busy={quickBusy} disabled={!quickRaw.trim()} onClick={() => void submitQuickEntry()}>
                    快速建档
                  </Button>
                </div>
                {quickError ? <p ref={section} className="ef-error">{quickError}</p> : null}
              </div>
            ) : (
              <Empty title={searching ? "没有符合条件的论文" : "选择一篇论文"} />
            )}
          </div>
        </ScrollArea>
        {stageWaiting ? <div className="ef-context">{stageSkeleton ? <ContextSkeleton /> : null}</div> : null}
      </section>
    );
  }

  const prose = stageHold?.paperId === paper.id ? stageHold.prose : null;
  const margin = prose ? diffStage(prose, paper) : [];
  const title = prose ? prose.titleZh || prose.title : paper.titleZh || paper.title;
  const english = prose ? (prose.titleZh ? prose.title : "") : paper.titleZh ? paper.title : "";
  const fileTitle = paper.fieldSources?.title === "file";
  // 选中的论文只是被搜索或筛选挡在列表外时仍保持打开（不自动跳到别的论文），这里说明一下。
  const visibleList = mode === "archive" ? archive : mode === "next" ? unread : papers;
  const outOfList = pendingView === null && mode !== "system" && !visibleList.some((item) => item.id === paper.id);
  const notesWritten = NOTE_DISPLAY_ORDER.filter((kind) => paper.notes[kind].content.trim()).length;
  const notesFull = notesWritten === NOTE_DISPLAY_ORDER.length;
  // 下一块空笔记（草稿优先于已存内容）：进度胶囊点击的落点。
  const nextEmptyNote = noteLayout.order.find((kind) => {
    const content = drafts[paper.id]?.[kind] ?? paper.notes[kind].content;
    return !content.trim();
  });
  const draftCount = NOTE_DISPLAY_ORDER.filter((kind) => drafts[paper.id]?.[kind] !== undefined).length;
  // 翻页条的位置读数：当前论文在可见列表中的序号（被搜索挡在列表外时读数退化为 —）。
  const pagerIndex = visibleList.findIndex((item) => item.id === paper.id);
  const pagerTotal = visibleList.length;
  const fulltextStatus = paper.parsedMarkdown.trim()
    ? "MinerU 已解析"
    : paper.mineruStatus
      ? `MinerU · ${MINERU_STATUS_LABELS[paper.mineruStatus]}`
      : "尚未解析";
  // 本篇生效的阅读外观：字号/行宽缩放变量写到舞台上（正文阶梯随动，界面控件不动）。
  const appearance = getAppearance(appearanceStore, paper.id);
  const appearanceOverride = hasPaperAppearance(appearanceStore, paper.id);
  const appearanceStyle = {
    "--pf-read-scale": String(FONT_STEPS[appearance.fontStep]),
    "--pf-read-width-scale": String(WIDTH_SCALES[appearance.width]),
  } as CSSProperties;
  const appearanceProps = {
    appearance,
    appearanceOverride,
    onChangeAppearance: changeAppearance,
    onResetAppearance: resetAppearance,
    onApplyAppearanceDefault: applyAppearanceDefault,
  };
  const context = (
    <ContextPanel
      paper={paper}
      activeSection={activeSection}
      onJump={jump}
      noteOrder={noteLayout.order}
      {...appearanceProps}
    />
  );

  return (
    <section
      ref={stageMotion}
      className={["ef-read has-context", fulltextSplit && paper.parsedMarkdown.trim() ? "is-fulltext-split" : ""]
        .filter(Boolean)
        .join(" ")}
      id="stage"
      aria-labelledby="paper-title"
      style={appearanceStyle}
      onDragOver={(event) => {
        // 浏览器态需要 preventDefault 才能收到 drop；桌面端此事件不触发（Tauri 接管拖放）。
        if (!isTauri()) event.preventDefault();
      }}
      onDrop={onStageDrop}
    >
      <PaperTurn key="turn" shown={paper.id} paper />
      {/* 拖入 PDF 的落点提示（桌面端 Tauri 拖放悬停时显示）。 */}
      {pdfDragOver ? (
        <div ref={veilMotion} className="ef-pdf-dropzone" role="status">
          <Icon name="file" />
          <span>松开把 PDF 关联到这篇论文</span>
        </div>
      ) : null}
      {/* 无障碍：切换论文的读屏播报（第几篇 / 共几篇 / 标题）。 */}
      <p className="sr-only" role="status">
        {paperAnnounce}
      </p>
      {/* 无障碍：跳转链接——键盘用户跳过工具条直达正文 / 笔记。 */}
      <nav className="ef-skip" aria-label="跳转链接">
        <a
          href="#paper-title"
          onClick={(e) => {
            e.preventDefault();
            skipTo("paper-title");
          }}
        >
          跳到正文
        </a>
        <a
          href="#notes-heading"
          onClick={(e) => {
            e.preventDefault();
            skipTo("notes-heading");
          }}
        >
          跳到笔记
        </a>
      </nav>
      <div className="ef-toolbar" data-tip-group>
        <Button
          type="button"
          variant="text"
          className="ef-list-back"
          aria-expanded={listOpen}
          onClick={onToggleList}
        >
          <Icon name="menu" />
          论文列表
        </Button>
        {/* 两层滑轨：平时显示所在领域；正文滚过 0（.ef-read[data-scrolled]）后
            论文标题从下方滑入，标题离开视口时工具条仍保留「正在读哪篇」。 */}
        <span className="ef-toolbar-label">
          <span className="ef-toolbar-crumb">
            {/* 面包屑上的领域名即「移动到其他领域」的直达入口（高频动作不再藏进 ⋯ 菜单）。 */}
            <button
              type="button"
              className="ef-crumb-domain"
              data-tip={`移动到其他领域（当前：${paper.domain.name}）`}
              aria-label={`移动到其他领域：${paper.domain.name}`}
              onClick={() => openDialog("move-paper", paper.id)}
            >
              {paper.domain.name}
              <Icon name="right" />
            </button>
          </span>
          <span className="ef-toolbar-title" aria-hidden="true">
            {title}
          </span>
        </span>
        <span className="ef-toolbar-spacer" />
        {/* 工具条按职责分两组：视图切换（专注 / 资料）只改布局，用安静的文字按钮；
            分隔线之后是对这篇论文的动作：「打开 PDF」是全屏唯一的 primary，编辑论文信息 /
            移动 / 删除这类低频管理操作收进最右的「⋯」。笔记不在这里：每块笔记就地编辑。
            所有控件同高，基线对齐。 */}
        {/* 会出现又消失的两个（资料、全文并读）排在最左、挨着空白：出现时占的是空白，其余按钮不动。 */}
        <Button
          type="button"
          variant="text"
          className="ef-context-toggle"
          onClick={onToggleContext}
        >
          <Icon name="inbox" />
          资料
        </Button>
        {paper.parsedMarkdown.trim() ? (
          <Button
            type="button"
            variant="text"
            className={`ef-split-btn${fulltextSplit ? " is-on" : ""}`}
            data-tip={fulltextSplit ? "收起解析全文面板，回到单栏" : "上半屏解析全文、下半屏摘要与笔记，边读全文边写笔记"}
            onClick={() => setFulltextSplit((value) => !value)}
          >
            <Icon name="grid" />
            {fulltextSplit ? "退出并读" : "全文并读"}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="text"
          className={`ef-focus-btn${focus ? " is-on" : ""}`}
          data-tip={focus ? "退出专注，恢复论文列表与资料栏" : "隐藏论文列表与资料栏，只留正文"}
          onClick={onToggleFocus}
        >
          <Icon name="focus" />
          {focus ? "退出专注" : "专注阅读"}
        </Button>
        {paper.pdfPath ? (
          <Button
            type="button"
            className="ef-pdf-action"
            variant="primary"
            onClick={() => void openPaperPdf(paper)}
          >
            <Icon name="file" />
            打开 PDF
          </Button>
        ) : safeHttpUrl(arxivPdfUrl(paper.arxivId) ?? paper.pdfUrl) ? (
          <Button
            type="button"
            className="ef-pdf-action"
            variant="primary"
            onClick={() => void openExternal(arxivPdfUrl(paper.arxivId) ?? paper.pdfUrl)}
          >
            <Icon name="external" />
            打开 PDF
          </Button>
        ) : (
          <Button
            type="button"
            className="ef-pdf-action"
            data-tip="这篇论文还没有 PDF，可在论文信息中选择本地文件或填写公开链接"
            onClick={() => openDialog("edit-paper", paper.id)}
          >
            <Icon name="file" />
            补充 PDF
          </Button>
        )}
        <div className="ef-menu-wrap" ref={menuRef}>
          <Button
            type="button"
            variant="text"
            className="ef-icon-btn ef-more-btn"
            aria-label="更多操作"
            data-tip="更多操作"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-controls="action-menu"
            onClick={() => setMenuOpen((open) => !open)}
          >
            <Icon name="more" />
          </Button>
          <div
            ref={actionMenuRef}
            className="ef-action-menu"
            id="action-menu"
            role="menu"
            aria-label="更多操作"
            hidden={!menuOpen}
            onKeyDown={moveInMenu}
          >
            <button type="button" role="menuitem" tabIndex={-1} onClick={() => runMenuAction("edit-paper")}>
              <Icon name="edit" />
              编辑论文信息
            </button>
            <button type="button" role="menuitem" tabIndex={-1} onClick={() => runMenuAction("move-paper")}>
              <Icon name="inbox" />
              移动到其他领域
            </button>
            <button type="button" role="menuitem" tabIndex={-1} className="danger" onClick={() => runMenuAction("delete-paper")}>
              <Icon name="trash" />
              删除论文…
            </button>
          </div>
        </div>
      </div>

      <ScrollArea
        className="ef-read-scroll"
        rootClassName="ef-read-area"
        ref={scrollRef}
        id="read-scroll"
        tabIndex={0}
        aria-label="正文阅读区"
      >
        {/* 全文并读面板：置顶半高分区（自带小节目录），与摘要/笔记同一舞台、互不遮挡。 */}
        {fulltextSplit && paper.parsedMarkdown.trim() ? (
          <section ref={splitMotion} className="ef-fulltext-panel" aria-label="解析全文并读面板">
            <header className="ef-fulltext-panel-head">
              <h2 className="ef-fulltext-panel-title">解析全文</h2>
              <small>{fulltextStatus}</small>
              <span className="ef-fulltext-panel-spacer" aria-hidden="true" />
              {fulltextHeadings.length ? (
                <SectionMenu headings={fulltextHeadings} onJump={jump} />
              ) : null}
              <Button type="button" size="sm" variant="text" onClick={() => setFulltextSplit(false)}>
                收起
              </Button>
            </header>
            <ScrollArea key={paper.id} className="ef-fulltext-panel-body">
              <FulltextDoc paper={paper} onPick={setFulltextPick} />
            </ScrollArea>
          </section>
        ) : null}
        <ScrollArea className="ef-reading-grid">
          <article ref={paperMotion} className="ef-document" id="document" key={paper.id}>
            {pdfProblem?.paperId === paper.id ? (
              <div ref={section} className="ef-pdf-problem" role="alert">
                <p>
                  <strong>打不开这篇论文的 PDF。</strong>
                  文件可能被移动或删除了，可重新选择它。
                  <small>{pdfProblem.reason}</small>
                </p>
                {isTauri() ? (
                  <Button type="button" size="sm" busy={relinking} onClick={() => void relinkPdf(paper)}>
                    重新关联
                  </Button>
                ) : null}
                <Button type="button" size="sm" variant="text" onClick={() => setPdfProblem(null)}>
                  关闭
                </Button>
              </div>
            ) : null}
            {outOfList ? (
              <p ref={section} className="ef-out-of-list" role="note">
                不在当前列表中
              </p>
            ) : null}
            <div className="ef-read-title-line ef-title-row">
              <h1
                id="paper-title"
                className="ef-read-title"
                tabIndex={-1}
                data-saved-change={margin.includes("title") || margin.includes("titleZh") ? "true" : undefined}
              >
                {title}
              </h1>
              {titleStillFromFile(paper.fieldSources) ? (
                <TitlePendingBadge onEdit={() => openDialog("edit-paper", paper.id)} />
              ) : null}
              {fileTitle ? <SourceBadge source="file" /> : null}
            </div>
            {fileTitle ? (
              <Button type="button" onClick={() => void claimFileTitle(paper.id)}>
                认领标题
              </Button>
            ) : null}
            {english ? <p className="ef-paper-en">{english}</p> : null}
            <p className="ef-paper-author-line" data-saved-change={margin.includes("authors") ? "true" : undefined}>
              {prose
                ? prose.authors || "作者信息待补充"
                : paper.authors.length
                  ? paper.authors.map((author) => author.name).join(" · ")
                  : "作者信息待补充"}
            </p>
            <section className="ef-abstract" id="abstract" data-saved-change={margin.includes("abstract") ? "true" : undefined}>
              <h2 className="ef-section-label">
                <span>
                  摘要
                  <SourceBadge source={paper.fieldSources?.abstract} provider={paper.fieldProviders?.abstract} detail={badgeDetail(paper, "摘要")} />
                </span>
              </h2>
              {(prose ? prose.abstract : paper.abstract) ? (
                <p>{prose ? prose.abstract : paper.abstract}</p>
              ) : (
                <p className="ef-empty-note">
                  尚未填写摘要
                  <Button type="button" variant="link" onClick={() => openDialog("edit-paper", paper.id)}>
                    编辑论文信息
                  </Button>
                </p>
              )}
            </section>
            <div className="ef-notes-heading">
              <h2 className="ef-section-label" id="notes-heading" tabIndex={-1}>
                <span>阅读笔记</span>
              </h2>
              {/* 有草稿时常驻统一出口：逐块保存不再需要挨个点。 */}
              {draftCount ? (
                <Button
                  type="button"
                  size="sm"
                  className="ef-save-all"
                  data-tip="保存这篇论文当前全部未保存的笔记草稿"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void saveAllNoteDrafts(paper.id)}
                >
                  保存本篇全部（{draftCount} 处草稿）
                </Button>
              ) : null}
              {/* 笔记进度：点击跳到下一块空笔记开写；写满那一刻轻弹一下（is-celebrate）。 */}
              <button
                type="button"
                className={`ef-note-pill${notesFull ? " is-full" : ""}${noteCelebration ? " is-celebrate" : ""}`}
                aria-label={
                  notesFull
                    ? "五块笔记已写满"
                    : `本篇已完成 ${notesWritten} / ${NOTE_DISPLAY_ORDER.length} 块笔记，跳到下一块空笔记`
                }
                data-tip={notesFull ? "五块笔记已写满" : "跳到下一块空笔记"}
                onClick={() => {
                  if (nextEmptyNote) startEdit(nextEmptyNote);
                  else jump(`note-${noteLayout.order[0]}`);
                }}
              >
                {notesFull ? <Icon name="check" /> : null}
                笔记 {notesWritten}
                <span className="mono">/{NOTE_DISPLAY_ORDER.length}</span>
              </button>
            </div>
            {noteLayout.order.map((kind, index) => (
              <NoteEditor
                key={kind}
                kind={kind}
                paper={paper}
                proseText={prose ? prose.notes[kind] : paper.notes[kind].content}
                changed={margin.includes(kind)}
                onStart={() => startEdit(kind)}
                onSavedNext={() => startNextEmptyNote(kind)}
                fulltextPick={fulltextPick}
                collapsed={Boolean(noteLayout.collapsed[kind])}
                onToggleCollapsed={() => toggleNoteCollapsed(kind)}
                onMove={(direction) => moveNoteBlock(kind, direction)}
                canMoveUp={index > 0}
                canMoveDown={index < noteLayout.order.length - 1}
              />
            ))}
            {/* 并读模式下全文在上方面板里，折叠区不重复渲染（锚点由面板提供）。 */}
            {!fulltextSplit ? (
              <details ref={detailsMotion} className="ef-fulltext" id="fulltext">
                <summary className="ef-section-label">
                  <span>解析全文</span>
                  <small>{fulltextStatus}</small>
                  <Icon name="right" />
                </summary>
                {paper.parsedMarkdown.trim() ? (
                  <div>
                    <FulltextDoc paper={paper} onPick={setFulltextPick} />
                  </div>
                ) : (
                  <p className="ef-empty-note">尚未解析出全文</p>
                )}
              </details>
            ) : null}
          </article>
        </ScrollArea>
      </ScrollArea>
      {/* 恢复阅读现场后短暂出现的浮标：告知回到上次位置，并可一键回到顶部。 */}
      {spotChip ? (
        <div ref={chipMotion} className="ef-read-spot" role="status">
          <span>已回到上次阅读位置 · {spotSectionLabel(activeSection, fulltextHeadings)}</span>
          <button type="button" onClick={backToTop}>
            回到顶部
          </button>
          <button type="button" className="ef-read-spot-close" aria-label="收起提示" onClick={() => setSpotChip(false)}>
            <Icon name="close" />
          </button>
        </div>
      ) : null}
      {/* 专注模式收起列表与资料栏后，正文区只靠 ↑↓ 翻页：底部保留一条极简翻页条，
          上一篇 / 标已读 / 下一篇 + 位置读数，给出可视出口。 */}
      {focus ? (
        <nav ref={pagerMotion} className="ef-focus-pager" aria-label="专注模式翻页">
          <Button
            type="button"
            variant="text"
            size="sm"
            onClick={() => void navigatePapers(-1)}
            disabled={pagerIndex <= 0}
            aria-label="上一篇论文"
          >
            <Icon name="up" />
            上一篇
          </Button>
          <span
            className="ef-focus-pager-pos mono"
            style={{ minWidth: `max(44px, ${2 * String(pagerTotal).length + 3}ch)` }}
            aria-live="polite"
          >
            {pagerIndex < 0 ? "—" : `${pagerIndex + 1} / ${pagerTotal}`}
          </span>
          {paper.readingStatus === "read" ? (
            <Button type="button" variant="text" size="sm" className="ef-focus-pager-read" disabled>
              <Icon name="check" />
              已读
            </Button>
          ) : (
            <Button type="button" variant="text" size="sm" className="ef-focus-pager-read" onClick={() => void markRead(paper.id)}>
              <Icon name="check" />
              标已读
            </Button>
          )}
          <Button
            type="button"
            variant="text"
            size="sm"
            onClick={() => void navigatePapers(1)}
            disabled={pagerIndex < 0 || pagerIndex >= pagerTotal - 1}
            aria-label="下一篇论文"
          >
            下一篇
            <Icon name="down" />
          </Button>
        </nav>
      ) : null}
      {context}
      <StageGlide layout={String(fulltextSplit)} />
      <Dialog
        open={contextOpen}
        title="论文资料与目录"
        onClose={onToggleContext}
        className="context-drawer"
      >
        <ContextPanel paper={paper} activeSection={activeSection} onJump={jump} noteOrder={noteLayout.order} {...appearanceProps} />
      </Dialog>
    </section>
  );
}
