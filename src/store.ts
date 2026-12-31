import { create } from "zustand";
import {
  browserExportFilename,
  browserMultiExportFilename,
  buildBibtexExport,
  buildDomainExport,
  buildJsonExport,
  buildMergedMarkdownExport,
  exportDomain,
  writeExportFiles,
  type ExportContentOptions,
} from "./lib/export";
import {
  DEFAULT_MINERU,
  loadMineruSettings,
  mineruProbe,
  saveMineruSettings,
  type MineruProviderKind,
  type MineruSaveInput,
  type MineruSettingsV2,
  type ProviderHealth,
} from "./lib/mineru";
import {
  cancelParses,
  clearBatchRest,
  dequeueFromBatch,
  enqueueBackfill,
  enqueueMeta,
  enqueueMineru,
  enqueueMineruBatch,
  forgetPapers,
  markPauseAfterCurrent,
  resumeMineru,
  stopBatchUnsubmitted,
  stopBatchWithIds,
} from "./lib/mineruRun";
import { getActivity, reorderBatch } from "./lib/activity";
import {
  diffMeta,
  diffNotes,
  dismissAiWrite,
  findAiWrite,
  metaValueText,
  planMetaPreview,
  pushNoteVersion,
  recordAiWrite,
  snapshotMeta,
  snapshotNotes,
  type MetaPreview,
  type MetaSnapshot,
} from "./lib/aiAudit";
import { cancelJob as cancelTrackedJob, jobDoneStep, runTracked } from "./lib/jobs";
import { pickProviderFromHealths, providerLabel, summarizeHealths } from "./lib/mineruPlan";
import { backupLibrary, cancelBackup, restoreSummaryLines, writeLastBackup, type BackupSummary } from "./lib/backup";
import { saveReparseSnapshot } from "./lib/reparse";
import { resetEngine } from "./lib/engine";
import {
  adoptProse,
  libraryLabel,
  noteWriteNeeded,
  partitionTitles,
  readingUndoPlan,
  restoreRowLabel,
  RESTORE_TITLE_CAP,
  stageFieldsInPatch,
  stageProseFrom,
  type PartitionedTitles,
  type ReadingUndo,
  type StageProse,
} from "./lib/readingHolds";
import { DEFAULT_BIBLIO, loadBiblioSettings, saveBiblioSettings, type BiblioSaveInput, type BiblioStatus } from "./lib/biblio";
import { filledFrom, lookupPaper, type LookupResult, verifyReachable } from "./lib/lookup";
import { normalizeArxivId, normalizeDoi, safeHttpUrl, withDefaultScheme } from "./lib/urls";
import { DRAFT_NOTES_SYSTEM, PREPARE_META_SYSTEM, draftNotesUserPrompt, normalizeMeta, normalizeNotes, prepareMetaUserPrompt } from "./lib/prompts";
import {
  listImportFailures,
  recordImportFailures,
  removeImportFailure as dropImportFailure,
  resolveImportFailures,
  type ImportFailureEntry,
} from "./lib/importFailures";
import { redactSecrets } from "./lib/redact";
import { noteReadingStatus } from "./lib/readingSince";
import { recordDomainVisit } from "./lib/domainRecent";
import { domainSpotOf, saveDomainSpot } from "./lib/domainSpot";
import { hasStructuredQuery, parseSearchQuery } from "./lib/searchQuery";
import { deferPaper, deferredPaperIds, undeferPaper } from "./lib/deferredPapers";
import { intakeBoard } from "./lib/intake";
import { repo, type MergeUndo, type TrashedPaper } from "./lib/repo";
import { cancelChat, completeChat, hasUsableProvider, loadSettings, readLlmSettings, saveSettings, type LlmSaveInput } from "./lib/settings";
import { loadAutoBackfill } from "./lib/aiPrefs";
import { log } from "./lib/logger";
import {
  clearDeleteUndo,
  DELETE_UNDO_TOAST_MS,
  saveDeleteUndo,
  takeDeleteUndo,
  type DeleteUndoEntry,
} from "./lib/deleteUndo";
import { dismiss, dismissAll, dismissError, endProgress, getToasts, notify, type ToastAction } from "./toasts";
import { pushNotice, resolveNotice, type NoticeAction, type NoticeInput } from "./notices";
import type {
  AppMode,
  Domain,
  FieldStats,
  JobType,
  LlmJob,
  LlmSettings,
  MetaField,
  NoteKind,
  OpenSource,
  Paper,
  PaperDetail,
  PaperListItem,
  PreparedMeta,
  ReadingStatus,
  ReReadRecord,
} from "./lib/types";
import { NOTE_DISPLAY_ORDER, NOTE_KINDS, NOTE_LABELS, META_FIELD_LABELS } from "./lib/types";
import { extractJson, isTauri, nowIso } from "./lib/util";
import { beginEdit, hasPendingEdits, pendingPatch, type InstantEdit, type InstantPatch } from "./lib/instantEdits";
import { startWait } from "./lib/wait";
import { onJobProgress } from "./lib/jobProgress";
import { startTask, type TaskHandle } from "./tasks";


interface Flash {
  tone: "ok" | "warn" | "error";
  text: string;
  action?: ToastAction;
  /** 排在 action 前面的次要按钮（如移动后的「去看看」）。 */
  secondary?: ToastAction;
  /** 本条通知的停留时长（毫秒）；缺省按 tone，带按钮的 8 秒。限时撤销（删除/移动）用 10 秒。 */
  durationMs?: number;
  /** 同 key 就地替换（进行中 → 结果）；不同 key 各自独立，各带各的撤销。 */
  key?: string;
  /** 进行中：不自动消退，等同 key 的结果来替换。 */
  progress?: boolean;
}

/** 数据导出的可选范围。 */
export type ExportScope = "current" | "all" | "read" | "checked" | "paper";

/** 归档列表的排序口径（开源状态筛选沿用 archiveFilter，走 SQL）。 */
export type ArchiveSort = "recent-read" | "oldest-read" | "notes-recent" | "year" | "title";

/** 归档的客户端视图状态：领域 / 年份 / 笔记完整度筛选 + 排序 + 是否按领域分组。 */
export interface ArchiveView {
  /** null = 全部领域。 */
  domainId: string | null;
  /** null = 全部年份。 */
  year: number | null;
  /** 只看「五块笔记未写满」的已读论文（回头补笔记）。 */
  notesIncomplete: boolean;
  /** 搜索范围扩展：同时搜「我的笔记」内容。 */
  searchNotes: boolean;
  /** 搜索范围扩展：同时搜 MinerU 解析全文。 */
  searchFulltext: boolean;
  sort: ArchiveSort;
  groupByDomain: boolean;
}

export const DEFAULT_ARCHIVE_VIEW: ArchiveView = {
  domainId: null,
  year: null,
  notesIncomplete: false,
  searchNotes: false,
  searchFulltext: false,
  sort: "recent-read",
  groupByDomain: false,
};

/** 归档视图偏好（记住上次筛选）的本机存储：开源档 + 客户端视图一起记，坏数据整包丢弃。 */
const ARCHIVE_PREFS_KEY = "paper-field.archive-view";
const ARCHIVE_SORT_VALUES: ReadonlySet<string> = new Set([
  "recent-read",
  "oldest-read",
  "notes-recent",
  "year",
  "title",
]);
const OPEN_SOURCE_VALUES: ReadonlySet<string> = new Set(["all", "open", "closed", "request", "unknown"]);

interface ArchivePrefs {
  openSource: OpenSource | "all";
  view: ArchiveView;
}

function loadArchivePrefs(): ArchivePrefs | null {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(ARCHIVE_PREFS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { openSource?: unknown; view?: Record<string, unknown> };
    if (!parsed || typeof parsed !== "object" || !parsed.view) return null;
    const openSource =
      typeof parsed.openSource === "string" && OPEN_SOURCE_VALUES.has(parsed.openSource)
        ? (parsed.openSource as OpenSource | "all")
        : "all";
    const v = parsed.view;
    const view: ArchiveView = {
      domainId: typeof v.domainId === "string" && v.domainId ? v.domainId : null,
      year: typeof v.year === "number" ? v.year : null,
      notesIncomplete: v.notesIncomplete === true,
      searchNotes: v.searchNotes === true,
      searchFulltext: v.searchFulltext === true,
      sort: typeof v.sort === "string" && ARCHIVE_SORT_VALUES.has(v.sort) ? (v.sort as ArchiveSort) : "recent-read",
      groupByDomain: v.groupByDomain === true,
    };
    return { openSource, view };
  } catch {
    return null;
  }
}

function saveArchivePrefs(state: FieldState): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(
      ARCHIVE_PREFS_KEY,
      JSON.stringify({ openSource: state.archiveFilter, view: state.archiveView } satisfies ArchivePrefs),
    );
  } catch {
    // 存不下（隐私模式等）：本次会话内筛选仍有效，只是不再被记住。
  }
}/** 导出格式：按领域分文件夹的 Markdown / 单文件合并版 / BibTeX。 */
export type ExportFormat = "folders" | "merged" | "json" | "bibtex";

/** 一次导出的完整计划：范围 + 格式 + 内容选择。 */
export interface ExportPlan {
  scope: ExportScope;
  format?: ExportFormat;
  include: ExportContentOptions;
}

/** 某个控件旁的保存状态（键如 `reading:<论文>`、`open:<论文>`、`order`）。 */
export interface SaveMarkState {
  phase: "saving" | "saved" | "failed";
  reason?: string;
  retry?: () => void;
}

interface FieldState {
  saveMarks: Record<string, SaveMarkState>;
  /** 改开源状态：先改界面再落库，失败退回并在控件旁给重试。 */
  setOpenSource: (value: OpenSource, paperId: string) => Promise<void>;
  ready: boolean;
  error: string | null;
  /**
   * @deprecated 旧「全局单条」通知的镜像，只写不清（下一次 setFlash 才覆盖），
   * 仅服务既有测试的动作后立即断言（store.test / Dialogs.test / EditPaperDialog.test），
   * UI 已不再读取。新代码请直接用 toasts.notify / dismiss；测试断言迁移后删除本字段。
   */
  flash: Flash | null;
  mode: AppMode;
  domains: Domain[];
  selectedDomainId: string | null;
  papers: PaperListItem[];
  selectedPaperId: string | null;
  /** 列表批量选择模式：行点击改为勾选，配合工具栏做批量删除等操作。 */
  batchMode: boolean;
  /** 批量模式下勾选的论文 id；refresh 时会向当前列表裁剪（搜索/切换后不残留）。 */
  checkedPaperIds: string[];
  paper: PaperDetail | null;
  archive: PaperListItem[];
  intake: PaperListItem[];
  /**
   * 导入失败清单（localStorage 持久化，见 lib/importFailures.ts）：toast 上的重试
   * 入口随通知消失，这份清单让失败文件长期留在 INTAKE 页可逐条重试或放弃。
   */
  importFailures: ImportFailureEntry[];
  /**
   * 最近一次批量导入的小结卡（多文件或含失败时记录；单篇成功不打扰）：
   * 成功 / 跳过（重复）/ 失败清单与原因，常驻到用户关闭——大批量导入后不必翻日志。
   */
  importSummary: (ImportOutcome & { at: number }) | null;
  dismissImportSummary: () => void;
  /** 逐条移除一个失败文件（用户明确放弃；不再走导入）。 */
  removeImportFailure: (path: string) => void;
  /** INTAKE「仅重试失败文件」：按原目标领域分组重跑（全部或指定路径）。 */
  retryImportFailures: (paths?: string[]) => Promise<void>;
  /**
   * 导入目标领域（导入对话框与 INTAKE 页头部共享；null = 跟随当前选中领域）。
   * 从 INTAKE 发起导入时当前选中领域不可见，这一份显式目标让「导入到哪」始终可读可改。
   * 用户在阅读页切换领域时清空，目标重新跟随选中。
   */
  importTargetDomainId: string | null;
  setImportTargetDomainId: (id: string | null) => void;
  jobs: LlmJob[];
  stats: FieldStats;
  search: string;
  /**
   * 搜索残留可见化：切换领域时搜索词没有清空（沿用是特性），这里记一笔
   * 「这个词是在别的领域输入的」，列表顶部据此显示残留横幅；用户再次输入即清除。
   */
  searchCarried: boolean;
  archiveFilter: OpenSource | "all";
  /** 归档客户端视图（领域/年份筛选、排序、分组）；与 archiveFilter 分开存放。 */
  archiveView: ArchiveView;
  setArchiveView: (patch: Partial<ArchiveView>) => void;
  /** 「接下来读」：全库未读与在读的论文；intake 是同一批加上还有作业在跑的，不受搜索影响。 */
  unread: PaperListItem[];
  /** 解析失败但选了「直接去读」的论文：入库不再催，仍可在「没有解析」里重试。 */
  deferredParses: string[];
  deferParse: (paperId: string) => void;
  /** 重新解析：收回「直接去读」，再失败时照常提醒。 */
  parsePapers: (paperIds: string[]) => Promise<void>;
  /** 启动时恢复本机记住的上次归档筛选（init 内调用；domains 可选用于剔除已删除的领域）。 */
  applySavedArchiveView: (domains?: Domain[]) => void;
  settings: LlmSettings;
  mineru: MineruSettingsV2;
  biblio: BiblioStatus;
  /** Settings files that exist but failed to load; the page shows defaults plus this error. */
  settingsLoadError: { mineru: string | null; biblio: string | null; llm: string | null; secrets: string | null };
  /** Quiet lookup hints for one paper. The dossier shows them only when that paper is open. */
  lookupHint: { paperId: string; notices: LookupResult["notices"] } | null;
  /** 最近一次文献库查询的结果（落空时资料栏给「补充标识符再查」内联入口）。 */
  lookupOutcome: { paperId: string; at: number; found: boolean } | null;
  mineruHealth: ProviderHealth[];
  effectiveProvider: MineruProviderKind | null;
  /** 是否正在探测解析源（启动 / 手动重探的窗口期）：状态条显示「正在检测」而非「未配置」。 */
  mineruProbing: boolean;
  /** 最近一次探测完成的时刻（epoch 毫秒）；null = 本次启动还没有探测结果。 */
  mineruProbedAt: number | null;
  dialog:
    | "paper"
    | "domain"
    | "confirm-notes"
    | "confirm-meta"
    | "ai-diff"
    | "ai-preview"
    | "ai-note-preview"
    | "edit-domain"
    | "move-paper"
    | "delete-paper"
    | "delete-checked"
    | "move-checked"
    | "tag-checked"
    | "merge-domain"
    | "compare-notes"
    | "export-checked"
    | "pick-domain"
    | "edit-paper"
    | "confirm-reparse"
    | "restore-diff"
    | null;
  /** 对话框打开时锁定的目标论文：之后选中怎么变，对话框都只作用于它。 */
  dialogPaperId: string | null;
  /** delete-checked / compare-notes / export-checked 打开时冻结的勾选集。 */
  dialogPaperIds: string[];
  pendingDraftJob: string | null;
  /** 干跑（先预览不写入）得到的补全预览：确认后才按同一载荷写库。 */
  metaPreview: MetaPreview | null;
  /** 干跑得到的笔记起草预览：逐块勾选采纳后才写库。 */
  notePreview: import("./lib/aiAudit").NotePreview | null;
  /** 正在编辑、尚未保存的笔记草稿，按论文分开存：切换论文不丢，切回来还在。 */
  drafts: Record<string, Partial<Record<NoteKind, string>>>;
  stageHold: { paperId: string; prose: StageProse } | null;
  /** 还能撤销的「标为已读」，每次各一条：先标的那篇，撤销不会因为又标了别的而失效。 */
  pendingReadingUndos: Array<ReadingUndo & { gen: number }>;
  restorePreview: { phase: "idle" } | { phase: "previewed" | "staged"; summary: string[]; diff: PartitionedTitles };
  /**
   * 哪一块界面还没有对应的数据（只由 refresh 写）：boot = 首次读取；domain = 换了领域，列表还没到；
   * stage = 列表已有、论文还没到；query = 旧结果还在，新条件的结果未到。null = 眼前就是最新的。
   */
  pendingView: "boot" | "domain" | "stage" | "query" | null;
  /** 正在读取的论文：舞台据此先抹去旧的，读得慢再放骨架。 */
  pendingPaperId: string | null;
  /** 当前列表对应的条件；null = 还没读过。 */
  loadedView: { domainId: string | null; query: string } | null;
  /** 最近一次读取失败的原因：留在列表原位并给「重试」，下一次读取成功即清除。 */
  viewError: string | null;
  /** 作业面板（状态条「作业」入口 / ⌘J）：非模态浮层，不拦截阅读区操作。 */
  jobsOpen: boolean;
  /** 面板钉住为右侧常驻栏：不再随 Esc / ⌘J 收起为浮层，占一列布局。 */
  jobsPinned: boolean;
  setJobsPinned: (on: boolean) => void;
  /** 入库页作业行点击后在面板里高亮的作业卡 id（数秒后自动清除）。 */
  highlightJobId: string | null;
  /**
   * 标已读微反馈的序号：每次从未读/在读真正转入「已读」时 +1。
   * 领域进度条与状态条已读计数据此做一次轻量 +1 动画（prefers-reduced-motion 下静态）。
   */
  readPulse: number;
  /** 刚恢复了哪个领域上次的搜索词（列表栏据此显示「已恢复…清空」提示行）。 */
  restoredSearchFor: string | null;
  clearRestoredSearchHint: () => void;
  /** 待恢复的列表滚动位置（FieldView 应用后清空）。 */
  restoreListTop: { domainId: string; top: number } | null;
  /** ↑↓ 刚选中的论文：列表把它滚进可视区后清掉。点选与切领域不设，免得盖掉恢复的列表位置。 */
  revealPaperId: string | null;
  clearRestoreListTop: () => void;
  clearRevealPaper: () => void;
  /** 打开作业面板并高亮指定作业卡（入库页作业行入口）。 */
  highlightJob: (jobId: string) => void;
  /**
   * 深链：跳到设置页某张卡片（anchor = 卡片 id，见 SystemView 的 SYSTEM_CARDS）。
   * returnTo 记录跳转前的位置，设置页据此提供「返回原论文」入口；null 表示自然进入。
   */
  systemFocus: { anchor: string; returnTo: { mode: AppMode; paperId: string | null } | null } | null;
  /** 从任意模式跳到设置页指定卡片（通知里的「去设置」等入口）。 */
  openSystemCard: (anchor: string) => void;
  clearSystemFocus: () => void;
  /**
   * 设置页离开守卫：由 SystemView 挂载时注册、卸载时清空。setMode 离开设置页前
   * 先询问它；返回 true（有未保存修改）时不切换，改记 pendingMode 由设置页弹三选。
   */
  settingsLeaveGuard: (() => boolean) | null;
  setSettingsLeaveGuard: (guard: (() => boolean) | null) => void;
  /** 被离开守卫拦下的目标模式；设置页弹「保存/放弃/留在此页」三选后处理。 */
  pendingMode: AppMode | null;
  /** 三选后的一次性放行：用户已明确处理未保存修改，setMode 不再二次拦截。 */
  leaveGuardBypass: boolean;
  /** 三选后继续被拦下的切换（保存或放弃后守卫不再拦截）。 */
  continuePendingMode: () => Promise<void>;
  cancelPendingMode: () => void;
  init: () => Promise<void>;
  setMode: (mode: AppMode) => Promise<void>;
  selectDomain: (id: string | null) => Promise<void>;
  selectPaper: (id: string | null) => Promise<void>;
  setSearch: (value: string) => Promise<void>;
  setArchiveFilter: (value: OpenSource | "all") => Promise<void>;
  /** reselect：当前选中不在新列表里时改选第一篇（切换模式等用户导航）；平时只在论文被删时回落。 */
  refresh: (options?: { reselect?: boolean }) => Promise<void>;
  /**
   * target：论文对话框的目标论文（缺省为当前论文）；delete-checked / move-checked /
   * tag-checked 为打开时冻结的勾选集（确认期间后台刷新改动勾选也不影响）。
   */
  openDialog: (dialog: FieldState["dialog"], target?: string | string[]) => void;
  closeDialog: () => void;
  createDomain: (input: { name: string; code: string; summary?: string; keyQuestion?: string | null; accent?: string | null }) => Promise<void>;
  updateDomain: (input: { name: string; code: string; summary?: string; keyQuestion?: string | null; accent?: string | null }) => Promise<void>;
  /** 领域手动排序：把新顺序（id 数组）写回 sort_order 并同步 store 里的领域列表。 */
  applyDomainOrder: (orderedIds: string[]) => Promise<void>;
  deleteDomain: () => Promise<void>;
  /** 领域合并预览：两边论文数与同名条目。 */
  previewDomainMerge: (fromDomainId: string, intoDomainId: string) => Promise<{
    fromName: string;
    intoName: string;
    fromCount: number;
    intoCount: number;
    duplicates: Array<{ title: string }>;
  } | null>;
  /** 合并执行：from 全部论文（含笔记/解析/作者）迁入 into，然后删除 from。 */
  mergeDomains: (fromDomainId: string, intoDomainId: string) => Promise<void>;
  /** 领域回收站：30 天内删除的领域快照列表（设置页展示与恢复）。 */
  listTrashedDomains: () => Promise<Array<{ id: string; name: string; code: string; deletedAt: string; papers: number; daysLeft: number }>>;
  /** 领域回收站恢复：整域论文/笔记/作者/解析全文一并找回。 */
  restoreTrashedDomain: (id: string) => Promise<void>;
  /** 领域回收站彻底删除：快照不可再恢复。 */
  purgeTrashedDomain: (id: string) => Promise<void>;
  /** 回收站里单独删除的论文。 */
  listTrashedPapers: () => Promise<TrashedPaper[]>;
  restoreTrashedPapers: (ids: string[]) => Promise<void>;
  purgeTrashedPapers: (ids: string[]) => Promise<void>;
  importPdfs: (
    paths: string[],
    onProgress?: (done: number, total: number, current: string) => void,
    /** 导入到哪个领域；缺省为发起时选中的领域（重试时由闭包带上原领域）。 */
    domainId?: string,
    /** 导入模式（只入库 / 入库并解析 / 解析后补全）；缺省为既有流程（解析后补全）。 */
    options?: { mode?: ImportMode },
  ) => Promise<ImportOutcome>;
  /**
   * 逐文件目标导入：导入预览里逐文件/按文件夹指定领域的执行端（跨领域收集不用先统一
   * 导入再逐篇移动）；每个条目带自己的目标领域，单篇失败不中断，失败按原领域记账。
   */
  importPdfsPerFile: (
    entries: ImportFileEntry[],
    onProgress?: (done: number, total: number, current: string) => void,
    options?: { mode?: ImportMode },
  ) => Promise<ImportOutcome>;
  createManualPaper: (input: {
    title: string;
    arxivId?: string;
    doi?: string;
    pdfPath?: string;
  }) => Promise<void>;
  /**
   * 空领域引导的快速建档：粘贴 arXiv 链接 / DOI 直接建档（标识符入列，标题留给文献库
   * 补全），输入普通文字则按标题建档。之后与手动建档同链路：查文献库、可再关联 PDF。
   */
  createQuickEntry: (raw: string) => Promise<void>;
  /**
   * 为已有条目补充本地 PDF（导入预览的重复候选分支）：复制进文库后挂到该论文；
   * 该论文已有关联 PDF 时不替换，只提示。挂上后若解析源可用则直接排队解析。
   */
  attachPdfToPaper: (paperId: string, path: string) => Promise<void>;
  retryMineru: (paperId: string) => Promise<void>;
  /** 「确认重新解析」放行：直接走取消旧轮 → 重置 → 强制重提（不再二次确认）。 */
  confirmReparse: () => Promise<void>;
  /** retryMineru 的实际提交段：探测可用源后取消旧轮、重置状态、按回退顺序重提。 */
  submitMineruRetry: (paperId: string, overrides?: { provider?: "local" | "ssh" | "api"; pageRange?: string }) => Promise<void>;
  /** INTAKE 页批量重试：把全部解析失败（error）论文重新提交给 MinerU。 */
  retryFailedMineru: () => Promise<void>;
  /** 作业面板批量重试：把指定论文重新提交给 MinerU（一次事务重置、一个批次入链）。 */
  retryMineruPapers: (paperIds: string[]) => Promise<void>;
  /**
   * 作业面板单条重试：按作业类型分派到对应重跑入口。AI 类一律 overwrite=false：
   * 字段由 meta_rev + fieldSources 锁保护、笔记由 user_edited / 确认对话框保护，不覆盖手改。
   */
  retryHistoryJob: (paperId: string, type: JobType) => Promise<void>;
  /** 作业面板批量重试失败的补全：排到 AI 串行链上逐篇静默重跑（与回填同一队列）。 */
  retryFailedMetaJobs: (paperIds: string[]) => Promise<void>;
  /** inline：失败由调用处就地显示（编辑对话框），不再另弹通知；两种情况都会抛出。 */
  savePaperPatch: (
    paperId: string,
    patch: Parameters<typeof repo.updatePaper>[1],
    options?: { inline?: boolean },
  ) => Promise<void>;
  saveAuthors: (paperId: string, authors: PaperDetail["authors"], options?: { inline?: boolean }) => Promise<void>;
  /** quiet：自动保存用，成功不弹通知（笔记块上自己显示「已保存」）；失败照常提示。 */
  saveNote: (paperId: string, kind: NoteKind, content: string, options?: { quiet?: boolean; inline?: boolean }) => Promise<void>;
  /** 一键保存这篇论文当前全部笔记草稿：逐块落库，失败的块保留草稿并汇总提示。 */
  saveAllNoteDrafts: (paperId?: string) => Promise<void>;
  /** 跨论文一键保存：把当前全部草稿逐块落库（状态条「N 处草稿未保存」的统一出口）。 */
  saveAllDrafts: () => Promise<void>;
  /** 写入 / 清除（null）一块笔记草稿。 */
  setNoteDraft: (paperId: string, kind: NoteKind, value: string | null) => void;
  markRead: (paperId?: string) => Promise<void>;
  markReading: (paperId?: string) => Promise<void>;
  markUnread: (paperId?: string) => Promise<void>;
  /**
   * 修改阅读状态（只有用户入口会调用）。restoreReadAt 为撤销路径专用：
   * 精确写回撤销前库里的已读时间戳（含 null），不重新起算。
   */
  setReadingStatus: (
    status: "unread" | "reading" | "read",
    paperId?: string,
    restoreReadAt?: string | null,
    restoreReadingSince?: string | null,
  ) => Promise<void>;
  recordPaperReRead: (paperId: string, note?: string) => Promise<ReReadRecord[]>;
  clearPaperReReads: (paperId: string) => Promise<void>;
  movePaper: (domainId: string, paperId?: string, options?: { follow?: boolean }) => Promise<void>;
  /** 「撤销移回」的落点：移回原领域并带着用户回去（不再二次提供撤销）。 */
  movePaperBack: (originDomainId: string, paperId: string, options?: { follow?: boolean }) => Promise<void>;
  /** 为已有论文关联 / 替换本机 PDF（编辑对话框与拖入正文舞台共用）。 */
  /** relink：现有文件打不开时重新关联，选回同一个原文件也重新复制一份进文库。 */
  attachPaperPdf: (paperId: string, path: string, options?: { relink?: boolean }) => Promise<void>;
  /** 移动对话框内就地新建领域并把目标论文移入：一次完成「建领域 + 移动」。 */
  createDomainAndMove: (name: string, paperId?: string, options?: { follow?: boolean }) => Promise<void>;
  deletePaper: (paperId?: string) => Promise<void>;
  /** 撤销一次删除（论文 / 批量 / 领域；缺省最近一次）：缓冲里的快照原样回插；窗口已过则提示。 */
  undoDelete: (undoId?: string) => Promise<void>;
  setBatchMode: (on: boolean) => void;
  toggleCheckedPaper: (id: string) => void;
  setCheckedPaperIds: (ids: string[]) => void;
  /** 删除 delete-checked 对话框打开时冻结的那批论文。 */
  deleteCheckedPapers: () => Promise<void>;
  /** 批量移动：把 move-checked 对话框打开时冻结的那批移入指定领域。 */
  moveCheckedPapers: (domainId: string) => Promise<void>;
  /** 批量标记阅读状态（只有用户入口调用；与单篇 setReadingStatus 同一写库路径）。 */
  setCheckedReadingStatus: (status: "unread" | "reading" | "read") => Promise<void>;
  /** 批量添加标签（作用于 tag-checked 冻结的那批；与单篇编辑同口径记 user 来源）。 */
  addTagsToChecked: (tags: string[]) => Promise<void>;
  /** 批量移除标签（作用于 tag-checked 冻结的那批）。 */
  removeTagsFromChecked: (tags: string[]) => Promise<void>;
  setJobsOpen: (open: boolean) => void;
  /** 作业面板「移出队列」：该篇轮到时直接跳过（不提交 MinerU），解析状态保持不变。 */
  dequeueMineruPaper: (batchId: number, paperId: string) => void;
  /** 跳到该论文的阅读页并自动展开「解析全文」折叠区（解析完成的直达入口）。 */
  openPaperFulltext: (paperId: string) => Promise<void>;
  /** 作业面板「停止批次」：取消正在解析的一篇，并把本批其余排队论文移出队列。 */
  stopMineruBatch: (batchId: number) => Promise<void>;
  /** 作业面板「仅停止未提交」：只移出排队论文，正在处理的一篇照常收尾。 */
  stopMineruBatchUnsubmitted: (batchId: number) => Promise<void>;
  /** 作业面板「当前篇完成后暂停」：当前篇正常收尾，剩余论文写为暂停（可「继续本批」恢复）。 */
  pauseBatchAfterCurrent: (batchId: number) => void;
  /**
   * 作业面板「继续本批」：只恢复该批未完成的论文（跳过已完成 / 移出的）。
   * 解析批次恢复前先测试解析源，全部不可用就不空跑一轮失败；AI 批次重新排队补全。
   */
  resumeHaltedBatch: (batchId: number) => Promise<void>;
  /** 作业面板排队调整：置顶 / 上移 / 下移该篇在本批的处理顺序（对等待中的批次同样生效）。 */
  reorderQueue: (batchId: number, paperId: string, to: "top" | "up" | "down") => void;
  /** 作业面板「清空其余」：保留下一篇，其余排队论文移出本批。 */
  clearQueueRest: (batchId: number) => Promise<void>;
  /** 字段级覆盖白名单（确认对话框逐项勾选的手动字段）；只收窄整批 overwrite，不放宽。 */
  runPrepareMeta: (
    paperId?: string,
    overwrite?: boolean,
    quiet?: boolean,
    options?: { llm?: boolean; allowFields?: MetaField[]; dryRun?: boolean },
  ) => Promise<void>;
  runRefreshLinks: (paperId?: string) => Promise<void>;
  runDraftNotes: (
    paperId?: string,
    overwrite?: boolean,
    options?: { kinds?: NoteKind[]; dryRun?: boolean; includeFulltext?: boolean; styleNote?: string; contextNote?: string },
  ) => Promise<void>;
  claimFileTitle: (paperId: string) => Promise<void>;
  undoMarkRead: (gen: number) => Promise<void>;
  confirmRestore: () => Promise<void>;
  cancelRestore: () => Promise<void>;
  cancelJob: (jobId: string, options?: { silent?: boolean }) => Promise<void>;
  /**
   * 撤销一次 AI 写入（快照还原）：AI 写入之后用户又改过的字段 / 笔记块保留不动，
   * 只还原仍是 AI 结果的那些，并在通知里说明跳过了哪些。
   */
  undoAiWrite: (recordId: number) => Promise<void>;
  /** 把某块笔记恢复到会话内记录的某个历史版本（作为手动保存落库）。 */
  restoreNoteVersion: (paperId: string, kind: NoteKind, content: string) => Promise<void>;
  /** 确认干跑预览：按预览载荷写库（meta_rev 条件更新，期间的手改仍受保护）。 */
  applyMetaPreview: () => Promise<void>;
  /** 放弃干跑预览（不写库）。 */
  dismissMetaPreview: () => void;
  /** 逐块采纳笔记草稿预览：只写勾选的块（rev 条件更新，期间的手改仍受保护）。 */
  applyNotePreview: (kinds: NoteKind[]) => Promise<void>;
  /** 放弃笔记草稿预览（不写库）。 */
  dismissNotePreview: () => void;
  /**
   * deferBackfill：测试连接 / 拉模型等“只查不启动”的保存暂不排自动补全，
   * 由用户在测试通过后点「启用自动补全」显式启动（startMetaBackfill）。
   */
  saveLlmSettings: (input: LlmSaveInput, options?: { deferBackfill?: boolean }) => Promise<void>;
  /** deferJobs：同上，测试类保存不自动续跑解析（resumeMineruParses 显式启动）。 */
  saveMineruSettings: (input: MineruSaveInput, options?: { deferJobs?: boolean }) => Promise<void>;
  saveBiblioSettings: (input: BiblioSaveInput) => Promise<void>;
  probeMineru: () => Promise<ProviderHealth[]>;
  /** 设置页测试成功后的「用一篇 PDF 试解析」：取最早一篇待解析论文单独提交。 */
  tryParseOnePaper: () => Promise<void>;
  /** 显式启动被暂存的自动补全；返回待补全篇数（读不到为 null）。 */
  startMetaBackfill: () => Promise<number | null>;
  /** 显式续跑被暂存的解析；返回待解析篇数（读不到为 null）。 */
  resumeMineruParses: () => Promise<number | null>;
  exportCurrentDomain: () => Promise<void>;
  /** 导出范围与内容选择（全库 / 仅已读 / 勾选集 / 单篇 / 当前领域）。 */
  exportPapers: (plan: ExportPlan) => Promise<void>;
  backupLibrary: () => Promise<void>;
  /** 备份的进行状态：失败原因留在备份卡上，直到重试成功。 */
  backupRun: { phase: "idle" | "running" } | { phase: "failed"; reason: string };
  restoreLibrary: () => Promise<void>;
  navigatePapers: (delta: number) => Promise<void>;
  setFlash: (flash: Flash | null) => void;
}

