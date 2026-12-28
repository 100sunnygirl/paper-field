import { HOVER, LabelIntent } from "./hoverIntent";

/**
 * 全应用共用的一张悬停标签，在 document 上统一监听。元素这样声明：
 * - data-tip="文字"：悬停、键盘聚焦、触屏长按时显示。
 * - data-tip-cut：只在文字被截断时显示。
 * - data-tip-side="right"：放在右侧（整行的触发点，免得盖住下一行）。
 * - data-tip-group（写在外层）：一组相邻的触发点，组内移动时标签直接换过去。
 */
const GAP = 6;
const EDGE = 8;
const TOUCH_SLOP = 10;
const TOUCH_LINGER_MS = 1500;
/** 聚焦由这么久之内的 Tab / 方向键引起，才算键盘走到这里。 */
const KEY_FOCUS_MS = 250;

const isCut = (el: Element): boolean =>
  [el, ...el.querySelectorAll("*")].some(
    (node) => node.clientWidth > 0 && (node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1) && getComputedStyle(node).overflow !== "visible",
  );

function triggerOf(target: EventTarget | null): HTMLElement | null {
  const el = target instanceof Element ? target.closest<HTMLElement>("[data-tip]") : null;
  if (!el?.dataset.tip) return null;
  // 它自己的菜单已经开着：标签只会挡住菜单。
  if (el.getAttribute("aria-expanded") === "true" && el.hasAttribute("aria-haspopup")) return null;
  if ("tipCut" in el.dataset && !isCut(el)) return null;
  return el;
}
const groupOf = (el: Element): Element => el.closest("[data-tip-group]") ?? el;

/** 组里的空白处。没有标签的控件或行不算：留着别人的标签会让人以为说的是它。 */
function isGap(target: Element, group: unknown): boolean {
  const inside = target.closest("[data-tip-group]");
  if (!inside || inside !== group) return false;
  const control = target.closest("button, a, input, select, textarea, label, [data-item]");
  return !control || !inside.contains(control);
}

