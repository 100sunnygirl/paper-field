import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { getSidebar, paintSidebarWidth, subscribeSidebar } from "./lib/sidebarPrefs";
import { isTauri } from "./lib/util";
import {
  ConfirmMetaDialog,
  ConfirmNotesDialog,
  CompareNotesDialog,
  ConfirmReparseDialog,
  DeleteCheckedPapersDialog,
  DeletePaperDialog,
  DomainDialog,
  DomainPickerDialog,
  EditPaperDialog,
  ExportCheckedDialog,
  PaperDialog,
  RestoreDiffDialog,
  TagCheckedPapersDialog,
} from "./components/Dialogs";
import { MergeDomainDialog } from "./components/MergeDomainDialog";
import { AiDiffDialog, MetaPreviewDialog, NotePreviewDialog } from "./components/AiAudit";
import { ReadingStage } from "./components/Dossier";
import { PaperNav } from "./components/FieldView";
import { SilkDefs } from "./components/JobSilk";
import { JobsPanel } from "./components/JobsPanel";
import { BrandAvatar, Dock, Rail, StatusStrip } from "./components/Shell";
import { SystemView } from "./components/SystemView";
import { HoverLabel } from "./components/HoverLabel";
import { Toasts } from "./components/Toasts";
import { StageGlide } from "./components/motion";
import { Announcer } from "./components/Announcer";
import { MigrationNotices } from "./components/MigrationNotices";
import { PremigrateList } from "./components/PremigrateList";
import { RestoreNotice } from "./components/RestoreNotice";
import { Button } from "./components/ui";
import { useDelayedFlag } from "./components/useDelayedFlag";
import { databaseLost, revealAppDataDir, startNewLibrary } from "./lib/premigrate";
import { useField } from "./store";

function StorageSelfRescue({ error }: { error: string }) {
  const [actionError, setActionError] = useState("");
  const desktop = isTauri();
  const [lost, setLost] = useState(false);
  const init = useField((s) => s.init);

  useEffect(() => {
    if (desktop) void databaseLost().then((value) => setLost(value === true)).catch(() => undefined);
  }, [desktop]);

  return (
    <div className="empty" style={{ padding: 48, maxWidth: 760, margin: "0 auto", textAlign: "left" }}>
      <RestoreNotice />
      <MigrationNotices />
      <h2>存储无法打开</h2>
      <p>{error}</p>
      {desktop ? (
        <div style={{ marginTop: 16, display: "flex", flexDirection: "column", gap: 16 }}>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
            <Button
              type="button"
              onClick={() => {
                setActionError("");
                void revealAppDataDir().catch((err) => {
                  setActionError(err instanceof Error ? err.message : String(err));
                });
              }}
            >
              打开应用数据目录
            </Button>
            {lost ? (
              <Button
                type="button"
                onClick={() => {
                  setActionError("");
                  void (async () => {
                    if (await startNewLibrary()) await init();
                  })().catch((err) => {
                    setActionError(err instanceof Error ? err.message : String(err));
                  });
                }}
              >
                新建空文库
              </Button>
            ) : null}
          </div>
          {actionError ? <p role="status">操作失败：{actionError}</p> : null}
          <PremigrateList allowDelete={false} kinds={["auto", "replaced", "upgrade"]} />
        </div>
      ) : null}
    </div>
  );
}

function typingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable || Boolean(target.closest("[contenteditable]"));
}

/** 聚焦论文列表栏里的搜索框；它或任一祖先被 display:none 隐藏时不动，返回 false。 */
function focusSearch(): boolean {
  const input = document.getElementById("global-search") as HTMLInputElement | null;
  if (!input) return false;
  for (let node: HTMLElement | null = input; node; node = node.parentElement) {
    if (getComputedStyle(node).display === "none") return false;
  }
  input.focus();
  input.select();
  return true;
}

/**
 * ⌘R / Ctrl+R and the mark-read menu. Typing, an open dialog, settings, intake, or no
 * visible paper leaves the paper alone. The key's default (webview reload on Windows)
 * is always suppressed: a reload would drop unsaved work and orphan running jobs.
 */
export function requestMarkRead(event?: { preventDefault: () => void; target: EventTarget | null }) {
  event?.preventDefault();
  const target = event?.target ?? (typeof document !== "undefined" ? document.activeElement : null);
  const state = useField.getState();
  if (typingTarget(target) || state.dialog || state.mode === "system" || state.mode === "intake") return;
  const paperId = state.paper?.id ?? state.selectedPaperId;
  if (!paperId) return;
  void state.markRead(paperId);
}
import { setPersistFailureHandler } from "./lib/engine";
import { currentKeymap, eventMatchesBinding } from "./lib/keymap";
import { log } from "./lib/logger";
import { IntakeView } from "./components/IntakeView";
import { NoticeCards } from "./components/Notices";
import { PersistBanner } from "./components/PersistBanner";
import "./styles/workstation.css";