/** 当前页面上的论文列表：↑↓ 与「第几篇」都按它算。入库页是要核对的那几篇。 */
export function currentList(
  state: Pick<FieldState, "mode" | "archive" | "unread" | "intake" | "papers" | "jobs" | "deferredParses">,
): PaperListItem[] {
  if (state.mode === "archive") return state.archive;
  if (state.mode === "next") return state.unread;
  if (state.mode === "intake") return intakeBoard(state.intake, state.jobs, state.deferredParses).review;
  return state.papers;
}

/** Rust errors often carry full local paths; the toast keeps a short reason, the log keeps all of it. */
export const IMPORT_REASON_MAX = 60;

export function shortReason(message: string): string {
  const chars = [...message.replace(/\s+/g, " ").trim()];
  return chars.length > IMPORT_REASON_MAX ? `${chars.slice(0, IMPORT_REASON_MAX - 1).join("")}…` : chars.join("");
}

/** 一次导入要落库的文件与它的目标领域（导入预览可逐文件指定）。 */
export interface ImportFileEntry {
  path: string;
  domainId: string;
}

/** 一次导入（单领域或逐文件多领域）的逐文件结果。 */
export interface ImportOutcome {
  created: number;
  skipped: number;
  failed: Array<{ name: string; path: string; domainId: string; message: string }>;
}

/** 导入模式：只入库 / 入库并解析（不自动补全）/ 解析后补全（既有默认流程）。 */
export type ImportMode = "library" | "parse" | "parse-meta";

const prepareInflight = new Set<string>();
const refreshInflight = new Set<string>();
const draftInflight = new Set<string>();
const noteWriteInflight = new Set<string>();

function noteWriteKey(paperId: string, kind: NoteKind): string {
  return `${paperId}::${kind}`;
}
let readingUndoGen = 0;
let importSeq = 0;
let createMoveFlight: Promise<void> | null = null;

export const SEARCH_DEBOUNCE_MS = 250;
let refreshSeq = 0;
/** 用户每次改选（点选论文、切领域、删除选中）加一；在途的 refresh 看到它变了就不改选中。 */
let selectionEpoch = 0;

const DRAFTS_KEY = "paper-field.note-drafts";

/** 移动论文「撤销移回」通知的停留窗口（与删除撤销同一节奏）。 */
const MOVE_UNDO_TOAST_MS = 10_000;

/** 草稿同步存一份到 localStorage：窗口意外重载也能找回。读写失败（隐私模式等）静默忽略。 */
function loadDrafts(): Record<string, Partial<Record<NoteKind, string>>> {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(DRAFTS_KEY);
    const value = raw ? (JSON.parse(raw) as unknown) : null;
    return value && typeof value === "object" ? (value as Record<string, Partial<Record<NoteKind, string>>>) : {};
  } catch {
    return {};
  }
}

function persistDrafts(drafts: Record<string, Partial<Record<NoteKind, string>>>): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (Object.keys(drafts).length) localStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts));
    else localStorage.removeItem(DRAFTS_KEY);
  } catch {
    // 存不下也不影响编辑：草稿仍在内存里。
  }
}

/**
 * 删除前的撤销快照（可选调用）：repo 缺这个方法（旧测试替身）或快照失败时返回
 * null——删除照常执行，只是这条不可反悔，主流程不被拖垮。
 */
async function snapshotForUndo(capture: () => Promise<DeleteUndoEntry> | undefined): Promise<DeleteUndoEntry | null> {
  try {
    return (await capture()) ?? null;
  } catch (err) {
    log.error("store", "删除撤销快照失败（删除继续，本次不可撤销）", err);
    return null;
  }
}

/** 删除通知：有快照就带「撤销删除」（10 秒窗口），并且只撤销这一次删除（undoId）。 */
/** 从回收站恢复或彻底删除后，还开着的「撤销删除」不再成立：再点会改动刚处理好的内容。其余删除仍可从回收站恢复。 */
function retireDeleteUndo(): void {
  clearDeleteUndo();
  for (const toast of getToasts()) if (toast.key?.startsWith("delete:")) dismiss(toast.id);
}

function deletedFlash(text: string, undoId: string | null): Flash {
  if (undoId === null) return { tone: "ok", text };
  return {
    tone: "ok",
    text,
    key: `delete:${undoId}`,
    durationMs: DELETE_UNDO_TOAST_MS,
    action: { label: "撤销删除", run: () => void useField.getState().undoDelete(undoId).catch(() => {}) },
  };
}

/** 导出路径较长：多留几秒，来得及看清存到哪了。 */
const EXPORT_TOAST_MS = 10_000;

const TOAST_TITLE_MAX = 30;

/** 通知里点名是哪篇论文；标题太长就截断，免得一条通知占好几行。 */
function paperLabel(paper: { title: string; titleZh?: string | null } | null | undefined): string {
  if (!paper) return "这篇论文";
  const chars = [...libraryLabel(paper.title, paper.titleZh)];
  return `「${chars.length > TOAST_TITLE_MAX ? `${chars.slice(0, TOAST_TITLE_MAX - 1).join("")}…` : chars.join("")}」`;
}

/**
 * 长操作说结果：人已经离开发起的地方、进度卡也露过面，就把卡片原地变成结果；
 * 否则（很快就完成，或进度就在眼前的对话框 / 设置页里）用普通通知。
 */
async function finishTask(task: TaskHandle | null, flash: Flash, inPlace = false): Promise<void> {
  const { tone, text, action } = flash;
  const onCard = task ? await task.finish(inPlace ? null : { tone, text, ...(action ? { action } : {}) }) : false;
  if (!onCard) useField.getState().setFlash(flash);
}

/** 每次批量操作各有自己的通知（文字相同也不合并），撤销才不会撤到别的一批。 */
let batchToastSeq = 0;
function batchToastKey(): string {
  batchToastSeq += 1;
  return `batch:${batchToastSeq}`;
}

/** 这篇论文有没有尚未保存的笔记草稿。 */
export function hasDraft(state: Pick<FieldState, "drafts">, paperId: string | null | undefined): boolean {
  return Boolean(paperId && state.drafts[paperId] && Object.keys(state.drafts[paperId]!).length);
}

async function liveLibraryTitles(): Promise<Array<{ id: string; label: string }>> {
  const domains = await repo.listDomains();
  const rows: Array<{ id: string; label: string }> = [];
  for (const domain of domains) {
    const papers = await repo.listPapers(domain.id);
    for (const item of papers) rows.push({ id: item.id, label: restoreRowLabel(item) });
  }
  return rows;
}

/** 列表对应的条件：搜索词与归档开源筛选变了，列表就要重读。 */
function viewKeyOf(state: FieldState): { domainId: string | null; query: string } {
  return { domainId: state.selectedDomainId, query: `${state.search}\u0000${state.archiveFilter}` };
}

function pendingViewOf(
  state: FieldState,
  wanted: { domainId: string | null; query: string },
): FieldState["pendingView"] {
  // 首次读取 / 换领域还没完成时又来一次刷新：眼前仍然没有内容。
  if (state.pendingView === "boot" || state.pendingView === "domain") return state.pendingView;
  if (state.loadedView && state.loadedView.domainId !== wanted.domainId) return "domain";
  if (state.mode === "system") return null;
  // 列表里有论文、正文却还空着：等的是论文本身。列表是空的就没有可等的，引导照常显示。
  const list = currentList(state);
  if (!state.paper && (state.selectedPaperId !== null || list.length > 0)) return "stage";
  if (state.loadedView && state.loadedView.query !== wanted.query) return "query";
  return null;
}

/**
 * 写入成功之后的重读。失败只说明界面没更新：如实说「已保存」并给重试，
 * 不让外层把它当成写入失败、错报「数据未改动」。
 */
async function reloadAfterWrite(): Promise<void> {
  try {
    await useField.getState().refresh();
  } catch (err) {
    log.error("store", "写入成功，但重新读取失败", err);
    useField.getState().setFlash({
      tone: "warn",
      key: "reload",
      text: `改动已保存，但界面没有更新：${errText(err)}。`,
      action: { label: "重新读取", run: () => void reloadAfterWrite() },
    });
  }
}

/** 备份正在校验：再点「恢复」不会同时开第二次。 */
let restoreChecking = false;
/** 领域排序：连续调整依次落库，失败退回最近一次存成的顺序。 */
let domainOrderSeq = 0;
let domainOrderSaved: string[] | null = null;
let domainOrderTail: Promise<void> = Promise.resolve();

function sortDomains(domains: Domain[], orderedIds: string[]): Domain[] {
  const rank = new Map(orderedIds.map((id, index) => [id, index]));
  return [...domains].sort(
    (a, b) => (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER),
  );
}

/** 「已保存」在控件旁停留这么久后收起。 */
const SAVED_MARK_MS = 3000;

function setSaveMark(id: string, mark: SaveMarkState | null): void {
  const marks = { ...useField.getState().saveMarks };
  if (mark) marks[id] = mark;
  else delete marks[id];
  useField.setState({ saveMarks: marks });
  if (mark?.phase === "saved") {
    setTimeout(() => {
      if (useField.getState().saveMarks[id] === mark) setSaveMark(id, null);
    }, SAVED_MARK_MS);
  }
}

/** 眼前任何一处显示着的这篇论文：先改界面时的「原值」取自这里。 */
function shownPaper(state: FieldState, id: string): Paper | null {
  if (state.paper?.id === id) return state.paper;
  return [state.papers, state.archive, state.intake].flatMap((rows) => rows.find((row) => row.id === id) ?? [])[0] ?? null;
}

function patchPaper<T extends PaperListItem | PaperDetail>(row: T, patch: InstantPatch, domains: Domain[]): T {
  const domain = patch.domainId ? domains.find((item) => item.id === patch.domainId) : undefined;
  if (!domain) return { ...row, ...patch };
  return "domain" in row
    ? { ...row, ...patch, domain }
    : { ...row, ...patch, domainName: domain.name, domainCode: domain.code };
}

/** 把改动同时画到所有显示这些论文的地方：列表、归档、入库、正文，以及状态条的计数。 */
function paintPapers(patches: Map<string, InstantPatch>): void {
  if (![...patches.values()].some((patch) => Object.keys(patch).length)) return;
  const state = useField.getState();
  const paint = (rows: PaperListItem[]) =>
    rows.some((row) => patches.has(row.id))
      ? rows.map((row) => (patches.has(row.id) ? patchPaper(row, patches.get(row.id)!, state.domains) : row))
      : rows;
  let { read, openSource } = state.stats;
  for (const [id, patch] of patches) {
    const before = shownPaper(state, id);
    if (!before) continue;
    if (patch.readingStatus) read += Number(patch.readingStatus === "read") - Number(before.readingStatus === "read");
    if (patch.codeOpenSource) openSource += Number(patch.codeOpenSource === "open") - Number(before.codeOpenSource === "open");
  }
  const onStage = state.paper ? patches.get(state.paper.id) : undefined;
  useField.setState({
    papers: paint(state.papers),
    archive: paint(state.archive),
    intake: paint(state.intake),
    unread: paint(state.unread),
    ...(state.paper && onStage ? { paper: patchPaper(state.paper, onStage, state.domains) } : {}),
    stats: { ...state.stats, read: Math.max(0, read), openSource: Math.max(0, openSource) },
  });
}

/** 刚从库里读出来的行盖上还没存完的修改，后台刷新不会把界面短暂改回旧值。 */
function withPending<T extends PaperListItem | PaperDetail>(row: T, domains: Domain[]): T {
  const patch = pendingPatch(row.id);
  return patch ? patchPaper(row, patch, domains) : row;
}

/** 阅读状态可能从快捷键、工具条或通知里改：控件旁留着「没有保存」，通知里也给重试。 */
function flashReadingFailure(paperId: string, err: unknown, retry: () => void): void {
  setSaveMark(`reading:${paperId}`, { phase: "failed", reason: errText(err), retry });
  useField.getState().setFlash({
    tone: "error",
    key: `reading:${paperId}`,
    text: `更新阅读状态失败：${errText(err)}，数据未改动。`,
    action: { label: "重试", run: retry },
  });
}

/** 与 repo.setReadingStatus 同一套时间戳规则；库里的准确时间随后的重读会带回来。 */
function readingPatch(
  before: Paper | null,
  status: ReadingStatus,
  restoreReadAt?: string | null,
  restoreReadingSince?: string | null,
): InstantPatch {
  const now = nowIso();
  return {
    readingStatus: status,
    readAt:
      restoreReadAt !== undefined
        ? restoreReadAt
        : status === "unread"
          ? null
          : (before?.readAt ?? (status === "read" ? now : null)),
    readingSince:
      restoreReadingSince !== undefined
        ? restoreReadingSince
        : status === "unread"
          ? null
          : (before?.readingSince ?? (status === "reading" ? now : null)),
  };
}

/**
 * 先改界面、再落库：save 在同一篇论文的前一次写入之后执行，失败时界面退回库里的值，
 * 之后由调用方说明失败并给重试。
 */
async function saveInstantly(paperId: string, patch: InstantPatch, save: () => Promise<void>): Promise<void> {
  const edit = beginEdit(paperId, patch, shownPaper(useField.getState(), paperId));
  paintPapers(new Map([[paperId, patch]]));
  try {
    await edit.turn;
    await save();
    edit.saved();
  } catch (err) {
    paintPapers(new Map([[paperId, edit.failed()]]));
    throw err;
  }
}

/** 一批论文先改界面；save 整批落库，失败整批退回。 */
async function saveBatchInstantly(patches: Map<string, InstantPatch>, save: () => Promise<void>): Promise<void> {
  const state = useField.getState();
  const edits = new Map<string, InstantEdit>(
    [...patches].map(([id, patch]) => [id, beginEdit(id, patch, shownPaper(state, id))]),
  );
  paintPapers(patches);
  try {
    await Promise.all([...edits.values()].map((edit) => edit.turn));
    await save();
    edits.forEach((edit) => edit.saved());
  } catch (err) {
    paintPapers(new Map([...edits].map(([id, edit]) => [id, edit.failed()])));
    throw err;
  }
}

function nextStageHold(state: FieldState, paper: PaperDetail | null): FieldState["stageHold"] {
  if (paper && hasDraft(state, paper.id)) {
    if (state.stageHold?.paperId === paper.id) return state.stageHold;
    const onScreen = state.paper?.id === paper.id ? state.paper : paper;
    return { paperId: paper.id, prose: stageProseFrom(onScreen) };
  }
  if (state.stageHold && hasDraft(state, state.stageHold.paperId)) return state.stageHold;
  return null;
}

