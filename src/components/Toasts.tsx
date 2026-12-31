import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type RefObject,
} from "react";
import {
  TOAST_DURATION,
  dismiss,
  getToasts,
  getVersion,
  pause,
  resume,
  subscribe,
  type ToastItem,
} from "../toasts";
import { useListMotion } from "./motion";

const STACK_MOTION = { stack: "top" } as const;

/** 读屏级别前缀：视觉隐藏，让 polite 的 status 也能念出级别。 */
const TONE_PREFIX: Record<ToastItem["tone"], string> = { ok: "成功", warn: "提醒", error: "错误" };

const MODAL = '[role="dialog"][aria-modal="true"]';

/**
 * 把容器放进浏览器顶层（popover="manual"）：不和对话框、抽屉比 z-index，点外面也不会关。
 * 环境不支持时什么都不做，退回 CSS 里的 position: fixed + z-index。
 */
export function useTopLayer(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const host = ref.current;
    if (!host || typeof host.showPopover !== "function") return;
    host.setAttribute("popover", "manual");
    try {
      host.showPopover();
    } catch {
      host.removeAttribute("popover");
    }
  }, [ref]);
}

/** 有模态对话框开着吗。watch 为 false 时不观察 DOM。 */
export function useModalOpen(watch: boolean): boolean {
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (!watch) {
      setOpen(false);
      return;
    }
    const read = () => setOpen(document.querySelector(MODAL) !== null);
    read();
    const observer = new MutationObserver(read);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [watch]);
  return open;
}

function ToastRow({ toast, held }: { toast: ToastItem; held: boolean }) {
  const life = toast.durationMs ?? TOAST_DURATION[toast.tone];
  const rev = toast.rev ?? 0;
  const hovered = useRef(false);
  const focused = useRef(false);
  /** 焦点进来之前在哪：关闭通知后还回去，不把键盘用户丢在页面开头。 */
  const returnTo = useRef<HTMLElement | null>(null);

  function sync() {
    if (held || hovered.current || focused.current) pause(toast.id);
    else resume(toast.id);
  }

  // 被对话框挡住时停表；内容就地更换（rev 变化）会重新计时，要按当前状态再停一次。
  const syncTimer = useEffectEvent(sync);
  useEffect(() => {
    syncTimer();
  }, [held, rev]);

  function close(hadFocus: boolean) {
    dismiss(toast.id, "manual");
    if (hadFocus && returnTo.current?.isConnected) returnTo.current.focus({ preventScroll: true });
  }

  return (
    <div
      className={`ef-toast ${toast.tone}${toast.progress ? " is-progress" : ""}${held ? " is-held" : ""}`}
      // 悬停 / 聚焦（捕获，含关闭按钮）暂停自动消退，两者都离开才接续剩余时长。
      onMouseEnter={() => {
        hovered.current = true;
        sync();
      }}
      onMouseLeave={() => {
        hovered.current = false;
        sync();
      }}
      onFocusCapture={(event) => {
        if (!focused.current && event.relatedTarget instanceof HTMLElement) returnTo.current = event.relatedTarget;
        focused.current = true;
        sync();
      }}
      onBlurCapture={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        focused.current = false;
        sync();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        // 只关这一条：不让 Esc 继续冒泡去关对话框或作业面板。
        event.stopPropagation();
        close(true);
      }}
    >
      {toast.progress ? <i className="ef-pulse" aria-hidden="true" /> : null}
      <span className="sr-only">{toast.progress ? "进行中" : TONE_PREFIX[toast.tone]}：</span>
      <span>{toast.text}</span>
      {[toast.secondary, toast.action].map((action) =>
        action ? (
          <button
            key={action.label}
            type="button"
            className="ef-toast-action"
            onClick={() => {
              close(focused.current);
              action.run();
            }}
          >
            {action.label}
          </button>
        ) : null,
      )}
      <button type="button" className="ef-toast-close" aria-label="关闭通知" onClick={() => close(focused.current)}>
        ×
      </button>
      {/* 停留倒计时条：与 JS 计时同源（时长同值、悬停 / 聚焦同步暂停）；
          去重刷新时 rev 变化重挂，倒计时从头开始。0 = 不自动消退，不渲染。 */}
      {life > 0 ? (
        <i
          key={rev}
          className="ef-toast-life"
          aria-hidden="true"
          style={{ "--pf-toast-life": `${life}ms` } as CSSProperties}
        />
      ) : null}
    </div>
  );
}

/**
 * 通知堆叠容器：窗口顶部居中一列。
 * 容器本身就是常驻的 role="status"：先在页面里，再往里放文字，读屏才会念出来；
 * 单条不再各带 role（每条新建一个 live region 常常不被播报）。
 */
export function Toasts() {
  // getSnapshot 返回版本号原始值；堆叠列表另行读取（两段式，避免无限重渲染）。
  useSyncExternalStore(subscribe, getVersion);
  const items = getToasts();
  const hostRef = useRef<HTMLDivElement>(null);
  useTopLayer(hostRef);
  useListMotion(hostRef, STACK_MOTION);
  // 模态对话框的焦点圈挡住了键盘：带按钮的通知停表，等对话框关了再计时。
  const modalOpen = useModalOpen(items.some((item) => item.action));
  return (
    <div ref={hostRef} className="ef-toast-stack" role="status" aria-atomic="false" aria-relevant="additions text">
      {items.map((toast) => (
        <ToastRow key={toast.id} toast={toast} held={modalOpen && Boolean(toast.action)} />
      ))}
    </div>
  );
}