export default function App() {
  const init = useField((s) => s.init);
  const ready = useField((s) => s.ready);
  const error = useField((s) => s.error);
  const mode = useField((s) => s.mode);
  const selectedDomainId = useField((s) => s.selectedDomainId);
  const paper = useField((s) => s.paper);
  const navigatePapers = useField((s) => s.navigatePapers);
  const openDialog = useField((s) => s.openDialog);
  const closeDialog = useField((s) => s.closeDialog);
  const dialog = useField((s) => s.dialog);
  const setMode = useField((s) => s.setMode);
  const setJobsOpen = useField((s) => s.setJobsOpen);
  const jobsPinned = useField((s) => s.jobsPinned);
  const jobsOpen = useField((s) => s.jobsOpen);
  // 很快就打开时只露一下字标，不闪进度条。
  const slowStart = useDelayedFlag(!ready);
  const [focus, setFocus] = useState(false);
  const sidebar = useSyncExternalStore(subscribeSidebar, getSidebar);
  useLayoutEffect(() => paintSidebarWidth(sidebar.width), [sidebar.width]);
  const [listOpen, setListOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [persistError, setPersistError] = useState<string | null>(null);

  useEffect(() => {
    // engine 的 SQLite 落盘失败：常驻横幅 + 运行日志，直到有一次保存成功（message 为 null）。
    // 卸载时摘除 handler、恢复 engine 内的 console.error 兜底（单出口互斥）。
    setPersistFailureHandler((message) => {
      setPersistError(message);
      if (message) log.error("engine", message);
      else log.info("engine", "本地 SQLite 已恢复持久化");
    });
    return () => setPersistFailureHandler(null);
  }, []);

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    setListOpen(false);
    setContextOpen(false);
    if (mode === "system" || mode === "intake") setFocus(false);
  }, [mode]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT");
      if (event.key === "Escape") {
        closeDialog();
        setListOpen(false);
        setContextOpen(false);
        // 钉住的作业面板是布局的一部分（右侧常驻栏），Esc 不再把它当浮层收起。
        if (!useField.getState().jobsPinned) setJobsOpen(false);
        return;
      }
      const meta = event.metaKey || event.ctrlKey;
      // 字母类全局快捷键走本机键位表（默认 N/R/K/J，可在设置页改键；保存即生效）。
      const keymap = currentKeymap();
      if (meta && eventMatchesBinding(event, keymap.jobsPanel)) {
        // 作业面板是非模态浮层：对话框打开时不叠出来，避免焦点在两层之间来回跳。
        event.preventDefault();
        if (!dialog) setJobsOpen(!useField.getState().jobsOpen);
        return;
      }
      if (meta && eventMatchesBinding(event, keymap.search)) {
        event.preventDefault();
        if (focusSearch()) return;
        // 搜索框在论文列表栏里：设置页和入库页没有列表栏，专注模式隐藏它，窄屏它是抽屉。
        // 先把列表栏亮出来，再等 React 提交后聚焦。setMode 是异步 zustand 更新，
        // 单帧 rAF 可能在 #global-search 挂载前触发，因此用双 rAF；仍取不到时静默返回。
        const later = () => requestAnimationFrame(() => requestAnimationFrame(() => void focusSearch()));
        if (mode === "system" || mode === "intake") {
          void setMode("field").finally(later);
          return;
        }
        setFocus(false);
        setListOpen(true);
        later();
        return;
      }
      if (meta && eventMatchesBinding(event, keymap.addPaper)) {
        event.preventDefault();
        // 不替换已经打开的对话框（编辑中的论文信息会被直接丢掉）。
        if (!dialog) openDialog("paper");
        return;
      }
      if (meta && eventMatchesBinding(event, keymap.markRead)) {
        requestMarkRead(event);
        return;
      }
      // 设置页没有论文列表，资料抽屉打开时也不在背后切换论文：方向键交还给页面滚动。
      if (typing || dialog || mode === "system" || contextOpen) return;
      // ⌘1-9 直达第 N 个领域；⌘↑/⌘↓ 在相邻领域间切换（裸方向键仍是论文导航）。
      if (meta && /^[1-9]$/.test(event.key)) {
        const target = useField.getState().domains[Number(event.key) - 1];
        if (target && target.id !== useField.getState().selectedDomainId) {
          event.preventDefault();
          void useField.getState().selectDomain(target.id);
        }
        return;
      }
      if (meta && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
        event.preventDefault();
        const list = useField.getState().domains;
        if (list.length) {
          const current = list.findIndex((d) => d.id === useField.getState().selectedDomainId);
          const next =
            event.key === "ArrowDown"
              ? Math.min(list.length - 1, current + 1)
              : Math.max(0, current <= 0 ? 0 : current - 1);
          const target = list[next];
          if (target && target.id !== useField.getState().selectedDomainId) {
            void useField.getState().selectDomain(target.id);
          }
        }
        return;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        void navigatePapers(1);
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        void navigatePapers(-1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeDialog, contextOpen, dialog, mode, navigatePapers, openDialog, setJobsOpen, setMode]);

  useEffect(() => {
    if (!isTauri()) return;
    // listen 是异步注册：清理先于注册完成时（StrictMode 的二次挂载）要在完成后立即注销，
    // 否则会留下一个永远不移除的监听器，菜单动作触发两次。
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void import("@tauri-apps/api/event").then(({ listen }) => {
      void listen<string>("menu://action", (event) => {
        const id = event.payload;
        const busy = Boolean(useField.getState().dialog);
        if (id === "new-paper" && !busy) openDialog("paper");
        if (id === "new-domain" && !busy) openDialog("domain");
        if (id === "mark-read") requestMarkRead();
        if (id === "mode-field") void setMode("field");
        if (id === "mode-next") void setMode("next");
        if (id === "mode-archive") void setMode("archive");
        if (id === "mode-intake") void setMode("intake");
        if (id === "mode-system") void setMode("system");
      }).then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      });
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [openDialog, setMode]);

  // 舞台三面以 mode+domain 为 key 重挂，模式/领域切换时重播不超过 150ms 的透明度过渡。
  // 外壳（rail/dock/status）不挂动画。三面各带前缀派生自己的 key：PaperNav 与
  // ReadingStage 是同一 Fragment 内的兄弟节点，共用同一个 key 会让 React 在切换时
  // 残留旧节点（旧 .ef-nav 叠层堆积、遮挡点击）。
  const stageKey = `${mode}:${selectedDomainId ?? "none"}`;

  if (!ready) {
    return (
      <div className="loading-cal" role="status" aria-busy="true">
        <div className="loading-brand" aria-hidden="true">
          <BrandAvatar />
          <strong>PAPER FIELD</strong>
        </div>
        <div className={`bar${slowStart ? "" : " is-waiting"}`} aria-label="正在打开阅读工作台">
          <i />
        </div>
      </div>
    );
  }

  if (error) {
    return <StorageSelfRescue error={error} />;
  }

  // 专注阅读时让出宽度，导航栏收成图标轨；退出后恢复。
  const sidebarOpen = sidebar.open && !focus;
  const shellClass = [
    "ef-shell",
    focus ? "is-focus" : "",
    sidebarOpen ? "is-sidebar-open" : "",
    listOpen ? "is-list-open" : "",
    // 钉住且打开时，作业面板占布局最右一列（不再浮在正文上）。
    jobsPinned && jobsOpen ? "is-jobs-pinned" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className={shellClass}
      data-mode={mode}
      data-has-paper={paper && mode !== "system" ? "true" : "false"}
    >
      <RestoreNotice />
      <MigrationNotices />
      <PersistBanner reason={persistError} />
      <Rail mode={mode} open={sidebarOpen} />
      <Dock />
      {mode === "system" ? (
        <SystemView key={`system:${stageKey}`} />
      ) : mode === "intake" ? (
        <IntakeView />
      ) : (
        <>
          <PaperNav key={`nav:${stageKey}`} onPaperChosen={() => setListOpen(false)} />
          <ReadingStage
            key={`read:${stageKey}`}
            focus={focus}
            onToggleFocus={() => setFocus((value) => !value)}
            listOpen={listOpen}
            onToggleList={() => setListOpen((value) => !value)}
            contextOpen={contextOpen}
            onToggleContext={() => setContextOpen((value) => !value)}
          />
        </>
      )}
      <SilkDefs />
      <StatusStrip />
      {/* 作业面板：从状态条「作业」入口上拉的非模态浮层，层级低于对话框、高于列表抽屉。 */}
      <JobsPanel />
      {/* 列表抽屉、专注模式、钉住面板：布局类名一变，各栏滑动到新位置。 */}
      <StageGlide layout={shellClass} />
      <PaperDialog />
      <RestoreDiffDialog />
      <DomainDialog />
      <DomainPickerDialog />
      <DeletePaperDialog />
      <DeleteCheckedPapersDialog />
      <TagCheckedPapersDialog />
      <MergeDomainDialog />
      <CompareNotesDialog />
      <ExportCheckedDialog />
      <EditPaperDialog />
      <ConfirmNotesDialog />
      <ConfirmMetaDialog />
      <AiDiffDialog />
      <MetaPreviewDialog />
      <NotePreviewDialog />
      <ConfirmReparseDialog />
      {/* 通知卡片：后台消息，右下角，留到打开、处理或关闭；列表在作业面板顶部。 */}
      <NoticeCards />
      {/* 短通知：窗口顶部居中，各自自动消失（错误类停留更久）、可手动关闭；
          放在浏览器顶层（popover），对话框打开、外壳后退时都不受影响。 */}
      <Announcer />
      <HoverLabel />
      <Toasts />
    </div>
  );
}