export {
  defaultNotePermit,
  noteWriteNeeded,
  partitionTitles,
  readingUndoPlan,
} from "./lib/readingHolds";
let searchTimer: ReturnType<typeof setTimeout> | null = null;
let searchWaiters: { resolve: () => void; reject: (err: unknown) => void }[] = [];

export const useField = create<FieldState>((set, get) => ({
  ready: false,
  error: null,
  flash: null,
  mode: "field",
  domains: [],
  selectedDomainId: null,
  papers: [],
  selectedPaperId: null,
  batchMode: false,
  checkedPaperIds: [],
  paper: null,
  archive: [],
  intake: [],
  importTargetDomainId: null,
  importFailures: listImportFailures(),
  importSummary: null,
  jobs: [],
  stats: { read: 0, total: 0, openSource: 0, queued: 0, running: 0 },
  search: "",
  searchCarried: false,
  archiveFilter: "all",
  archiveView: DEFAULT_ARCHIVE_VIEW,
  unread: [],
  deferredParses: deferredPaperIds(),
  settings: { version: 2, providers: [], usage: {} },
  mineru: DEFAULT_MINERU,
  biblio: DEFAULT_BIBLIO,
  backupRun: { phase: "idle" },
  settingsLoadError: { mineru: null, biblio: null, llm: null, secrets: null },
  lookupHint: null,
  lookupOutcome: null,
  mineruHealth: [],
  effectiveProvider: null,
  mineruProbing: false,
  mineruProbedAt: null,
  dialog: null,
  dialogPaperId: null,
  dialogPaperIds: [],
  pendingDraftJob: null,
  metaPreview: null,
  notePreview: null,
  drafts: loadDrafts(),
  stageHold: null,
  pendingReadingUndos: [],
  restorePreview: { phase: "idle" },
  pendingView: null,
  pendingPaperId: null,
  saveMarks: {},
  loadedView: null,
  viewError: null,
  jobsOpen: false,
  jobsPinned: false,
  highlightJobId: null,
  readPulse: 0,
  restoredSearchFor: null,
  restoreListTop: null,
  revealPaperId: null,
  systemFocus: null,
  settingsLeaveGuard: null,
  pendingMode: null,
  leaveGuardBypass: false,

  // 【通知唯一入口 / 日志唯一收口】flash 字段的唯一写入口就是本函数：写入镜像的同时
  // 桥接 toasts 层（评审裁定的收口层）——非 null 走 notify（emit / refresh 等事件与
  // 日志联动都在那里），null 沿用旧语义「立即关掉当前通知」清空整个堆叠。
  // 任何代码不得绕过 setFlash 直接 setState({flash})，也不得绕过 notify 另发通知——
  // 否则会出现「有弹窗、无日志」的盲区（store.test.ts 有零 IPC + 收口防回归用例）。
  setFlash: (flash) => {
    set({ flash });
    if (flash)
      notify(flash.tone, flash.text, {
        ...(flash.durationMs !== undefined ? { durationMs: flash.durationMs } : {}),
        ...(flash.action ? { action: flash.action } : {}),
        ...(flash.secondary ? { secondary: flash.secondary } : {}),
        ...(flash.key !== undefined ? { key: flash.key } : {}),
        ...(flash.progress ? { progress: true } : {}),
      });
    else dismissAll("manual");
  },
  setNoteDraft: (paperId, kind, value) => {
    const before = hasDraft(get(), paperId);
    const drafts = { ...get().drafts };
    const forPaper = { ...(drafts[paperId] ?? {}) };
    if (value === null) delete forPaper[kind];
    else forPaper[kind] = value;
    if (Object.keys(forPaper).length) drafts[paperId] = forPaper;
    else delete drafts[paperId];
    const after = Boolean(drafts[paperId] && Object.keys(drafts[paperId]!).length);
    let stageHold = get().stageHold;
    const onScreen = get().paper;
    if (!before && after && onScreen?.id === paperId && stageHold?.paperId !== paperId) {
      stageHold = { paperId, prose: stageProseFrom(onScreen) };
    }
    if (before && !after && stageHold?.paperId === paperId) stageHold = null;
    set({ drafts, stageHold });
    persistDrafts(drafts);
  },
  setJobsOpen: (open) => set({ jobsOpen: open }),
  setJobsPinned: (on) => set({ jobsPinned: on }),
  highlightJob: (jobId) => {
    set({ jobsOpen: true, highlightJobId: jobId });
  },

  clearRestoredSearchHint: () => set({ restoredSearchFor: null }),

  clearRestoreListTop: () => set({ restoreListTop: null }),
  clearRevealPaper: () => set({ revealPaperId: null }),

  openSystemCard: (anchor) => {
    const state = get();
    // 已在设置页时保留上一次的 returnTo（连续跳转不丢失「返回原论文」的锚点）。
    const returnTo =
      state.mode !== "system"
        ? { mode: state.mode, paperId: state.selectedPaperId }
        : (state.systemFocus?.returnTo ?? null);
    set({ mode: "system", systemFocus: { anchor, returnTo } });
    // 列表数据与设置页无关，刷新失败不影响跳转（测试环境无引擎）。
    get().refresh().catch(() => {});
  },

  clearSystemFocus: () => set({ systemFocus: null }),

  setSettingsLeaveGuard: (guard) => set({ settingsLeaveGuard: guard }),

  continuePendingMode: async () => {
    const target = get().pendingMode;
    // 一次性放行：保存 / 放弃由本动作负责，setMode 不再因表单仍标脏而二次拦截
    //（保存后 React 尚未重渲染，守卫读到的还是旧状态）。
    set({ pendingMode: null, leaveGuardBypass: true });
    try {
      if (target) await get().setMode(target);
    } finally {
      set({ leaveGuardBypass: false });
    }
  },

  cancelPendingMode: () => set({ pendingMode: null }),

  dequeueMineruPaper: (batchId, paperId) => {
    // 只移出这一批；库里状态写成 cancelled，重启或保存 MinerU 设置后不会被重新提交。
    void dequeueFromBatch(batchId, paperId)
      .then(() => get().refresh())
      .catch((err) => log.error("mineru", "移出队列写库失败", err));
  },

  openPaperFulltext: async (paperId) => {
    const paper = await repo.getPaper(paperId);
    if (!paper) return;
    try {
      if (paper.domainId) await get().selectDomain(paper.domainId);
      await get().selectPaper(paperId);
    } catch (err) {
      log.error("store", "打开论文全文失败", err);
      return;
    }
    // 等两帧让阅读页挂载后再展开「解析全文」折叠区（与 App.focusSearch 同一双 rAF 手法）。
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        document.getElementById("fulltext")?.setAttribute("open", "");
      }),
    );
  },

  stopMineruBatch: async (batchId) => {
    const kind = getActivity().batches.find((item) => item.id === batchId)?.kind;
    const { stopped, paperIds } = await stopBatchWithIds(batchId);
    await reloadAfterWrite();
    if (!kind) return;
    if (kind === "mineru") {
      log.info("mineru", `作业面板停止解析批次：${stopped} 篇不再写入`);
      // 受影响的论文仍列在批次卡的文字列表里；提示里给一键重新排队。
      get().setFlash({
        tone: "ok",
        text: mineruStopCopy(stopped),
        action: stopped
          ? { label: `重新排队 ${paperIds.length} 篇`, run: () => void get().retryMineruPapers(paperIds) }
          : undefined,
      });
    } else {
      log.info("llm", `作业面板停止 AI 补全批次：${stopped} 篇`);
      get().setFlash({ tone: "ok", text: `已停止补全，${stopped} 篇不再写入。` });
    }
  },

  /** 「仅停止未提交」：只移出还没轮到的排队论文，正在解析的一篇继续收尾（远端已在跑）。 */
  stopMineruBatchUnsubmitted: async (batchId) => {
    const kind = getActivity().batches.find((item) => item.id === batchId)?.kind;
    const { stopped, paperIds } = await stopBatchUnsubmitted(batchId);
    await reloadAfterWrite();
    if (!stopped) return;
    if (kind === "mineru") {
      log.info("mineru", `作业面板仅停止未提交：${stopped} 篇移出解析队列`);
      get().setFlash({
        tone: "ok",
        text: `已移出 ${stopped} 篇排队论文，正在解析的一篇继续收尾（远端任务不撤回）。`,
        action: { label: `重新排队 ${stopped} 篇`, run: () => void get().retryMineruPapers(paperIds) },
      });
    } else {
      log.info("llm", `作业面板仅停止未提交：${stopped} 篇移出补全队列`);
      get().setFlash({ tone: "ok", text: `已移出 ${stopped} 篇排队论文，正在补全的一篇继续。` });
    }
  },

  reorderQueue: (batchId, paperId, to) => {
    reorderBatch(batchId, paperId, to);
  },

  clearQueueRest: async (batchId) => {
    const kind = getActivity().batches.find((item) => item.id === batchId)?.kind;
    const removed = await clearBatchRest(batchId);
    await reloadAfterWrite();
    if (!removed) return;
    if (kind === "mineru") {
      log.info("mineru", `作业面板清空其余：${removed} 篇移出解析队列`);
      get().setFlash({ tone: "ok", text: `已移出 ${removed} 篇，保留下一篇继续解析。` });
    } else {
      log.info("llm", `作业面板清空其余：${removed} 篇移出补全队列`);
      get().setFlash({ tone: "ok", text: `已移出 ${removed} 篇，保留下一篇继续补全。` });
    }
  },

  pauseBatchAfterCurrent: (batchId) => {
    markPauseAfterCurrent(batchId);
    log.info("mineru", "作业面板：当前篇完成后暂停批次");
    get().setFlash({ tone: "ok", text: "将在当前一篇完成后暂停本批，剩余论文可稍后「继续本批」。" });
  },

  resumeHaltedBatch: async (batchId) => {
    const batch = getActivity().batches.find((item) => item.id === batchId);
    if (!batch || batch.state !== "halted") return;
    // 只恢复这批没跑完的：跳过已完成 / 已跳过 / 被用户移出的，失败与暂停的都续上。
    const unfinished = batch.paperIds.filter((id) => !batch.results[id] || batch.results[id] === "fail");
    if (!unfinished.length) {
      get().setFlash({ tone: "warn", text: "这一批没有待恢复的论文。" });
      return;
    }
    if (batch.kind === "mineru") {
      // 恢复前先测试解析源（「测试源后续跑」）：全部不可用就不空跑一轮失败。
      if (!get().mineru.configured) {
        get().setFlash({
          tone: "warn",
          text: "尚未启用任何 MinerU 解析源，无法恢复。可到设置页配置本地 / SSH / 官方 API。",
          action: { label: "去设置", run: () => get().openSystemCard("mineru") },
        });
        return;
      }
      const effective =
        get().effectiveProvider ?? pickProviderFromHealths(get().mineru.order, await get().probeMineru());
      if (!effective) {
        const detail = summarizeHealths(get().mineru.order, get().mineruHealth);
        get().setFlash({
          tone: "warn",
          text: detail
            ? `解析源测试未通过（${detail}），暂不恢复。可到设置页查看失败原因。`
            : "解析源测试未通过（本地 / SSH / 官方 API 均不可用），暂不恢复。可到设置页查看失败原因。",
          action: { label: "去设置", run: () => get().openSystemCard("mineru") },
        });
        return;
      }
      try {
        await cancelParses(unfinished);
        await repo.resetMineru(unfinished);
        await settleParseNotices();
        await reloadAfterWrite();
        get().setFlash({
          tone: "ok",
          text: `解析源测试通过（${providerLabel(effective)}），已恢复本批剩余 ${unfinished.length} 篇。`,
        });
        enqueueMineruBatch(mineruHost(), unfinished, true);
      } catch (err) {
        get().setFlash({ tone: "error", text: `恢复批次失败：${errText(err)}，数据未改动。` });
        throw err;
      }
      return;
    }
    // AI 补全批次：未完成的论文仍是「待补全」，重新排队（与回填同一队列）。
    if (!hasUsableProvider(get().settings)) {
      get().setFlash({
        tone: "warn",
        text: "尚未配置可用的 AI 服务，无法恢复补全。可到设置页添加提供商。",
        action: { label: "去设置", run: () => get().openSystemCard("llm") },
      });
      return;
    }
    resolveNotice("meta-paused");
    enqueueBackfill(mineruHost());
    get().setFlash({ tone: "ok", text: `已恢复补全，剩余论文重新排队（进度见作业面板）。` });
  },
  openDialog: (dialog, target) => {
    const state = get();
    const paperScoped =
      dialog === "edit-paper" ||
      dialog === "delete-paper" ||
      dialog === "move-paper" ||
      dialog === "confirm-meta" ||
      dialog === "confirm-notes" ||
      dialog === "ai-diff" ||
      dialog === "ai-preview" ||
      dialog === "ai-note-preview" ||
      dialog === "confirm-reparse";
    const checkedScoped =
      dialog === "delete-checked" ||
      dialog === "move-checked" ||
      dialog === "tag-checked" ||
      dialog === "compare-notes" ||
      dialog === "export-checked";
    set({
      dialog,
      dialogPaperId: paperScoped ? (typeof target === "string" ? target : state.paper?.id ?? state.selectedPaperId) : null,
      dialogPaperIds: checkedScoped ? (Array.isArray(target) ? [...target] : [...state.checkedPaperIds]) : [],
    });
  },
  closeDialog: () => {
    if (get().dialog === "restore-diff" && get().restorePreview.phase === "previewed") {
      void get().cancelRestore();
      return;
    }
    set({
      dialog: null,
      dialogPaperId: null,
      dialogPaperIds: [],
      pendingDraftJob: null,
      ...(get().dialog === "ai-preview" ? { metaPreview: null } : {}),
      ...(get().dialog === "ai-note-preview" ? { notePreview: null } : {}),
    });
  },

  init: async () => {
    try {
      await repo.init();
      const settingsLoadError: { mineru: string | null; biblio: string | null; llm: string | null; secrets: string | null } = {
        mineru: null,
        biblio: null,
        llm: null,
        secrets: null,
      };
      const fallback = <T,>(key: "mineru" | "biblio", value: T) => (err: unknown): T => {
        settingsLoadError[key] = err instanceof Error ? err.message : String(err);
        log.error(key === "mineru" ? "mineru" : "store", key === "mineru" ? "MinerU 设置读取失败，已显示默认值" : "文献库设置读取失败，已显示默认值", err);
        return value;
      };
      const [domains, llmLoaded, mineru, biblio] = await Promise.all([
        repo.listDomains(),
        readLlmSettings(),
        loadMineruSettings().catch(fallback("mineru", DEFAULT_MINERU)),
        loadBiblioSettings().catch(fallback("biblio", DEFAULT_BIBLIO)),
      ]);
      const settings = llmLoaded.settings;
      settingsLoadError.llm = llmLoaded.llmError;
      settingsLoadError.secrets = llmLoaded.secretsError;
      const selectedDomainId = domains[0]?.id ?? null;
      set({ domains, selectedDomainId, settings, mineru, biblio, settingsLoadError, ready: true, error: null, pendingView: "boot" });
      reportSettingsLoad(settingsLoadError);
      // 恢复上次归档筛选（开源档 + 领域/年份/排序视图），已删除的领域被剔除。
      get().applySavedArchiveView(domains);
      await get().refresh();
      // 探测不阻断 ready：浏览器预览直接返回 []，桌面端最多 20s，完成后异步更新状态条。
      void get().probeMineru();
      enqueueMineru(() => resumeMineru(mineruHost()));
    } catch (err) {
      // init 失败渲染整页「存储无法打开」（不走 flash），收口覆盖不到，须单独记日志。
      log.error("store", "存储初始化失败", err);
      set({
        error: err instanceof Error ? err.message : String(err),
        ready: true,
        pendingView: null,
      });
    }
  },

  refresh: async (options = {}) => {
    // Only the latest refresh may write: a slow earlier one (old search term,
    // previous domain/filter) must not overwrite newer results.
    const seq = ++refreshSeq;
    const state = get();
    const wanted = viewKeyOf(state);
    const pendingView = pendingViewOf(state, wanted);
    // 上一个领域的论文不留在新领域名下：换领域时先清空，界面据 pendingView 显示占位而不是「还没有论文」。
    if (pendingView !== state.pendingView) {
      set({ pendingView, ...(pendingView === "domain" ? { papers: [] } : {}) });
    }
    try {
      const [stats, jobs, domains] = await Promise.all([
        repo.stats(),
        repo.listJobs(),
        repo.listDomains(),
      ]);
      let papers: PaperListItem[] = [];
      if (state.selectedDomainId) {
        // tag:/domain:/year: 前缀走结构化检索（跨领域范围），普通词仍限本领域全文匹配。
        const structured = parseSearchQuery(state.search);
        if (hasStructuredQuery(state.search)) {
          papers = await repo.searchStructured(structured);
        } else {
          papers = await repo.listPapers(state.selectedDomainId, state.search);
        }
      }
      let archive = await repo.listArchive({
        search: state.mode === "archive" ? state.search : "",
        openSource: state.archiveFilter,
        // 范围开关只在归档页的搜索生效（其他页 search 为空，不会触发扩展匹配）；
        // 只在开启时才带键：默认调用的参数形状与既有语义/测试保持一致。
        ...(state.archiveView.searchNotes ? { searchNotes: true } : {}),
        ...(state.archiveView.searchFulltext ? { searchFulltext: true } : {}),
      });
      let intake = await repo.listIntake("");
      // 「接下来读」的搜索只筛它自己的列表，入库的待办不受影响。
      let unread =
        state.mode === "next" && state.search.trim() ? await repo.listIntake(state.search) : intake;
      unread = unread.filter((row) => row.readingStatus !== "read");
      // 选中只随用户意图变化：以「现在」的选中为准（不是开始时的快照），论文还在库里就保持，
      // 只是不在当前筛选结果里也不改选；只有被删除、或用户导航要求重选时才回落到第一篇。
      const epoch = selectionEpoch;
      const now = get();
      const list = currentList({ ...now, archive, unread, intake, papers, jobs });
      let selectedPaperId = now.selectedPaperId;
      let paper = selectedPaperId ? await repo.getPaper(selectedPaperId) : null;
      const outOfList = Boolean(selectedPaperId) && !list.some((p) => p.id === selectedPaperId);
      if (now.mode !== "system" && (!paper || (options.reselect && outOfList))) {
        selectedPaperId = list[0]?.id ?? null;
        paper = selectedPaperId ? await repo.getPaper(selectedPaperId) : null;
      }
      if (seq !== refreshSeq) return;
      const latest = get();
      // 还没存完的修改（阅读状态、标签、移动…）盖在刚读出来的旧值上。
      if (hasPendingEdits()) {
        const field = !hasStructuredQuery(state.search);
        papers = papers
          .map((row) => withPending(row, domains))
          .filter((row) => !field || row.domainId === state.selectedDomainId);
        archive = archive.map((row) => withPending(row, domains));
        intake = intake.map((row) => withPending(row, domains));
        unread = unread.map((row) => withPending(row, domains));
        if (paper) paper = withPending(paper, domains);
      }
      // 勾选集向当前列表裁剪（以现在的勾选为准，刷新期间取消的勾选不会被勾回来）。
      const visible = currentList({ ...latest, archive, unread, intake, papers, jobs });
      const checkedPaperIds = latest.checkedPaperIds.filter((id) => visible.some((p) => p.id === id));
      if (epoch !== selectionEpoch) {
        // 刷新期间用户点了别的论文：列表照常更新，选中与详情以用户的选择为准。
        set({ stats, jobs, domains, papers, archive, intake, unread, checkedPaperIds, pendingView: null, loadedView: wanted, viewError: null });
        return;
      }
      set({
        stats,
        jobs,
        domains,
        papers,
        archive,
        intake,
        unread,
        selectedPaperId,
        paper,
        checkedPaperIds,
        stageHold: nextStageHold(latest, paper),
        pendingView: null,
        loadedView: wanted,
        viewError: null,
      });
    } catch (err) {
      // 只有最近一次读取失败才算失败；眼前的内容本来就是最新的（后台刷新）时不打扰。
      if (seq === refreshSeq) set({ pendingView: null, ...(pendingView ? { viewError: errText(err) } : {}) });
      throw err;
    }
  },

  setMode: async (mode) => {
    // 设置页有未保存修改时先拦下：记录目标模式，由设置页的「保存/放弃/留在此页」三选处理。
    // continuePendingMode 会先清掉 pendingMode 再回调本函数，不会被这里二次拦截。
    const state = get();
    if (
      state.mode === "system" &&
      mode !== "system" &&
      state.pendingMode === null &&
      !state.leaveGuardBypass &&
      state.settingsLeaveGuard?.()
    ) {
      set({ pendingMode: mode });
      return;
    }
    set({ mode });
    await get().refresh({ reselect: true });
  },

  setImportTargetDomainId: (id) => set({ importTargetDomainId: id }),

  dismissImportSummary: () => set({ importSummary: null }),

  removeImportFailure: (path) => {
    dropImportFailure(path);
    set({ importFailures: listImportFailures() });
  },

  retryImportFailures: async (paths) => {
    const all = get().importFailures;
    const targets = paths ? all.filter((entry) => paths.includes(entry.path)) : all;
    if (!targets.length) {
      get().setFlash({ tone: "warn", text: "没有待重试的导入失败文件。" });
      return;
    }
    // 按原目标领域分组重跑：失败清单记着当时要导入到哪，重试不改道。
    const byDomain = new Map<string, string[]>();
    for (const entry of targets) {
      const list = byDomain.get(entry.domainId) ?? [];
      list.push(entry.path);
      byDomain.set(entry.domainId, list);
    }
    for (const [domainId, group] of byDomain) {
      try {
        await get().importPdfs(group, undefined, domainId);
      } catch (err) {
        // importPdfs 内部已逐文件记失败与通知；这里兜住整组异常继续下一组。
        log.error("store", "重试导入失败", err);
      }
    }
  },

  selectDomain: async (id) => {
    // 每个领域独立记住搜索、选中论文与列表位置：离开时保存，进入时恢复（现场感不被打断）。
    const prev = get();
    if (prev.mode === "field" && prev.selectedDomainId) {
      saveDomainSpot(prev.selectedDomainId, {
        search: prev.search,
        paperId: prev.selectedPaperId,
        listTop: typeof document === "undefined" ? 0 : document.querySelector(".ef-paper-list")?.scrollTop ?? 0,
        at: Date.now(),
      });
    }
    const spot = id ? domainSpotOf(id) : undefined;
    try {
      selectionEpoch += 1;
      // 切领域 = 恢复目标领域自己的现场：搜索词取自该领域记忆（没有则清空），
      // 旧词不再残留，残留横幅（searchCarried）在此路径恒不亮，字段留给其余路径。
      set({
        selectedDomainId: id,
        selectedPaperId: null,
        paper: null,
        mode: "field",
        dialog: null,
        dialogPaperId: null,
        dialogPaperIds: [],
        // 目标领域自己的搜索词（没有则清空，不沿用离开领域的条件）。
        search: spot?.search ?? "",
        restoredSearchFor: spot?.search ? id : null,
        restoreListTop: spot && spot.listTop > 0 ? { domainId: id!, top: spot.listTop } : null,
        searchCarried: false,
        // 切换领域后导入目标重新跟随新选中的领域（此前的显式改选不再延续）。
        importTargetDomainId: null,
      });
      // 最近使用置顶（领域切换对话框）：切换成功路径才记，失败不污染记录。
      if (id) recordDomainVisit(id);
      await get().refresh();
      // 恢复上次选中的论文：仍在本领域列表中时才生效，被删/被移走则回落第一篇。
      if (spot?.paperId && get().papers.some((paper) => paper.id === spot.paperId)) {
        await get().selectPaper(spot.paperId);
      }
    } catch (err) {
      get().setFlash({ tone: "error", text: `切换领域失败：${errText(err)}，数据未改动。` });
      throw err;
    }
  },

  selectPaper: async (id) => {
    // 每次选择都换一个序号：慢的旧请求与在途的 refresh 都不能把选中改回去。
    const epoch = ++selectionEpoch;
    set({ selectedPaperId: id, stageHold: null, pendingPaperId: id === get().paper?.id ? null : id });
    let loaded: PaperDetail | null;
    try {
      loaded = id ? await repo.getPaper(id) : null;
    } catch (err) {
      // 没读到就回到还开着的那一篇：列表选中与正文保持一致，也不停在骨架上。
      if (epoch === selectionEpoch) {
        set({ selectedPaperId: get().paper?.id ?? null, pendingPaperId: null });
        get().setFlash({ tone: "error", text: `没能打开这篇论文：${errText(err)}` });
      }
      throw err;
    }
    if (epoch !== selectionEpoch) return;
    const paper = loaded ? withPending(loaded, get().domains) : null;
    set({ selectedPaperId: id, paper, stageHold: null, pendingPaperId: null });
    if (paper && get().mode === "field") {
      set({ selectedDomainId: paper.domainId });
      rememberDomainSpotPartial(get(), { paperId: paper.id });
    }
  },

  setSearch: (value) => {
    // The input shows `value` at once; the query runs SEARCH_DEBOUNCE_MS after
    // the last keystroke. Every caller's promise settles when that refresh does.
    // 用户主动输入（或清空）即解除「切领域残留」横幅，并写入当前领域的搜索记忆。
    set({ search: value, searchCarried: false });
    rememberDomainSpotPartial(get(), { search: value });
    if (searchTimer) clearTimeout(searchTimer);
    // Clearing the box restores the full list at once; there is nothing to debounce.
    const delay = value.trim() === "" ? 0 : SEARCH_DEBOUNCE_MS;
    return new Promise<void>((resolve, reject) => {
      searchWaiters.push({ resolve, reject });
      searchTimer = setTimeout(() => {
        searchTimer = null;
        const waiters = searchWaiters;
        searchWaiters = [];
        get()
          .refresh()
          .then(
            () => waiters.forEach((w) => w.resolve()),
            (err) => waiters.forEach((w) => w.reject(err)),
          );
      }, delay);
    });
  },

  setArchiveFilter: async (value) => {
    set({ archiveFilter: value });
    saveArchivePrefs(get());
    await get().refresh({ reselect: true });
  },

  setArchiveView: (patch) => {
    set({ archiveView: { ...get().archiveView, ...patch } });
    saveArchivePrefs(get());
  },


  deferParse: (paperId) => set({ deferredParses: deferPaper(paperId) }),

  parsePapers: async (paperIds) => {
    for (const id of paperIds) undeferPaper(id);
    set({ deferredParses: deferredPaperIds() });
    await get().retryMineruPapers(paperIds);
  },

  applySavedArchiveView: (domains) => {
    const prefs = loadArchivePrefs();
    if (!prefs) return;
    // 记住的领域可能已被删除：对照当前领域表剔除，避免恢复出一个永远空白的筛选。
    const domainId =
      prefs.view.domainId && (!domains || domains.some((d) => d.id === prefs.view.domainId))
        ? prefs.view.domainId
        : null;
    set({ archiveFilter: prefs.openSource, archiveView: { ...prefs.view, domainId } });
  },

  createDomain: async (input) => {
    // 只有名称必填；短码留空时由 repo 自动生成（D-01 递增）。
    if (!input.name.trim()) {
      throw new Error("领域名称必填");
    }
    const domain = await repo.createDomain(input);
    set({ dialog: null, selectedDomainId: domain.id, mode: "field" });
    await reloadAfterWrite();
    // 新建领域的下一步直接挂在 toast 上：顺手把第一篇论文加进来。
    get().setFlash({
      tone: "ok",
      text: `已创建领域「${domain.name}」。`,
      action: { label: "添加第一篇论文", run: () => useField.getState().openDialog("paper") },
    });
  },

  updateDomain: async (input) => {
    const id = get().selectedDomainId;
    if (!id) return;
    if (!input.name.trim()) {
      throw new Error("领域名称必填");
    }
    await repo.updateDomain(id, input);
    set({ dialog: null });
    await reloadAfterWrite();
  },

  applyDomainOrder: async (orderedIds) => {
    if (!orderedIds.length) return;
    // 先按新顺序重排（⌘1-9 与下拉同步跟随），再落库；失败退回上一次存成的顺序。
    const seq = ++domainOrderSeq;
    domainOrderSaved ??= get().domains.map((domain) => domain.id);
    set({ domains: sortDomains(get().domains, orderedIds) });
    setSaveMark("order", { phase: "saving" });
    const turn = domainOrderTail;
    let release = () => {};
    domainOrderTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await turn;
      await repo.reorderDomains(orderedIds);
      domainOrderSaved = orderedIds;
      if (seq === domainOrderSeq) setSaveMark("order", { phase: "saved" });
    } catch (err) {
      if (seq === domainOrderSeq) {
        set({ domains: sortDomains(get().domains, domainOrderSaved ?? []) });
        setSaveMark("order", {
          phase: "failed",
          reason: errText(err),
          retry: () => void get().applyDomainOrder(orderedIds).catch(() => {}),
        });
      }
      throw err;
    } finally {
      if (seq === domainOrderSeq) domainOrderSaved = null;
      release();
    }
  },

  deleteDomain: async () => {
    const id = get().selectedDomainId;
    if (!id) return;
    try {
      // 名字以库为准（状态里的 domains 可能尚未刷新），只用于提示与撤销文案。
      let domainRow: { name?: string } | null = null;
      try {
        domainRow = (await repo.getDomain?.(id)) ?? null;
      } catch {
        domainRow = null;
      }
      const domainName = get().domains.find((d) => d.id === id)?.name ?? domainRow?.name ?? "";
      // 先取消这些论文的在途作业并移出排队，免得轮询在论文删掉后还占着队列、扣着配额。
      const paperIds = await repo.paperIdsInDomain(id);
      await forgetPapers(paperIds);
      const priorDrafts = Object.fromEntries(
        paperIds.map((paperId) => [paperId, get().drafts[paperId]]).filter(([, value]) => value),
      ) as DeleteUndoEntry["drafts"];
      // 删除前先存整域快照进回收站（30 天内可恢复，见 repo.trashDomain）。
      let trashed: Awaited<ReturnType<typeof repo.trashDomain>> = null;
      if (paperIds.length) trashed = await repo.trashDomain(id);
      // 限时撤销：删除前的应用层快照（领域行 + 论文/笔记/解析/关联/作业），失败则本次不可撤销。
      const entry = await snapshotForUndo(() => repo.snapshotDomainForUndo?.(id, domainName));
      let undoId: string | null = null;
      await repo.deleteDomain(id);
      const domains = await repo.listDomains();
      set({ selectedDomainId: domains[0]?.id ?? null, dialog: null, selectedPaperId: null, paper: null, importTargetDomainId: null });
      if (entry) {
        entry.drafts = priorDrafts;
        undoId = saveDeleteUndo(entry);
      }
      await reloadAfterWrite();
      const kept = trashed ? "，回收站保留 30 天" : "";
      get().setFlash(
        deletedFlash(`已删除领域「${domainName}」${paperIds.length ? `与 ${paperIds.length} 篇论文` : ""}${kept}。`, undoId),
      );
    } catch (err) {
      get().setFlash({ tone: "error", text: `删除领域失败：${errText(err)}，数据未改动。` });
      throw err;
    }
  },

  previewDomainMerge: async (fromDomainId, intoDomainId) => {
    if (!fromDomainId || fromDomainId === intoDomainId) return null;
    return repo.mergePreview(fromDomainId, intoDomainId);
  },

  mergeDomains: async (fromDomainId, intoDomainId) => {
    if (!fromDomainId || fromDomainId === intoDomainId) return;
    try {
      // 与删除域同一口径：先取消在途作业，再整体迁移并删除来源域。
      await forgetPapers(await repo.paperIdsInDomain(fromDomainId));
      const undo = await repo.mergeDomains(fromDomainId, intoDomainId);
      const moved = undo.paperIds.length;
      const domains = await repo.listDomains();
      const target = domains.find((domain) => domain.id === intoDomainId);
      selectionEpoch += 1;
      const wasSelected = get().selectedDomainId === fromDomainId;
      set({
        domains,
        dialog: null,
        ...(wasSelected ? { selectedDomainId: intoDomainId, selectedPaperId: null, paper: null } : {}),
      });
      await reloadAfterWrite();
      get().setFlash({
        tone: "ok",
        text: target
          ? `已把 ${moved} 篇论文并入「${target.name}」，来源领域已删除。`
          : `已并入 ${moved} 篇论文，来源领域已删除。`,
        key: `merge:${fromDomainId}`,
        durationMs: MOVE_UNDO_TOAST_MS,
        action: { label: "撤销", run: () => void undoMerge(undo, wasSelected) },
      });
    } catch (err) {
      get().setFlash({ tone: "error", text: `合并领域失败：${errText(err)}，数据未改动。` });
      throw err;
    }
  },

  /** 回收站：列出 30 天内删除的领域（设置页展示剩余天数与论文数）。 */
  listTrashedDomains: async () => repo.listTrashedDomains(),

  /** 回收站恢复：整域论文/笔记/作者/解析全文一并找回。 */
  restoreTrashedDomain: async (id) => {
    try {
      const papers = await repo.restoreTrashedDomain(id);
      retireDeleteUndo();
      await reloadAfterWrite();
      get().setFlash({ tone: "ok", text: `已从回收站恢复领域，找回 ${papers} 篇论文。` });
    } catch (err) {
      get().setFlash({ tone: "error", text: `恢复失败：${errText(err)}，数据未改动。` });
      throw err;
    }
  },

  listTrashedPapers: async () => repo.listTrashedPapers(),

  restoreTrashedPapers: async (ids) => {
    try {
      const count = await repo.restoreTrashedPapers(ids);
      retireDeleteUndo();
      await reloadAfterWrite();
      get().setFlash({ tone: "ok", text: `已从回收站恢复 ${count} 篇论文。` });
    } catch (err) {
      get().setFlash({ tone: "error", text: `恢复失败：${errText(err)}，数据未改动。` });
      throw err;
    }
  },

  purgeTrashedPapers: async (ids) => {
    await repo.purgeTrashedPapers(ids);
    retireDeleteUndo();
    get().setFlash({ tone: "ok", text: `已彻底删除 ${ids.length} 篇论文。` });
  },

  /** 回收站彻底删除：快照不可再恢复（二次确认在设置页）。 */
  purgeTrashedDomain: async (id) => {
    await repo.purgeTrashedDomain(id);
    retireDeleteUndo();
    get().setFlash({ tone: "ok", text: "已彻底删除这个领域。" });
  },

  importPdfs: async (paths, onProgress, targetDomainId, options) => {
    const domainId = targetDomainId ?? get().selectedDomainId;
    if (!domainId) throw new Error("请先选择一个领域，再导入 PDF。");
    const unique = [...new Set(paths.map((path) => path.trim()).filter(Boolean))];
    if (!unique.length) throw new Error("请选择至少一个 PDF");
    return get().importPdfsPerFile(
      unique.map((path) => ({ path, domainId })),
      onProgress,
      options,
    );
  },

  importPdfsPerFile: async (entries, onProgress, options) => {
    // 同一路径只导一次（按首次出现的目标领域）；没带领域的条目按失败记账，不静默丢弃。
    const byPath = new Map<string, ImportFileEntry>();
    const failed: ImportOutcome["failed"] = [];
    // 从入库页发起的导入留在入库页（不自动切回领域视图丢失处理语境）。
    const fromIntake = get().mode === "intake";
    for (const entry of entries) {
      const path = entry.path.trim();
      if (!path || byPath.has(path)) continue;
      if (!entry.domainId) {
        failed.push({
          name: path.split(/[/\\]/).pop() ?? path,
          path,
          domainId: "",
          message: "未指定目标领域",
        });
        continue;
      }
      byPath.set(path, { path, domainId: entry.domainId });
    }
    const queue = [...byPath.values()];
    if (!queue.length && !failed.length) throw new Error("请选择至少一个 PDF");
    importSeq += 1;
    const toastKey = `import:${importSeq}`;
    // 停止 = 当前这篇导完就停：已经入库的留下，剩下的不再导。
    let stopRequested = false;
    const task = startTask({
      kind: "import",
      title: "正在导入 PDF",
      total: queue.length,
      cancel: { label: "停止导入", run: () => (stopRequested = true) },
    });
    let inDialog = false;
    try {
      // 逐篇入库以回报真实进度（n/总数 · 当前文件）；单篇失败不中断整批。
      const created: PaperListItem["id"][] = [];
      let firstDomainId: string | null = null;
      const settled: string[] = [];
      let skippedCount = 0;
      let done = 0;
      for (const entry of queue) {
        const name = entry.path.split(/[/\\]/).pop() ?? entry.path;
        if (stopRequested) break;
        // 同一份进度：导入对话框开着时显示在对话框里，关掉后在右下角的进度卡。
        task.update({ detail: name });
        try {
          const result = await repo.importLocalPdfs(entry.domainId, [entry.path]);
          for (const paper of result.created) created.push(paper.id);
          if (result.created.length) firstDomainId ??= entry.domainId;
          skippedCount += result.skipped.length;
          // 成功入库与确认重复都算落定：从失败清单（如有）移出。
          settled.push(entry.path);
        } catch (err) {
          failed.push({ name, path: entry.path, domainId: entry.domainId, message: errText(err) });
        }
        done += 1;
        task.update({ done });
        onProgress?.(done, queue.length, name);
      }
      task.dropCancel();
      const left = queue.length - done;
      // 失败清单持久化（同路径覆盖，按各自目标领域记账）：toast 的重试入口会消失，
      // 这份清单长期留在 INTAKE。
      if (failed.length) {
        recordImportFailures(
          failed
            .filter((f) => f.domainId)
            .map((f) => ({
              path: f.path,
              name: f.name,
              domainId: f.domainId,
              message: shortReason(f.message),
              at: Date.now(),
            })),
        );
      }
      if (settled.length) resolveImportFailures(settled);
      set({ importFailures: listImportFailures() });
      // 批量小结卡：多文件或含失败时记录（单篇成功不打扰，仍走既有 toast）；
      // 常驻到用户关闭——大批量导入后不必翻日志才知道谁失败了。
      // 从入库页发起的不记：没进来的文件就列在那一页。
      if (!fromIntake && (queue.length > 1 || failed.length)) {
        set({ importSummary: { created: created.length, skipped: skippedCount, failed, at: Date.now() } });
      }
      // 只关导入对话框本身：长时间导入期间用户打开的其他对话框不被顺手关掉。
      inDialog = get().dialog === "paper";
      if (inDialog) set({ dialog: null });
      // 入库发起：留在入库页，不打断正在核对的那篇；其他页面发起：到阅读页选中新导入的第一篇。
      if (!fromIntake) {
        if (created[0]) selectionEpoch += 1;
        // 第一篇进了别的领域：列表跟着换过去，不让左边的列表和右边的论文分属两个领域。
        const elsewhere = firstDomainId !== null && firstDomainId !== get().selectedDomainId;
        set({
          selectedPaperId: created[0] ?? get().selectedPaperId,
          mode: "field",
          ...(elsewhere ? { selectedDomainId: firstDomainId, papers: [], search: "", importTargetDomainId: null } : {}),
        });
      }
      await reloadAfterWrite();
      for (const f of failed) log.warn("store", `PDF 导入失败：${f.name}`, f.message);
      // 一次导入只出一条短结果。失败原因与重试在导入小结卡和入库页「导入待重试」，不塞进通知。
      const report = async (tone: Flash["tone"], tail: string, action?: ToastAction) => {
        const counts = [
          created.length ? `已导入 ${created.length} 篇` : "",
          skippedCount ? `跳过 ${skippedCount} 篇已在库中` : "",
          failed.length ? `${failed.length} 篇失败` : "",
          left ? `停止后有 ${left} 篇没有导入` : "",
        ].filter(Boolean);
        const viewFailures =
          failed.length && !fromIntake ? { label: "查看", run: () => void get().setMode("intake") } : undefined;
        const chosen = viewFailures ?? action;
        await finishTask(
          task,
          {
            tone: failed.length ? (created.length ? "warn" : "error") : tone,
            text: `${counts.join("，")}${tail}。`,
            key: toastKey,
            ...(chosen ? { action: chosen } : {}),
          },
          inDialog,
        );
      };
      const outcome: ImportOutcome = { created: created.length, skipped: skippedCount, failed };
      // 入库语境下的可选动作：直接开始读第一篇（进入所属领域的阅读页）。
      const readFirstAction = fromIntake && created[0]
        ? {
            label: "开始阅读第一篇",
            run: () => {
              void get()
                .openPaperFulltext(created[0]!)
                .catch((err) => get().setFlash({ tone: "error", text: `打开论文失败：${errText(err)}` }));
            },
          }
        : undefined;
      // 没有解析就没人替换文件名标题：直接带去核对。
      const reviewAction = fromIntake
        ? readFirstAction
        : { label: `去核对 ${created.length} 篇`, run: () => void get().setMode("intake") };
      if (!created.length) {
        if (failed.length || left) await report(failed.length ? "error" : "warn", "");
        else await finishTask(task, { tone: "warn", text: "这些 PDF 已在库中。", key: toastKey }, inDialog);
        return outcome;
      }
      // 「只入库」：不提交解析也不占用解析源判断，论文留在待解析队列，随时可续跑。
      if ((options?.mode ?? "parse-meta") === "library") {
        await report("ok", "，未提交解析", reviewAction);
        return outcome;
      }
      // 生效源判断：探测结果可能过期，无结果时先重探一次再下结论。
      let effective = get().effectiveProvider;
      if (!effective && get().mineru.configured) {
        effective = pickProviderFromHealths(get().mineru.order, await get().probeMineru());
      }
      if (!effective) {
        await report(
          "warn",
          "。当前没有可用的 MinerU 解析源，论文已入库但未解析",
          reviewAction,
        );
        return outcome;
      }
      const saying = report(
        "ok",
        `，正在用${providerLabel(effective)}解析`,
        readFirstAction,
      );
      // 「入库并解析」：解析完不自动排队 AI 补全（host.autoMeta=false）；其余模式与既有流程一致。
      enqueueMineruBatch(mineruHost(options?.mode === "parse" ? false : undefined), created, false);
      await saying;
      return outcome;
    } catch (err) {
      await finishTask(task, { tone: "error", text: `导入失败：${errText(err)}，数据未改动。`, key: toastKey }, inDialog);
      throw err;
    }
  },

  createManualPaper: async (input) => {
    // 与 PDF 导入同一个目标：对话框顶部「将导入到」选的领域，没选过就是当前领域。
    const domainId = get().importTargetDomainId ?? get().selectedDomainId;
    if (!domainId) throw new Error("请先选择一个领域，再创建论文。");
    const title = input.title.trim();
    if (!title) throw new Error("标题必填");
    try {
      // 全角冒号、doi.org 链接等写法在入库前规整；认不出的保留原文，查询端会安全地忽略。
      const arxivId = input.arxivId?.trim() ? normalizeArxivId(input.arxivId) ?? input.arxivId.trim() : input.arxivId;
      const doi = input.doi?.trim() ? normalizeDoi(input.doi) ?? input.doi.trim() : input.doi;
      const pdf = input.pdfPath?.trim() ? await repo.adoptManualPdf(input.pdfPath.trim()) : null;
      const paper = await repo.createPaper({
        domainId,
        title,
        pdfPath: pdf?.libraryPath,
        pdfOriginalPath: pdf?.originalPath,
        arxivId,
        doi,
        userOwned: true,
      });
      const elsewhere = domainId !== get().selectedDomainId;
      selectionEpoch += 1;
      set({
        dialog: null,
        selectedPaperId: paper.id,
        mode: "field",
        ...(elsewhere ? { selectedDomainId: domainId, papers: [], search: "", importTargetDomainId: null } : {}),
      });
      await reloadAfterWrite();
      // arXiv / DOI / title lookup runs even when there is no PDF and no API key.
      void lookupNewPaper(
        paper.id,
        paper.pdfPath ? `已创建「${title}」，正在查询文献库并安排解析。` : `已创建「${title}」，正在查询文献库。`,
        !paper.pdfPath,
      );
      if (paper.pdfPath) enqueueMineruBatch(mineruHost(), [paper.id], false);
    } catch (err) {
      get().setFlash({ tone: "error", text: `创建论文失败：${errText(err)}，数据未改动。` });
      throw err;
    }
  },

  createQuickEntry: async (raw) => {
    const domainId = get().selectedDomainId;
    if (!domainId) throw new Error("请先选择一个领域，再建档。");
    const text = raw.trim();
    if (!text) throw new Error("先粘贴 arXiv 链接、DOI，或直接输入论文标题。");
    try {
      // 全角冒号、doi.org 链接等写法在入库前规整；认不出的当标题用。
      const arxivId = normalizeArxivId(text);
      const doi = arxivId ? null : normalizeDoi(text);
      if (!arxivId && !doi && text.length > 200) {
        throw new Error("这段内容既不是 arXiv 链接也不是 DOI；作为标题请控制在 200 字以内。");
      }
      // 标识符建档不写标题（「未命名论文」无来源标记），文献库查到后可替换成正式标题。
      const paper = await repo.createPaper({
        domainId,
        ...(arxivId ? { arxivId } : {}),
        ...(doi ? { doi } : {}),
        ...(!arxivId && !doi ? { title: text, userOwned: true } : {}),
      });
      selectionEpoch += 1;
      set({ selectedPaperId: paper.id, mode: "field" });
      await reloadAfterWrite();
      // 与手动建档同链路：标识符建档即查文献库（无 AI Key 也查），模型部分交给配置决定。
      void lookupNewPaper(
        paper.id,
        arxivId
          ? `已按 arXiv:${arxivId} 建档，正在查询文献库补全标题与信息。`
          : doi
            ? `已按 DOI ${doi} 建档，正在查询文献库补全标题与信息。`
            : `已创建「${text}」，正在查询文献库。`,
        true,
      );
    } catch (err) {
      get().setFlash({ tone: "error", text: `快速建档失败：${errText(err)}，数据未改动。` });
      throw err;
    }
  },

  attachPdfToPaper: async (paperId, path) => {
    const target = path.trim();
    if (!target) return;
    try {
      // 先复制进文库（已在库中的原路径会在这里被拦下），再挂给目标论文。
      const adopted = await repo.adoptManualPdf(target);
      const result = await repo.attachPdfToPaper(paperId, adopted);
      if (result === "has-pdf") {
        get().setFlash({ tone: "warn", text: "这篇论文已有关联 PDF，未替换。可先在编辑里确认原有文件。" });
        return;
      }
      await reloadAfterWrite();
      const paper = await repo.getPaper(paperId);
      const name = paper?.titleZh || paper?.title || "这篇论文";
      // 与导入同口径：有可用解析源就直接排队解析；没有就留待解析队列。
      let effective = get().effectiveProvider;
      if (!effective && get().mineru.configured) {
        effective = pickProviderFromHealths(get().mineru.order, await get().probeMineru());
      }
      if (effective) {
        get().setFlash({ tone: "ok", text: `已把文件补充到「${name}」，正在用${providerLabel(effective)}解析。` });
        enqueueMineruBatch(mineruHost(), [paperId], false);
      } else {
        get().setFlash({
          tone: "ok",
          text: `已把文件补充到「${name}」。当前没有可用的解析源，稍后可在入库页解析。`,
        });
      }
    } catch (err) {
      get().setFlash({ tone: "error", text: `补充文件失败：${errText(err)}，数据未改动。` });
      throw err;
    }
  },

  retryMineru: async (paperId) => {
    // 已有解析全文时先确认：重新解析会作废本轮成果并重新提交（可能重复计入官方 API
    // 页数额度）。旧版全文保留、完成后可对照——确认对话框见 Dialogs 的 ConfirmReparseDialog。
    const current = get().paper?.id === paperId ? get().paper : await repo.getPaper(paperId);
    if (current?.parsedMarkdown.trim()) {
      set({ dialog: "confirm-reparse", dialogPaperId: paperId });
      return;
    }
    await get().submitMineruRetry(paperId);
  },

  /** 「确认重新解析」对话框的放行入口：走原本的取消旧轮 → 重置 → 强制重提流程。 */
  confirmReparse: async () => {
    const paperId = get().dialogPaperId;
    if (!paperId) return;
    set({ dialog: null, dialogPaperId: null });
    await get().submitMineruRetry(paperId);
  },

  submitMineruRetry: async (paperId, overrides) => {
    // 单篇覆盖：临时指定源（本轮一次性，不改全局默认）。指定源时跳过回退探测，
    // 但该源必须已启用；页码范围覆盖同样只作用本轮（沿用全局档位：桌面端按设置取值）。
    let providerOverride: "local" | "ssh" | "api" | undefined;
    if (overrides?.provider) {
      const mineru = get().mineru;
      const enabled =
        overrides.provider === "local"
          ? mineru.local.enabled
          : overrides.provider === "ssh"
            ? mineru.ssh.enabled
            : mineru.api.hasToken;
      if (!enabled) {
        get().setFlash({
          tone: "warn",
          text: `所选解析源（${providerLabel(overrides.provider)}）未启用：可先到设置页启用，或改用「自动选择」。`,
          action: { label: "去设置", run: () => get().openSystemCard("mineru") },
        });
        return;
      }
      providerOverride = overrides.provider;
    } else {
      // 探测结果可能过期：无生效源时先重探一次再下结论。
      if (!get().effectiveProvider) await get().probeMineru();
      if (!get().effectiveProvider) {
        const detail = summarizeHealths(get().mineru.order, get().mineruHealth);
        get().setFlash({
          tone: "warn",
          text: detail
            ? `当前没有可用的 MinerU 解析源（${detail}）。可到设置页查看失败原因。`
            : "当前没有可用的 MinerU 解析源（本地 / SSH / 官方 API 均未通过探测），可到设置页配置或查看失败原因。",
          action: { label: "去设置", run: () => get().openSystemCard("mineru") },
        });
        return;
      }
    }
    try {
      // 跨源切换唯一入口：先取消旧的一轮，再重置 docRef/parseIds/provider 并收回所有权，
      // 以 force 重新提交（覆盖源时直接指定 provider，单篇一次性）。旧的一轮之后写什么都不生效。
      // 重置会清掉 mineru_provider：有旧全文时先把「旧版 + 上次用的源」快照存到本机，
      // 新结果完成后界面给两版对照（mineruRun 完成时补新版权重，失败时作废快照）。
      const before = await repo.getPaper(paperId);
      const hadFulltext = Boolean(before?.parsedMarkdown.trim());
      if (hadFulltext) {
        saveReparseSnapshot({ paperId, markdown: before!.parsedMarkdown, provider: before!.mineruProvider });
      }
      await cancelParses([paperId]);
      await repo.resetMineru([paperId]);
      await settleParseNotices();
      await reloadAfterWrite();
      const via = providerOverride ? `（指定${providerLabel(providerOverride)}）` : "";
      get().setFlash({
        tone: "ok",
        text: hadFulltext
          ? `已重新提交解析${via}。完成后解析全文顶部可对照新旧两版。`
          : `已将这篇论文发送到 MinerU 解析${via}。`,
      });
      enqueueMineruBatch(
        providerOverride || overrides?.pageRange
          ? {
              ...mineruHost(),
              ...(providerOverride ? { submitProvider: providerOverride } : {}),
              ...(overrides?.pageRange ? { submitPageRange: overrides.pageRange } : {}),
            }
          : mineruHost(),
        [paperId],
        true,
      );
    } catch (err) {
      get().setFlash({ tone: "error", text: `重新解析失败：${errText(err)}，数据未改动。` });
      throw err;
    }
  },

  retryFailedMineru: async () => {
    let failedIds: string[] = [];
    try {
      failedIds = await repo.listFailedMineru();
    } catch (err) {
      get().setFlash({ tone: "error", text: `读取失败列表出错：${errText(err)}，数据未改动。` });
      throw err;
    }
    if (!failedIds.length) {
      get().setFlash({ tone: "warn", text: "没有解析失败的论文。" });
      return;
    }
    await get().retryMineruPapers(failedIds);
  },

  retryMineruPapers: async (paperIds) => {
    const ids = [...new Set(paperIds)].filter(Boolean);
    if (!ids.length) return;
    if (!get().mineru.configured) {
      get().setFlash({
        tone: "warn",
        text: "尚未启用任何 MinerU 解析源。可到设置页配置本地 / SSH / 官方 API。",
        action: { label: "去设置", run: () => get().openSystemCard("mineru") },
      });
      return;
    }
    try {
      // 与单篇重试同构：重置解析状态后重新提交；连续失败由批次熔断兜底提示。
      // 已有全文的论文同样先快照旧版（重置会清 provider，逐篇读出后再重置）。
      for (const id of ids) {
        const before = await repo.getPaper(id);
        if (before?.parsedMarkdown.trim()) {
          saveReparseSnapshot({ paperId: id, markdown: before.parsedMarkdown, provider: before.mineruProvider });
        }
      }
      await cancelParses(ids);
      await repo.resetMineru(ids);
      await settleParseNotices();
      await reloadAfterWrite();
      get().setFlash({ tone: "ok", text: `已将 ${ids.length} 篇重新发送到 MinerU 解析。` });
      enqueueMineruBatch(mineruHost(), ids, true);
    } catch (err) {
      get().setFlash({ tone: "error", text: `批量重试失败：${errText(err)}，数据未改动。` });
      throw err;
    }
  },

  retryHistoryJob: async (paperId, type) => {
    if (type === "mineruParse") {
      await get().retryMineru(paperId);
      return;
    }
    // 补全重试不覆盖手改。起草笔记不带许可，打开「起草哪些笔记」，不静默写入。
    if (type === "draftNotes") {
      await get().runDraftNotes(paperId);
      return;
    }
    if (type === "refreshLinks") {
      await get().runRefreshLinks(paperId);
      return;
    }
    await get().runPrepareMeta(paperId, false, false);
  },

  retryFailedMetaJobs: async (paperIds) => {
    const ids = [...new Set(paperIds)].filter(Boolean);
    if (!ids.length) return;
    if (!hasUsableProvider(get().settings)) {
      get().setFlash({
        tone: "warn",
        text: "尚未配置可用的 AI 服务。可到设置页添加提供商后再重试补全。",
        action: { label: "去设置", run: () => get().openSystemCard("llm") },
      });
      return;
    }
    // 排到 AI 串行链上逐篇重跑（与自动回填同一队列，不会并发打满提供商）；
    // quiet=true：单篇不再逐条弹通知，失败会重新出现在「最近结束」里。
    enqueueMeta(async () => {
      for (const id of ids) await get().runPrepareMeta(id, false, true);
    });
    get().setFlash({ tone: "ok", text: `已重新提交 ${ids.length} 篇补全（进度见作业面板）。` });
  },

  savePaperPatch: async (paperId, patch, options) => {
    try {
      const from = patch.domainId ? ((await repo.getPaper(paperId))?.domainId ?? null) : null;
      await repo.updatePaper(paperId, patch, true);
      const fields = stageFieldsInPatch(patch);
      const fresh = fields.length ? await repo.getPaper(paperId) : null;
      const hold = get().stageHold;
      if (fresh && hold?.paperId === paperId && fields.length) {
        set({ stageHold: { paperId, prose: adoptProse(hold.prose, fresh, fields) } });
      }
      await reloadAfterWrite();
      if (patch.domainId && from && from !== patch.domainId) {
        recordDomainVisit(patch.domainId);
        get().setFlash(movedFlash(paperId, from, patch.domainId, false));
      }
    } catch (err) {
      log.error("store", "保存论文信息失败", err);
      if (!options?.inline) get().setFlash({ tone: "error", text: `保存论文信息失败：${errText(err)}，数据未改动。` });
      throw err;
    }
  },

  saveAuthors: async (paperId, authors, options) => {
    try {
      await repo.replaceAuthors(
        paperId,
        authors.map((author) => ({
          name: author.name,
          affiliation: author.affiliation,
          lab: author.lab,
          isCorresponding: author.isCorresponding,
        })),
        true,
      );
      const fresh = await repo.getPaper(paperId);
      const hold = get().stageHold;
      if (fresh && hold?.paperId === paperId) {
        set({ stageHold: { paperId, prose: adoptProse(hold.prose, fresh, ["authors"]) } });
      }
      await reloadAfterWrite();
    } catch (err) {
      log.error("store", "保存作者失败", err);
      if (!options?.inline) get().setFlash({ tone: "error", text: `保存作者失败：${errText(err)}，数据未改动。` });
      throw err;
    }
  },

  saveNote: async (paperId, kind, content, options) => {
    const writeKey = noteWriteKey(paperId, kind);
    if (noteWriteInflight.has(writeKey)) return;
    noteWriteInflight.add(writeKey);
    try {
      const row = await repo.getPaper(paperId);
      if (!row) throw new Error("论文不存在");
      if (row.notes?.[kind]) pushNoteVersion(paperId, kind, "user", row.notes[kind].content);
      if (!noteWriteNeeded(row.notes[kind].content, content)) {
        get().setNoteDraft(paperId, kind, null);
        if (!options?.quiet) get().setFlash({ tone: "ok", text: "笔记已保存。" });
        return;
      }
      await repo.updateNote(paperId, kind, content, "manual", true);
      const fresh = await repo.getPaper(paperId);
      const hold = get().stageHold;
      if (fresh && hold?.paperId === paperId) {
        set({ stageHold: { paperId, prose: adoptProse(hold.prose, fresh, [kind]) } });
      }
      get().setNoteDraft(paperId, kind, null);
      await reloadAfterWrite();
      if (!options?.quiet) get().setFlash({ tone: "ok", text: "笔记已保存。" });
    } catch (err) {
      log.error("store", "保存笔记失败", err);
      // 编辑框还在眼前时，失败写在编辑框旁；已经离开那篇论文才用通知。
      const inPlace = options?.inline && get().paper?.id === paperId && get().mode !== "system";
      if (!inPlace) {
        get().setFlash({
          tone: "error",
          key: `note:${writeKey}`,
          text: `笔记保存失败：${errText(err)}。输入已保留在草稿里。`,
          action: { label: "重试", run: () => void get().saveNote(paperId, kind, content).catch(() => {}) },
        });
      }
      throw err;
    } finally {
      noteWriteInflight.delete(writeKey);
    }
  },

  saveAllNoteDrafts: async (paperId) => {
    const id = paperId ?? get().paper?.id ?? get().selectedPaperId;
    if (!id) return;
    const kinds = NOTE_DISPLAY_ORDER.filter((kind) => get().drafts[id]?.[kind] !== undefined);
    if (!kinds.length) {
      get().setFlash({ tone: "warn", text: "这篇论文没有未保存的笔记草稿。" });
      return;
    }
    const { saved, failed } = await persistPaperDrafts(id);
    await get().refresh().catch(() => {});
    if (failed.length) {
      get().setFlash({
        tone: "warn",
        text: `已保存 ${saved} 块笔记；${failed.length} 块保存失败（${failed.map((kind) => NOTE_LABELS[kind].zh).join("、")}），草稿已保留可重试。`,
      });
      return;
    }
    get().setFlash({ tone: "ok", text: `已保存本篇全部笔记（${saved} 块）。` });
  },

  saveAllDrafts: async () => {
    // 跨论文的全局草稿出口：先冻结论文 id 快照，逐篇逐块落库；
    // 单块失败不打断其余，最后按总数汇总（草稿清单面板由此驱动）。
    const ids = Object.keys(get().drafts);
    if (!ids.length) {
      get().setFlash({ tone: "warn", text: "没有未保存的笔记草稿。" });
      return;
    }
    let saved = 0;
    let failedCount = 0;
    for (const id of ids) {
      const result = await persistPaperDrafts(id);
      saved += result.saved;
      failedCount += result.failed.length;
    }
    await get().refresh().catch(() => {});
    if (failedCount) {
      get().setFlash({
        tone: "warn",
        text: `已保存 ${saved} 块笔记；${failedCount} 块保存失败，草稿已保留可重试。`,
      });
      return;
    }
    get().setFlash({ tone: "ok", text: `已保存全部未保存草稿（${saved} 块，${ids.length} 篇论文）。` });
  },

  markRead: async (paperId) => {
    const id = paperId ?? get().paper?.id ?? get().selectedPaperId;
    if (!id) return;
    const shown = shownPaper(get(), id);
    const retry = () => void get().markRead(id).catch(() => {});
    const edit = beginEdit(id, readingPatch(shown, "read"), shown);
    paintPapers(new Map([[id, readingPatch(shown, "read")]]));
    setSaveMark(`reading:${id}`, { phase: "saving" });
    dismissError(`reading:${id}`);
    const fail = (err: unknown) => {
      paintPapers(new Map([[id, edit.failed()]]));
      flashReadingFailure(id, err, retry);
    };
    let loaded: PaperDetail | null;
    try {
      await edit.turn;
      loaded = await repo.getPaper(id);
    } catch (err) {
      fail(err);
      throw err;
    }
    const row = loaded ?? (shown && "domain" in shown ? (shown as PaperDetail) : null);
    if (!row) {
      try {
        await repo.setReadingStatus(id, "read");
      } catch (err) {
        fail(err);
        throw err;
      }
      edit.saved();
      setSaveMark(`reading:${id}`, null);
      await reloadAfterWrite();
      return;
    }
    const undo: ReadingUndo = {
      paperId: id,
      status: row.readingStatus,
      readAt: row.readAt,
      ...(row.readingSince !== undefined ? { readingSince: row.readingSince } : {}),
    };
    try {
      await repo.setReadingStatus(id, "read");
      edit.saved();
      setSaveMark(`reading:${id}`, null);
      if (undo.status !== "read") {
        const gen = ++readingUndoGen;
        // 同一篇只留最近一次；更早的提示多半已经消失，留最近 20 条足够。
        set({
          pendingReadingUndos: [
            ...get().pendingReadingUndos.filter((item) => item.paperId !== id).slice(-19),
            { gen, ...undo },
          ],
        });
        get().setFlash({
          tone: "ok",
          key: `reading:${id}`,
          text: `已将「${libraryLabel(row.title, row.titleZh)}」标为已读。`,
          action: { label: "撤销", run: () => void get().undoMarkRead(gen) },
        });
      }
      await reloadAfterWrite();
    } catch (err) {
      fail(err);
      throw err;
    }
  },

  undoMarkRead: async (gen) => {
    const armed = get().pendingReadingUndos.find((item) => item.gen === gen);
    if (!armed) return;
    set({ pendingReadingUndos: get().pendingReadingUndos.filter((item) => item !== armed) });
    try {
      if (armed.readingSince !== undefined) {
        await repo.setReadingStatus(armed.paperId, armed.status, armed.readAt, armed.readingSince);
      } else {
        for (const status of readingUndoPlan(armed)) {
          await repo.setReadingStatus(armed.paperId, status);
        }
      }
      await reloadAfterWrite();
      get().setFlash({ tone: "ok", text: "已撤销标记已读。", key: `reading:${armed.paperId}` });
    } catch (err) {
      get().setFlash({ tone: "error", text: `撤销标记已读失败：${errText(err)}` });
      throw err;
    }
  },

  markReading: async (paperId) => {
    await get().setReadingStatus("reading", paperId);
  },

  markUnread: async (paperId) => {
    await get().setReadingStatus("unread", paperId);
  },

  setReadingStatus: async (status, paperId, restoreReadAt, restoreReadingSince) => {
    const id = paperId ?? get().paper?.id ?? null;
    if (!id) return;
    set({ pendingReadingUndos: get().pendingReadingUndos.filter((item) => item.paperId !== id) });
    const shown = shownPaper(get(), id);
    const patch = readingPatch(shown, status, restoreReadAt, restoreReadingSince);
    const edit = beginEdit(id, patch, shown);
    paintPapers(new Map([[id, patch]]));
    setSaveMark(`reading:${id}`, { phase: "saving" });
    dismissError(`reading:${id}`);
    try {
      await edit.turn;
      // 撤销要恢复的是「改之前」的状态与已读/在读时间戳：写库前先取一次当前值。
      const current = await repo.getPaper(id);
      const prevStatus = current?.readingStatus ?? null;
      const prevReadAt = current?.readAt ?? null;
      const prevReadingSince = current?.readingSince;
      // 常规路径保持两参调用（既有测试与语义不变）；撤销路径显式带回归档时间戳。
      if (restoreReadAt === undefined) await repo.setReadingStatus(id, status);
      else if (restoreReadingSince === undefined) await repo.setReadingStatus(id, status, restoreReadAt);
      else await repo.setReadingStatus(id, status, restoreReadAt, restoreReadingSince);
      edit.saved();
      setSaveMark(`reading:${id}`, null);
      // 同步维护本机镜像（未加载 SQLite 的纯组件夹具仍可读取）。
      noteReadingStatus(id, status);
      // 标已读的核心仪式：真正转入已读时发一次 +1 微反馈脉冲。
      if (status === "read" && prevStatus !== "read") {
        set({ readPulse: get().readPulse + 1 });
      }
      await reloadAfterWrite();
      const labels = { unread: "未读", reading: "在读", read: "已读" };
      const undoing = restoreReadAt !== undefined;
      const flash: Flash = {
        tone: "ok",
        text: undoing
          ? `已撤销，${paperLabel(current)}的阅读状态恢复为${labels[status]}。`
          : `${current ? paperLabel(current) : ""}阅读状态已更新为${labels[status]}。`,
        // 每篇各占一条：连着改几篇，每条的「撤销」只管自己那篇。
        key: `reading:${id}`,
      };
      // 误触挽回：真的发生了状态变化时，提示里带「撤销」——恢复上一个状态，
      // 且已读时间戳沿用撤销前的值（read→unread→撤销 不会把首次已读时间改成现在）。
      // 撤销本身不再给「撤销」。
      if (!undoing && prevStatus && prevStatus !== status) {
        flash.action = {
          label: "撤销",
          run: () => {
            void (async () => {
              // 之后又改过状态（例如批量标记）的论文保持现状。
              if ((await repo.getPaper(id))?.readingStatus !== status) return;
              await get().setReadingStatus(prevStatus, id, prevReadAt, prevReadingSince);
            })().catch(() => {});
          },
        };
      }
      get().setFlash(flash);
    } catch (err) {
      paintPapers(new Map([[id, edit.failed()]]));
      flashReadingFailure(id, err, () =>
        void get().setReadingStatus(status, id, restoreReadAt, restoreReadingSince).catch(() => {}),
      );
      throw err;
    }
  },

  setOpenSource: async (value, paperId) => {
    const mark = `open:${paperId}`;
    setSaveMark(mark, { phase: "saving" });
    try {
      await saveInstantly(paperId, { codeOpenSource: value }, () =>
        repo.updatePaper(paperId, { codeOpenSource: value }, true),
      );
      setSaveMark(mark, { phase: "saved" });
      await reloadAfterWrite();
    } catch (err) {
      log.error("store", "保存开源状态失败", err);
      setSaveMark(mark, {
        phase: "failed",
        reason: errText(err),
        retry: () => void get().setOpenSource(value, paperId).catch(() => {}),
      });
      throw err;
    }
  },

  recordPaperReRead: async (paperId, note) => {
    const records = await repo.recordReRead(paperId, note);
    const current = get().paper;
    if (current && current.id === paperId) {
      set({ paper: { ...current, reReads: records } });
    }
    get().setFlash({ tone: "ok", text: note?.trim() ? "已记录一次复读并保存备注。" : "已记录一次复读。" });
    return records;
  },

  clearPaperReReads: async (paperId) => {
    await repo.clearReReads(paperId);
    const current = get().paper;
    if (current && current.id === paperId) {
      set({ paper: { ...current, reReads: [] } });
    }
  },

  createDomainAndMove: async (name, paperId, options) => {
    if (createMoveFlight) return createMoveFlight;
    createMoveFlight = (async () => {
      const trimmed = name.trim();
      if (!trimmed) throw new Error("领域名称必填");
      const id = paperId ?? get().dialogPaperId ?? get().selectedPaperId;
      if (!id) throw new Error("没有锁定的论文");
      const domain = await repo.createDomain({ name: trimmed, code: "" });
      await reloadAfterWrite();
      await get().movePaper(domain.id, id, options);
    })().finally(() => {
      createMoveFlight = null;
    });
    return createMoveFlight;
  },

  claimFileTitle: async (paperId) => {
    const row = await repo.getPaper(paperId);
    if (!row || row.fieldSources?.title !== "file") return;
    try {
      await repo.updatePaper(paperId, { title: row.title }, true);
      const fresh = await repo.getPaper(paperId);
      const hold = get().stageHold;
      if (fresh && hold?.paperId === paperId) {
        set({ stageHold: { paperId, prose: adoptProse(hold.prose, fresh, ["title", "titleZh"]) } });
      }
      await reloadAfterWrite();
      get().setFlash({ tone: "ok", text: "标题已记为你的。" });
    } catch (err) {
      get().setFlash({ tone: "error", text: `认领标题失败：${errText(err)}，数据未改动。` });
      throw err;
    }
  },

  movePaper: async (domainId, paperId, options) => {
    const id = paperId ?? get().dialogPaperId ?? get().selectedPaperId;
    if (!id) return;
    // 默认留在原处继续看原来的列表；选了「去目标领域」才切过去。
    const follow = options?.follow === true;
    // 先改界面：关对话框、换到目标领域（或把它从本列表移走），列表随后读出来。
    const before = get();
    const shown = shownPaper(before, id);
    const edit = beginEdit(id, { domainId }, shown);
    paintPapers(new Map([[id, { domainId }]]));
    const epoch = ++selectionEpoch;
    if (follow) {
      const elsewhere = before.selectedDomainId !== domainId;
      set({
        dialog: null,
        dialogPaperId: null,
        selectedPaperId: id,
        selectedDomainId: domainId,
        mode: "field",
        ...(elsewhere ? { papers: [], pendingView: "domain" as const } : {}),
      });
    } else if (before.mode !== "field" || hasStructuredQuery(before.search) || before.selectedDomainId === domainId) {
      // 这份列表不按领域分（接下来读、归档、入库、跨领域检索）：论文还在里面，选中不动。
      set({ dialog: null, dialogPaperId: null });
    } else {
      // 留在原领域：论文已不在本列表，选中回落到第一篇（refresh 兜底）。
      const papers = before.papers.filter((row) => row.id !== id);
      set({
        dialog: null,
        dialogPaperId: null,
        selectedPaperId: null,
        paper: null,
        papers,
        pendingView: papers.length ? "stage" : get().pendingView,
      });
    }
    try {
      await edit.turn;
      // 撤销要回到的领域以库里的当前值为准（状态可能滞后）。
      const originRow = await repo.getPaper(id).catch(() => null);
      const originDomainId = originRow?.domainId ?? before.selectedDomainId;
      await repo.updatePaper(id, { domainId });
      edit.saved();
      // 移入的目标领域同样算一次「最近使用」：下次切换时置顶。
      recordDomainVisit(domainId);
      await reloadAfterWrite();
      get().setFlash(movedFlash(id, originDomainId, domainId, follow));
    } catch (err) {
      edit.failed();
      // 用户没有再去别处：把离开前的列表、选中与正文原样放回，再重读一次。
      if (epoch === selectionEpoch) {
        selectionEpoch += 1;
        set({
          mode: before.mode,
          selectedDomainId: before.selectedDomainId,
          selectedPaperId: before.selectedPaperId,
          paper: before.paper,
          papers: before.papers,
          archive: before.archive,
          intake: before.intake,
          pendingView: before.pendingView,
        });
      }
      void get().refresh().catch(() => {});
      get().setFlash({
        tone: "error",
        key: `move:${id}`,
        text: `移动论文失败：${errText(err)}，数据未改动。`,
        action: { label: "重试", run: () => void get().movePaper(domainId, id, options).catch(() => {}) },
      });
      throw err;
    }
  },

  movePaperBack: async (originDomainId, paperId, options) => {
    try {
      await repo.updatePaper(paperId, { domainId: originDomainId });
      // 跟着论文去了目标领域的，跟着它回来；留在原处的仍留在原处，只在看得见它时重新选中。
      const state = get();
      if (options?.follow || (state.mode === "field" && state.selectedDomainId === originDomainId)) {
        selectionEpoch += 1;
        set({ selectedPaperId: paperId, selectedDomainId: originDomainId, mode: "field" });
      }
      await reloadAfterWrite();
      const domain = get().domains.find((d) => d.id === originDomainId);
      get().setFlash({ tone: "ok", key: `move:${paperId}`, text: domain ? `已移回「${domain.name}」。` : "已移回原领域。" });
    } catch (err) {
      get().setFlash({ tone: "error", text: `撤销移动失败：${errText(err)}，数据未改动。` });
      throw err;
    }
  },

  attachPaperPdf: async (paperId, path, options) => {
    const trimmed = path.trim();
    if (!trimmed) return;
    try {
      const paper = await repo.getPaper(paperId);
      if (!paper) return;
      // 同一文件已关联到这篇：不重复复制，友好提示（也覆盖「文件缺失重新定位到原路径」的误点）。
      if (!options?.relink && (paper.pdfPath === trimmed || paper.pdfOriginalPath === trimmed)) {
        get().setFlash({ tone: "ok", text: "这篇论文已经关联这个文件。" });
        return;
      }
      const adopted = options?.relink
        ? await repo.adoptManualPdf(trimmed, [paper.pdfPath, paper.pdfOriginalPath ?? null])
        : await repo.adoptManualPdf(trimmed);
      await repo.attachPdf(paperId, adopted);
      await reloadAfterWrite();
      const name = adopted.libraryPath.split(/[/\\]/).pop() ?? adopted.libraryPath;
      // 尚未解析出全文的论文：解析源可用就顺势排上解析（与导入、手动建档同一语义）。
      const fresh = await repo.getPaper(paperId);
      if (fresh && !fresh.parsedMarkdown.trim()) {
        let effective = get().effectiveProvider;
        if (!effective && get().mineru.configured) {
          effective = pickProviderFromHealths(get().mineru.order, await get().probeMineru());
        }
        if (effective) {
          get().setFlash({
            tone: "ok",
            text: `已关联 PDF（${name}），正在用${providerLabel(effective)}解析。`,
          });
          enqueueMineruBatch(mineruHost(), [paperId], false);
          return;
        }
        get().setFlash({
          tone: "ok",
          text: `已关联 PDF（${name}）。尚未启用解析源，可到设置页配置后解析全文。`,
        });
        return;
      }
      get().setFlash({ tone: "ok", text: `已关联 PDF（${name}）。` });
    } catch (err) {
      get().setFlash({ tone: "error", text: `关联 PDF 失败：${errText(err)}，数据未改动。` });
      throw err;
    }
  },

  deletePaper: async (paperId) => {
    const id = paperId ?? get().dialogPaperId ?? get().selectedPaperId;
    if (!id) return;
    try {
      await forgetPapers([id]);
      const priorDraft = get().drafts[id];
      // 限时撤销：删除前的应用层快照（论文/笔记/解析/关联/作业）；失败则本次不可撤销。
      const entry = await snapshotForUndo(() => repo.snapshotPapersForUndo?.([id], ""));
      const label = paperLabel(await repo.getPaper(id).catch(() => null));
      let undoId: string | null = null;
      await repo.deletePaper(id);
      const drafts = { ...get().drafts };
      delete drafts[id];
      persistDrafts(drafts);
      if (entry) {
        if (priorDraft) entry.drafts = { [id]: priorDraft };
        undoId = saveDeleteUndo(entry);
      }
      const wasSelected = get().selectedPaperId === id;
      if (wasSelected) selectionEpoch += 1;
      set({
        drafts,
        dialog: null,
        dialogPaperId: null,
        ...(wasSelected ? { selectedPaperId: null, paper: null } : {}),
      });
      await reloadAfterWrite();
      get().setFlash(deletedFlash(`${label}已删除，回收站保留 30 天。`, undoId));
    } catch (err) {
      get().setFlash({ tone: "error", text: `删除论文失败：${errText(err)}，数据未改动。` });
      throw err;
    }
  },

  undoDelete: async (undoId) => {
    const entry = takeDeleteUndo(undoId);
    if (!entry) {
      get().setFlash({ tone: "warn", text: "撤销时间已过，可到「设置 → 导出与备份」的回收站恢复。" });
      return;
    }
    try {
      if (typeof repo.restoreDeleted !== "function") throw new Error("当前环境不支持恢复");
      await repo.restoreDeleted(entry);
      // 未保存的笔记草稿原样放回（快照捕获的是删除那一刻的草稿）。
      for (const [paperId, kinds] of Object.entries(entry.drafts)) {
        for (const [kind, value] of Object.entries(kinds)) {
          get().setNoteDraft(paperId, kind as NoteKind, value ?? null);
        }
      }
      selectionEpoch += 1;
      // 在入库、接下来读、归档里删的，撤销后还在那一页。
      const stay = entry.kind === "papers" && ["intake", "next", "archive"].includes(get().mode);
      set({
        ...(stay ? {} : { mode: "field" as const, selectedDomainId: entry.domainId || get().selectedDomainId }),
        selectedPaperId: entry.paperIds[0] ?? null,
        paper: null,
        dialog: null,
        dialogPaperId: null,
      });
      await reloadAfterWrite();
      get().setFlash({
        tone: "ok",
        text:
          entry.kind === "domain"
            ? `已撤销删除：领域「${entry.label}」与 ${entry.paperIds.length} 篇论文已原样恢复。`
            : `已撤销删除，${entry.paperIds.length} 篇论文（含笔记与未保存草稿）已原样恢复。`,
      });
    } catch (err) {
      // 快照放回缓冲：排除原因后（如先恢复所属领域）还能再试一次。
      const again = saveDeleteUndo({ ...entry, at: Date.now() });
      get().setFlash({
        tone: "error",
        text: `撤销删除失败：${errText(err)}，论文保持删除状态。`,
        key: `delete:${again}`,
        durationMs: DELETE_UNDO_TOAST_MS,
        action: { label: "重试", run: () => void get().undoDelete(again).catch(() => {}) },
      });
      throw err;
    }
  },

  setBatchMode: (on) => {
    // 退出时清空勾选，避免下次进入批量模式残留旧选中。
    set(on ? { batchMode: true } : { batchMode: false, checkedPaperIds: [] });
  },

  toggleCheckedPaper: (id) => {
    const current = get().checkedPaperIds;
    set({
      checkedPaperIds: current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id],
    });
  },

  setCheckedPaperIds: (ids) => set({ checkedPaperIds: ids }),

  deleteCheckedPapers: async () => {
    // 删的是对话框打开时冻结的那批：确认期间后台刷新改动勾选集也不影响。
    const frozen = get().dialogPaperIds;
    const ids = frozen.length ? [...frozen] : [...get().checkedPaperIds];
    if (!ids.length) return;
    try {
      await forgetPapers(ids);
      const priorDrafts = Object.fromEntries(
        ids.map((id) => [id, get().drafts[id]]).filter(([, value]) => value),
      ) as DeleteUndoEntry["drafts"];
      // 限时撤销：整批一体的应用层快照。
      const entry = await snapshotForUndo(() => repo.snapshotPapersForUndo?.(ids, ""));
      let undoId: string | null = null;
      await repo.deletePapers(ids);
      const drafts = { ...get().drafts };
      for (const id of ids) delete drafts[id];
      persistDrafts(drafts);
      if (entry) {
        entry.drafts = priorDrafts;
        undoId = saveDeleteUndo(entry);
      }
      selectionEpoch += 1;
      set({
        drafts,
        dialog: null,
        dialogPaperIds: [],
        batchMode: false,
        checkedPaperIds: [],
        selectedPaperId: null,
        paper: null,
      });
      await reloadAfterWrite();
      get().setFlash(deletedFlash(`已删除 ${ids.length} 篇论文，回收站保留 30 天。`, undoId));
    } catch (err) {
      get().setFlash({ tone: "error", text: `批量删除失败：${errText(err)}，数据未改动。` });
      throw err;
    }
  },

  moveCheckedPapers: async (domainId) => {
    // 移动 move-checked 对话框打开时冻结的那批：确认期间勾选变化不影响本批。
    const frozen = get().dialogPaperIds;
    await moveBatch(frozen.length ? [...frozen] : [...get().checkedPaperIds], domainId);
  },

  setCheckedReadingStatus: async (status) => {
    await markBatch([...new Set(get().checkedPaperIds)].filter(Boolean), status);
  },

  addTagsToChecked: async (tags) => {
    const frozen = get().dialogPaperIds;
    await tagBatch(frozen.length ? [...frozen] : [...get().checkedPaperIds], tags, "add");
  },

  removeTagsFromChecked: async (tags) => {
    const frozen = get().dialogPaperIds;
    await tagBatch(frozen.length ? [...frozen] : [...get().checkedPaperIds], tags, "remove");
  },

  runPrepareMeta: async (paperId, overwrite = false, quiet = false, options) => {
    const id = paperId ?? get().selectedPaperId;
    if (!id || prepareInflight.has(id)) return;
    prepareInflight.add(id);
    // 字段级覆盖白名单：确认框逐项勾选的结果，两段写入（文献库 → 模型）共用同一份。
    const allowFields = options?.allowFields ? new Set(options.allowFields) : undefined;
    const toastKey = `ai:meta:${id}`;
    let label = "这篇论文";
    try {
      const paper = await repo.getPaper(id);
      if (!paper) return;
      label = paperLabel(paper);
      if (!quiet) get().setFlash({ tone: "ok", text: `正在补全${label}的信息…`, key: toastKey, progress: true });
      const startedRev = paper.metaRev ?? 0;
      // 覆盖前快照：完成后的 diff、快照还原（撤销）都以它为「旧值」。
      const beforeMeta = snapshotMeta(paper);
      // 有 PDF 的手动建档只先查文献库：模型留到解析出全文之后再补，免得只凭标题补完就被标成「已补全」。
      const useLlm = options?.llm !== false && hasUsableProvider(get().settings);
      // 干跑：只查询与生成，不写库；载荷与合并计划留到用户确认后再写入。
      const dry = options?.dryRun === true;
      let dryApiMeta: PreparedMeta | null = null;
      let dryLlmMeta: PreparedMeta | null = null;
      let foundMeta = false;
      // 查文献库与请求模型是同一个作业：两段都能在作业面板里看到、都能取消。
      const result = await runTracked(
        { type: "prepareMeta", paperId: id, prompt: null, stage: "request", auto: quiet, onCancel: cancelChat },
        async (ctx) => {
          const found = await lookupPaper(paper);
          await ctx.checkpoint();
          rememberLookup(set, get, id, found);
          foundMeta = Boolean(found.meta);
          if (found.meta) {
            if (dry) {
              dryApiMeta = found.meta;
            } else {
              const applied = await repo.applyPreparedMeta(id, found.meta, overwrite, {
                startedRev,
                source: "api",
                jobId: ctx.jobId,
                allowFields,
              });
              if (applied === "cancelled") return "cancelled";
            }
          }
          if (!useLlm) {
            if (!dry) await dropUnreachableLinks(id);
            const resultJson = found.meta
              ? JSON.stringify({ source: "api", confidence: found.meta.confidence ?? null, ...(dry ? { dryRun: true } : {}) })
              : null;
            return (await repo.finishJob(ctx.jobId, "done", { resultJson })) ? "done" : "cancelled";
          }
          const fresh = (await repo.getPaper(id)) ?? paper;
          const prompt = prepareMetaUserPrompt({
            ...fresh,
            filledByApi: filledFrom(fresh.fieldSources, "api"),
          });
          const raw = await completeChat({ jobId: ctx.jobId, system: PREPARE_META_SYSTEM, user: prompt, signal: ctx.signal, task: "meta" });
          await ctx.checkpoint();
          ctx.stage("apply");
          const meta = normalizeMeta(extractJson(raw));
          if (dry) {
            dryLlmMeta = meta;
            return (await repo.finishJob(ctx.jobId, "done", { resultJson: JSON.stringify({ dryRun: true }) })) ? "done" : "cancelled";
          }
          // 模型结果与「作业 → done」同一个事务：回写那一刻被取消就整批不写。
          const applied = await repo.applyPreparedMeta(id, meta, overwrite, {
            startedRev,
            source: "llm",
            jobId: ctx.jobId,
            allowFields,
            finish: jobDoneStep(ctx.jobId, raw),
          });
          if (applied === "cancelled") return "cancelled";
          if (applied === "conflict" && !(await repo.finishJob(ctx.jobId, "done", { resultJson: raw }))) return "cancelled";
          await dropUnreachableLinks(id);
          return "done";
        },
      );
      await reloadAfterWrite();
      if (dry && result.outcome === "done") {
        // 干跑完成：合并计划在内存里跑一遍，产出「确认后将写入」的预览；不写库。
        const { changes } = planMetaPreview({
          paper,
          apiMeta: dryApiMeta,
          llmMeta: dryLlmMeta,
          overwrite,
          allowFields,
        });
        const preview: MetaPreview = {
          paperId: id,
          paperTitle: paper.titleZh || paper.title,
          at: Date.now(),
          startedRev,
          overwrite,
          allowFields,
          apiMeta: dryApiMeta,
          llmMeta: dryLlmMeta,
          before: beforeMeta,
          changes,
        };
        set({ metaPreview: preview });
        get().openDialog("ai-preview", id);
        get().setFlash({
          tone: "ok",
          key: toastKey,
          text: changes.length
            ? `已生成预览：将写入 ${changes.length} 项，确认后才写库。`
            : "预览完成：没有需要写入的字段（手改过的内容都保留）。",
        });
        return;
      }
      // 完成后的审计记录：前后快照 + 逐字段 diff（会话内可查看、可撤销）。
      let recordId: number | null = null;
      if (result.outcome === "done") {
        const afterPaper = await repo.getPaper(id);
        if (afterPaper) {
          const afterMeta = snapshotMeta(afterPaper);
          const changes = diffMeta(beforeMeta, afterMeta);
          if (changes.length) {
            recordId = recordAiWrite({
              paperId: id,
              paperTitle: afterPaper.titleZh || afterPaper.title,
              kind: "meta",
              meta: { before: beforeMeta, after: afterMeta, changes },
            }).id;
          }
        }
      }
      if (result.outcome === "error") {
        // 作业层已记「AI 作业失败」日志；这里只负责通知。
        const message = redactSecrets(result.error ?? "补全论文信息失败");
        if (!quiet) reportPaperJob(id, toastKey, { tone: "error", label, title: "AI 补全失败", detail: message });
      } else if (result.outcome === "done" && !quiet) {
        if (!useLlm && !foundMeta) {
          get().setFlash({
            tone: "warn",
            text: "尚未配置可用的 AI 服务。可到设置页添加提供商，或继续手动录入。",
            key: toastKey,
            action: { label: "去设置", run: () => get().openSystemCard("llm") },
          });
        } else {
          // 完成通知明说改了什么：新增字段（列名）、保留的手改、仍缺的项。
          const afterPaper = await repo.getPaper(id);
          reportPaperJob(id, toastKey, {
            tone: "ok",
            label: afterPaper ? paperLabel(afterPaper) : label,
            title: "AI 补全完成",
            detail: afterPaper ? metaSummaryLine(beforeMeta, afterPaper) : "阅读状态未改动。",
            hasDiff: recordId !== null,
          });
        }
      }
    } catch (err) {
      const message = redactSecrets(errText(err));
      log.error("llm", "补全论文信息失败", message);
      if (!quiet) reportPaperJob(id, toastKey, { tone: "error", label, title: "AI 补全失败", detail: message });
    } finally {
      // 取消或论文已不在：没有结果可说，收起「正在补全」。
      endProgress(toastKey);
      prepareInflight.delete(id);
    }
  },

  runRefreshLinks: async (paperId) => {
    const id = paperId ?? get().selectedPaperId;
    if (!id || refreshInflight.has(id)) return;
    refreshInflight.add(id);
    const paper = await repo.getPaper(id);
    if (!paper) {
      refreshInflight.delete(id);
      return;
    }
    const toastKey = `ai:links:${id}`;
    const label = paperLabel(paper);
    get().setFlash({ tone: "ok", text: `正在刷新${label}的链接与著录…`, key: toastKey, progress: true });
    const startedRev = paper.metaRev ?? 0;
    let foundMeta = false;
    // 覆盖前快照：刷新链接也是一次文献库写入，同样可查看 diff、可撤销。
    const beforeMeta = snapshotMeta(paper);
    try {
      const result = await runTracked(
        { type: "refreshLinks", paperId: id, prompt: "bibliographic lookup", stage: "request" },
        async (ctx) => {
          // 刷新链接必须真的重新查询：跳过本地缓存。
          const found = await lookupPaper(paper, { force: true });
          await ctx.checkpoint();
          rememberLookup(set, get, id, found);
          foundMeta = Boolean(found.meta);
          if (found.meta) {
            const applied = await repo.applyPreparedMeta(id, found.meta, false, {
              startedRev,
              source: "api",
              jobId: ctx.jobId,
              replaceApi: true,
            });
            if (applied === "cancelled") return "cancelled";
          }
          await dropUnreachableLinks(id);
          const resultJson = found.meta ? JSON.stringify({ source: "api", confidence: found.meta.confidence ?? null }) : null;
          return (await repo.finishJob(ctx.jobId, "done", { resultJson })) ? "done" : "cancelled";
        },
      );
      if (result.outcome === "done") {
        let hasDiff = false;
        const afterPaper = await repo.getPaper(id);
        if (afterPaper) {
          const afterMeta = snapshotMeta(afterPaper);
          const changes = diffMeta(beforeMeta, afterMeta);
          if (changes.length) {
            recordAiWrite({
              paperId: id,
              paperTitle: afterPaper.titleZh || afterPaper.title,
              kind: "meta",
              meta: { before: beforeMeta, after: afterMeta, changes },
            });
            hasDiff = true;
          }
        }
        reportPaperJob(
          id,
          toastKey,
          foundMeta
            ? { tone: "ok", label, title: "著录已刷新", text: `已从文献库刷新${label}的著录。`, hasDiff }
            : { tone: "warn", label, title: "没有刷新著录", text: `文献库暂时不可用，已保留${label}的现有著录。` },
        );
      } else if (result.outcome === "error") {
        const detail = redactSecrets(result.error ?? "刷新链接失败");
        reportPaperJob(id, toastKey, { tone: "error", label, title: "刷新链接失败", detail });
      }
    } catch (err) {
      reportPaperJob(id, toastKey, { tone: "error", label, title: "刷新链接失败", detail: errText(err) });
    } finally {
      endProgress(toastKey);
      refreshInflight.delete(id);
      await reloadAfterWrite();
    }
  },

  runDraftNotes: async (paperId, overwrite = false, options) => {
    const id = paperId ?? get().selectedPaperId;
    if (!id || draftInflight.has(id)) return;
    if (!hasUsableProvider(get().settings)) {
      get().setFlash({
        tone: "warn",
        text: "尚未配置可用的 AI 服务。可到设置页添加提供商后再起草阅读笔记。",
        action: { label: "去设置", run: () => get().openSystemCard("llm") },
      });
      return;
    }
    // 确认框逐项勾选的起草范围：未勾选的块这次完全不写。
    const draftKinds = options?.kinds;
    // 干跑：只起草不写库，产出逐块 diff 预览。
    const dry = options?.dryRun === true;
    // 参考范围：默认摘要 + 解析全文；「只看摘要」时不注入 markdown（草稿只依据摘要与题录）。
    const includeFulltext = options?.includeFulltext !== false;
    const requestedKinds: NoteKind[] = draftKinds ?? [...NOTE_KINDS];
    // 先占在途锁再读库：双击时第二次调用在这里就返回。
    draftInflight.add(id);
    const paper = await repo.getPaper(id);
    if (!paper) {
      draftInflight.delete(id);
      return;
    }
    if (get().dialog === "confirm-notes") set({ dialog: null, dialogPaperId: null, pendingDraftJob: null });
    const toastKey = `ai:notes:${id}`;
    const label = paperLabel(paper);
    get().setFlash({ tone: "ok", text: `正在为${label}起草笔记…`, key: toastKey, progress: true });
    const prompt = draftNotesUserPrompt(paper, {
      includeFulltext,
      styleNote: options?.styleNote,
      contextNote: options?.contextNote,
    });
    // 记下此刻每块笔记的版本号：请求期间被改过的块回写时整块跳过。
    const revs = Object.fromEntries(NOTE_KINDS.map((kind) => [kind, paper.notes?.[kind]?.rev ?? 0])) as Record<NoteKind, number>;
    // 覆盖前快照：完成后逐块 diff、快照还原（撤销）与版本记录都以它为旧值。
    const beforeNotes = snapshotNotes(paper);
    try {
      const result = await runTracked(
        { type: "draftNotes", paperId: id, prompt, stage: "request", onCancel: cancelChat },
        async (ctx) => {
          await reloadAfterWrite();
          const raw = await completeChat({ jobId: ctx.jobId, system: DRAFT_NOTES_SYSTEM, user: prompt, signal: ctx.signal, task: "notes" });
          await ctx.checkpoint();
          ctx.stage("apply");
          const notes = normalizeNotes(extractJson(raw));
          if (dry) {
            // 干跑：载荷与块 diff 留在预览里，用户逐块勾选采纳后才写库。
            const beforeNotesDry = beforeNotes;
            const afterNotes = { ...beforeNotesDry };
            for (const kind of requestedKinds) {
              afterNotes[kind] = { ...afterNotes[kind], content: notes[kind] ?? "", source: "llm", userEdited: false };
            }
            set({
              notePreview: {
                paperId: id,
                paperTitle: paper.titleZh || paper.title,
                at: Date.now(),
                revs,
                kinds: requestedKinds,
                drafted: notes,
                before: beforeNotesDry,
                changes: diffNotes(beforeNotesDry, afterNotes),
              },
            });
            get().openDialog("ai-note-preview", id);
            const changedCount = diffNotes(beforeNotesDry, afterNotes).length;
            get().setFlash({
              tone: "ok",
              key: toastKey,
              text: changedCount
                ? `已生成 ${changedCount} 块草稿预览，逐块确认后才写入。`
                : "草稿预览完成：各块内容没有变化。",
            });
            return (await repo.finishJob(ctx.jobId, "done", { resultJson: JSON.stringify({ dryRun: true }) })) ? "done" : "cancelled";
          }
          const kept = await repo.applyDraftedNotes(id, notes, overwrite, revs, jobDoneStep(ctx.jobId, raw), draftKinds);
          if (kept === null) return "cancelled";
          const editedDuring = kept.filter((kind) => overwrite || !paper.notes?.[kind]?.userEdited);
          // 完成后的审计记录 + 版本入账（写入的块记 AI 版本）。
          const afterPaper = await repo.getPaper(id);
          let hasDiff = false;
          if (afterPaper) {
            const afterNotes = snapshotNotes(afterPaper);
            const changes = diffNotes(beforeNotes, afterNotes);
            for (const change of changes) pushNoteVersion(id, change.kind, "ai", change.to);
            if (changes.length) {
              recordAiWrite({
                paperId: id,
                paperTitle: afterPaper.titleZh || afterPaper.title,
                kind: "notes",
                notes: { before: beforeNotes, after: afterNotes, changes },
              });
              hasDiff = true;
            }
          }
          // 完成通知明说改了什么：写入哪些块、保留/覆盖了哪些你改过的块、仍空着哪些块。
          const writtenBlocks = requestedKinds.filter((kind) => !kept.includes(kind));
          const stillEmpty = requestedKinds.filter(
            (kind) => !kept.includes(kind) && !(afterPaper?.notes[kind]?.content ?? "").trim(),
          );
          // 覆盖语义下诚实说明：哪些块覆盖了「你此前改过」的内容（改动前 userEdited 且内容有变）。
          const overwrittenUser = requestedKinds.filter(
            (kind) => beforeNotes[kind].userEdited && (afterPaper?.notes[kind]?.content ?? "") !== beforeNotes[kind].content,
          );
          const parts: string[] = [];
          if (writtenBlocks.length) {
            parts.push(`写入 ${writtenBlocks.length} 块（${writtenBlocks.map((kind) => NOTE_LABELS[kind].zh).join("、")}）`);
          } else {
            parts.push("没有块被写入");
          }
          if (editedDuring.length) parts.push(`保留你改过的 ${editedDuring.length} 块（${editedDuring.map((kind) => NOTE_LABELS[kind].zh).join("、")}）`);
          else if (overwrittenUser.length) parts.push(`覆盖你此前改过的 ${overwrittenUser.length} 块（${overwrittenUser.map((kind) => NOTE_LABELS[kind].zh).join("、")}）`);
          if (stillEmpty.length) parts.push(`仍空着：${stillEmpty.map((kind) => NOTE_LABELS[kind].zh).join("、")}`);
          reportPaperJob(id, toastKey, {
            tone: editedDuring.length ? "warn" : "ok",
            label,
            title: "AI 起草完成",
            detail: `${parts.join("；")}。${editedDuring.length ? "" : "阅读状态未改动。"}`,
            hasDiff,
          });
          return "done";
        },
      );
      if (result.outcome === "error") {
        const detail = redactSecrets(result.error ?? "起草阅读笔记失败");
        reportPaperJob(id, toastKey, { tone: "error", label, title: "AI 起草失败", detail });
      }
    } catch (err) {
      reportPaperJob(id, toastKey, { tone: "error", label, title: "AI 起草失败", detail: errText(err) });
    } finally {
      endProgress(toastKey);
      draftInflight.delete(id);
      await reloadAfterWrite();
    }
  },

  undoAiWrite: async (recordId) => {
    const record = findAiWrite(recordId);
    if (!record) {
      get().setFlash({ tone: "warn", text: "这条 AI 写入记录已不存在（会话内的记录重启后会清空）。" });
      return;
    }
    const current = await repo.getPaper(record.paperId);
    if (!current) {
      dismissAiWrite(recordId);
      get().setFlash({ tone: "warn", text: "这篇论文已不存在，无法撤销。" });
      return;
    }
    const skipped: string[] = [];
    try {
      if (record.meta) {
        const patch: Parameters<typeof repo.updatePaper>[1] = {};
        for (const change of record.meta.changes) {
          const field = change.field;
          if (field === "authors") continue;
          // 人工修改保护：AI 写入之后用户又改过的字段不回滚（当前值 ≠ 记录时的「新值」）。
          if (metaValueText(field, current[field]) !== metaValueText(field, record.meta.after[field])) {
            skipped.push(META_FIELD_LABELS[field]);
            continue;
          }
          (patch as Record<string, unknown>)[field] = record.meta.before[field];
        }
        if (Object.keys(patch).length) await repo.updatePaper(record.paperId, patch, true);
        const authorsChanged = record.meta.changes.some((change) => change.field === "authors");
        if (authorsChanged) {
          const sameAuthors =
            JSON.stringify(current.authors.map((author) => [author.name, author.affiliation, author.lab, author.isCorresponding])) ===
            JSON.stringify(
              record.meta.after.authors.map((author) => [author.name, author.affiliation, author.lab, author.isCorresponding]),
            );
          if (sameAuthors) {
            await repo.replaceAuthors(
              record.paperId,
              record.meta.before.authors.map((author) => ({
                name: author.name,
                affiliation: author.affiliation,
                lab: author.lab,
                isCorresponding: author.isCorresponding,
              })),
              true,
            );
          } else {
            skipped.push(META_FIELD_LABELS.authors);
          }
        }
      }
      if (record.notes) {
        for (const change of record.notes.changes) {
          if ((current.notes?.[change.kind]?.content ?? "") !== record.notes.after[change.kind].content) {
            skipped.push(NOTE_LABELS[change.kind].zh);
            continue;
          }
          await repo.updateNote(record.paperId, change.kind, record.notes.before[change.kind].content, "manual", true);
          pushNoteVersion(record.paperId, change.kind, "user", record.notes.before[change.kind].content);
        }
      }
      dismissAiWrite(recordId);
      await reloadAfterWrite();
      get().setFlash({
        tone: "ok",
        text: skipped.length
          ? `已撤销本次 AI 写入；${skipped.join("、")}在你查看期间改过，保留你的值。`
          : "已撤销本次 AI 写入，恢复为写入前的内容。",
      });
    } catch (err) {
      get().setFlash({ tone: "error", text: `撤销 AI 写入失败：${errText(err)}，数据未改动。` });
      throw err;
    }
  },

  restoreNoteVersion: async (paperId, kind, content) => {
    await get().saveNote(paperId, kind, content);
    get().setFlash({ tone: "ok", text: `已把${NOTE_LABELS[kind].zh}恢复到所选版本。` });
  },

  applyMetaPreview: async () => {
    const preview = get().metaPreview;
    if (!preview) return;
    try {
      // 与真实写入同一顺序：先文献库后模型；meta_rev 条件更新 + userEditedSince
      // 保证预览期间的手改不被覆盖（冲突时 applyPreparedMeta 内部重读重算）。
      if (preview.apiMeta) {
        const applied = await repo.applyPreparedMeta(preview.paperId, preview.apiMeta, preview.overwrite, {
          startedRev: preview.startedRev,
          source: "api",
          allowFields: preview.allowFields ? new Set(preview.allowFields) : undefined,
        });
        if (applied === "conflict") {
          get().setFlash({ tone: "warn", text: "预览期间论文信息有变化，本次没有写入。请重新预览后再确认。" });
          set({ metaPreview: null, dialog: null, dialogPaperId: null });
          await reloadAfterWrite();
          return;
        }
      }
      if (preview.llmMeta) {
        const applied = await repo.applyPreparedMeta(preview.paperId, preview.llmMeta, preview.overwrite, {
          startedRev: preview.startedRev,
          source: "llm",
          allowFields: preview.allowFields ? new Set(preview.allowFields) : undefined,
        });
        if (applied === "conflict") {
          get().setFlash({ tone: "warn", text: "预览期间论文信息有变化，模型字段没有写入。请重新预览后再确认。" });
        }
      }
      await dropUnreachableLinks(preview.paperId);
      // 写入后的审计记录：预览快照为旧值，写后为新值（撤销可用）。
      let viewChanges: { label: string; run: () => void } | undefined;
      const afterPaper = await repo.getPaper(preview.paperId);
      if (afterPaper) {
        const afterMeta = snapshotMeta(afterPaper);
        const changes = diffMeta(preview.before, afterMeta);
        if (changes.length) {
          recordAiWrite({
            paperId: preview.paperId,
            paperTitle: preview.paperTitle,
            kind: "meta",
            meta: { before: preview.before, after: afterMeta, changes },
          });
          viewChanges = { label: "查看变更", run: () => get().openDialog("ai-diff", preview.paperId) };
        }
      }
      set({ metaPreview: null, dialog: null, dialogPaperId: null });
      await reloadAfterWrite();
      get().setFlash({
        tone: "ok",
        text: "已按预览写入论文信息。阅读状态未改动。",
        ...(viewChanges ? { action: viewChanges } : {}),
      });
    } catch (err) {
      get().setFlash({ tone: "error", text: `写入预览结果失败：${errText(err)}，数据未改动。` });
      throw err;
    }
  },

  dismissMetaPreview: () => {
    set({ metaPreview: null, dialog: null, dialogPaperId: null });
    get().setFlash({ tone: "ok", text: "已放弃这次预览，没有写入任何内容。" });
  },

  applyNotePreview: async (kinds) => {
    const preview = get().notePreview;
    if (!preview) return;
    try {
      // 只写勾选的块；rev 条件更新保护起草期间被改过的块，返回被保留的块。
      const kept = await repo.applyDraftedNotes(
        preview.paperId,
        preview.drafted,
        true,
        preview.revs,
        undefined,
        [...kinds],
      );
      if (kept === null) throw new Error("写入被取消");
      const afterPaper = await repo.getPaper(preview.paperId);
      let viewChanges: { label: string; run: () => void } | undefined;
      if (afterPaper) {
        const afterNotes = snapshotNotes(afterPaper);
        const changes = diffNotes(preview.before, afterNotes);
        for (const change of changes) pushNoteVersion(preview.paperId, change.kind, "ai", change.to);
        if (changes.length) {
          recordAiWrite({
            paperId: preview.paperId,
            paperTitle: preview.paperTitle,
            kind: "notes",
            notes: { before: preview.before, after: afterNotes, changes },
          });
          viewChanges = { label: "查看变更", run: () => get().openDialog("ai-diff", preview.paperId) };
        }
      }
      set({ notePreview: null, dialog: null, dialogPaperId: null });
      await reloadAfterWrite();
      const written = kinds.filter((kind) => !kept.includes(kind));
      get().setFlash({
        tone: "ok",
        text: written.length
          ? `已采纳 ${written.length} 块草稿（${written.map((kind) => NOTE_LABELS[kind].zh).join("、")}）。`
          : "没有采纳任何块。",
        ...(viewChanges ? { action: viewChanges } : {}),
      });
    } catch (err) {
      get().setFlash({ tone: "error", text: `采纳草稿失败：${errText(err)}，数据未改动。` });
      throw err;
    }
  },

  dismissNotePreview: () => {
    set({ notePreview: null, dialog: null, dialogPaperId: null });
    get().setFlash({ tone: "ok", text: "已放弃这次草稿预览，没有写入任何内容。" });
  },

  cancelJob: async (jobId, options) => {
    const job = get().jobs.find((item) => item.id === jobId);
    await cancelTrackedJob(jobId, job ? { paperId: job.paperId, type: job.type } : undefined);
    if (job?.type === "mineruParse" && !options?.silent) get().setFlash({ tone: "ok", text: mineruStopCopy(1) });
    await reloadAfterWrite();
  },

  saveLlmSettings: async (input, options) => {
    try {
      await saveSettings(input);
      const settings = await loadSettings();
      set({ settings });
      const usable = hasUsableProvider(settings);
      // 结果写在 AI 服务卡的保存按钮旁，不再弹通知说第二遍（失败同理，由卡片就地显示）。
      if (usable) log.info("store", "AI 服务设置已保存");
      else log.warn("store", "提供商列表已保存，但当前没有可用的 AI 服务");
      if (usable) resolveNotice("meta-paused");
      // 「自动补全旧论文」开关（本机偏好）：关闭时保存设置不自动排回填；
      // 显式「启用自动补全」（startMetaBackfill）与单篇手动补全不受影响。
      if (usable && !options?.deferBackfill && loadAutoBackfill()) enqueueBackfill(mineruHost());
    } catch (err) {
      log.error("store", "保存 AI 服务设置失败", errText(err));
      throw err;
    }
  },

  saveBiblioSettings: async (input) => {
    try {
      const saved = await saveBiblioSettings(input);
      const current = get().biblio;
      set({
        biblio: {
          ...saved,
          openalexRemainingUsd: saved.openalexRemainingUsd ?? current.openalexRemainingUsd,
          openalexLimitUsd: saved.openalexLimitUsd ?? current.openalexLimitUsd,
        },
      });
      log.info("store", "文献库设置已保存");
    } catch (err) {
      log.error("store", "保存文献库设置失败", errText(err));
      throw err;
    }
  },

  saveMineruSettings: async (input, options) => {
    try {
      const mineru = await saveMineruSettings(input);
      set({ mineru });
      log.info("mineru", mineru.configured ? "MinerU 设置已保存，重新探测各解析源" : "MinerU 设置已保存，尚未启用任何解析源");
      // 保存成功后重探（异步，不阻塞返回）；浏览器预览 resolve [] 不抛错。
      void get().probeMineru();
      // 测试连接类的保存（deferJobs）不静默续跑解析：由「继续未完成的解析」显式启动。
      if (mineru.configured && !options?.deferJobs) enqueueMineru(() => resumeMineru(mineruHost()));
    } catch (err) {
      log.error("mineru", "保存 MinerU 设置失败", errText(err));
      throw err;
    }
  },

  probeMineru: async () => {
    // 探测窗口期先亮「正在检测」：桌面端最长 20 秒，期间不再误显「未配置 / 不可用」。
    set({ mineruProbing: true });
    try {
      const healths = await mineruProbe();
      const mineru = get().mineru;
      set({
        mineruHealth: healths,
        effectiveProvider: pickProviderFromHealths(mineru.order, healths),
        mineruProbedAt: Date.now(),
      });
      return healths;
    } finally {
      set({ mineruProbing: false });
    }
  },

  tryParseOnePaper: async () => {
    let ids: string[] = [];
    try {
      ids = await repo.listPendingMineru();
    } catch {
      ids = [];
    }
    if (!ids.length) {
      get().setFlash({ tone: "warn", text: "没有待解析的论文。可先导入一篇 PDF（⌘N），再回来试解析。" });
      return;
    }
    // 只提交最早的一篇：试解析的目的是验证链路，不给整批压力。
    await get().retryMineruPapers([ids[0]]);
  },

  startMetaBackfill: async () => {
    let count: number | null = null;
    try {
      count = (await repo.listReadyForMeta()).length;
    } catch {
      count = null;
    }
    resolveNotice("meta-paused");
    enqueueBackfill(mineruHost());
    get().setFlash({
      tone: "ok",
      text: count ? `已开始自动补全，共 ${count} 篇待处理（进度见作业面板）。` : "已开始自动补全（进度见作业面板）。",
    });
    return count;
  },

  resumeMineruParses: async () => {
    let count: number | null = null;
    try {
      count = (await repo.listPendingMineru()).length;
    } catch {
      count = null;
    }
    enqueueMineru(() => resumeMineru(mineruHost()));
    get().setFlash({
      tone: count ? "ok" : "warn",
      text: count ? `已继续未完成的解析，共 ${count} 篇（进度见作业面板）。` : "没有待解析的论文。",
    });
    return count;
  },

  backupLibrary: async () => {
    if (get().backupRun.phase === "running") return;
    const key = "backup";
    set({ backupRun: { phase: "running" } });
    // 位置还没选好时什么也不说；选好之后 Rust 发来第一条进度才开始计。
    let task: TaskHandle | null = null;
    const off = await onJobProgress("backup", ({ done, total }) => {
      task ??= startTask({
        kind: "backup",
        title: "正在备份文库",
        cancel: { label: "取消备份", run: () => void cancelBackup().catch(() => {}) },
      });
      task.update({ done, total });
    });
    const onCard = () => get().mode === "system";
    try {
      const where = await backupLibrary();
      // 没有选位置就关掉了：不算失败。
      if (!where) {
        set({ backupRun: { phase: "idle" } });
        return;
      }
      // 记录上次成功备份（本机 localStorage）：设置页据此显示「距上次备份 N 天」与过期提醒。
      let pdfs: number | null = null;
      try {
        pdfs = await repo.pdfCount();
      } catch {
        pdfs = null;
      }
      writeLastBackup({ at: Date.now(), where, papers: get().stats.total, pdfs });
      set({ backupRun: { phase: "idle" } });
      await finishTask(task, { tone: "ok", text: `已备份到 ${where}`, key, durationMs: EXPORT_TOAST_MS }, onCard());
    } catch (err) {
      if (String(err).includes("DESKTOP_ONLY")) {
        set({ backupRun: { phase: "idle" } });
        get().setFlash({ tone: "warn", text: "备份与恢复仅在桌面版可用。", key });
        return;
      }
      if (String(err).includes("BACKUP_CANCELLED")) {
        set({ backupRun: { phase: "idle" } });
        await finishTask(task, { tone: "ok", text: "已取消备份，没有留下未写完的文件。", key }, onCard());
        return;
      }
      const reason = errText(err);
      log.error("store", "备份失败", reason);
      set({ backupRun: { phase: "failed", reason } });
      // 人还在设置页：原因和「重试」就在备份卡上；已经离开才再说一声。
      if (get().mode !== "system") {
        await finishTask(task, {
          tone: "error",
          text: "备份失败，原因见设置页的备份卡。",
          key,
          action: { label: "查看", run: () => get().openSystemCard("backup") },
        });
      }
    } finally {
      off();
      await (task as TaskHandle | null)?.finish(null);
    }
  },

  restoreLibrary: async () => {
    if (!isTauri()) {
      get().setFlash({ tone: "warn", text: "备份与恢复仅在桌面版可用。" });
      return;
    }
    if (restoreChecking) return;
    restoreChecking = true;
    let task: TaskHandle | null = null;
    const off = await onJobProgress("restore", () => {
      task ??= startTask({ kind: "restore", title: "正在校验备份" });
    });
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const summary = await invoke<BackupSummary | null>("restore_library_backup");
      if (!summary) return;
      try {
        const backup = await invoke<Array<{ id: string } & Parameters<typeof restoreRowLabel>[0]>>("restore_staged_titles");
        const current = await liveLibraryTitles();
        const diff = partitionTitles(
          current,
          backup.map((row) => ({ id: row.id, label: restoreRowLabel(row) })),
          RESTORE_TITLE_CAP,
        );
        const lost = diff.onlyCurrent.rows.length + diff.onlyCurrent.hidden;
        await (task as TaskHandle | null)?.finish(null);
        set({
          restorePreview: {
            phase: "previewed",
            summary: restoreSummaryLines(summary, current.length, lost),
            diff,
          },
        });
        get().openDialog("restore-diff");
      } catch (err) {
        await invoke("restore_abandon");
        set({ restorePreview: { phase: "idle" } });
        await finishTask(
          task,
          { tone: "error", text: `无法读取备份标题，已取消恢复，文库未改动。${errText(err)}` },
          get().mode === "system",
        );
      }
    } catch (err) {
      await finishTask(task, { tone: "error", text: `恢复失败：${errText(err)}` }, get().mode === "system");
    } finally {
      restoreChecking = false;
      off();
      await (task as TaskHandle | null)?.finish(null);
    }
  },

  confirmRestore: async () => {
    const preview = get().restorePreview;
    if (preview.phase !== "previewed") return;
    if (!isTauri()) {
      get().setFlash({ tone: "warn", text: "备份与恢复仅在桌面版可用。" });
      return;
    }
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("restore_commit_preview");
      set({ restorePreview: { ...preview, phase: "staged" } });
      await resetEngine();
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch (err) {
      get().setFlash({ tone: "error", text: `恢复未能确认：${errText(err)}。文库未替换。` });
    }
  },

  cancelRestore: async () => {
    const phase = get().restorePreview.phase;
    if (phase === "staged") return;
    if (phase === "previewed" && isTauri()) {
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        await invoke("restore_abandon");
      } catch (err) {
        get().setFlash({ tone: "error", text: `取消恢复失败：${errText(err)}。文库未改动。` });
        return;
      }
    }
    set({ dialog: null, dialogPaperId: null, dialogPaperIds: [], pendingDraftJob: null, restorePreview: { phase: "idle" } });
  },

  exportCurrentDomain: async () => {
    const domainId = get().selectedDomainId;
    if (!domainId) return;
    const domain = await repo.getDomain(domainId);
    if (!domain) return;
    const reading = readingTask();
    try {
      const papers = await repo.papersForExport(domainId, reading.onRead);
      await reading.done();
      await writeExport(`${papers.length} 篇`, () => exportDomain(domain, papers));
    } catch (err) {
      await reading.done();
      exportFailed(err);
    }
  },

  exportPapers: async (plan) => {
    const state = get();
    const now = new Date();
    const sections: Array<{ domain: Domain; papers: PaperDetail[] }> = [];
    let browserName = "paper-field-export.md";
    const reading = readingTask();
    try {
      if (plan.scope === "current") {
        const domainId = state.selectedDomainId;
        if (!domainId) {
          get().setFlash({ tone: "warn", text: "请先选择一个领域，再导出。" });
          return;
        }
        const domain = await repo.getDomain(domainId);
        if (!domain) return;
        sections.push({ domain, papers: await repo.papersForExport(domainId, reading.onRead) });
        browserName = browserExportFilename(domain);
      } else if (plan.scope === "all" || plan.scope === "read") {
        // 全库 / 仅已读按领域分文件夹；同一时间戳让这批文件夹在磁盘上排在一起。
        let before = 0;
        for (const domain of await repo.listDomains()) {
          // 总数按全库算：进度跨领域连续走，不在每个领域归零。
          const papers = await repo.papersForExport(domain.id, (done, total) =>
            reading.onRead(before + done, Math.max(state.stats.total, before + total)),
          );
          before += papers.length;
          const kept = plan.scope === "read" ? papers.filter((p) => p.readingStatus === "read") : papers;
          if (kept.length) sections.push({ domain, papers: kept });
        }
        browserName = browserMultiExportFilename(plan.scope === "read" ? "read" : "export", now);
      } else if (plan.scope === "checked") {
        const ids = state.checkedPaperIds;
        if (!ids.length) {
          get().setFlash({
            tone: "warn",
            text: "尚未勾选任何论文。先在论文列表进入批量模式勾选，再回到这里导出。",
          });
          return;
        }
        // 勾选集可能跨领域：按所属领域分组，各自落进对应文件夹。
        const byDomain = new Map<string, PaperDetail[]>();
        for (const [index, id] of ids.entries()) {
          const detail = await repo.getPaper(id);
          if (!reading.onRead(index + 1, ids.length)) throw new Error("EXPORT_CANCELLED");
          if (!detail) continue;
          const list = byDomain.get(detail.domainId) ?? [];
          list.push(detail);
          byDomain.set(detail.domainId, list);
        }
        for (const [domainId, papers] of byDomain) {
          const domain = await repo.getDomain(domainId);
          if (domain) sections.push({ domain, papers });
        }
        browserName = browserMultiExportFilename("checked", now);
      } else if (plan.scope === "paper") {
        const paperId = state.paper?.id ?? state.selectedPaperId;
        if (!paperId) {
          get().setFlash({ tone: "warn", text: "当前没有打开的论文，无法导出单篇。" });
          return;
        }
        const detail = await repo.getPaper(paperId);
        if (!detail) return;
        sections.push({ domain: detail.domain, papers: [detail] });
        browserName = browserMultiExportFilename("paper", now);
      }
      const noun = plan.format === "bibtex" ? "条 BibTeX 条目" : "篇";
      const count = sections.reduce((total, section) => total + section.papers.length, 0);
      if (!count) {
        get().setFlash({ tone: "warn", text: "所选范围内没有可导出的论文。" });
        return;
      }
      // 格式：默认按领域分文件夹；BibTeX 只含著录信息，合并版把全部内容写进一个 .md。
      const format = plan.format ?? "folders";
      const files =
        format === "bibtex"
          ? buildBibtexExport(sections, now)
          : format === "json"
            ? buildJsonExport(sections, now, plan.include)
            : format === "merged"
              ? buildMergedMarkdownExport(sections, now, plan.include)
              : sections.flatMap((section) => buildDomainExport(section.domain, section.papers, now, plan.include));
      if (format !== "folders") browserName = files[0]?.relativePath ?? browserName;
      await reading.done();
      await writeExport(`${count} ${noun}`, () => writeExportFiles(files, browserName));
    } catch (err) {
      exportFailed(err);
    } finally {
      await reading.done();
    }
  },

  navigatePapers: async (delta) => {
    if (get().mode === "system") return;
    const list = currentList(get());
    if (!list.length) return;
    // 未选中论文时，↓ 直接落到第 1 篇、↑ 落到最后一篇，而不是跳过第 1 篇。
    const idx = list.findIndex((p) => p.id === get().selectedPaperId);
    const index =
      idx === -1
        ? delta > 0
          ? 0
          : list.length - 1
        : Math.min(list.length - 1, Math.max(0, idx + delta));
    const next = list[index];
    if (!next) return;
    set({ revealPaperId: next.id });
    await get().selectPaper(next.id);
  },
}));

