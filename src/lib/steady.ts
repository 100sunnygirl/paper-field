import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * 版面不跳：尺寸非变不可时，从旧尺寸缓动到新尺寸，而不是一帧跳过去。
 *
 * ResizeObserver 的回调在布局之后、绘制之前执行，所以这里起的动画第一帧就是旧尺寸，
 * 中间不会闪出一帧新尺寸。时长与缓动取自 CSS 的 --pf-t-resize；系统要求减少动态效果、
 * 或环境不支持（jsdom）时直接落到新尺寸。
 */

/** 低于这个差值（px）不值得动。 */
const EPSILON = 0.75;

function motionAllowed(el: Element): boolean {
  return (
    typeof el.animate === "function" &&
    typeof ResizeObserver !== "undefined" &&
    !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  );
}

/** 把 --pf-t-resize（「240ms cubic-bezier(…)」）拆成 Web Animations 的参数。 */
function timing(): KeyframeAnimationOptions {
  const raw = getComputedStyle(document.documentElement).getPropertyValue("--pf-t-resize").trim();
  const match = /^([\d.]+)(ms|s)\s+(.+)$/.exec(raw);
  if (!match) return { duration: 240, easing: "ease-out" };
  return { duration: Number(match[1]) * (match[2] === "s" ? 1000 : 1), easing: match[3] };
}

function borderBox(entry: ResizeObserverEntry): { width: number; height: number } {
  const box = entry.borderBoxSize?.[0];
  if (box) return { width: box.inlineSize, height: box.blockSize };
  const rect = entry.target.getBoundingClientRect();
  return { width: rect.width, height: rect.height };
}

/** 各滚动区的滚动位置：此刻的值，以及这一帧开始之前的值。 */
const scrollTops = new WeakMap<Element, { frame: unknown; before: number; now: number }>();
if (typeof document !== "undefined") {
  document.addEventListener(
    "scroll",
    (event) => {
      const el = event.target;
      if (!(el instanceof Element)) return;
      const frame = document.timeline?.currentTime;
      const seen = scrollTops.get(el);
      const before = seen && seen.frame === frame ? seen.before : (seen?.now ?? 0);
      scrollTops.set(el, { frame, before, now: el.scrollTop });
    },
    { capture: true, passive: true },
  );
}

/**
 * 滚到底附近时内容变矮，浏览器在布局那一刻就把滚动位置截短了，整页会先跳一下。
 * 在动画把高度放回旧值之前找出被截短的滚动区，返回的函数把位置也放回去；
 * 之后随高度一起平滑收短。
 */
function clampedScrollers(from: Element): () => void {
  const clamped: [Element, number][] = [];
  for (let el = from.parentElement; el; el = el.parentElement) {
    const seen = scrollTops.get(el);
    if (!seen) continue;
    const top = seen.frame === document.timeline?.currentTime ? seen.before : seen.now;
    const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
    if (atEnd && el.scrollTop < top) clamped.push([el, top]);
  }
  return () => {
    for (const [el, top] of clamped) el.scrollTop = top;
  };
}

type Axis = "width" | "height";

function ease(axis: Axis) {
  const cross: Axis = axis === "height" ? "width" : "height";
  return (el: HTMLElement | null) => {
    if (!el || typeof ResizeObserver === "undefined") return;
    let last: { width: number; height: number } | null = null;
    let running: Animation | null = null;
    const observer = new ResizeObserver((entries) => {
      if (running) return;
      const next = borderBox(entries[entries.length - 1]);
      const prev = last;
      last = next;
      if (!prev || Math.abs(next[axis] - prev[axis]) < EPSILON) return;
      // 高度随宽度重排（拖窗口、开关侧栏）时跟手即可，不补动画。
      if (axis === "height" && Math.abs(next[cross] - prev[cross]) > EPSILON) return;
      if (!motionAllowed(el)) return;
      el.classList.add(axis === "height" ? "is-easing-height" : "is-easing-width");
      const restore = axis === "height" && next.height < prev.height ? clampedScrollers(el) : null;
      running = el.animate([{ [axis]: `${prev[axis]}px` }, { [axis]: `${next[axis]}px` }], timing());
      restore?.();
      // 动画期间内容又变了：结束时高度回到 auto，观察器会再触发一次，从这里接着缓动。
      const settle = () => {
        running = null;
        el.classList.remove("is-easing-height", "is-easing-width");
      };
      running.onfinish = settle;
      running.oncancel = settle;
    });
    observer.observe(el, { box: "border-box" });
    return () => {
      observer.disconnect();
      running?.cancel();
    };
  };
}

/**
 * ref 回调：元素高度变化时缓动。挂在内容会增减的那个容器上，下面的东西随之滑动。
 * 换论文这类整块更换，给容器一个随之变化的 React key：新容器直接落位，不从旧高度缓动过来。
 */
export const easeHeight = ease("height");

/** ref 回调：单行元素宽度变化时缓动，旁边的东西滑过去。 */
export const easeWidth = ease("width");

/**
 * ref 回调：对话框打开时居中，之后顶边不动，内容增减只向下长（下方放不下才上移），并缓动。
 * 居中布局里每多一行，标题和底部按钮就各跳半行。
 */