export function attachHoverLabel(tip: HTMLElement): () => void {
  let described: { el: Element; before: string | null } | null = null;
  let byKeyboard = false;
  let keyAt = -Infinity;
  let press: { el: HTMLElement; x: number; y: number; timer: number; held: boolean } | null = null;
  let linger = 0;

  const undescribe = () => {
    if (!described) return;
    const { el, before } = described;
    described = null;
    if (before === null) el.removeAttribute("aria-describedby");
    else el.setAttribute("aria-describedby", before);
  };

  const gone = new MutationObserver(() => {
    if (intent.shown && !intent.shown.isConnected) intent.leave();
  });

  const intent = new LabelIntent<HTMLElement>((el) => {
    undescribe();
    gone.disconnect();
    if (!el) {
      delete tip.dataset.open;
      return;
    }
    tip.textContent = el.dataset.tip!;
    place(el);
    tip.dataset.open = "";
    gone.observe(document.body, { childList: true, subtree: true });
    const active = document.activeElement;
    const reader = active && el.contains(active) ? active : el;
    if (reader.getAttribute("aria-label") !== tip.textContent) {
      const before = reader.getAttribute("aria-describedby");
      described = { el: reader, before };
      reader.setAttribute("aria-describedby", before ? `${before} ${tip.id}` : tip.id);
    }
  });

  function place(el: HTMLElement): void {
    const box = el.getBoundingClientRect();
    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    let left = box.left + box.width / 2 - width / 2;
    let top = box.bottom + GAP;
    if (el.dataset.tipSide === "right" && box.right + GAP + width <= window.innerWidth - EDGE) {
      left = box.right + GAP;
      top = box.top;
    } else if (top + height > window.innerHeight - EDGE) {
      top = box.top - GAP - height;
    }
    left = Math.max(EDGE, Math.min(left, window.innerWidth - EDGE - width));
    tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(Math.max(EDGE, top))}px)`;
  }

  const onOver = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    byKeyboard = false;
    const el = triggerOf(event.target);
    if (el) intent.enter(el, groupOf(el));
    else if (event.target instanceof Element && isGap(event.target, intent.group)) intent.gap();
    else intent.leave();
  };
  const leave = () => intent.leave();
  // 触屏松手时浏览器同样在 documentElement 上派发 pointerleave；长按的标签按 endPress 里的停留计时收起。
  const leaveViewport = (event: PointerEvent) => {
    if (event.pointerType !== "touch") leave();
  };
  // 监听都注册在捕获阶段，元素失焦也会经过 window：只在窗口本身失焦时收起。
  const leaveWindow = (event: Event) => {
    if (event.target === event.currentTarget) leave();
  };

  const endPress = () => {
    if (!press) return;
    window.clearTimeout(press.timer);
    if (press.held) linger = window.setTimeout(leave, TOUCH_LINGER_MS);
    press = null;
  };
  const onDown = (event: PointerEvent) => {
    window.clearTimeout(linger);
    const el = triggerOf(event.target);
    intent.press(el);
    if (event.pointerType !== "touch" || !el) return;
    const timer = window.setTimeout(() => {
      if (!press) return;
      press.held = true;
      intent.now(el, groupOf(el));
    }, HOVER.label.open);
    press = { el, x: event.clientX, y: event.clientY, timer, held: false };
  };
  const onMove = (event: PointerEvent) => {
    if (press && !press.held && Math.hypot(event.clientX - press.x, event.clientY - press.y) > TOUCH_SLOP) endPress();
  };
  const onUp = () => {
    // 长按是为了看说明：松手产生的那次点击不执行按钮。
    if (press?.held) {
      const swallow = (event: Event) => {
        event.preventDefault();
        event.stopPropagation();
      };
      document.addEventListener("click", swallow, { capture: true, once: true });
      window.setTimeout(() => document.removeEventListener("click", swallow, true), 50);
    }
    endPress();
  };
  const onMenu = (event: Event) => {
    if (press?.held) event.preventDefault();
  };

  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Tab" || event.key.startsWith("Arrow")) keyAt = performance.now();
    else if (!["Shift", "Control", "Alt", "Meta"].includes(event.key)) intent.press(intent.shown);
  };
  const onFocus = (event: FocusEvent) => {
    if (performance.now() - keyAt > KEY_FOCUS_MS) return;
    const el = triggerOf(event.target);
    byKeyboard = el !== null;
    if (el) intent.now(el, groupOf(el));
    else intent.leave();
  };
  const onBlur = () => {
    if (byKeyboard) intent.leave();
  };
  const onScroll = (event: Event) => {
    if (intent.shown && event.target instanceof Node && event.target.contains(intent.shown)) intent.leave();
  };

  const events: Array<[EventTarget, string, EventListener]> = [
    [document, "pointerover", onOver as EventListener],
    [document.documentElement, "pointerleave", leaveViewport as EventListener],
    [window, "blur", leaveWindow as EventListener],
    [document, "pointerdown", onDown as EventListener],
    [document, "pointermove", onMove as EventListener],
    [document, "pointerup", onUp],
    [document, "pointercancel", endPress],
    [document, "contextmenu", onMenu],
    [document, "keydown", onKey as EventListener],
    [document, "focusin", onFocus as EventListener],
    [document, "focusout", onBlur],
    [document, "scroll", onScroll],
  ];
  // 捕获：组件里拦住冒泡（stopPropagation）时也要知道。
  for (const [target, type, listener] of events) target.addEventListener(type, listener, true);
  return () => {
    for (const [target, type, listener] of events) target.removeEventListener(type, listener, true);
    window.clearTimeout(press?.timer);
    window.clearTimeout(linger);
    gone.disconnect();
    intent.dispose();
  };
}