const SUMMARY_KEY_FIELDS: Array<{ field: "abstract" | "year" | "venue" | "doi" | "arxivId" | "authors"; label: string; blank: (paper: PaperDetail) => boolean }> = [
  { field: "abstract", label: "摘要", blank: (paper) => !paper.abstract.trim() },
  { field: "year", label: "年份", blank: (paper) => paper.year == null },
  { field: "venue", label: "出处", blank: (paper) => !paper.venue?.trim() },
  {
    field: "doi",
    label: "标识符",
    blank: (paper) => !paper.doi?.trim() && !paper.arxivId?.trim(),
  },
  { field: "authors", label: "作者", blank: (paper) => paper.authors.length === 0 },
];

/** 补全完成通知的一行小结：新增哪些字段、保留哪些手改、仍缺什么（可打开字段 diff 看全部）。 */
function metaSummaryLine(before: MetaSnapshot, after: PaperDetail): string {
  const changes = diffMeta(before, snapshotMeta(after));
  const keptUser = SUMMARY_KEY_FIELDS.filter(({ field, label, blank }) => {
    if (blank(after)) return false;
    // 标识符组（DOI / arXiv 任一）：任一还是手改原值就算保留。
    if (field === "doi") {
      const doiKept =
        after.fieldSources?.doi === "user" &&
        metaValueText("doi", before.doi) === metaValueText("doi", after.doi) &&
        Boolean(after.doi?.trim());
      const arxivKept =
        after.fieldSources?.arxivId === "user" &&
        metaValueText("arxivId", before.arxivId) === metaValueText("arxivId", after.arxivId) &&
        Boolean(after.arxivId?.trim());
      return doiKept || arxivKept;
    }
    void label;
    return (
      after.fieldSources?.[field] === "user" &&
      metaValueText(field, before[field]) === metaValueText(field, after[field])
    );
  }).map(({ label }) => label);
  const missing = SUMMARY_KEY_FIELDS.filter(({ blank }) => blank(after)).map(({ label }) => label);
  const parts: string[] = [];
  if (changes.length) {
    const names = changes
      .slice(0, 3)
      .map((change) => META_FIELD_LABELS[change.field])
      .join("、");
    parts.push(`新增/更新 ${changes.length} 项（${names}${changes.length > 3 ? " 等" : ""}）`);
  } else {
    parts.push("没有字段被改动");
  }
  if (keptUser.length) parts.push(`保留你的手改（${keptUser.join("、")}）`);
  if (missing.length) parts.push(`仍缺：${missing.join("、")}`);
  return `${parts.join("；")}。阅读状态未改动。`;
}