export function anchorDialog(panel: HTMLElement | null) {
  const host = panel?.parentElement;
  if (!panel || !host || typeof ResizeObserver === "undefined") return;
  let height = panel.offsetHeight;
  let width = panel.offsetWidth;
  let top = 0;
  let running: Animation | null = null;

  const room = () => {
    const style = getComputedStyle(host);
    return host.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  };
  const place = (value: number) => {
    top = Math.max(0, value);
    panel.style.marginTop = `${top}px`;
  };
  const centre = () => {
    running?.cancel();
    height = panel.offsetHeight;
    width = panel.offsetWidth;
    place((room() - height) / 2);
  };

  panel.style.alignSelf = "start";
  centre();

  const observer = new ResizeObserver((entries) => {
    if (running) return;
    const next = borderBox(entries[entries.length - 1]);
    const from = { height, top };
    const widthChanged = Math.abs(next.width - width) > EPSILON;
    height = next.height;
    width = next.width;
    if (Math.abs(height - from.height) < EPSILON) return;
    place(Math.min(top, room() - height));
    if (widthChanged || !motionAllowed(panel)) return;
    panel.classList.add("is-easing-height");
    running = panel.animate(
      [
        { height: `${from.height}px`, marginTop: `${from.top}px` },
        { height: `${height}px`, marginTop: `${top}px` },
      ],
      timing(),
    );
    const settle = () => {
      running = null;
      panel.classList.remove("is-easing-height");
    };
    running.onfinish = settle;
    running.oncancel = settle;
  });
  observer.observe(panel, { box: "border-box" });
  window.addEventListener("resize", centre);
  return () => {
    window.removeEventListener("resize", centre);
    observer.disconnect();
    running?.cancel();
  };
}

/** 每个按钮最近一次画出来的尺寸：文案换掉之后还能知道换之前多宽。 */
const painted = new WeakMap<Element, { width: number; height: number }>();
let paintedObserver: ResizeObserver | null = null;

function watchPainted(el: Element): () => void {
  if (typeof ResizeObserver === "undefined") return () => undefined;
  paintedObserver ??= new ResizeObserver((entries) => {
    for (const entry of entries) painted.set(entry.target, borderBox(entry));
  });
  const observer = paintedObserver;
  observer.observe(el, { box: "border-box" });
  return () => observer.unobserve(el);
}

/**
 * 按钮的宽度：忙碌时保持按下那一刻的尺寸（文案由 .is-busy 换成居中的转圈），
 * 文案换成另一个长度时从旧宽度缓动到新宽度，新旧文案交叉淡入淡出。
 */
export function useSteadyLabel(ref: RefObject<HTMLElement | null>, busy: boolean): void {
  const label = useRef<string | null>(null);
  const held = useRef(false);
  const running = useRef<Animation[]>([]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const unwatch = watchPainted(el);
    return () => {
      unwatch();
      for (const animation of running.current) animation.cancel();
    };
  }, [ref]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const text = el.textContent ?? "";
    const before = label.current;
    label.current = text;
    const size = painted.get(el);

    if (busy) {
      if (held.current || !size) return;
      held.current = true;
      for (const animation of running.current) animation.cancel();
      el.style.width = `${size.width}px`;
      el.style.height = `${size.height}px`;
      return;
    }

    const wasHeld = held.current;
    if (wasHeld) {
      held.current = false;
      el.style.width = "";
      el.style.height = "";
    }
    if (before === null || (before === text && !wasHeld)) return;
    for (const animation of running.current) animation.cancel();
    running.current = [];
    if (!size || !motionAllowed(el)) return;
    const width = el.getBoundingClientRect().width;
    const options = timing();
    if (Math.abs(width - size.width) >= EPSILON) {
      running.current.push(el.animate([{ width: `${size.width}px` }, { width: `${width}px` }], options));
    }
    running.current.push(el.animate([{ color: "transparent" }, {}], options));
    if (!wasHeld && before) {
      // 旧文案留一层淡出；动画结束即撤，不进入可访问名称。
      el.dataset.leaving = before;
      const fade = el.animate([{ opacity: 1 }, { opacity: 0 }], { ...options, pseudoElement: "::before" });
      const clear = () => delete el.dataset.leaving;
      fade.onfinish = clear;
      fade.oncancel = clear;
      running.current.push(fade);
    }
  });
}

/**
 * 列表里有一项消失或换位时，其余各项从原位滑到新位（只动 transform）。
 * 每次渲染后比较各子元素的位置；新出现的一项保留自己的入场动画。
 */
export function useSlidingChildren(ref: RefObject<HTMLElement | null>): void {
  const places = useRef(new Map<Element, { x: number; y: number }>());
  useLayoutEffect(() => {
    const host = ref.current;
    if (!host) return;
    const next = new Map<Element, { x: number; y: number }>();
    for (const child of host.children) {
      if (!(child instanceof HTMLElement)) continue;
      const inside = child.offsetParent === host;
      const place = {
        x: child.offsetLeft - (inside ? 0 : host.offsetLeft),
        y: child.offsetTop - (inside ? 0 : host.offsetTop),
      };
      next.set(child, place);
      const before = places.current.get(child);
      if (!before || !motionAllowed(child)) continue;
      const dx = before.x - place.x;
      const dy = before.y - place.y;
      if (Math.abs(dx) < EPSILON && Math.abs(dy) < EPSILON) continue;
      child.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], {
        ...timing(),
        composite: "add",
      });
    }
    places.current = next;
  });
}
