import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { ModelCombobox } from "./ModelCombobox";
import {
  testMineru,
  type MineruLanguage,
  type MineruModelVersion,
  type MineruProviderKind,
  type MineruSaveInput,
  type MineruTier,
  type ProviderHealth,
} from "../lib/mineru";
import { providerLabel, mineruFixHint } from "../lib/mineruPlan";
import {
  hasUsableProvider,
  LLM_PRESETS,
  listLlmModels,
  originOf,
  presetById,
  testLlmProvider,
  type LlmSaveInput,
} from "../lib/settings";
import { loadAutoBackfill, loadTaskPrimary, saveAutoBackfill, saveTaskPrimary, type AiTask } from "../lib/aiPrefs";
import type { LlmProviderView } from "../lib/types";
import { MODE_LABELS } from "../lib/types";
import { biblioEmailConfigured, type BiblioSaveInput } from "../lib/biblio";
import { BACKUP_STALE_DAYS, daysSinceBackup, readLastBackup, type BackupRecord } from "../lib/backup";
import { DEFAULT_EXPORT_CONTENT, type ExportContentOptions } from "../lib/export";
import { repo } from "../lib/repo";
import {
  bindingLabel,
  currentKeymap,
  DEFAULT_KEYMAP,
  KEYMAP_ACTIONS,
  resetKeymap,
  saveKeyBinding,
  type KeyBinding,
  type KeymapAction,
} from "../lib/keymap";
import { readAppVersion } from "../lib/diagnostics";
import { checkAppUpdateInfo, installAppUpdate, type AppUpdateInfo } from "../lib/updater";
import { openExternal } from "../lib/urls";
import { formatDate, isTauri, modLabel, pad2, uid } from "../lib/util";
import { useField, type ExportFormat } from "../store";
import { LogPanel } from "./LogPanel";
import { TrashCard } from "./TrashCard";
import { PremigrateList } from "./PremigrateList";
import { PreRestoreList } from "./PreRestoreList";
import { SecretsOverview } from "./SecretsOverview";
import { detailsMotion } from "../lib/motion";
import { stageMotion, useSection } from "./motion";
import { startTask } from "../tasks";
import { ScrollArea } from "./ScrollArea";
import { TaskView, useRunningTask } from "./TaskProgress";
import { useDelayedFlag } from "./useDelayedFlag";
import {
  Button,
  ChoiceField,
  Dialog,
  ExportOptions,
  Field,
  Icon,
  RadioGroup,
  Segmented,
  SlowNote,
  Switch,
  type Choice,
} from "./ui";

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ---------- 设置页离开守卫：三块表单注册 isDirty / save / discard，setMode 离开前询问 ----------

interface SettingsGuardEntry {
  id: string;
  title: string;
  isDirty: () => boolean;
  save: () => Promise<void>;
  discard: () => void;
}

/** 模块级注册表：SystemView 的三块表单各注册一条；守卫函数在决策时刻实时读取。 */
const settingsGuards: SettingsGuardEntry[] = [];

function registerSettingsGuard(entry: SettingsGuardEntry): () => void {
  settingsGuards.push(entry);
  return () => {
    const index = settingsGuards.indexOf(entry);
    if (index >= 0) settingsGuards.splice(index, 1);
  };
}

export function dirtySettingsCards(): SettingsGuardEntry[] {
  return settingsGuards.filter((entry) => entry.isDirty());
}

/** 注册一条守卫；isDirty/save/discard 每次渲染刷新到 ref，注册本身只做一次。 */
function useSettingsGuard(
  id: string,
  title: string,
  dirty: boolean,
  onDirty: (id: string, dirty: boolean) => void,
  handlers: Pick<SettingsGuardEntry, "isDirty" | "save" | "discard">,
): void {
  const ref = useRef(handlers);
  ref.current = handlers;
  // 目录上的「未保存」记号：这一类没在显示时也看得到。
  useEffect(() => onDirty(id, dirty), [id, dirty, onDirty]);
  useEffect(() => {
    const entry: SettingsGuardEntry = {
      id,
      title,
      isDirty: () => ref.current.isDirty(),
      save: () => ref.current.save(),
      discard: () => ref.current.discard(),
    };
    return registerSettingsGuard(entry);
  }, [id, title]);
}

interface DirtyBlockProps {
  focused: boolean;
  onDirty: (id: string, dirty: boolean) => void;
}

// ---------- 非敏感草稿：dirty 时写 localStorage（不含 Key / Token），挂载时恢复 ----------

/** 三块表单的草稿键；Key 与 Token 永不写入草稿。 */
const LLM_DRAFT_KEY = "paper-field.settings-draft.llm";
const MINERU_DRAFT_KEY = "paper-field.settings-draft.mineru";
const BIBLIO_DRAFT_KEY = "paper-field.settings-draft.biblio";

function readSettingsDraft<T>(key: string): T | null {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(key);
    const value = raw ? (JSON.parse(raw) as unknown) : null;
    return value && typeof value === "object" ? (value as T) : null;
  } catch {
    return null;
  }
}

function writeSettingsDraft(key: string, value: unknown): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 写不进（隐私模式等）：草稿只是额外保护，不影响表单本身。
  }
}

/** 设置页的分类：左侧目录一项一类，右侧一次只显示选中的这一类。 */
const SYSTEM_PAGES = [
  { id: "start", title: "上手清单" },
  { id: "ai", title: "AI 服务" },
  { id: "parse", title: "PDF 解析" },
  { id: "biblio", title: "文献库" },
  { id: "data", title: "导出与备份" },
  { id: "keys", title: "快捷键" },
  { id: "secrets", title: "密钥" },
  { id: "about", title: "更新与日志" },
] as const;

type SystemPageId = (typeof SYSTEM_PAGES)[number]["id"];

/**
 * 设置页卡片清单：分类、搜索过滤与深链（openSystemCard 的 anchor）共用的
 * 唯一事实来源，顺序即页面顺序。keywords 是搜索的补充词表（标题之外的常用叫法）。
 */
const SYSTEM_CARDS = [
  { id: "setup", page: "start", title: "上手清单", keywords: ["上手", "新手", "清单", "向导", "最小", "入门"] },
  {
    id: "llm",
    page: "ai",
    title: "AI 服务",
    keywords: ["AI", "Key", "API Key", "提供商", "模型", "Base URL", "用量", "补全", "openai", "deepseek", "ollama"],
  },
  {
    id: "mineru",
    page: "parse",
    title: "MinerU 解析服务",
    keywords: ["MinerU", "解析", "PDF", "SSH", "Token", "doclib", "解析源", "回退", "本地", "本机", "远程电脑"],
  },
  {
    id: "biblio",
    page: "biblio",
    title: "文献库",
    keywords: ["文献库", "OpenAlex", "Crossref", "Semantic Scholar", "arXiv", "邮箱", "论文信息", "著录", "API Key"],
  },
  { id: "export", page: "data", title: "导出", keywords: ["导出", "Markdown", "JSON", "BibTeX", "分享", "md", "json", "bib"] },
  { id: "backup", page: "data", title: "备份与恢复", keywords: ["备份", "恢复", "zip", "原数据", "文库"] },
  { id: "domain-trash", page: "data", title: "回收站", keywords: ["回收站", "论文", "领域", "恢复", "删除", "误删", "快照"] },
  { id: "shortcuts", page: "keys", title: "快捷键", keywords: ["快捷键", "键盘", "⌘", "shortcut"] },
  {
    id: "secrets",
    page: "secrets",
    title: "密钥",
    keywords: ["密钥", "Key", "Token", "令牌", "清除", "钥匙串", "机密"],
  },
  { id: "update", page: "about", title: "软件更新", keywords: ["更新", "版本", "升级", "重启"] },
  { id: "logs", page: "about", title: "日志", keywords: ["日志", "log", "错误", "警告", "排查", "复制"] },
] as const satisfies ReadonlyArray<{ id: string; page: SystemPageId; title: string; keywords: readonly string[] }>;

type SystemCardId = (typeof SYSTEM_CARDS)[number]["id"];

/** 搜索匹配：标题或关键词任一命中即保留该卡片；空查询保留全部。 */
export function settingsCardMatches(
  card: { title: string; keywords: readonly string[] },
  query: string,
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (
    card.title.toLowerCase().includes(q) ||
    card.keywords.some((keyword) => keyword.toLowerCase().includes(q))
  );
}