function rememberLookup(
  set: (partial: Partial<FieldState>) => void,
  get: () => FieldState,
  paperId: string,
  result: LookupResult,
) {
  const hint = result.notices.length ? { paperId, notices: result.notices } : null;
  const current = get().lookupHint;
  const biblio = get().biblio;
  const budgetKnown = result.openalexRemainingUsd != null || result.openalexLimitUsd != null;
  set({
    lookupHint: hint ?? (current?.paperId === paperId ? null : current),
    // 查询落空的记录：资料栏据此给「补充 arXiv / DOI 再查」内联入口。
    lookupOutcome: { paperId, at: Date.now(), found: Boolean(result.meta) },
    ...(budgetKnown
      ? {
          biblio: {
            ...biblio,
            openalexRemainingUsd: result.openalexRemainingUsd,
            openalexLimitUsd: result.openalexLimitUsd,
          },
        }
      : {}),
  });
}

/**
 * 把一篇论文当前的全部笔记草稿逐块落库：成功的清掉草稿，失败的保留并计数。
 * 「保存本篇全部」与跨论文的「保存全部草稿」共用（同一套失败语义）。
 */
async function persistPaperDrafts(paperId: string): Promise<{ saved: number; failed: NoteKind[] }> {
  const drafts = useField.getState().drafts[paperId];
  const kinds = NOTE_DISPLAY_ORDER.filter((kind) => drafts?.[kind] !== undefined);
  const failed: NoteKind[] = [];
  let saved = 0;
  for (const kind of kinds) {
    const writeKey = noteWriteKey(paperId, kind);
    if (noteWriteInflight.has(writeKey)) {
      saved += 1;
      continue;
    }
    try {
      await useField.getState().saveNote(paperId, kind, drafts![kind]!);
      if (useField.getState().drafts[paperId]?.[kind] === undefined) saved += 1;
      else failed.push(kind);
    } catch (err) {
      log.error("store", "保存笔记草稿：单块失败", err);
      failed.push(kind);
    }
  }
  return { saved, failed };
}

/**
 * 单篇 AI / 文献库作业的结果。人还在这篇论文上：「进行中」的通知就地变成结果；
 * 已经去了别处：改发通知卡片（留在列表里），免得一闪而过、也分不清说的是哪篇。
 */
function reportPaperJob(
  paperId: string,
  key: string,
  result: {
    tone: Flash["tone"];
    /** 论文名（带「」）。 */
    label: string;
    title: string;
    /** 缺省的句子是「论文名 + title：detail」；给了 text 就整句用它。 */
    detail?: string;
    text?: string;
    /** 有字段 / 笔记变更可看。 */
    hasDiff?: boolean;
  },
): void {
  const state = useField.getState();
  const here = state.mode !== "system" && (state.paper?.id ?? state.selectedPaperId) === paperId;
  const { tone, label, title, detail, text, hasDiff } = result;
  if (here) {
    state.setFlash({
      tone,
      text: text ?? `${label}${title}：${detail}`,
      key,
      ...(hasDiff
        ? { action: { label: "查看变更", run: () => useField.getState().openDialog("ai-diff", paperId) } }
        : {}),
    });
    return;
  }
  endProgress(key);
  const action: NoticeAction = hasDiff
    ? { label: "查看变更", to: "diff", target: paperId }
    : { label: "打开论文", to: "fulltext", target: paperId };
  pushNotice({ key, tone, title, body: text ?? `${label}：${detail}`, actions: [action] });
}