export function SystemView() {
  const section = useSection();
  const systemFocus = useField((s) => s.systemFocus);
  const setMode = useField((s) => s.setMode);
  const selectPaper = useField((s) => s.selectPaper);
  const clearSystemFocus = useField((s) => s.clearSystemFocus);
  const setSettingsLeaveGuard = useField((s) => s.setSettingsLeaveGuard);
  const pendingMode = useField((s) => s.pendingMode);
  const continuePendingMode = useField((s) => s.continuePendingMode);
  const cancelPendingMode = useField((s) => s.cancelPendingMode);
  const [leaveError, setLeaveError] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  // 必做的两项还没做完时先看上手清单，之后默认停在最常改的 AI 服务。
  const [page, setPage] = useState<SystemPageId>(() => {
    const { domains, stats } = useField.getState();
    return domains.length && stats.total ? "ai" : "start";
  });
  const [dirtyIds, setDirtyIds] = useState<readonly string[]>([]);
  const [focusedCard, setFocusedCard] = useState<SystemCardId | null>(null);
  const scrollRef = useRef<HTMLElement | null>(null);

  const onDirty = useCallback((id: string, dirty: boolean) => {
    setDirtyIds((prev) => (prev.includes(id) === dirty ? prev : dirty ? [...prev, id] : prev.filter((item) => item !== id)));
  }, []);

  // 深链（通知里的「去设置」等）：先换到那一类，再由下面的 effect 滚动并高亮。
  const [seenFocus, setSeenFocus] = useState<typeof systemFocus>(null);
  if (systemFocus !== seenFocus) {
    setSeenFocus(systemFocus);
    const target = SYSTEM_CARDS.find((card) => card.id === systemFocus?.anchor);
    if (target) {
      setPage(target.page);
      setQuery("");
    }
  }

  // 查找时跨分类列出命中的卡片，否则只显示当前分类。没显示的只是隐藏：表单里没保存的修改要留着。
  const searching = Boolean(query.trim());
  const visibleCards = SYSTEM_CARDS.filter((card) => (searching ? settingsCardMatches(card, query) : card.page === page));
  const show = (id: SystemCardId) => visibleCards.some((card) => card.id === id);
  const visiblePages = SYSTEM_PAGES.filter((item) => !searching || visibleCards.some((card) => card.page === item.id));

  function openPage(id: SystemPageId) {
    setQuery("");
    setPage(id);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }

  useEffect(() => {
    if (!systemFocus) return;
    const el = document.getElementById(`settings-${systemFocus.anchor}`);
    if (!el) return;
    el.scrollIntoView?.({ block: "start" });
    setFocusedCard(systemFocus.anchor as SystemCardId);
    const timer = window.setTimeout(() => setFocusedCard(null), 2400);
    return () => window.clearTimeout(timer);
  }, [systemFocus]);

  async function returnToPrevious() {
    const target = systemFocus?.returnTo;
    if (!target) return;
    clearSystemFocus();
    try {
      await setMode(target.mode);
      if (target.paperId) await selectPaper(target.paperId);
    } catch {
      // 返回途中出错不影响已清除的深链状态；模式切换失败有各自的提示。
    }
  }

  // 离开守卫：setMode 离开设置页前询问（有未保存修改时记 pendingMode，本页弹三选）。
  useEffect(() => {
    setSettingsLeaveGuard(() => settingsGuards.some((entry) => entry.isDirty()));
    return () => setSettingsLeaveGuard(null);
  }, [setSettingsLeaveGuard]);

  // 关窗 / 刷新前的最后保护（浏览器预览生效；桌面端以离开拦截为主）。
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (settingsGuards.some((entry) => entry.isDirty())) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  async function saveAllAndLeave() {
    setLeaveError(null);
    const dirty = dirtySettingsCards();
    try {
      for (const entry of dirty) await entry.save();
      await continuePendingMode();
    } catch (err) {
      setLeaveError(`保存失败：${errText(err)}。`);
    }
  }

  function discardAllAndLeave() {
    for (const entry of dirtySettingsCards()) entry.discard();
    setLeaveError(null);
    void continuePendingMode();
  }

  const dirtyCards = pendingMode !== null ? dirtySettingsCards() : [];

  const backLabel = systemFocus?.returnTo
    ? systemFocus.returnTo.paperId
      ? "返回原论文"
      : `返回${MODE_LABELS[systemFocus.returnTo.mode].zh}模式`
    : "";

  return (
    <section ref={stageMotion} className="ef-read" id="stage" aria-labelledby="system-title">
      <ScrollArea className="ef-system" rootClassName="ef-system-scroll" ref={scrollRef}>
        <div className="ef-system-inner">
          <div className="ef-system-head">
            <h1 id="system-title">设置</h1>
            {systemFocus?.returnTo ? (
              <p className="ef-system-back">
                <Button type="button" size="sm" onClick={() => void returnToPrevious()}>
                  ← {backLabel}
                </Button>
              </p>
            ) : null}
          </div>

          <div className="ef-system-layout">
            <nav className="ef-system-nav" aria-label="设置目录">
              <label className="ef-system-search">
                <input
                  type="search"
                  value={query}
                  placeholder="查找设置"
                  aria-label="查找设置"
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setQuery("");
                  }}
                />
              </label>
              <ul>
                {visiblePages.map((item) => {
                  const active = !searching && page === item.id;
                  const dirty = SYSTEM_CARDS.some((card) => card.page === item.id && dirtyIds.includes(card.id));
                  return (
                    <li key={item.id}>
                      <a
                        href={`#settings-page-${item.id}`}
                        className={active ? "is-active" : ""}
                        aria-current={active ? "page" : undefined}
                        onClick={(e) => {
                          e.preventDefault();
                          openPage(item.id);
                        }}
                      >
                        {item.title}
                        {dirty ? <small>未保存</small> : null}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </nav>

            <div className="ef-system-blocks">
              {visibleCards.length === 0 ? (
                <p className="ef-system-no-match" role="status">
                  没有找到「{query.trim()}」
                </p>
              ) : null}

              <div hidden={!show("setup")}><SetupChecklistBlock focused={focusedCard === "setup"} /></div>
              <div hidden={!show("llm")}><LlmSettingsBlock focused={focusedCard === "llm"} onDirty={onDirty} /></div>
              <div hidden={!show("mineru")}><MineruSettings focused={focusedCard === "mineru"} onDirty={onDirty} /></div>
              <div hidden={!show("biblio")}><BiblioSettings focused={focusedCard === "biblio"} onDirty={onDirty} /></div>
              <div hidden={!show("export")}><ExportBlock focused={focusedCard === "export"} /></div>
              {/* 回收站为空时不显示任何东西：搜到它时把备份一起带出来。 */}
              <div hidden={!show("backup") && !show("domain-trash")}><BackupBlock focused={focusedCard === "backup"} /></div>
              <div hidden={!show("backup") && !show("domain-trash")}><TrashCard /></div>
              <div hidden={!show("shortcuts")}><ShortcutsBlock focused={focusedCard === "shortcuts"} /></div>
              <div hidden={!show("secrets")}><SecretsOverview focused={focusedCard === "secrets"} /></div>
              <div hidden={!show("update")}><UpdateBlock focused={focusedCard === "update"} /></div>
              <div hidden={!show("logs")}><LogPanel focused={focusedCard === "logs"} /></div>
            </div>
          </div>
        </div>
      </ScrollArea>

      {/* 离开守卫三选：保存修改 / 放弃修改 / 留在此页；Esc 与遮罩等同「留在此页」。 */}
      <Dialog
        open={pendingMode !== null}
        title="设置还没保存"
        onClose={() => {
          setLeaveError(null);
          cancelPendingMode();
        }}
        footer={
          <>
            <Button type="button" variant="primary" onClick={() => void saveAllAndLeave()}>
              保存修改并离开
            </Button>
            <Button type="button" variant="danger" onClick={discardAllAndLeave}>
              放弃修改并离开
            </Button>
            <Button type="button" onClick={() => cancelPendingMode()}>
              留在此页
            </Button>
          </>
        }
      >
        <ul>
          {dirtyCards.map((entry) => (
            <li key={entry.id}>{entry.title}</li>
          ))}
        </ul>
        {leaveError ? (
          <p ref={section} className="ef-probe-line is-error" role="alert">
            {leaveError}
          </p>
        ) : null}
      </Dialog>
    </section>
  );
}

/**
 * 上手清单：最小可用配置路径（领域 → 导入论文 → 解析源 → 可选 AI / 文献库邮箱），
 * 每项显示实际状态并提供「去配置」直达入口。只读真实状态，不做假向导。
 */
function SetupChecklistBlock({ focused }: { focused: boolean }) {
  const domains = useField((s) => s.domains);
  const stats = useField((s) => s.stats);
  const mineru = useField((s) => s.mineru);
  const effectiveProvider = useField((s) => s.effectiveProvider);
  const settings = useField((s) => s.settings);
  const biblio = useField((s) => s.biblio);
  const openDialog = useField((s) => s.openDialog);
  const setMode = useField((s) => s.setMode);
  const openSystemCard = useField((s) => s.openSystemCard);

  const aiReady = hasUsableProvider(settings);
  const emailReady = biblioEmailConfigured(biblio.email);

  const items: Array<{
    key: string;
    title: string;
    done: boolean;
    required?: boolean;
    detail: string;
    action: { label: string; run: () => void };
  }> = [
    {
      key: "domain",
      title: "研究领域",
      done: domains.length > 0,
      required: true,
      detail: domains.length ? `${domains.length} 个` : "",
      action: { label: "去创建领域", run: () => openDialog("domain") },
    },
    {
      key: "papers",
      title: "导入论文",
      done: stats.total > 0,
      required: true,
      detail: stats.total ? `${stats.total} 篇` : "",
      action: {
        label: "去导入论文",
        run: () => {
          void setMode("field")
            .then(() => openDialog("paper"))
            .catch(() => {});
        },
      },
    },
    {
      key: "mineru",
      title: "解析服务",
      done: mineru.configured,
      detail: mineru.configured
        ? effectiveProvider
          ? providerLabel(effectiveProvider)
          : "连不上"
        : "",
      action: { label: "去配置", run: () => openSystemCard("mineru") },
    },
    {
      key: "ai",
      title: "AI 服务",
      done: aiReady,
      detail: "",
      action: { label: "去配置", run: () => openSystemCard("llm") },
    },
    {
      key: "biblio",
      title: "文献库邮箱",
      done: emailReady,
      detail: "",
      action: { label: "去配置", run: () => openSystemCard("biblio") },
    },
  ];

  return (
    <article
      id="settings-setup"
      className={`page-block${focused ? " is-focused" : ""}`}
      aria-label="上手清单"
    >
      <header className="ef-block-head">
        <h3>上手清单</h3>
      </header>
      <ul className="ef-setup-list">
        {items.map((item) => (
          <li key={item.key} className={`ef-setup-item${item.done ? " is-done" : ""}`}>
            <span className="ef-setup-dot" aria-hidden="true" />
            <span className="ef-setup-text">
              <b>{item.title}</b>
              {item.detail ? <span className="ef-setup-detail">{item.detail}</span> : null}
            </span>
            <span className="ef-setup-state">{item.done ? "已完成" : item.required ? "待完成" : "可选"}</span>
            {item.done ? null : (
              <Button type="button" size="sm" onClick={item.action.run}>
                {item.action.label}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </article>
  );
}

/**
 * 数据导出卡：范围（当前领域 / 全库 / 仅已读 / 勾选集 / 单篇）+ 内容选择（笔记 /
 * 摘要 / 解析全文）+ 导出前预览。桌面端按领域分文件夹写入；浏览器预览下载单个合并文件。
 */
const EXPORT_SCOPES = [
  { value: "current", label: "当前领域" },
  { value: "all", label: "全部领域" },
  { value: "read", label: "全部已读" },
  { value: "checked", label: "勾选的论文" },
  { value: "paper", label: "当前论文" },
] as const;

type ExportScopeId = (typeof EXPORT_SCOPES)[number]["value"];

function ExportBlock({ focused }: { focused: boolean }) {
  const domains = useField((s) => s.domains);
  const selectedDomainId = useField((s) => s.selectedDomainId);
  const domain = domains.find((d) => d.id === selectedDomainId);
  const papers = useField((s) => s.papers);
  const stats = useField((s) => s.stats);
  const checkedPaperIds = useField((s) => s.checkedPaperIds);
  const paper = useField((s) => s.paper);
  const exportPapers = useField((s) => s.exportPapers);

  const [scope, setScope] = useState<ExportScopeId>("current");
  const [format, setFormat] = useState<ExportFormat>("folders");
  const [include, setInclude] = useState<ExportContentOptions>(DEFAULT_EXPORT_CONTENT);

  const previewCount =
    scope === "current"
      ? papers.length
      : scope === "all"
        ? stats.total
        : scope === "read"
          ? stats.read
          : scope === "checked"
            ? checkedPaperIds.length
            : paper
              ? 1
              : 0;
  const isBibtex = format === "bibtex";

  return (
    <article
      id="settings-export"
      className={`page-block${focused ? " is-focused" : ""}`}
    >
      <header className="ef-block-head">
        <h3>导出</h3>
      </header>
      <div className="ef-set-list">
      <ChoiceField label="导出范围">
        <Segmented
          label="导出范围"
          value={scope}
          options={EXPORT_SCOPES.map((item) => ({
            ...item,
            disabled: item.value === "checked" && !checkedPaperIds.length,
          }))}
          onChange={setScope}
        />
        {checkedPaperIds.length ? null : (
          <small className="ef-field-hint">要导出勾选的论文，先在论文列表里勾选</small>
        )}
      </ChoiceField>
      <ExportOptions format={format} include={include} onFormat={setFormat} onInclude={setInclude} />
      </div>
      <div className="ef-block-foot">
        <Button
          type="button"
          variant="primary"
          disabled={previewCount === 0}
          onClick={() => void exportPapers({ scope, format, include })}
        >
          导出{scope === "current" ? ` ${domain?.name ?? "当前领域"}` : ""}
        </Button>
        <span className="ef-export-count">
          {scope === "paper" && !paper ? "没有打开的论文" : `${previewCount} ${isBibtex ? "条" : "篇"}`}
        </span>
      </div>
    </article>
  );
}

/**
 * 快捷键说明卡：固定展示全部全局快捷键，可点击「试用」直接触发同一行为
 * （需要论文上下文的动作会先切回阅读模式）。
 */
function ShortcutsBlock({ focused }: { focused: boolean }) {
  const section = useSection();

  // 全量清单 + 搜索 + 可自定义绑定（默认键位与历史行为一致；只存本机）。
  const [map, setMap] = useState<Record<KeymapAction, KeyBinding>>(() => ({ ...currentKeymap() }));
  const [query, setQuery] = useState("");
  const [capturing, setCapturing] = useState<KeymapAction | null>(null);
  const [bindingError, setBindingError] = useState<string | null>(null);

  // 改键捕获：一次 keydown；Esc 取消；不带修饰键或非字母数字给出原因；冲突拒绝。
  useEffect(() => {
    if (!capturing) return;
    const onKey = (event: KeyboardEvent) => {
      // 捕获阶段拦下，避免 App 的全局快捷键同时触发（比如把搜索键改到 ⌘K 时又跳模式）。
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setCapturing(null);
        setBindingError(null);
        return;
      }
      const result = saveKeyBinding(capturing, {
        key: event.key,
        meta: event.metaKey || event.ctrlKey,
      });
      if (result.ok) {
        setMap({ ...currentKeymap() });
        setCapturing(null);
        setBindingError(null);
        return;
      }
      if (result.conflict) {
        const owner = KEYMAP_ACTIONS.find((item) => item.id === result.conflict);
        setBindingError(`「${owner?.label ?? result.conflict}」已经用了这个键，请换一个。`);
      } else {
        setBindingError(result.reason ?? "这个键不能用，请换一个。");
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [capturing]);

  const actionLabel: Record<KeymapAction, string> = {
    addPaper: "添加论文",
    markRead: "标记已读",
    search: "搜索",
    jobsPanel: "任务面板",
    saveNote: "保存笔记",
  };
  const q = query.trim().toLowerCase();
  const match = (label: string) => !q || label.toLowerCase().includes(q);

  const customizable = KEYMAP_ACTIONS.map((item) => ({
    action: item.id,
    label: actionLabel[item.id],
    binding: map[item.id],
    isDefault: map[item.id].key === DEFAULT_KEYMAP[item.id].key,
  })).filter((row) => match(row.label));
  const fixedRows = [
    { label: "上一篇 / 下一篇", keys: <><span className="kbd">↑</span><span className="kbd">↓</span></> },
    { label: "保存笔记，写下一块", keys: <span className="kbd">{modLabel()} Enter</span> },
    { label: "关闭或收起", keys: <span className="kbd">Esc</span> },
  ].filter((row) => match(row.label));
  const hasCustom = customizable.some((row) => !row.isDefault);

  return (
    <article
      id="settings-shortcuts"
      className={`page-block${focused ? " is-focused" : ""}`}
    >
      <header className="ef-block-head">
        <h3>快捷键</h3>
      </header>
      <label className="ef-shortcut-search">
        <input
          type="search"
          value={query}
          placeholder="查找快捷键"
          aria-label="查找快捷键"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setQuery("");
          }}
        />
      </label>
      <ul className="ef-kbd-list">
        {fixedRows.map((row) => (
          <li key={row.label}>
            <span>{row.label}</span>
            <span>{row.keys}</span>
          </li>
        ))}
        {customizable.map((row) => (
          <li key={row.action}>
            <span>{row.label}</span>
            <span>
              <span className="kbd">{bindingLabel(row.binding)}</span>
              <button
                type="button"
                className="ef-kbd-try"
                aria-label={`改键：${row.label}`}
                disabled={capturing !== null}
                onClick={() => {
                  setCapturing(row.action);
                  setBindingError(null);
                }}
              >
                改键
              </button>
            </span>
          </li>
        ))}
      </ul>
      {capturing ? (
        <p className="ef-kbd-capture" role="status">
          正在为「{actionLabel[capturing]}」改键：按 ⌘/Ctrl 加一个字母或数字，Esc 取消。
        </p>
      ) : null}
      {bindingError ? (
        <p ref={section} className="ef-probe-line is-error" role="alert">
          {bindingError}
        </p>
      ) : null}
      {hasCustom ? (
        <p className="ef-kbd-note">
          <Button
            type="button"
            size="sm"
            onClick={() => {
              resetKeymap();
              setMap({ ...currentKeymap() });
              setBindingError(null);
            }}
          >
            恢复默认
          </Button>
        </p>
      ) : null}
    </article>
  );
}

function BackupBlock({ focused }: { focused: boolean }) {
  const section = useSection();
  const backup = useField((s) => s.backupLibrary);
  const restore = useField((s) => s.restoreLibrary);
  const [confirming, setConfirming] = useState(false);
  const [lastBackup, setLastBackup] = useState<BackupRecord | null>(() => readLastBackup());
  const run = useField((s) => s.backupRun);
  const backupTask = useRunningTask("backup");
  const restoreTask = useRunningTask("restore");
  const runningTask = backupTask ?? restoreTask;

  const days = lastBackup ? daysSinceBackup(lastBackup.at) : null;
  const stale = days !== null && days >= BACKUP_STALE_DAYS;
  const lastBackupAt = lastBackup ? new Date(lastBackup.at) : null;
  // 浏览器预览提前标注：桌面专属按钮直接禁用并说明原因，而不是点了才弹警告。
  const browserPreview = !isTauri();

  async function runBackup() {
    await backup();
    setLastBackup(readLastBackup());
  }

  return (
    <article
      id="settings-backup"
      className={`page-block${focused ? " is-focused" : ""}`}
    >
      <header className="ef-block-head">
        <h3>备份与恢复</h3>
      </header>
      <div className="ef-set-list">
      <div className="ef-set-row">
      {/* 进度占用这两行的位置，旁边的按钮不动。 */}
      <div className="ef-backup-lines">
        {runningTask ? (
          <TaskView task={runningTask} />
        ) : (
          <>
      <p className={`ef-backup-status${stale || !lastBackup ? " is-warn" : ""}`} role="status">
        {lastBackup && lastBackupAt && !Number.isNaN(lastBackupAt.getTime()) ? (
          <>
            上次备份：{formatDate(lastBackupAt.toISOString())} {pad2(lastBackupAt.getHours())}:
            {pad2(lastBackupAt.getMinutes())}
            {days ? `（${days} 天前）` : ""}，在 {lastBackup.where}
          </>
        ) : (
          <>还没有备份</>
        )}
      </p>
          </>
        )}
      </div>
      <div className="ef-ai-buttons">
        <Button
          type="button"
          disabled={browserPreview}
          busy={(run.phase === "running" || Boolean(restoreTask)) && "quiet"}
          onClick={() => void runBackup()}
        >
          {run.phase === "failed" ? "重试" : "备份"}
        </Button>
        <Button
          type="button"
          disabled={browserPreview}
          busy={(run.phase === "running" || Boolean(restoreTask)) && "quiet"}
          onClick={() => setConfirming(true)}
        >
          恢复
        </Button>
      </div>
      </div>
      </div>
      {browserPreview ? <p className="ef-probe-line">备份和恢复只在桌面版可用</p> : null}
      {run.phase === "failed" ? (
        <p ref={section} className="ef-probe-line is-error" role="alert">
          备份没有完成：{run.reason}
        </p>
      ) : null}
      {confirming ? (
        <div ref={section} className="ef-ai-buttons">
          <p>恢复会替换现在的文库。现在的数据会先另存一份。</p>
          <Button
            type="button"
            variant="primary"
            onClick={() => {
              setConfirming(false);
              void restore();
            }}
          >
            确认恢复
          </Button>
          <Button type="button" onClick={() => setConfirming(false)}>
            取消
          </Button>
        </div>
      ) : null}
      <PremigrateList />
      <PreRestoreList />
    </article>
  );
}

// ---------- AI 服务设置（多提供商 v2：预设 + 模型发现 + 测试连接 + 顺序回退 + 用量） ----------

/** 预设下拉里「自定义」项的哨兵值（presetId 存 null）。 */
const CUSTOM_PRESET = "__custom__";

/** 可编辑行 = 公共视图 + 本地 Key 草稿（空串 = 留空保持，三态在保存边界统一）。 */
interface ProviderRow extends LlmProviderView {
  apiKeyDraft: string;
}

function toRow(view: LlmProviderView): ProviderRow {
  return { ...view, apiKeyDraft: "" };
}

/** saved 是这一行已保存的内容：换了服务地址后，旧 Key 不会带到新地址（保存时按来源丢弃）。 */
function keyFieldLabel(row: ProviderRow, saved: LlmProviderView | undefined): string {
  if (row.keyState === "unreadable") return "API Key（读取失败）";
  if (!row.requiresKey) return "API Key（可以不填）";
  if (!row.hasKey) return "API Key（未填写）";
  return keyFollows(row, saved) ? "API Key（已保存）" : "API Key（地址换了，要重新填）";
}

function keyFollows(row: ProviderRow, saved: LlmProviderView | undefined): boolean {
  return !saved || originOf(saved.baseUrl) === originOf(row.baseUrl);
}

function formatUsedAt(lastUsedAt: number | null | undefined): string {
  if (!lastUsedAt) return "—";
  const date = new Date(lastUsedAt);
  if (Number.isNaN(date.getTime())) return "—";
  return `${formatDate(date.toISOString())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function LlmSettingsBlock({ focused, onDirty }: DirtyBlockProps) {
  const section = useSection();
  const saved = useField((s) => s.settings);
  const saveLlmSettings = useField((s) => s.saveLlmSettings);
  const llmLoadError = useField((s) => s.settingsLoadError.llm);
  const secretsLoadError = useField((s) => s.settingsLoadError.secrets);

  const [rows, setRows] = useState<ProviderRow[]>(saved.providers.map(toRow));
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [testResults, setTestResults] = useState<Record<string, { tone: "ok" | "error"; text: string }>>({});
  const [modelResults, setModelResults] = useState<Record<string, { tone: "ok" | "error"; text: string }>>({});
  const [fetchedModels, setFetchedModels] = useState<Record<string, string[]>>({});
  const [testingId, setTestingId] = useState<string | null>(null);
  const [fetchingId, setFetchingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmClearKeyId, setConfirmClearKeyId] = useState<string | null>(null);
  const [addChoice, setAddChoice] = useState(LLM_PRESETS[0]?.id ?? CUSTOM_PRESET);
  const [openRows, setOpenRows] = useState<Record<string, boolean>>({});
  const [draftRestored, setDraftRestored] = useState(false);
  // 「测试连接」保存了配置但按用户意图暂不启动自动补全；测试通过后提供显式启用入口。
  const [deferredBackfill, setDeferredBackfill] = useState(false);
  const [backfillCount, setBackfillCount] = useState<number | null>(null);

  /** 正在只保存顺序：saved 随后变化时不重置表单，其他没保存的修改原样留着。 */
  const orderOnly = useRef(0);

  useEffect(() => {
    if (orderOnly.current > 0) {
      orderOnly.current -= 1;
      return;
    }
    setRows(saved.providers.map(toRow));
    setConfirmDeleteId(null);
    setConfirmClearKeyId(null);
    // 保存成功（saved 变化）即草稿已被采纳：清掉「已恢复草稿」提示。
    setDraftRestored(false);
  }, [saved]);

  // 恢复上次未保存的非敏感草稿（不含 API Key；按提供商 id 合并到当前行）。
  useEffect(() => {
    const draft = readSettingsDraft<{ providers: Array<Record<string, unknown>> }>(LLM_DRAFT_KEY);
    if (!draft?.providers?.length) return;
    setRows((prev) =>
      prev.map((row) => {
        const item = draft.providers.find((provider) => provider.id === row.id);
        return item ? { ...row, ...item, apiKeyDraft: row.apiKeyDraft } : row;
      }),
    );
    setDraftRestored(true);
  }, []);

  function updateRow(id: string, patch: Partial<ProviderRow>) {
    setRows((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  }

  function currentInput(nextRows: ProviderRow[] = rows): LlmSaveInput {
    return {
      providers: nextRows.map((row) => ({
        id: row.id,
        presetId: row.presetId,
        label: row.label.trim() || "自定义服务",
        baseUrl: row.baseUrl.trim(),
        model: row.model.trim(),
        enabled: row.enabled,
        requiresKey: row.requiresKey,
        // 留空 = 保留已存（null 三态）；显式清除走「清除 Key」按钮（空串）。
        apiKey: row.apiKeyDraft.trim() ? row.apiKeyDraft.trim() : null,
      })),
    };
  }

  function isDirty(): boolean {
    const cur = currentInput().providers;
    if (cur.length !== saved.providers.length) return true;
    return cur.some((provider, index) => {
      const old = saved.providers[index];
      return (
        !old ||
        old.id !== provider.id ||
        old.presetId !== provider.presetId ||
        old.label !== provider.label ||
        old.baseUrl !== provider.baseUrl ||
        old.model !== provider.model ||
        old.enabled !== provider.enabled ||
        old.requiresKey !== provider.requiresKey ||
        // Key 三态：null=保留已存（不脏）；非空草稿=替换已存（必脏——盘上 Key 不回显，
        // 输入了就是换新，测试连接前须先落盘）；空串=清除（已存才脏）。
        // Key 三态：null=保留已存（不脏）；非空草稿=替换已存（必脏——盘上 Key 不回显，
        // 输入了就是换新，测试连接前须先落盘）；空串=清除（已存才脏）。
        provider.apiKey !== null && (provider.apiKey !== "" || old.hasKey)
      );
    });
  }

  function resetFromSaved(): void {
    setRows(saved.providers.map(toRow));
    setMessage(null);
    // 丢弃 / 保存后草稿已被采纳或放弃：同步清键，不等重渲染（组件可能随即卸载）。
    writeSettingsDraft(LLM_DRAFT_KEY, null);
  }

  // 离开守卫 + 非敏感草稿：dirty 时写本机草稿（不含 Key），干净时清掉。
  const dirty = isDirty();
  useSettingsGuard("llm", "AI 服务", dirty, onDirty, {
    isDirty,
    save: async () => {
      await saveLlmSettings(currentInput());
    },
    discard: resetFromSaved,
  });
  useEffect(() => {
    writeSettingsDraft(
      LLM_DRAFT_KEY,
      dirty
        ? {
            providers: rows.map((row) => ({
              id: row.id,
              presetId: row.presetId,
              label: row.label,
              baseUrl: row.baseUrl,
              model: row.model,
              enabled: row.enabled,
              requiresKey: row.requiresKey,
            })),
          }
        : null,
    );
  });

  function applyPreset(id: string, value: string) {
    if (value === CUSTOM_PRESET) {
      // 自定义只换身份，不覆盖手填的地址与模型。
      updateRow(id, { presetId: null, label: "自定义服务" });
      return;
    }
    const preset = presetById(value);
    if (!preset) return;
    updateRow(id, {
      presetId: preset.id,
      label: preset.label,
      baseUrl: preset.baseUrl,
      // 推荐模型直接落到输入框；无推荐（如 Ollama）留空，等「获取模型列表」。
      model: preset.models[0] ?? "",
      requiresKey: preset.requiresKey,
    });
  }

  function addProvider() {
    const preset = presetById(addChoice);
    const row: ProviderRow = {
      id: uid(),
      presetId: preset?.id ?? null,
      label: preset?.label ?? "自定义服务",
      baseUrl: preset?.baseUrl ?? "",
      model: preset?.models[0] ?? "",
      enabled: true,
      hasKey: false,
      requiresKey: preset?.requiresKey ?? true,
      apiKeyDraft: "",
    };
    setRows((prev) => [...prev, row]);
    setMessage(null);
  }

  function moveRow(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= rows.length) return;
    const next = [...rows];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    setRows(next);
    setMessage(null);
    // 顺序即回退优先级：调整后立即保存，但只保存顺序。勾选、文字与 Key 的修改仍等「保存设置」。
    const savedIds = new Set(saved.providers.map((provider) => provider.id));
    const ids = next.map((row) => row.id).filter((id) => savedIds.has(id));
    const ordered = [
      ...ids.map((id) => saved.providers.find((provider) => provider.id === id)!),
      ...saved.providers.filter((provider) => !ids.includes(provider.id)),
    ];
    if (ordered.every((provider, at) => provider === saved.providers[at])) return;
    orderOnly.current += 1;
    void saveLlmSettings(currentInput(ordered.map(toRow))).then(() => setMessage({ tone: "ok", text: "顺序已保存。" }), (err: unknown) => {
      orderOnly.current -= 1;
      setMessage({ tone: "error", text: `保存顺序失败：${errText(err)}。` });
    });
  }

  async function removeRow(id: string) {
    const next = rows.filter((row) => row.id !== id);
    setConfirmDeleteId(null);
    setRows(next);
    setMessage(null);
    try {
      await saveLlmSettings(currentInput(next));
      forgetTaskPrimary(id);
      setMessage({ tone: "ok", text: "已删除。" });
    } catch (err) {
      setMessage({ tone: "error", text: `删除失败：${errText(err)}。` });
    }
  }

  async function clearKey(id: string) {
    setConfirmClearKeyId(null);
    setMessage(null);
    try {
      // 三态里的「清除」：该行传空串，其余行保持 null（保留已存）。
      const providers = currentInput().providers.map((provider) =>
        provider.id === id ? { ...provider, apiKey: "" } : provider,
      );
      await saveLlmSettings({ providers });
      updateRow(id, { apiKeyDraft: "", hasKey: false });
      setMessage({ tone: "ok", text: "已清除 Key。" });
    } catch (err) {
      setMessage({ tone: "error", text: `清除 Key 失败：${errText(err)}。` });
    }
  }

  async function testRow(row: ProviderRow) {
    setMessage(null);
    setTestingId(row.id);
    try {
      // 表单有未保存修改时先落盘，测试的才是用户眼前这份配置；
      // 但测试连接不等于启用：自动补全暂不启动，测试通过后由用户显式启用。
      const wasDirty = isDirty();
      if (wasDirty) await saveLlmSettings(currentInput(), { deferBackfill: true });
      const result = await testLlmProvider(row.id);
      setTestResults((prev) => ({
        ...prev,
        [row.id]: result.ok
          ? { tone: "ok", text: `${result.message} · ${result.latencyMs}ms` }
          : { tone: "error", text: result.message },
      }));
      if (result.ok && wasDirty) {
        setDeferredBackfill(true);
        // 篇数只作预览参考：读不到（引擎不可用）就不显示数字。
        void repo
          .listReadyForMeta()
          .then((ids) => setBackfillCount(ids.length))
          .catch(() => setBackfillCount(null));
      }
    } catch (err) {
      setTestResults((prev) => ({ ...prev, [row.id]: { tone: "error", text: errText(err) } }));
    } finally {
      setTestingId(null);
    }
  }

  async function enableBackfill() {
    try {
      await useField.getState().startMetaBackfill();
      setDeferredBackfill(false);
    } catch (err) {
      setMessage({ tone: "error", text: `没能开始补全：${errText(err)}。` });
    }
  }

  async function fetchModels(row: ProviderRow) {
    setMessage(null);
    setFetchingId(row.id);
    try {
      if (isDirty()) await saveLlmSettings(currentInput());
      const models = await listLlmModels(row.id);
      setFetchedModels((prev) => ({ ...prev, [row.id]: models }));
      setModelResults((prev) => ({
        ...prev,
        [row.id]: { tone: "ok", text: `已获取 ${models.length} 个模型，在「模型」里选。` },
      }));
    } catch (err) {
      setModelResults((prev) => ({ ...prev, [row.id]: { tone: "error", text: errText(err) } }));
    } finally {
      setFetchingId(null);
    }
  }

  // 「使用中」只认已保存的内容：表单里刚改、还没保存的不算。
  const firstUsable = saved.providers.find((provider) => hasUsableProvider({ providers: [provider] }));

  return (
    <article
      id="settings-llm"
      className={`page-block${focused ? " is-focused" : ""}`}
    >
      <header className="ef-block-head">
        <h3>AI 服务</h3>
        {dirty ? <span className="ef-dirty-badge">未保存</span> : null}
      </header>
      {draftRestored ? (
        <p ref={section} className="ef-draft-note">
          已找回上次没保存的修改，API Key 要重新填。
          <Button type="button" size="sm" onClick={() => { resetFromSaved(); setDraftRestored(false); }}>
            丢弃草稿
          </Button>
        </p>
      ) : null}
      {llmLoadError ? (
        <p ref={section} className="ef-probe-line is-error" role="alert">
          {llmLoadError}
        </p>
      ) : null}
      {secretsLoadError ? (
        <p ref={section} className="ef-probe-line is-error" role="alert">
          {secretsLoadError}
        </p>
      ) : null}

      {/* 正常时列表里的「使用中」就够了；没有一个能用时才单独说。 */}
      <div aria-live="polite">
        {saved.providers.length && !firstUsable ? <p className="ef-probe-line is-error">没有可用的 AI 服务</p> : null}
      </div>

      <div className="ef-set-list">
      <div className="ef-provider-grid">
        {rows.map((row, index) => {
          const active = firstUsable?.id === row.id;
          const savedRow = saved.providers.find((provider) => provider.id === row.id);
          const preset = presetById(row.presetId);
          // 模型候选 = 拉取列表 ∪ 预设推荐（去重，拉取的在前列出）。
          // 还差内容才能用的行自动展开；配置好的收成一行。
          const lacksKey = row.requiresKey && !savedRow?.hasKey;
          const open = openRows[row.id] ?? (!savedRow || lacksKey || !savedRow.model || !savedRow.baseUrl);
          const modelOptions = [...new Set([...(fetchedModels[row.id] ?? []), ...(preset?.models ?? [])])];
          return (
            <section
              key={row.id}
              className={`ef-provider-card${row.enabled ? "" : " is-off"}${active ? " is-active" : ""}`}
              aria-label={row.label}
            >
              <header>
                <div className="ef-provider-who">
                  <label className="ef-provider-toggle">
                    <input
                      type="checkbox"
                      checked={row.enabled}
                      onChange={(e) => updateRow(row.id, { enabled: e.target.checked })}
                    />
                    <strong>{row.label}</strong>
                  </label>
                  <small className={savedRow && lacksKey ? "is-error" : ""}>
                    {!savedRow
                      ? "未保存"
                      : row.keyState === "unreadable"
                        ? "API Key 读取失败"
                        : lacksKey
                          ? "缺少 API Key"
                          : row.model || "未选模型"}
                  </small>
                </div>
                {active ? <span className="ef-active-badge">使用中</span> : null}
                {rows.length > 1 ? (
                <span className="ef-provider-tools">
                  <button
                    type="button"
                    className="ef-sort-btn"
                    aria-label={`上移${row.label}`}
                    disabled={index === 0}
                    onClick={() => moveRow(index, -1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="ef-sort-btn"
                    aria-label={`下移${row.label}`}
                    disabled={index === rows.length - 1}
                    onClick={() => moveRow(index, 1)}
                  >
                    ↓
                  </button>
                </span>
                ) : null}
                <Button type="button" size="sm" busy={testingId === row.id} onClick={() => void testRow(row)}>
                  测试连接
                </Button>
                <RowDisclosure
                  label="配置"
                  open={open}
                  onToggle={() => setOpenRows((prev) => ({ ...prev, [row.id]: !open }))}
                />
              </header>
              <div className="ef-provider-body" hidden={!open}>
              <div className="ef-field-grid">
                <Field label="预设">
                  <select
                    value={row.presetId ?? CUSTOM_PRESET}
                    onChange={(e) => applyPreset(row.id, e.target.value)}
                  >
                    {LLM_PRESETS.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.label}
                      </option>
                    ))}
                    <option value={CUSTOM_PRESET}>自定义</option>
                  </select>
                </Field>
                <Field label="Base URL">
                  <input
                    value={row.baseUrl}
                    onChange={(e) => updateRow(row.id, { baseUrl: e.target.value })}
                    placeholder="https://api.example.com/v1"
                  />
                </Field>
                <Field label="模型">
                  <ModelCombobox
                    value={row.model}
                    options={modelOptions}
                    onChange={(model) => updateRow(row.id, { model })}
                    placeholder="model-id"
                    label="模型"
                  />
                </Field>
                <Field label={keyFieldLabel(row, savedRow)}>
                  <input
                    type="password"
                    value={row.apiKeyDraft}
                    onChange={(e) => updateRow(row.id, { apiKeyDraft: e.target.value })}
                    placeholder={row.hasKey && keyFollows(row, savedRow) ? "••••••••" : "sk-..."}
                    autoComplete="off"
                  />
                </Field>
              </div>
              <div className="ef-import-actions">
                <Button
                  type="button"
                  size="sm"
                  busy={fetchingId === row.id}
                  onClick={() => void fetchModels(row)}
                >
                  获取模型列表
                </Button>
                {row.hasKey ? (
                  confirmClearKeyId === row.id ? (
                    <Button
                      type="button"
                      size="sm"
                      className="ef-btn-danger-solid"
                      onClick={() => void clearKey(row.id)}
                    >
                      确认清除 Key
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="danger"
                      onClick={() => setConfirmClearKeyId(row.id)}
                    >
                      清除 Key…
                    </Button>
                  )
                ) : null}
                {confirmDeleteId === row.id ? (
                  <Button
                    type="button"
                    size="sm"
                    className="ef-btn-danger-solid"
                    onClick={() => void removeRow(row.id)}
                  >
                    确认删除
                  </Button>
                ) : (
                  <Button type="button" size="sm" variant="danger" onClick={() => setConfirmDeleteId(row.id)}>
                    删除…
                  </Button>
                )}
              </div>
              </div>
              <SlowNote active={testingId === row.id || fetchingId === row.id} />
              {testResults[row.id] ? (
                <p ref={section} className={`ef-probe-line ${testResults[row.id]!.tone === "ok" ? "is-ok" : "is-error"}`}>
                  {testResults[row.id]!.text}
                </p>
              ) : null}
              {modelResults[row.id] ? (
                <p ref={section} className={`ef-probe-line ${modelResults[row.id]!.tone === "ok" ? "is-ok" : "is-error"}`}>
                  {modelResults[row.id]!.text}
                </p>
              ) : null}
            </section>
          );
        })}
      </div>

      <div className="ef-add-provider" role="group" aria-label="添加 AI 服务">
        {rows.length ? null : <span className="ef-add-provider-empty">还没有添加 AI 服务</span>}
        <select aria-label="选择 AI 服务" value={addChoice} onChange={(e) => setAddChoice(e.target.value)}>
          {LLM_PRESETS.map((preset) => (
            <option key={preset.id} value={preset.id}>
              {preset.label}
              {preset.requiresKey ? "" : "（免 Key）"}
            </option>
          ))}
          <option value={CUSTOM_PRESET}>自定义…</option>
        </select>
        <Button type="button" size="sm" onClick={addProvider}>
          添加 AI 服务
        </Button>
      </div>
      </div>

      {deferredBackfill ? (
        <p ref={section} className="ef-probe-line">
          测试通过，设置已保存。{backfillCount === null ? "" : `还有 ${backfillCount} 篇论文信息不全。`}
          <Button type="button" size="sm" onClick={() => void enableBackfill()}>
            开始补全
          </Button>
        </p>
      ) : null}

      <footer className="ef-block-foot">
        <Button
          variant="primary"
          type="button"
          onClick={() => {
            setMessage(null);
            void saveLlmSettings(currentInput())
              .then(() =>
                setMessage(
                  hasUsableProvider(useField.getState().settings)
                    ? {
                        tone: "ok",
                        text: "已保存。",
                      }
                    : {
                        tone: "error",
                        text: "已保存，但还没有能用的 AI 服务。填上 API Key 再试。",
                      },
                ),
              )
              .catch((err: unknown) => {
                setMessage({ tone: "error", text: `保存失败：${errText(err)}。` });
              });
          }}
        >
          保存设置
        </Button>
        {message ? (
          <span ref={section} className={`ef-foot-msg is-${message.tone}`}>
            {message.text}
          </span>
        ) : null}
      </footer>

      {/* 不属于上面的表单：改完立即生效，所以放在「保存设置」下面。 */}
      <div className="ef-instant" role="group" aria-label="自动任务">
        <h4 className="ef-set-title">自动任务</h4>
        <div className="ef-set-list">
        <AutoBackfillRow />
        <TaskPrimaryRow />
        </div>
      </div>

      {saved.providers.length ? (
        <details ref={detailsMotion} className="ef-metadata-details ef-usage">
          <summary>
            <Icon name="right" />
            用量
          </summary>
          <table className="ef-usage-table">
            <thead>
              <tr>
                <th>AI 服务</th>
                <th className="num">请求</th>
                <th className="num">失败</th>
                <th className="num">输入 Token</th>
                <th className="num">输出 Token</th>
                <th>最近使用</th>
              </tr>
            </thead>
            <tbody>
              {saved.providers.map((provider) => {
                const usage = saved.usage[provider.id];
                return (
                  <tr key={provider.id}>
                    <td>{provider.label}</td>
                    <td className="num">{usage?.requests ?? 0}</td>
                    <td className="num">{usage?.errors ?? 0}</td>
                    <td className="num">{usage?.inputTokens ?? 0}</td>
                    <td className="num">{usage?.outputTokens ?? 0}</td>
                    <td>{formatUsedAt(usage?.lastUsedAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </details>
      ) : null}
    </article>
  );
}

/** 行尾的展开按钮：一行只露名称、状态与常用动作，细项点开再看。 */
function RowDisclosure({ label, open, onToggle }: { label: string; open: boolean; onToggle: () => void }) {
  return (
    <button type="button" className={`ef-row-disclosure${open ? " is-open" : ""}`} aria-expanded={open} onClick={onToggle}>
      {label}
      <Icon name="right" />
    </button>
  );
}

function SettingsLoadError({ which }: { which: "mineru" | "biblio" }) {
  const section = useSection();
  const message = useField((s) => s.settingsLoadError[which]);
  if (!message) return null;
  const name = which === "mineru" ? "MinerU " : "文献库";
  return (
    <p ref={section} className="ef-probe-line is-error" role="alert">
      {name}设置读不出来，下面是默认值。保存前请先修复或删除原文件。错误：{message}
    </p>
  );
}

function BiblioSettings({ focused, onDirty }: DirtyBlockProps) {
  const section = useSection();
  const saved = useField((s) => s.biblio);
  const saveBiblio = useField((s) => s.saveBiblioSettings);
  const [email, setEmail] = useState(saved.email);
  const [openalexKey, setOpenalexKey] = useState("");
  const [s2Key, setS2Key] = useState("");
  const [confirmClear, setConfirmClear] = useState<"openalexKey" | "s2Key" | null>(null);
  /** 正在只清除一个已存的 Key：saved 随后变化时不重置表单，填到一半的新 Key 与邮箱留着。 */
  const clearOnly = useRef(0);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [draftRestored, setDraftRestored] = useState(false);

  function resetFromSaved(): void {
    writeSettingsDraft(BIBLIO_DRAFT_KEY, null);
    setEmail(saved.email);
    setOpenalexKey("");
    setS2Key("");
    setConfirmClear(null);
    setMessage(null);
  }

  const appliedSaved = useRef(saved);
  const applySaved = useEffectEvent(() => {
    resetFromSaved();
    setDraftRestored(false);
  });
  useEffect(() => {
    if (appliedSaved.current === saved) return;
    appliedSaved.current = saved;
    if (clearOnly.current > 0) {
      clearOnly.current -= 1;
      return;
    }
    applySaved();
  }, [saved]);

  // 恢复上次未保存的邮箱草稿（Key 不落盘，没有草稿）。必须在草稿写入效果之前声明：
  // 挂载时写入效果会按「当前不脏」清掉草稿键，读取必须先发生。
  useEffect(() => {
    const draft = readSettingsDraft<{ email: string }>(BIBLIO_DRAFT_KEY);
    if (draft && typeof draft.email === "string") {
      setEmail(draft.email);
      setDraftRestored(true);
    }
  }, []);

  function isDirty(): boolean {
    return email.trim() !== saved.email.trim() || Boolean(openalexKey.trim()) || Boolean(s2Key.trim());
  }

  function currentInput(): BiblioSaveInput {
    return {
      email: email.trim(),
      // null = 保留已存的 Key；清除走下面的按钮，不经过表单。
      openalexKey: openalexKey.trim() || null,
      s2Key: s2Key.trim() || null,
    };
  }

  async function clearKey(key: "openalexKey" | "s2Key", name: string) {
    setConfirmClear(null);
    setMessage(null);
    clearOnly.current += 1;
    try {
      await saveBiblio({ email: saved.email, openalexKey: null, s2Key: null, [key]: "" });
      setMessage({ tone: "ok", text: `已清除保存的 ${name} Key。` });
    } catch (err) {
      clearOnly.current -= 1;
      setMessage({ tone: "error", text: `清除 ${name} Key 失败：${errText(err)}。` });
    }
  }

  // 离开守卫 + 非敏感草稿：邮箱可丢草稿；Key 永不落盘。
  const dirty = isDirty();
  useSettingsGuard("biblio", "文献库", dirty, onDirty, {
    isDirty,
    save: async () => {
      await saveBiblio(currentInput());
    },
    discard: resetFromSaved,
  });
  useEffect(() => {
    writeSettingsDraft(BIBLIO_DRAFT_KEY, dirty && email.trim() !== saved.email.trim() ? { email: email.trim() } : null);
  });

  const remaining = saved.openalexRemainingUsd;

  return (
    <article
      id="settings-biblio"
      className={`page-block${focused ? " is-focused" : ""}`}
    >
      <header className="ef-block-head">
        <h3>文献库</h3>
        {dirty ? <span className="ef-dirty-badge">未保存</span> : null}
      </header>
      <p className="ef-probe-line">论文标题和 DOI 会发给 arXiv、Crossref、OpenAlex 和 Semantic Scholar。OpenAlex 保留请求日志 90 天。</p>
      {draftRestored ? (
        <p ref={section} className="ef-draft-note">
          已找回上次没保存的邮箱。
          <Button type="button" size="sm" onClick={() => { resetFromSaved(); setDraftRestored(false); }}>
            丢弃草稿
          </Button>
        </p>
      ) : null}
      <SettingsLoadError which="biblio" />
      {remaining != null ? (
        <p>
          OpenAlex 今日剩余 {remaining.toFixed(3)} USD
          {saved.openalexLimitUsd != null ? `（上限 ${saved.openalexLimitUsd.toFixed(2)} USD）` : ""}
        </p>
      ) : null}
      <div className="ef-set-list">
        <Field label="联系邮箱">
          <input
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@example.com"
            autoComplete="off"
          />
        </Field>
        <Field label="OpenAlex API Key">
          <input
            type="password"
            value={openalexKey}
            onChange={(e) => setOpenalexKey(e.target.value)}
            placeholder={saved.hasOpenalexKey ? "••••••••" : ""}
            autoComplete="off"
          />
        </Field>
        <Field label="Semantic Scholar API Key">
          <input
            type="password"
            value={s2Key}
            onChange={(e) => setS2Key(e.target.value)}
            placeholder={saved.hasS2Key ? "••••••••" : ""}
            autoComplete="off"
          />
        </Field>
      </div>
      <p>
        申请 Key：
        <button type="button" className="ef-id-link" onClick={() => void openExternal("https://openalex.org/settings/api")}>
          OpenAlex
        </button>
        {" · "}
        <button
          type="button"
          className="ef-id-link"
          onClick={() => void openExternal("https://www.semanticscholar.org/product/api")}
        >
          Semantic Scholar
        </button>
      </p>
      {saved.hasOpenalexKey || saved.hasS2Key ? (
        <div className="ef-import-actions">
          {(
            [
              ["openalexKey", "OpenAlex", saved.hasOpenalexKey],
              ["s2Key", "Semantic Scholar", saved.hasS2Key],
            ] as const
          ).map(([key, name, stored]) =>
            !stored ? null : confirmClear === key ? (
              <Button
                key={key}
                type="button"
                size="sm"
                className="ef-btn-danger-solid"
                onClick={() => void clearKey(key, name)}
              >
                确认清除 {name} Key
              </Button>
            ) : (
              <Button key={key} type="button" size="sm" variant="danger" onClick={() => setConfirmClear(key)}>
                清除 {name} Key…
              </Button>
            ),
          )}
        </div>
      ) : null}
      <footer className="ef-block-foot">
        <Button
          type="button"
          variant="primary"
          onClick={() => {
            void saveBiblio(currentInput())
              .then(() => setMessage({ tone: "ok", text: "已保存。" }))
              .catch((err: unknown) => setMessage({ tone: "error", text: `保存失败：${errText(err)}。` }));
          }}
        >
          保存设置
        </Button>
        {message ? <span ref={section} className={`ef-foot-msg is-${message.tone}`}>{message.text}</span> : null}
      </footer>
    </article>
  );
}

const MINERU_LANGUAGES: ReadonlyArray<Choice<MineruLanguage>> = [
  { value: "ch", label: "中文" },
  { value: "en", label: "英文" },
];

const MINERU_MODELS: ReadonlyArray<Choice<MineruModelVersion>> = [
  { value: "pipeline", label: "快速" },
  { value: "vlm", label: "精准" },
];

/** 说明依据 MinerU 文档 docs/zh/usage/tiers.md。 */
const MINERU_TIERS: ReadonlyArray<Choice<MineruTier>> = [
  { value: "flash", label: "flash", hint: "最快" },
  { value: "basic", label: "basic", hint: "较快" },
  { value: "standard", label: "standard", hint: "推荐，适合复杂版面" },
  { value: "advanced", label: "advanced", hint: "更准，更慢" },
];

function MineruSettings({ focused, onDirty }: DirtyBlockProps) {
  const section = useSection();
  const saved = useField((s) => s.mineru);
  const healths = useField((s) => s.mineruHealth);
  const effective = useField((s) => s.effectiveProvider);
  const storeProbing = useField((s) => s.mineruProbing);
  const saveMineru = useField((s) => s.saveMineruSettings);
  const probeMineru = useField((s) => s.probeMineru);

  const [localEnabled, setLocalEnabled] = useState(saved.local.enabled);
  const [localSocket, setLocalSocket] = useState(saved.local.socketPath);
  const [sshEnabled, setSshEnabled] = useState(saved.ssh.enabled);
  const [sshHost, setSshHost] = useState(saved.ssh.host);
  const [sshPort, setSshPort] = useState(String(saved.ssh.port || 22));
  const [sshUser, setSshUser] = useState(saved.ssh.user);
  const [sshKey, setSshKey] = useState(saved.ssh.identityFile);
  const [sshSocket, setSshSocket] = useState(saved.ssh.socketPath);
  const [sshInbox, setSshInbox] = useState(saved.ssh.inboxDir);
  const [apiToken, setApiToken] = useState("");
  const [modelVersion, setModelVersion] = useState<MineruModelVersion>(saved.api.modelVersion);
  const [language, setLanguage] = useState<MineruLanguage>(saved.api.language);
  const [enableFormula, setEnableFormula] = useState(saved.api.enableFormula);
  const [enableTable, setEnableTable] = useState(saved.api.enableTable);
  const [tier, setTier] = useState<MineruTier>(saved.tier);
  const [pageRange, setPageRange] = useState(saved.pageRange);
  const [order, setOrder] = useState<MineruProviderKind[]>(saved.order);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [testResults, setTestResults] = useState<Partial<Record<MineruProviderKind, { tone: "ok" | "error"; text: string }>>>({});
  const [testing, setTesting] = useState<MineruProviderKind | null>(null);
  const [probing, setProbing] = useState(false);
  const [confirmClearToken, setConfirmClearToken] = useState(false);
  const [openSources, setOpenSources] = useState({ local: false, ssh: false });
  const [draftRestored, setDraftRestored] = useState(false);
  // 「测试连接」保存了配置但不静默续跑解析；测试通过后提供显式续跑入口。
  const [deferredResume, setDeferredResume] = useState(false);
  const [pendingParseCount, setPendingParseCount] = useState<number | null>(null);
  // 测试成功后的「用一篇 PDF 试解析」引导：待解析篇数（读不到为 null）。
  const tryParseOnePaper = useField((s) => s.tryParseOnePaper);
  const [tryParseCount, setTryParseCount] = useState<number | null | undefined>(undefined);

  function resetFromSaved(): void {
    writeSettingsDraft(MINERU_DRAFT_KEY, null);
    setLocalEnabled(saved.local.enabled);
    setLocalSocket(saved.local.socketPath);
    setSshEnabled(saved.ssh.enabled);
    setSshHost(saved.ssh.host);
    setSshPort(String(saved.ssh.port || 22));
    setSshUser(saved.ssh.user);
    setSshKey(saved.ssh.identityFile);
    setSshSocket(saved.ssh.socketPath);
    setSshInbox(saved.ssh.inboxDir);
    setModelVersion(saved.api.modelVersion);
    setLanguage(saved.api.language);
    setEnableFormula(saved.api.enableFormula);
    setEnableTable(saved.api.enableTable);
    setTier(saved.tier);
    setPageRange(saved.pageRange);
    setOrder(saved.order);
    setApiToken("");
    setConfirmClearToken(false);
    setMessage(null);
  }

  const appliedSaved = useRef(saved);
  /** 正在只保存顺序：saved 随后变化时不重置表单，其他没保存的修改原样留着。 */
  const orderOnly = useRef(0);
  const applySaved = useEffectEvent(() => {
    resetFromSaved();
    setDraftRestored(false);
  });
  useEffect(() => {
    if (appliedSaved.current === saved) return;
    appliedSaved.current = saved;
    if (orderOnly.current > 0) {
      orderOnly.current -= 1;
      return;
    }
    applySaved();
  }, [saved]);

  // 恢复上次未保存的非敏感草稿（不含 Token）。
  useEffect(() => {
    const draft = readSettingsDraft<Record<string, unknown>>(MINERU_DRAFT_KEY);
    if (!draft) return;
    if (typeof draft.localEnabled === "boolean") setLocalEnabled(draft.localEnabled);
    if (typeof draft.localSocket === "string") setLocalSocket(draft.localSocket);
    if (typeof draft.sshEnabled === "boolean") setSshEnabled(draft.sshEnabled);
    if (typeof draft.sshHost === "string") setSshHost(draft.sshHost);
    if (typeof draft.sshPort === "string") setSshPort(draft.sshPort);
    if (typeof draft.sshUser === "string") setSshUser(draft.sshUser);
    if (typeof draft.sshKey === "string") setSshKey(draft.sshKey);
    if (typeof draft.sshSocket === "string") setSshSocket(draft.sshSocket);
    if (typeof draft.sshInbox === "string") setSshInbox(draft.sshInbox);
    if (draft.modelVersion === "pipeline" || draft.modelVersion === "vlm") setModelVersion(draft.modelVersion);
    if (draft.language === "ch" || draft.language === "en") setLanguage(draft.language);
    if (typeof draft.enableFormula === "boolean") setEnableFormula(draft.enableFormula);
    if (typeof draft.enableTable === "boolean") setEnableTable(draft.enableTable);
    if (draft.tier === "flash" || draft.tier === "basic" || draft.tier === "standard" || draft.tier === "advanced") {
      setTier(draft.tier);
    }
    if (typeof draft.pageRange === "string") setPageRange(draft.pageRange);
    if (Array.isArray(draft.order)) {
      const next = draft.order.filter((item): item is MineruProviderKind => item === "local" || item === "ssh" || item === "api");
      if (next.length) setOrder(next);
    }
    setDraftRestored(true);
  }, []);

  function currentInput(): MineruSaveInput {
    return {
      order,
      local: { enabled: localEnabled, socketPath: localSocket },
      ssh: {
        enabled: sshEnabled,
        host: sshHost,
        port: Number(sshPort) || 22,
        user: sshUser,
        identityFile: sshKey,
        socketPath: sshSocket,
        inboxDir: sshInbox,
      },
      api: {
        // null = 保留已存 Token；空输入框视为未改动。
        token: apiToken.trim() ? apiToken.trim() : null,
        modelVersion,
        language,
        enableFormula,
        enableTable,
      },
      tier,
      pageRange,
    };
  }

  function isDirty(): boolean {
    const cur = currentInput();
    return (
      JSON.stringify(cur.order) !== JSON.stringify(saved.order) ||
      JSON.stringify(cur.local) !== JSON.stringify({ enabled: saved.local.enabled, socketPath: saved.local.socketPath }) ||
      JSON.stringify(cur.ssh) !==
        JSON.stringify({
          enabled: saved.ssh.enabled,
          host: saved.ssh.host,
          port: saved.ssh.port,
          user: saved.ssh.user,
          identityFile: saved.ssh.identityFile,
          socketPath: saved.ssh.socketPath,
          inboxDir: saved.ssh.inboxDir,
        }) ||
      // Token 三态：留空 = 保留已存（不脏）；输入新 Token 才算脏。
      // 清除走「清除已保存的 Token」按钮（立即保存），不经过表单脏检查。
      Boolean(apiToken.trim()) ||
      cur.api.modelVersion !== saved.api.modelVersion ||
      cur.api.language !== saved.api.language ||
      cur.api.enableFormula !== saved.api.enableFormula ||
      cur.api.enableTable !== saved.api.enableTable ||
      cur.tier !== saved.tier ||
      cur.pageRange !== saved.pageRange
    );
  }

  // 离开守卫 + 非敏感草稿（不含 Token）。
  const dirty = isDirty();
  useSettingsGuard("mineru", "MinerU 解析服务", dirty, onDirty, {
    isDirty,
    save: async () => {
      await save(currentInput());
    },
    discard: resetFromSaved,
  });
  useEffect(() => {
    writeSettingsDraft(
      MINERU_DRAFT_KEY,
      dirty
        ? {
            localEnabled,
            localSocket,
            sshEnabled,
            sshHost,
            sshPort,
            sshUser,
            sshKey,
            sshSocket,
            sshInbox,
            modelVersion,
            language,
            enableFormula,
            enableTable,
            tier,
            pageRange,
            order,
          }
        : null,
    );
  });

  async function save(input: MineruSaveInput, options?: { deferJobs?: boolean }): Promise<void> {
    await saveMineru(input, options);
  }

  async function testProvider(provider: MineruProviderKind) {
    setMessage(null);
    setTesting(provider);
    try {
      // 表单有未保存修改时先落盘，测试的才是用户眼前这份配置；
      // 测试连接不等于启用：未完成的解析不自动续跑，测试通过后由用户显式续跑。
      const wasDirty = isDirty();
      if (wasDirty) await save(currentInput(), { deferJobs: true });
      const started = Date.now();
      const text = await testMineru(provider);
      setTestResults((prev) => ({
        ...prev,
        [provider]: { tone: "ok", text: `${text} · ${Date.now() - started}ms` },
      }));
      if (wasDirty) {
        setDeferredResume(true);
        void repo
          .listPendingMineru()
          .then((ids) => setPendingParseCount(ids.length))
          .catch(() => setPendingParseCount(null));
      }
    } catch (err) {
      const text = errText(err);
      const hint = mineruFixHint(text);
      setTestResults((prev) => ({
        ...prev,
        [provider]: { tone: "error", text: hint ? `${text}。${hint}` : text },
      }));
    } finally {
      setTesting(null);
    }
  }

  async function enableParses() {
    try {
      await useField.getState().resumeMineruParses();
      setDeferredResume(false);
    } catch (err) {
      setMessage({ tone: "error", text: `没能继续解析：${errText(err)}。` });
    }
  }

  async function reprobe() {
    setProbing(true);
    setMessage(null);
    // 新结果写在各行里，先撤掉单独测试留下的那几条。
    setTestResults({});
    try {
      if (isDirty()) await save(currentInput());
      await probeMineru();
    } catch (err) {
      setMessage({ tone: "error", text: `测试失败：${errText(err)}。` });
    } finally {
      setProbing(false);
    }
  }

  function moveOrder(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= order.length) return;
    const next = [...order];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    setOrder(next);
    // 顺序即回退优先级：调整后立即保存并重探，但只保存顺序。其他修改仍等「保存设置」。
    setMessage(null);
    orderOnly.current += 1;
    const { local, ssh, api, tier, pageRange } = saved;
    const input: MineruSaveInput = {
      order: next,
      local: { enabled: local.enabled, socketPath: local.socketPath },
      ssh: {
        enabled: ssh.enabled,
        host: ssh.host,
        port: ssh.port,
        user: ssh.user,
        identityFile: ssh.identityFile,
        socketPath: ssh.socketPath,
        inboxDir: ssh.inboxDir,
      },
      api: {
        token: null,
        modelVersion: api.modelVersion,
        language: api.language,
        enableFormula: api.enableFormula,
        enableTable: api.enableTable,
      },
      tier,
      pageRange,
    };
    void save(input).then(() => setMessage({ tone: "ok", text: "顺序已保存。" }), (err: unknown) => {
      orderOnly.current -= 1;
      setMessage({ tone: "error", text: `保存顺序失败：${errText(err)}。` });
    });
  }

  async function clearToken() {
    setConfirmClearToken(false);
    setMessage(null);
    try {
      await save({ ...currentInput(), api: { ...currentInput().api, token: "" } });
      setApiToken("");
      setMessage({ tone: "ok", text: "已清除 MinerU 官网 Token。" });
    } catch (err) {
      setMessage({ tone: "error", text: `清除 Token 失败：${errText(err)}。` });
    }
  }

  function healthLine(provider: MineruProviderKind, enabled: boolean) {
    const item: ProviderHealth | undefined = healths.find((h) => h.provider === provider);
    if (!item || !enabled) return null;
    if (item.ok) {
      return (
        <p ref={section} className="ef-probe-line is-ok">
          {item.message} <span className="ef-probe-ms">{item.latencyMs}ms</span>
        </p>
      );
    }
    const hint = mineruFixHint(item.message);
    return (
      <p ref={section} className="ef-probe-line is-error">
        {hint ? `${item.message}。${hint}` : item.message}
      </p>
    );
  }

  const enabledCount = [localEnabled, sshEnabled, saved.api.hasToken || Boolean(apiToken.trim())].filter(Boolean).length;
  // 探测中 = 本页的「重新探测」或启动/保存触发的全局探测任一在进行（五态的「探测中」）。
  const probingAny = probing || storeProbing;
  const probingShown = useDelayedFlag(probingAny);
  // 五态：未配置 / 尚未探测 / 探测中 / 可用 / 暂不可用（状态条同一口径）。
  const notProbedYet = saved.configured && !healths.length && !probingAny;
  const statusTone = probingShown ? "is-busy" : effective ? "is-ok" : saved.configured ? (notProbedYet || (probingAny && !healths.length) ? "" : "is-error") : "is-idle";
  const apiEnabled = saved.api.hasToken || Boolean(apiToken.trim());

  return (
    <article
      id="settings-mineru"
      className={`page-block${focused ? " is-focused" : ""}`}
    >
      <header className="ef-block-head">
        <h3>MinerU 解析服务</h3>
        {dirty ? <span className="ef-dirty-badge">未保存</span> : null}
      </header>
      {draftRestored ? (
        <p ref={section} className="ef-draft-note">
          已找回上次没保存的修改，Token 要重新填。
          <Button type="button" size="sm" onClick={() => { resetFromSaved(); setDraftRestored(false); }}>
            丢弃草稿
          </Button>
        </p>
      ) : null}
      <SettingsLoadError which="mineru" />

      <div className="ef-set-list">
      <div className={`ef-statusbar ${statusTone}`.trim()} aria-live="polite">
        <span className="ef-statusbar-dot" aria-hidden="true" />
        {probingShown ? (
          <span className="ef-statusbar-text">正在测试</span>
        ) : effective ? (
          <span className="ef-statusbar-text">
            正在使用：<b>{providerLabel(effective)}</b>
          </span>
        ) : probingAny && !healths.length ? (
          // 第一次探测刚开始：还没有结果，不先说「未通过」。
          <span className="ef-statusbar-text">{"\u00a0"}</span>
        ) : saved.configured ? (
          notProbedYet ? (
            <span className="ef-statusbar-text">还没有测试</span>
          ) : (
            <span className="ef-statusbar-text is-error">都连不上</span>
          )
        ) : (
          <span className="ef-statusbar-text">还没有启用解析服务</span>
        )}
        {enabledCount ? (
          <Button type="button" size="sm" busy={probingAny} onClick={() => void reprobe()}>
            全部测试
          </Button>
        ) : null}
      </div>
      {enabledCount > 1 ? (
      <div ref={section} className="ef-order-row" role="group" aria-label="使用顺序">
        <span className="ef-order-label">使用顺序</span>
        <span className="ef-order-flow">
          {order.map((provider, index) => (
            <span key={provider} className="ef-order-item">
              <span
                className={`ef-order-chip${effective === provider ? " is-effective" : ""}`}
              >
                {providerLabel(provider)}
                <button
                  type="button"
                  aria-label={`上移${providerLabel(provider)}`}
                  disabled={index === 0}
                  onClick={() => moveOrder(index, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  aria-label={`下移${providerLabel(provider)}`}
                  disabled={index === order.length - 1}
                  onClick={() => moveOrder(index, 1)}
                >
                  ↓
                </button>
              </span>
              {index < order.length - 1 ? (
                <span className="ef-order-sep" aria-hidden="true">
                  →
                </span>
              ) : null}
            </span>
          ))}
        </span>
      </div>
      ) : null}
      </div>
      {/* 测试通过后的下一步引导：用一篇 PDF 试解析，验证完整链路。 */}
      {deferredResume ? (
        <p ref={section} className="ef-probe-line">
          测试通过，设置已保存。{pendingParseCount === null ? "" : `还有 ${pendingParseCount} 篇没有解析。`}
          <Button type="button" size="sm" onClick={() => void enableParses()}>
            继续解析
          </Button>
          <Button
            type="button"
            size="sm"
            variant="text"
            onClick={() => {
              // 现读待解析篇数给引导文案；没有可试的论文也会给出导入指引。
              void repo
                .listPendingMineru()
                .then((ids) => {
                  setTryParseCount(ids.length);
                  void tryParseOnePaper();
                })
                .catch(() => void tryParseOnePaper());
            }}
          >
            先试一篇
          </Button>
          {tryParseCount === 0 ? <span className="ef-probe-ms">没有要解析的论文</span> : null}
        </p>
      ) : null}
      <h4 className="ef-set-title">解析位置</h4>
      <div className="ef-set-list">
      <div className="ef-provider-grid is-sources">
        <section
          className={`ef-provider-card${localEnabled ? "" : " is-off"}${effective === "local" ? " is-active" : ""}`}
          aria-label="本机"
        >
          <header>
            <div className="ef-provider-who">
              <label className="ef-provider-toggle">
                <input type="checkbox" checked={localEnabled} onChange={(e) => setLocalEnabled(e.target.checked)} />
                <strong>本机</strong>
              </label>
            </div>
            {effective === "local" ? <span className="ef-active-badge">使用中</span> : null}
            <Button
              type="button"
              size="sm"
              busy={testing === "local"}
              onClick={() => void testProvider("local")}
            >
              测试连接
            </Button>
            <RowDisclosure
              label="高级"
              open={openSources.local}
              onToggle={() => setOpenSources((prev) => ({ ...prev, local: !prev.local }))}
            />
          </header>
          {openSources.local ? (
            <div ref={section} className="ef-provider-body">
            <Field label="Socket 路径">
              <input
                value={localSocket}
                onChange={(e) => setLocalSocket(e.target.value)}
                placeholder="~/.mineru/doclib.sock"
              />
            </Field>
            </div>
          ) : null}
          <SlowNote active={testing === "local"} />
          {testResults.local ? (
            <p ref={section} className={`ef-probe-line ${testResults.local.tone === "ok" ? "is-ok" : "is-error"}`}>
              {testResults.local.text}
            </p>
          ) : (
            healthLine("local", localEnabled)
          )}
        </section>

        <section
          className={`ef-provider-card ef-ssh-card${sshEnabled ? "" : " is-off"}${effective === "ssh" ? " is-active" : ""}`}
          aria-label="远程电脑"
        >
          <header>
            <div className="ef-provider-who">
              <label className="ef-provider-toggle">
                <input type="checkbox" checked={sshEnabled} onChange={(e) => setSshEnabled(e.target.checked)} />
                <strong>远程电脑</strong>
              </label>
            </div>
            {effective === "ssh" ? <span className="ef-active-badge">使用中</span> : null}
            <Button
              type="button"
              size="sm"
              busy={testing === "ssh"}
              onClick={() => void testProvider("ssh")}
            >
              测试连接
            </Button>
            <RowDisclosure
              label="高级"
              open={openSources.ssh}
              onToggle={() => setOpenSources((prev) => ({ ...prev, ssh: !prev.ssh }))}
            />
          </header>
          {openSources.ssh ? (
            <div ref={section} className="ef-provider-body">
            <div className="ef-field-grid">
              <Field label="主机">
                <input value={sshHost} onChange={(e) => setSshHost(e.target.value)} placeholder="imac" />
              </Field>
              <Field label="端口">
                <input value={sshPort} onChange={(e) => setSshPort(e.target.value)} inputMode="numeric" />
              </Field>
            </div>
            <div className="ef-field-grid">
              <Field label="用户">
                <input value={sshUser} onChange={(e) => setSshUser(e.target.value)} placeholder="user" />
              </Field>
              <Field label="私钥路径">
                <input
                  value={sshKey}
                  onChange={(e) => setSshKey(e.target.value)}
                  placeholder="~/.ssh/id_ed25519"
                />
              </Field>
            </div>
            <div className="ef-field-grid">
              <Field label="远程 Socket 路径">
                <input
                  value={sshSocket}
                  onChange={(e) => setSshSocket(e.target.value)}
                  placeholder="~/.mineru/doclib.sock"
                />
              </Field>
              <Field label="远程暂存目录">
                <input
                  value={sshInbox}
                  onChange={(e) => setSshInbox(e.target.value)}
                  placeholder="~/.mineru/paper-field-inbox"
                />
              </Field>
            </div>
            </div>
          ) : null}
          <SlowNote active={testing === "ssh"} />
          {testResults.ssh ? (
            <p ref={section} className={`ef-probe-line ${testResults.ssh.tone === "ok" ? "is-ok" : "is-error"}`}>
              {testResults.ssh.text}
            </p>
          ) : (
            healthLine("ssh", sshEnabled)
          )}
        </section>

        <section
          className={`ef-provider-card ef-api-card${apiEnabled ? "" : " is-off"}${effective === "api" ? " is-active" : ""}`}
          aria-label="MinerU 官网"
        >
          <header>
            <div className="ef-provider-who">
              <strong className="ef-provider-name">MinerU 官网</strong>
            </div>
            {effective === "api" ? <span className="ef-active-badge">使用中</span> : null}
            <Button
              type="button"
              size="sm"
              busy={testing === "api"}
              onClick={() => void testProvider("api")}
            >
              测试连接
            </Button>
          </header>
          <SlowNote active={testing === "api"} />
          {testResults.api ? (
            <p ref={section} className={`ef-probe-line ${testResults.api.tone === "ok" ? "is-ok" : "is-error"}`}>
              {testResults.api.text}
            </p>
          ) : (
            healthLine("api", apiEnabled)
          )}
          <div className="ef-provider-body">
          <div className="ef-field-grid">
            <Field label="Token">
              <input
                type="password"
                value={apiToken}
                onChange={(e) => setApiToken(e.target.value)}
                placeholder={saved.api.hasToken ? "••••••••" : "eyJhbGci…"}
                autoComplete="off"
              />
            </Field>
            <ChoiceField label="语言">
              <Segmented label="解析语言" value={language} options={MINERU_LANGUAGES} onChange={setLanguage} />
            </ChoiceField>
          </div>
          <ChoiceField label="模型版本">
            <Segmented label="模型版本" value={modelVersion} options={MINERU_MODELS} onChange={setModelVersion} />
          </ChoiceField>
          {saved.api.hasToken ? (
          <div className="ef-import-actions">
              {confirmClearToken ? (
                <Button type="button" size="sm" className="ef-btn-danger-solid" onClick={() => void clearToken()}>
                  确认清除 Token
                </Button>
              ) : (
                <Button type="button" size="sm" variant="danger" onClick={() => setConfirmClearToken(true)}>
                  清除已保存的 Token…
                </Button>
              )}
          </div>
          ) : null}
          </div>
        </section>
      </div>

      </div>

      <h4 className="ef-set-title">解析选项</h4>
      <div className="ef-set-list">
      {localEnabled || sshEnabled ? (
        <ChoiceField label="解析质量（本机和远程电脑）">
          <RadioGroup label="解析质量" value={tier} options={MINERU_TIERS} onChange={setTier} />
        </ChoiceField>
      ) : null}

      {/* 公共解析参数：各启用源都可见（只配官方 API 或只配本地时同样找得到页码范围），
          不藏进「高级」——这是长论文省配额的主要手段。 */}
        <Field label="页码范围">
          <input value={pageRange} onChange={(e) => setPageRange(e.target.value)} placeholder="all 或 1-3,5" aria-label="页码范围" />
        </Field>
      </div>

      <footer className="ef-block-foot">
        <Button
          variant="primary"
          type="button"
          onClick={() => {
            setMessage(null);
            void save(currentInput())
              .then(() =>
                setMessage({
                  tone: "ok",
                  text: enabledCount ? "已保存。" : "已保存，还没有启用解析服务。",
                }),
              )
              .catch((err: unknown) => {
                setMessage({ tone: "error", text: `保存失败：${errText(err)}。` });
              });
          }}
        >
          保存设置
        </Button>
        {message ? (
          <span ref={section} className={`ef-foot-msg is-${message.tone}`}>
            {message.text}
          </span>
        ) : null}
      </footer>
    </article>
  );
}

function UpdateBlock({ focused }: { focused: boolean }) {
  const section = useSection();
  const jobs = useField((s) => s.jobs);
  const drafts = useField((s) => s.drafts);
  const [info, setInfo] = useState<AppUpdateInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [installMessage, setInstallMessage] = useState<string | null>(null);
  const updateTask = useRunningTask("update");
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void readAppVersion()
      .then((value) => alive && setVersion(value))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const runningJobs = jobs.filter((job) => job.status === "queued" || job.status === "running").length;
  const draftCount = Object.keys(drafts).length;
  const busyWork = runningJobs > 0 || draftCount > 0;

  async function check() {
    setBusy(true);
    setInstallMessage(null);
    try {
      setInfo(await checkAppUpdateInfo());
    } finally {
      setBusy(false);
    }
  }

  async function install() {
    if (!info) return;
    setInstalling(true);
    setInstallMessage(null);
    // 离开设置页后进度接着显示在右下角。
    const task = startTask({ kind: "update", title: `正在下载 ${info.version ?? "新版本"}`, unit: "bytes" });
    try {
      const message = await installAppUpdate(info, (progress) =>
        task.update(
          progress.phase === "install"
            ? { title: "正在安装，完成后会重新打开", done: 0, total: 0 }
            : { done: progress.done, total: progress.total },
        ),
      );
      await task.finish(null);
      setInstallMessage(message);
    } catch (err) {
      const text = `安装更新失败：${errText(err)}。`;
      const state = useField.getState();
      const away = state.mode !== "system";
      await task.finish(
        away ? { tone: "error", text, action: { label: "查看", run: () => state.openSystemCard("update") } } : null,
      );
      setInstallMessage(text);
    } finally {
      setInstalling(false);
    }
  }

  return (
    <article
      id="settings-update"
      className={`page-block${focused ? " is-focused" : ""}`}
    >
      <header className="ef-block-head">
        <h3>软件更新</h3>
      </header>
      {info?.status === "available" ? (
        <div ref={section} className="ef-update-available">
          <p className="ef-update-version">
            发现新版本 <b>{info.version}</b>
            {info.date ? `（发布于 ${formatDate(info.date)}）` : ""}
          </p>
          {busyWork ? (
            <p className="ef-update-warn">
              {runningJobs ? `有 ${runningJobs} 个任务还没完成，重启会中断。` : ""}
              {draftCount ? ` 有 ${draftCount} 篇论文有没保存的草稿，重启后还在。` : ""}
            </p>
          ) : null}
          {info.notes ? (
            <div className="ef-update-notes">
              <b>版本说明</b>
              <ScrollArea as="pre" lane="list">{info.notes}</ScrollArea>
            </div>
          ) : null}
          <div className="ef-ai-buttons">
            <Button type="button" variant="primary" busy={installing && "quiet"} onClick={() => void install()}>
              立即下载并重启
            </Button>
            <Button type="button" busy={installing && "quiet"} onClick={() => setInfo(null)}>
              稍后再说
            </Button>
          </div>
        </div>
      ) : (
        <div className="ef-set-list">
        <div className="ef-set-row">
          <div>
            <b>Paper Field{version ? ` ${version}` : ""}</b>
            {info ? <span ref={section} className="ef-foot-msg">{info.message}</span> : null}
            <SlowNote active={busy} />
          </div>
          <Button type="button" busy={busy || (updateTask ? "quiet" : false)} onClick={() => void check()}>
            检查更新
          </Button>
        </div>
        </div>
      )}
      {updateTask ? <TaskView task={updateTask} /> : null}
      {installMessage ? <p className="ef-update-install-msg">{installMessage}</p> : null}
    </article>
  );
}


/**
 * 「自动补全旧论文」开关与待处理篇数预览：关闭后保存设置 / 启动不再自动排回填
 * （显式「启用自动补全」与单篇手动补全不受影响）。篇数是实时预览（读不到不显示）。
 */
function AutoBackfillRow() {
  const [on, setOn] = useState(loadAutoBackfill);
  const [count, setCount] = useState<number | null>(null);
  const settings = useField((s) => s.settings);
  const usable = hasUsableProvider(settings);
  useEffect(() => {
    let alive = true;
    // 引擎不可用（如部分测试环境只提供部分 repo）时安静地不显示篇数。
    if (typeof repo.listReadyForMeta === "function") {
      void repo
        .listReadyForMeta()
        .then((ids) => {
          if (alive) setCount(ids.length);
        })
        .catch(() => {
          if (alive) setCount(null);
        });
    }
    return () => {
      alive = false;
    };
  }, []);
  return (
    <div className="ef-auto-backfill">
      <Switch
        label="自动补全以前的论文"
        checked={on}
        onChange={(next) => {
          setOn(next);
          saveAutoBackfill(next);
        }}
        note={usable && count !== null ? `待补全 ${count} 篇` : undefined}
      />
    </div>
  );
}


/** 提供商已被删除：指向它的首选模型一并清掉，恢复跟随全局。 */
function forgetTaskPrimary(providerId: string): void {
  for (const task of ["meta", "notes"] as const) {
    if (loadTaskPrimary(task) === providerId) saveTaskPrimary(task, null);
  }
}

/**
 * 任务模型分配：元数据补全与笔记起草分别选首选模型（本机偏好），改了就生效。
 * 发请求时首选排到最前，其余按全局顺序回退（桌面版由 Rust 端排序，口径相同）。
 */
function TaskPrimaryRow() {
  const all = useField((s) => s.settings.providers);
  const usable = all.filter((provider) => hasUsableProvider({ providers: [provider] }));
  // 每次渲染现读：删除提供商会在别处清掉记录。
  const [, refresh] = useState(0);
  function row(task: AiTask, name: string) {
    const stored = loadTaskPrimary(task);
    const paused = all.find((provider) => provider.id === stored && !usable.includes(provider));
    return (
      <label className="ef-task-primary-row">
        <span>{name}首选模型</span>
        <select
          aria-label={`${name}首选模型`}
          value={all.some((provider) => provider.id === stored) ? stored! : ""}
          onChange={(e) => {
            saveTaskPrimary(task, e.target.value || null);
            refresh((n) => n + 1);
          }}
        >
          <option value="">默认</option>
          {paused ? (
            <option value={paused.id} disabled>
              {paused.label}（现在不可用）
            </option>
          ) : null}
          {usable.map((provider) => (
            <option key={provider.id} value={provider.id}>
              {provider.label}
              {provider.model ? `（${provider.model}）` : ""}
            </option>
          ))}
        </select>
      </label>
    );
  }
  if (!usable.length) return null;
  return (
    <div className="ef-task-primary">
      {row("meta", "补全论文信息")}
      {row("notes", "起草阅读笔记")}
    </div>
  );
}