/** 新建论文后查文献库：一条通知从「正在查询」变成查到了什么。 */
async function lookupNewPaper(paperId: string, startText: string, llm: boolean): Promise<void> {
  const { setFlash, runPrepareMeta } = useField.getState();
  const key = `create:${paperId}`;
  setFlash({ tone: "ok", text: startText, key, progress: true });
  const startedAt = Date.now();
  try {
    const before = await repo.getPaper(paperId);
    await runPrepareMeta(paperId, false, true, { llm });
    const after = await repo.getPaper(paperId);
    // 查询期间论文被删掉了：没有结果可说。
    if (!before || !after) return;
    const created = `已创建${paperLabel(after)}`;
    const filled = diffMeta(snapshotMeta(before), snapshotMeta(after)).length;
    const outcome = useField.getState().lookupOutcome;
    const looked = outcome?.paperId === paperId && outcome.at >= startedAt ? outcome : null;
    if (filled) setFlash({ tone: "ok", text: `${created}，已补全 ${filled} 项信息。`, key });
    else if (!isTauri()) setFlash({ tone: "ok", text: `${created}。浏览器预览不查询文献库。`, key });
    else if (looked?.found) setFlash({ tone: "ok", text: `${created}，文献库信息与现有内容一致。`, key });
    else if (looked) {
      setFlash({ tone: "warn", text: `${created}。没有查到，可在资料栏补充 arXiv 编号或 DOI 再查。`, key });
    } else setFlash({ tone: "warn", text: `${created}，但查询没有完成，可稍后在资料栏重查。`, key });
  } catch (err) {
    log.error("store", "新建论文后的查询失败", err);
  } finally {
    endProgress(key);
  }
}

/** 重新提交解析后：没有解析失败的论文了，就撤下「解析失败 / 已暂停」的通知。 */
async function settleParseNotices(): Promise<void> {
  try {
    if ((await repo.listFailedMineru()).length) return;
    for (const key of ["parse-failed", "parse-paused", "parse-stale"]) resolveNotice(key);
  } catch {
    // 查不到就留着通知，用户可以自己关。
  }
}

/** 启动时设置文件读不出来：不等用户走到设置页才发现；读到了就撤下上次的。 */
function reportSettingsLoad(errors: FieldState["settingsLoadError"]): void {
  const cards = [
    { reason: errors.llm ?? errors.secrets, name: "AI 服务", anchor: "llm" },
    { reason: errors.mineru, name: "MinerU", anchor: "mineru" },
    { reason: errors.biblio, name: "文献库", anchor: "biblio" },
  ].filter((card) => card.reason);
  if (!cards.length) {
    resolveNotice("settings-load");
    return;
  }
  pushNotice({
    key: "settings-load",
    tone: "error",
    title: "设置没有读出来",
    body: `${cards.map((card) => card.name).join("、")}设置文件无法读取，当前显示的是默认值。原文件没有改动，原因见设置页。`,
    needsDecision: true,
    actions: [{ label: "去设置", to: "settings", target: cards[0]!.anchor }],
  });
}

/** 改领域之后的提示：各入口同一句话，没跟过去时给「去看看」，都能撤销。 */
function movedFlash(paperId: string, from: string | null, to: string, followed: boolean): Flash {
  const name = useField.getState().domains.find((d) => d.id === to)?.name;
  const flash: Flash = {
    tone: "ok",
    key: `move:${paperId}`,
    text: name ? `论文已移动到「${name}」。` : "论文已移动到新领域。",
  };
  if (!from || from === to) return flash;
  flash.durationMs = MOVE_UNDO_TOAST_MS;
  flash.action = {
    label: "撤销",
    run: () => void useField.getState().movePaperBack(from, paperId, { follow: followed }).catch(() => {}),
  };
  if (!followed) {
    flash.secondary = {
      label: "去看看",
      run: () =>
        void (async () => {
          await useField.getState().selectDomain(to);
          await useField.getState().selectPaper(paperId);
        })().catch(() => {}),
    };
  }
  return flash;
}

async function undoMerge(undo: MergeUndo, returnThere: boolean): Promise<void> {
  const { setFlash } = useField.getState();
  const key = `merge:${String(undo.domain.id)}`;
  try {
    const count = await repo.undoMerge(undo);
    // 合并时从来源领域被带到目标领域、现在还在那里的，带回去。
    if (returnThere && useField.getState().selectedDomainId === undo.intoDomainId) {
      selectionEpoch += 1;
      useField.setState({ selectedDomainId: String(undo.domain.id), selectedPaperId: null, paper: null, papers: [] });
    }
    await reloadAfterWrite();
    setFlash({ tone: "ok", key, text: `已撤销合并：恢复领域「${String(undo.domain.name)}」，移回 ${count} 篇论文。` });
  } catch (err) {
    setFlash({ tone: "error", key, text: `撤销合并失败：${errText(err)}，数据未改动。` });
  }
}

/** 撤销批量移动：各回各的原领域；之后又被移走的论文保持现状。 */
async function undoBatchMove(origins: Map<string, string>, movedTo: string, key: string): Promise<void> {
  const { setFlash, refresh } = useField.getState();
  try {
    const byOrigin = new Map<string, string[]>();
    let restored = 0;
    for (const [id, from] of origins) {
      if ((await repo.getPaper(id))?.domainId !== movedTo) continue;
      byOrigin.set(from, [...(byOrigin.get(from) ?? []), id]);
      restored += 1;
    }
    for (const [from, group] of byOrigin) await repo.movePapers(group, from);
    await refresh();
    setFlash({ tone: "ok", text: `已把 ${restored} 篇论文移回原领域。`, key });
  } catch (err) {
    setFlash({ tone: "error", text: `撤销批量移动失败：${errText(err)}`, key });
  }
}

/** 这批论文里各篇真正会变的标签（本来就有 / 本来就没有的不算）：撤销只动这些。 */
async function tagChanges(ids: string[], wanted: string[], mode: "add" | "remove"): Promise<Map<string, string[]>> {
  const changed = new Map<string, string[]>();
  for (const id of ids) {
    const tags = (await repo.getPaper(id).catch(() => null))?.tags;
    const touched = tags ? wanted.filter((tag) => tags.includes(tag) === (mode === "remove")) : [];
    if (touched.length) changed.set(id, touched);
  }
  return changed;
}

function flashTagChange(text: string, changed: Map<string, string[]>, mode: "add" | "remove", key: string): void {
  const { setFlash, refresh } = useField.getState();
  const undo = async () => {
    try {
      // 标签组合相同的论文一起写回。
      const groups = new Map<string, { ids: string[]; tags: string[] }>();
      for (const [id, tags] of changed) {
        const name = JSON.stringify(tags);
        const group = groups.get(name) ?? { ids: [], tags };
        group.ids.push(id);
        groups.set(name, group);
      }
      for (const group of groups.values()) {
        await repo.applyTagsToPapers(group.ids, group.tags, mode === "add" ? "remove" : "add");
      }
      await refresh();
      setFlash({ tone: "ok", text: `已撤销 ${changed.size} 篇论文的标签改动。`, key });
    } catch (err) {
      setFlash({ tone: "error", text: `撤销标签改动失败：${errText(err)}`, key });
    }
  };
  setFlash({
    tone: "ok",
    text,
    key,
    ...(changed.size ? { action: { label: "撤销", run: () => void undo() } } : {}),
  });
}

/** 就地更新当前领域现场的一部分（保留其他字段）；只在阅读页且已选领域时记。 */
function rememberDomainSpotPartial(
  state: Pick<FieldState, "mode" | "selectedDomainId" | "search" | "selectedPaperId">,
  patch: { search?: string; paperId?: string | null },
): void {
  if (state.mode !== "field" || !state.selectedDomainId) return;
  const current = domainSpotOf(state.selectedDomainId);
  saveDomainSpot(state.selectedDomainId, {
    search: patch.search !== undefined ? patch.search : current?.search ?? "",
    paperId: patch.paperId !== undefined ? patch.paperId : current?.paperId ?? null,
    listTop: current?.listTop ?? 0,
    at: Date.now(),
  });
}

function mineruHost(autoMeta?: boolean) {
  return {
    mineru: () => useField.getState().mineru,
    // 门禁派生口径：任一 enabled 且（requiresKey ? 已存 Key : 免 Key）的提供商。
    hasKey: () => hasUsableProvider(useField.getState().settings),
    autoBackfill: () => loadAutoBackfill(),
    refresh: () => useField.getState().refresh(),
    flash: (tone: "ok" | "warn" | "error", text: string, action?: { label: string; run: () => void }) =>
      useField.getState().setFlash({ tone, text, ...(action ? { action } : {}) }),
    notice: (input: NoticeInput) => void pushNotice(input),
    prepare: (paperId: string, overwrite: boolean, quiet: boolean) =>
      useField.getState().runPrepareMeta(paperId, overwrite, quiet),
    // 缺省（undefined / true）：解析完成自动排队 AI 补全（既有流程）。
    autoMeta: autoMeta === false ? false : true,
  };
}

function mineruStopCopy(count: number): string {
  return `已在本机停止解析，${count} 篇不再写入。远端任务不撤回，可能仍在继续，配额或页数可能已经计入。`;
}

function errText(err: unknown): string {
  return redactSecrets(err instanceof Error ? err.message : String(err));
}

async function dropUnreachableLinks(paperId: string): Promise<void> {
  const paper = await repo.getPaper(paperId);
  if (!paper) return;
  for (const key of ["codeUrl", "projectPage"] as const) {
    const raw = paper[key];
    if (!raw || paper.fieldSources?.[key] === "user") continue;
    // Schemeless AI links (`github.com/x`) are stored as https:// only if reachable.
    const url = withDefaultScheme(raw);
    let next: string | null | undefined;
    // Not an http(s) URL even after completion (`localhost:3000`, `v1`): drop without probing.
    if (!safeHttpUrl(url)) {
      next = null;
    } else {
      const reach = await verifyReachable(url);
      if (url !== raw.trim()) {
        // A prefix we added is a guess (`v1.2` -> https://v1.2): keep it only when proven reachable.
        next = reach === "reachable" ? url : null;
      } else if (reach === "unreachable") {
        next = null;
      }
    }
    // 校验可能要十几秒：期间用户改过这个链接就不再动它（条件写入）。
    if (next !== undefined && next !== raw) await repo.replaceLinkIf(paperId, key, raw, next);
  }
}

async function moveBatch(ids: string[], domainId: string): Promise<void> {
  if (!ids.length) return;
  const { setFlash } = useField.getState();
  const key = batchToastKey();
  const before = useField.getState();
  selectionEpoch += 1;
  useField.setState({ dialog: null, dialogPaperIds: [] });
  const wait = startWait(() => setFlash({ tone: "ok", key, progress: true, text: `正在移动 ${ids.length} 篇论文…` }));
  let shortened: PaperListItem[] | null = null;
  try {
    const origins = new Map<string, string>();
    const saving = saveBatchInstantly(new Map(ids.map((id) => [id, { domainId }])), async () => {
      // 撤销要回到的领域各篇可能不同：移动前逐篇记下。
      for (const id of ids) {
        const from = (await repo.getPaper(id).catch(() => null))?.domainId;
        if (from && from !== domainId) origins.set(id, from);
      }
      await repo.movePapers(ids, domainId);
    });
    // 移走的先从本领域列表里拿掉（跨领域检索的结果仍然列着它们）。
    if (!hasStructuredQuery(before.search) && domainId !== before.selectedDomainId) {
      shortened = useField.getState().papers.filter((row) => !ids.includes(row.id));
      useField.setState({ papers: shortened });
    }
    await saving;
    // 批量模式保留：refresh 会把勾选裁剪到当前可见列表（移走的自动退出勾选集）。
    await reloadAfterWrite();
    await wait.end();
    const domain = useField.getState().domains.find((d) => d.id === domainId);
    setFlash({
      tone: "ok",
      text: domain ? `已将 ${ids.length} 篇论文移动到「${domain.name}」。` : `已将 ${ids.length} 篇论文移动到新领域。`,
      key,
      ...(origins.size
        ? {
            durationMs: MOVE_UNDO_TOAST_MS,
            action: { label: "撤销", run: () => void undoBatchMove(origins, domainId, key) },
            ...(useField.getState().mode === "field" && useField.getState().selectedDomainId === domainId
              ? {}
              : { secondary: { label: "去看看", run: () => void useField.getState().selectDomain(domainId).catch(() => {}) } }),
          }
        : {}),
    });
  } catch (err) {
    if (shortened && useField.getState().papers === shortened) useField.setState({ papers: before.papers });
    else void useField.getState().refresh().catch(() => {});
    await wait.end();
    setFlash({
      tone: "error",
      key,
      text: `批量移动失败：${errText(err)}，数据未改动。`,
      action: { label: "重试", run: () => void moveBatch(ids, domainId).catch(() => {}) },
    });
    throw err;
  }
}

/** 批量改阅读状态：界面一次全改，逐篇落库；中途失败时只退回没存成的那些，并如实报数。 */
async function markBatch(ids: string[], status: ReadingStatus): Promise<void> {
  if (!ids.length) return;
  const { setFlash } = useField.getState();
  const labels = { unread: "未读", reading: "在读", read: "已读" };
  const changed: ReadingUndo[] = [];
  const key = batchToastKey();
  const undo = async () => {
    try {
      let restored = 0;
      for (const before of changed) {
        // 批量标记之后又改过状态的论文保持现状。
        if ((await repo.getPaper(before.paperId))?.readingStatus !== status) continue;
        if (before.readingSince === undefined) await repo.setReadingStatus(before.paperId, before.status, before.readAt);
        else await repo.setReadingStatus(before.paperId, before.status, before.readAt, before.readingSince);
        noteReadingStatus(before.paperId, before.status);
        restored += 1;
      }
      await reloadAfterWrite();
      setFlash({ tone: "ok", text: `已撤销 ${restored} 篇论文的阅读状态。`, key });
    } catch (err) {
      setFlash({ tone: "error", text: `撤销批量标记失败：${errText(err)}` });
    }
  };
  const state = useField.getState();
  useField.setState({ pendingReadingUndos: state.pendingReadingUndos.filter((item) => !ids.includes(item.paperId)) });
  const patches = new Map(ids.map((id) => [id, readingPatch(shownPaper(state, id), status)]));
  const edits = ids.map((id) => ({ id, edit: beginEdit(id, patches.get(id)!, shownPaper(state, id)) }));
  paintPapers(patches);
  let done = 0;
  const wait = startWait(() =>
    setFlash({ tone: "ok", key, progress: true, text: `正在标为${labels[status]}（${done}/${ids.length}）…` }),
  );
  const undoAction = () => (changed.length ? { action: { label: "撤销", run: () => void undo() } } : {});
  try {
    for (const { id, edit } of edits) {
      await edit.turn;
      const before = await repo.getPaper(id);
      // 只有用户入口走到这里（AI 永远不会批量标已读）；repo 内维护 read_at 往返语义。
      await repo.setReadingStatus(id, status);
      edit.saved();
      done += 1;
      wait.update();
      noteReadingStatus(id, status);
      if (before && before.readingStatus !== status)
        changed.push({
          paperId: id,
          status: before.readingStatus,
          readAt: before.readAt,
          ...(before.readingSince !== undefined ? { readingSince: before.readingSince } : {}),
        });
    }
    await reloadAfterWrite();
    await wait.end();
    setFlash({ tone: "ok", text: `已将 ${ids.length} 篇论文标为${labels[status]}。`, key, ...undoAction() });
  } catch (err) {
    const rest = edits.slice(done);
    paintPapers(new Map(rest.map(({ id, edit }) => [id, edit.failed()])));
    if (done) await reloadAfterWrite();
    await wait.end();
    setFlash({
      tone: "error",
      key,
      text: done
        ? `${done} 篇已标为${labels[status]}，${rest.length} 篇没有保存：${errText(err)}。`
        : `批量标记失败：${errText(err)}，数据未改动。`,
      action: { label: "重试", run: () => void markBatch(rest.map(({ id }) => id), status).catch(() => {}) },
    });
    throw err;
  }
}

async function tagBatch(ids: string[], tags: string[], mode: "add" | "remove"): Promise<void> {
  const wanted = [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))];
  if (!ids.length || !wanted.length) return;
  const state = useField.getState();
  const { setFlash } = state;
  const key = batchToastKey();
  const patches = new Map<string, InstantPatch>();
  for (const id of ids) {
    const shown = shownPaper(state, id);
    if (!shown) continue;
    patches.set(id, {
      tags:
        mode === "add"
          ? [...shown.tags, ...wanted.filter((tag) => !shown.tags.includes(tag))]
          : shown.tags.filter((tag) => !wanted.includes(tag)),
    });
  }
  useField.setState({ dialog: null, dialogPaperIds: [] });
  const wait = startWait(() => setFlash({ tone: "ok", key, progress: true, text: `正在更新 ${ids.length} 篇论文的标签…` }));
  try {
    let changed = new Map<string, string[]>();
    await saveBatchInstantly(patches, async () => {
      changed = await tagChanges(ids, wanted, mode);
      await repo.applyTagsToPapers(ids, wanted, mode);
    });
    await reloadAfterWrite();
    await wait.end();
    flashTagChange(
      mode === "add"
        ? `已为 ${ids.length} 篇论文添加标签：${wanted.join("、")}。`
        : `已从 ${ids.length} 篇论文移除标签：${wanted.join("、")}。`,
      changed,
      mode,
      key,
    );
  } catch (err) {
    await wait.end();
    setFlash({
      tone: "error",
      key,
      text: `批量${mode === "add" ? "添加" : "移除"}标签失败：${errText(err)}，数据未改动。`,
      action: { label: "重试", run: () => void tagBatch(ids, wanted, mode).catch(() => {}) },
    });
    throw err;
  }
}

/** 导出前逐篇读库：显示读到第几篇，可以取消。读完就收起，系统的文件夹选择框开着时界面保持安静。 */
function readingTask(): { onRead: (done: number, total: number) => boolean; done: () => Promise<void> } {
  let stop = false;
  const task = startTask({
    kind: "export",
    title: "正在读取论文",
    cancel: { label: "取消导出", run: () => (stop = true) },
  });
  return {
    onRead: (done, total) => {
      task.update({ done, total });
      return !stop;
    },
    done: async () => void (await task.finish(null)),
  };
}

/** 选好文件夹之后才开始计进度；写完报位置。 */
async function writeExport(what: string, write: () => Promise<string>): Promise<void> {
  let task: TaskHandle | null = null;
  const off = await onJobProgress("export", ({ done, total }) => {
    task ??= startTask({ kind: "export", title: "正在写入导出文件" });
    task.update({ done, total });
  });
  try {
    const where = await write();
    await finishTask(task, { tone: "ok", text: `已导出 ${what} · ${where}`, key: "export", durationMs: EXPORT_TOAST_MS });
  } finally {
    off();
    await (task as TaskHandle | null)?.finish(null);
  }
}

/** 取消（在进度卡上，或关掉系统的选择框）不算失败，也不用再说一遍。 */
function exportFailed(err: unknown): void {
  if (String(err).includes("EXPORT_CANCELLED")) {
    useField.setState({ flash: null });
    return;
  }
  useField.getState().setFlash({ tone: "error", text: err instanceof Error ? err.message : String(err), key: "export" });
}
