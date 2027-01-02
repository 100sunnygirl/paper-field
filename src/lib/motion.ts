/**
 * 入场 / 退场引擎（Web Animations API，不依赖动画库）。
 *
 * - 元素自带 transform（如 translate(-50%) 居中）时，入场以 composite: "add" 叠加，
 *   落点就是它原来的位置。
 * - 每个元素按通道（位移缩放 / 透明度 / 让位 / 模糊）各记一条正在跑的动画；新动作从
 *   当前值接着走，不会跳回起点。
 * - 退场：React 卸载节点后，把同一个节点放回原处播完再移除（.pf-leaving：不可点、
 *   不可聚焦、读屏不可见）。期间重新打开，新节点从旧节点当前的样子接着展开。
 * - 系统设为减少动态效果时只剩透明度，布局变化立即完成。
 * - 没有 Element.animate 的环境（jsdom）里全部是空操作：打开即在、关闭即无。
 */
import { MOTION, bezier, kindCurve, readToken, type Curve, type MotionKind } from "./motionTokens";

type Side = "up" | "down" | "left" | "right";
type Pose = readonly [x: number, y: number, sx: number, sy: number];
const REST: Pose = [0, 0, 1, 1];

type Channel = "move" | "fade" | "room" | "blur";
interface Track {
  animation: Animation;
  from: readonly number[];
  to: readonly number[];
}

export const LEAVING = "pf-leaving";
const LEAVE = bezier(150, 0.4, 0, 1, 1);
const EASE = "cubic-bezier(0.25, 0.1, 0.25, 1)";
const STAGGER_CAP = 8;
/** 容器先动，内容晚这么久跟上。 */
const FOLLOW_LAG = 25;

/** 调参面板的播放倍速；产品里恒为 1。 */
export const playback = { rate: 1 };
/** 调参面板用来记住「当前元素」；产品里没有监听者。 */
let probe: ((kind: MotionKind, el: HTMLElement, play: (el: HTMLElement) => void) => void) | null = null;
export function setMotionProbe(next: typeof probe): void {
  probe = next;
}

const tracks = new WeakMap<Element, Partial<Record<Channel, Track>>>();
/** 正在退场的节点 → 它退场前的类名，重新打开时据此认领。 */
const ghosts = new WeakMap<Element, string>();
/** 已经完成入场登记的论文正文与对话框：里面的内容若与它同一次提交挂载，不再单独播。 */
const settled = new WeakSet<Element>();

/**
 * 把退场节点放回页面的动作。React 提交结束后（微任务）执行；列表和栏位在布局阶段要量
 * 位置时先结清，免得把「节点刚被移走」的瞬间当成新布局。
 */
const pending: Array<() => void> = [];
function afterRemoval(task: () => void): void {
  pending.push(task);
  queueMicrotask(flushRemovals);
}
function flushRemovals(): void {
  for (const task of pending.splice(0)) task();
}

export function canAnimate(): boolean {
  return typeof Element !== "undefined" && typeof Element.prototype.animate === "function";
}
export function reducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

// ---- 最近一次按键 ----
let keyHeld = false;
let keyAt = -Infinity;
if (typeof window !== "undefined") {
  window.addEventListener(
    "keydown",
    (event) => {
      keyHeld = event.repeat;
      if (!event.repeat) keyAt = performance.now();
    },
    true,
  );
  window.addEventListener("keyup", () => (keyHeld = false), true);
  window.addEventListener("pointerdown", () => (keyAt = -Infinity), true);
}

// ---- 通道 ----

function current(el: Element, channel: Channel): readonly number[] | null {
  const track = tracks.get(el)?.[channel];
  if (!track) return null;
  const progress = track.animation.effect?.getComputedTiming().progress;
  if (progress === null || progress === undefined) return null;
  return track.from.map((from, i) => from + (track.to[i]! - from) * progress);
}

function run(
  el: HTMLElement,
  channel: Channel,
  from: readonly number[],
  to: readonly number[],
  curve: { ms: number; css: string },
  frame: (value: readonly number[]) => Keyframe,
  { delay = 0, hold = false, add = false } = {},
): Animation {
  const live = tracks.get(el) ?? {};
  live[channel]?.animation.cancel();
  const animation = el.animate([frame(from), frame(to)], {
    duration: Math.max(1, curve.ms),
    delay,
    easing: curve.css,
    fill: hold ? "both" : "backwards",
    composite: add ? "add" : "replace",
  });
  animation.playbackRate = playback.rate;
  const track: Track = { animation, from, to };
  live[channel] = track;
  tracks.set(el, live);
  if (channel === "room") {
    clipParent(el, animation);
    reserveScroll(el, to[0]! - from[0]!, animation);
  }
  animation.onfinish = () => {
    if (hold || tracks.get(el)?.[channel] !== track) return;
    delete tracks.get(el)![channel];
    if (channel === "move") el.style.transformOrigin = "";
  };
  return animation;
}

function move(
  el: HTMLElement,
  from: Pose,
  to: Pose,
  curve: { ms: number; css: string },
  options: { origin?: string; delay?: number; hold?: boolean } = {},
): Animation {
  if (options.origin) el.style.transformOrigin = options.origin;
  // 量自带的 transform 时先摘掉自己正在跑的那条。
  tracks.get(el)?.move?.animation.cancel();
  const add = getComputedStyle(el).transform !== "none";
  return run(
    el,
    "move",
    from,
    to,
    curve,
    ([x, y, sx, sy]) => ({ transform: `translate(${x}px, ${y}px) scale(${sx}, ${sy})` }),
    { ...options, add },
  );
}
const pose = (el: Element) => current(el, "move") as Pose | null;

function fade(el: HTMLElement, from: number, to: number, ms: number, options: { delay?: number; hold?: boolean; easing?: string } = {}) {
  return run(el, "fade", [from], [to], { ms, css: options.easing ?? EASE }, ([o]) => ({ opacity: o }), options);
}
const opacity = (el: Element) => current(el, "fade")?.[0] ?? null;

// ---- 让位：元素自己不改高度，用下外边距带动后面的内容，自身按同一进度裁切 ----

/**
 * 元素后面的内容此刻的位置（相对父元素顶边）。自己是最后一个子元素时往外找：外边距
 * 可能穿过父元素折叠出去，父元素自己的高度不一定说明问题。
 */
function edge(el: HTMLElement): number {
  const parent = el.parentElement!;
  const top = parent.getBoundingClientRect().top;
  for (let node: Element | null = el; node && node !== document.body; node = node.parentElement) {
    const next = following(node);
    if (next) return next.getBoundingClientRect().top - top;
  }
  return parent.offsetHeight;
}
/** 后面第一个占布局的兄弟元素。 */
function following(node: Element): Element | null {
  for (let next = node.nextElementSibling; next; next = next.nextElementSibling) {
    if (next.classList.contains(LEAVING) || !next.getClientRects().length) continue;
    const { position } = getComputedStyle(next);
    if (position !== "absolute" && position !== "fixed") return next;
  }
  return null;
}

/** 让后面的内容相对现在移动 shift 所需的下外边距：折叠、gap 会吃掉一部分，量一次再补。 */
function marginFor(el: HTMLElement, shift: number, base: number): number {
  const { marginBottom } = el.style;
  const now = edge(el);
  let margin = (Number.parseFloat(getComputedStyle(el).marginBottom) || 0) + shift - (now - base);
  el.style.marginBottom = `${margin}px`;
  margin += base + shift - edge(el);
  el.style.marginBottom = marginBottom;
  return margin;
}

/**
 * 元素撑开的净高度，以及让它归零的下外边距。contain：马上要播——最后一个子元素的外边距
 * 会穿过父元素折叠出去，父元素的盒子不跟着变矮，播放期间先把它关在里面（clipParent 恢复）。
 */
function measureRoom(el: HTMLElement, contain = false): { empty: number; space: number } | null {
  if (!el.parentElement) return null;
  const { position } = el.style;
  const withIt = edge(el);
  el.style.position = "absolute";
  const without = edge(el);
  el.style.position = position;
  const space = withIt - without;
  if (space < 1) return null;
  const parent = el.parentElement;
  if (contain && !following(el) && getComputedStyle(parent).display === "block") parent.style.display = "flow-root";
  return { empty: marginFor(el, -space, withIt), space };
}

/**
 * 让位期间元素的盒子比露出来的部分高，会把滚动区撑大：收起快结束时滚动位置会突然跳一下。
 * 父元素纵向裁切（overflow-y: clip 不建立格式化上下文，不影响外边距折叠），播完恢复。
 */
const clips = new WeakMap<HTMLElement, Set<Animation>>();
function clipParent(el: HTMLElement, animation: Animation): void {
  const parent = el.parentElement;
  if (!parent) return;
  const active = clips.get(parent) ?? new Set();
  clips.set(parent, active.add(animation));
  if (getComputedStyle(parent).overflowY === "visible") parent.style.overflowY = "clip";
  const release = () => {
    active.delete(animation);
    if (active.size) return;
    parent.style.removeProperty("overflow-y");
    parent.style.removeProperty("display");
  };
  animation.finished.then(release, release);
}

/**
 * 展开途中滚动区比最终矮：同时发起的平滑滚动（开始编辑笔记时把它移到顶部）会按当时的
 * 高度截短，停不到该停的位置。先把还没长出来的高度补在滚动区末尾，播完撤掉。
 */
const reserves = new WeakMap<HTMLElement, Map<Animation, number>>();
function reserveScroll(el: HTMLElement, grow: number, animation: Animation): void {
  if (grow < 1) return;
  let box = el.parentElement;
  while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
  // 展开后也不需要滚动的，不要闪出一条滚动条。
  if (!box || box.scrollHeight + grow <= box.clientHeight + 1) return;
  const scroller = box;
  const active = reserves.get(scroller) ?? new Map<Animation, number>();
  reserves.set(scroller, active);
  const apply = () => {
    scroller.style.removeProperty("padding-bottom");
    const extra = [...active.values()].reduce((sum, value) => sum + value, 0);
    if (extra) scroller.style.paddingBottom = `${Number.parseFloat(getComputedStyle(scroller).paddingBottom) + extra}px`;
  };
  active.set(animation, grow);
  apply();
  const release = () => {
    active.delete(animation);
    apply();
  };
  animation.finished.then(release, release);
}

// 收起时还没合拢的那一段空（正的下边距）也算它的，折回去的外框画在里面。
const roomFrame = ([margin, clip]: readonly number[]): Keyframe => ({
  marginBottom: `${margin}px`,
  // 左右和上沿放开：折叠按钮、焦点环、悬停底色本来就伸出栏外。
  clipPath: `inset(-20px -100vw ${clip - Math.max(0, margin)}px -100vw)`,
});

// ---- 退场节点 ----

function scrollState(node: HTMLElement): Array<[Element, number, number]> {
  return [node, ...node.querySelectorAll("*")]
    .filter((el) => el.scrollTop || el.scrollLeft)
    .map((el) => [el, el.scrollTop, el.scrollLeft]);
}

function retire(node: HTMLElement): void {
  ghosts.set(node, node.className);
  node.classList.add(LEAVING);
  node.inert = true;
  node.setAttribute("aria-hidden", "true");
  for (const el of [node, ...node.querySelectorAll("[id], [role], [aria-modal]")]) {
    for (const name of ["id", "role", "aria-modal", "aria-label"]) el.removeAttribute(name);
  }
}

/** 按离开前的视口位置绝对定位，不占布局。 */
function pin(node: HTMLElement, rect: { left: number; top: number; width: number; height: number }, position = "absolute"): void {
  Object.assign(node.style, {
    position,
    inset: "0px auto auto 0px",
    margin: "0px",
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    maxHeight: "none",
  });
  const now = node.getBoundingClientRect();
  node.style.left = `${rect.left - now.left}px`;
  node.style.top = `${rect.top - now.top}px`;
}

function finish(animations: Animation[], done: () => void): void {
  let settled = false;
  const once = () => {
    if (settled) return;
    settled = true;
    window.clearTimeout(timer);
    done();
  };
  const longest = Math.max(0, ...animations.map((a) => Number(a.effect?.getComputedTiming().endTime ?? 0)));
  // 窗口在后台时动画时间线会停：计时器兜底，退场节点不会留在页面上。
  const timer = window.setTimeout(once, longest / playback.rate + 120);
  // 被新动作取消（cancel）时 finished 会 reject：那是被接管，不是结束。
  void Promise.all(animations.map((a) => a.finished)).then(once, () => window.clearTimeout(timer));
}

/** 认领同一位置上还没退完的旧节点：返回它此刻的样子并移除它。 */
function takeOver(el: HTMLElement): { pose: Pose | null; opacity: number | null; ghost: HTMLElement } | null {
  for (const sibling of el.parentElement?.children ?? []) {
    if (sibling === el || ghosts.get(sibling) !== el.className) continue;
    const ghost = sibling as HTMLElement;
    return { pose: pose(ghost), opacity: opacity(ghost), ghost };
  }
  return null;
}

// ---- 内容跟随 ----

function follow(items: Iterable<Element>, { x = 0, y = 0, dim = 0, stagger = 0, lag = FOLLOW_LAG, curve }: { x?: number; y?: number; dim?: number; stagger?: number; lag?: number; curve: { ms: number; css: string } }): void {
  let index = 0;
  for (const item of items) {
    if (!(item instanceof HTMLElement) || item.classList.contains(LEAVING)) continue;
    const delay = lag + Math.min(index, STAGGER_CAP) * stagger;
    if (x || y) move(item, pose(item) ?? [x, y, 1, 1], REST, curve, { delay });
    fade(item, opacity(item) ?? dim, 1, curve.ms / 2, { delay });
    index += 1;
  }
}

/** 浮层里依次跟上的内容。滚动区（ScrollArea）多出的外壳和滚动条不算，取它里面的。 */
function contents(el: HTMLElement): Iterable<Element> {
  const only = el.childElementCount === 1 ? el.firstElementChild! : el;
  const box = [el, only].find((node) => node.classList.contains("ef-scroll"));
  return (box?.firstElementChild ?? el).children;
}

// ---- 各类入场 ----

type Plan = {
  kind: MotionKind;
  /** 起始姿态；退场走到它的一部分。 */
  start: Pose;
  origin: string;
  curve: Curve;
  fade: number;
  /** 容器落位后跟上的内容。 */
  content?: (el: HTMLElement) => void;
  /** 退场淡出时长，默认 140。 */
  leave?: number;
  /** 退场时走多远（占入场距离的比例）。 */
  retreat?: number;
  /** 退场时钉在离开前的位置（祖先布局会变）；"scroller" 再跟滚动脱钩，只在原滚动区内可见。 */
  pinned?: boolean | "scroller";
};

export type Entrance = (el: HTMLElement, phase?: "enter" | "leave") => Plan | null;

const lerp = (to: Pose, amount: number): Pose => to.map((v, i) => REST[i]! + (v - REST[i]!) * amount) as unknown as Pose;

function playPlan(el: HTMLElement, plan: Plan, from?: { pose: Pose | null; opacity: number | null } | null): void {
  if (reducedMotion()) {
    fade(el, from?.opacity ?? opacity(el) ?? 0, 1, plan.fade);
    return;
  }
  move(el, from?.pose ?? pose(el) ?? plan.start, REST, plan.curve, { origin: plan.origin });
  if (plan.fade) fade(el, from?.opacity ?? opacity(el) ?? 0, 1, plan.fade);
  plan.content?.(el);
}

function leavePlan(el: HTMLElement, plan: Plan, from = { pose: pose(el), opacity: opacity(el) }): Animation[] {
  const factor = readToken(MOTION[plan.kind].speed);
  const out = [fade(el, from.opacity ?? 1, 0, (plan.leave ?? 140) * factor, { hold: true, easing: LEAVE.css })];
  if (!reducedMotion()) {
    out.push(
      move(el, from.pose ?? REST, lerp(plan.start, plan.retreat ?? 0.5), { ms: (plan.leave ?? LEAVE.ms) * factor, css: LEAVE.css }, { origin: plan.origin, hold: true }),
    );
  }
  return out;
}

/**
 * 把一种入场变成 React 的 ref 回调：挂载时播放，卸载时把节点留下来退场。
 * 在组件外创建（引用稳定），直接 ref={menuDown}。
 */
export function entrance(plan: Entrance, replaces = false): (el: HTMLElement | null) => void | (() => void) {
  return (el) => {
    if (!el || !canAnimate()) return;
    // 换成另一份内容（换论文）时旧的照常退场；同一个浮层重新打开才接着它展开。
    const previous = replaces ? null : takeOver(el);
    const made = plan(el);
    if (made) {
      playPlan(el, made, previous);
      probe?.(made.kind, el, (target) => {
        for (const track of Object.values(tracks.get(target) ?? {})) track?.animation.cancel();
        tracks.delete(target);
        const again = plan(target);
        if (again) playPlan(target, again);
      });
    }
    previous?.ghost.remove();
    return () => {
      const parent = el.parentElement;
      if (!parent?.isConnected) return;
      const next = el.nextSibling;
      const scroll = scrollState(el);
      const leaving = plan(el, "leave");
      const from = { pose: pose(el), opacity: opacity(el) };
      // 钉住的位置要量布局位置：入场还没播完就关掉时，先摘掉正在跑的位移。
      if (leaving?.pinned) tracks.get(el)?.move?.animation.cancel();
      const rect = el.getBoundingClientRect();
      // 提交结束后再放回去：此时 React 已经移走了它（StrictMode 的假卸载不会移走）。
      afterRemoval(() => {
        if (el.isConnected || !parent.isConnected || !leaving) return;
        retire(el);
        parent.insertBefore(el, next?.parentNode === parent ? next : null);
        for (const [node, top, left] of scroll) node.scrollTo({ top, left, behavior: "instant" });
        if (leaving.pinned === true) pin(el, rect);
        if (leaving.pinned === "scroller") {
          pin(el, rect, "fixed");
          const view = el.closest(".ef-read-scroll")?.getBoundingClientRect();
          if (view) el.style.clipPath = `inset(${Math.max(0, view.top - rect.top)}px 0 ${Math.max(0, rect.bottom - view.bottom)}px)`;
        }
        finish(leavePlan(el, leaving, from), () => el.remove());
      });
    };
  };
}

const TOWARD: Record<Side, [number, number]> = { down: [0, -1], up: [0, 1], right: [-1, 0], left: [1, 0] };

/** 从触发点向 side 方向展开的浮层；soft 用于很高的面板，压缩量按比例收小。 */
export function menuEntrance(side: Side, align: "left" | "right" | "center", soft = 1): Entrance {
  return () => {
    const factor = readToken(MOTION.menu.speed);
    const offset = readToken(MOTION.menu.offset);
    const along = 1 - (1 - readToken(MOTION.menu.squash)) * soft;
    const across = 1 - (1 - readToken(MOTION.menu.cross)) * soft;
    const [tx, ty] = TOWARD[side];
    const vertical = ty !== 0;
    const near = { down: "top", up: "bottom", right: "left", left: "right" }[side];
    return {
      kind: "menu",
      start: [tx * offset, ty * offset, vertical ? across : along, vertical ? along : across],
      origin: vertical ? `${align} ${near}` : `${near} center`,
      curve: kindCurve("menu"),
      fade: readToken(MOTION.menu.fade) * factor,
      content: (el) => follow(contents(el), { x: -6, curve: bezier(220 * factor, 0.22, 1, 0.36, 1), stagger: soft < 1 ? 0 : 20 }),
    };
  };
}

/** 悬停卡片：落下 4px、不回弹，收得比开得快。 */
export const tipEntrance: Entrance = () => ({
  kind: "tip",
  start: [0, -readToken(MOTION.tip.offset), 1, 1],
  origin: "left top",
  curve: kindCurve("tip"),
  leave: 120,
  fade: readToken(MOTION.tip.fade) * readToken(MOTION.tip.speed),
});

/** 从所在的边进来的通知与横幅。 */
export function toastEntrance(side: "top" | "bottom"): Entrance {
  return () => ({
    kind: "toast",
    start: [0, readToken(MOTION.toast.offset) * (side === "top" ? -1 : 1), 0.96, 0.96],
    origin: `center ${side}`,
    curve: kindCurve("toast"),
    fade: 170 * readToken(MOTION.toast.speed),
    pinned: true,
  });
}

/** 贴着某条边的整块面板：整块滑入，不回弹。 */
export function sheetEntrance(edgeSide: "left" | "right" | "top"): Entrance {
  return (el) => ({
    kind: "view",
    start: [
      edgeSide === "left" ? -el.offsetWidth : edgeSide === "right" ? el.offsetWidth : 0,
      edgeSide === "top" ? -el.offsetHeight : 0,
      1,
      1,
    ],
    origin: "center",
    curve: kindCurve("view"),
    fade: readToken(MOTION.view.fade) * readToken(MOTION.view.speed),
    retreat: 1,
    pinned: true,
  });
}

/** 覆盖整个舞台的提示层：几乎不动，只是出现。 */
export const veilEntrance: Entrance = () => ({
  kind: "view",
  start: [0, 0, 0.98, 0.98],
  origin: "center",
  curve: kindCurve("view"),
  fade: 110,
});

/** 选区上方的工具条：底先铺开，内容区与按钮依次跟上。 */
export const toolbarEntrance: Entrance = () => {
  const factor = readToken(MOTION.toolbar.speed);
  const lag = readToken(MOTION.toolbar.lag) * factor;
  const slide = readToken(MOTION.toolbar.slide);
  return {
    kind: "toolbar",
    // 工具条在选区上方：往下（朝选区）退 3px。
    start: [0, 3, 0.96, 0.96],
    origin: "center bottom",
    curve: { ...kindCurve("toolbar"), ms: 160 * factor, css: EASE },
    fade: 140 * factor,
    content: (el) => {
      const [surface, items] = el.children;
      const widen = (target: Element | undefined, ms: number, delay: number) =>
        target?.animate(
          [{ clipPath: "inset(-40px 100% -40px -40px)" }, { clipPath: "inset(-40px)" }],
          { duration: ms * factor, delay, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "backwards" },
        );
      for (const animation of [widen(surface, 240, 0), widen(items, 260, (lag * 2) / 3)]) {
        if (animation) animation.playbackRate = playback.rate;
      }
      follow(items?.children ?? [], { x: -slide, dim: 0.72, lag, curve: kindCurve("toolbar") });
    },
  };
};

// ---- 对话框 ----

let dialogs = 0;
let recedeQueued = false;
/** 这次提交里刚关掉的遮罩：紧接着打开另一个对话框时，遮罩直接接上，不重新变暗。 */
let closing: HTMLElement | null = null;

/** 页面后退 / 复位。计数在微任务里结算：同一次提交里换对话框时页面不动。 */
function recede(change: 1 | -1): void {
  dialogs += change;
  if (recedeQueued) return;
  recedeQueued = true;
  queueMicrotask(() => {
    recedeQueued = false;
    const shell = document.querySelector<HTMLElement>(".ef-shell");
    if (!shell) return;
    const back = dialogs > 0 && !reducedMotion();
    if (back === shell.hasAttribute("data-receded")) return;
    const scale = readToken(MOTION.recede.scale);
    const blur = readToken(MOTION.recede.blur);
    const curve = { ms: readToken(MOTION.recede.duration), css: "cubic-bezier(0.2, 0.9, 0.1, 1)" };
    const fromPose = pose(shell) ?? (back ? REST : ([0, 0, scale, scale] as const));
    const fromBlur = current(shell, "blur") ?? [back ? 0 : blur];
    // 停住的样子写在行内样式上，动画只负责过渡，结束后不留 will-change。
    shell.toggleAttribute("data-receded", back);
    document.documentElement.toggleAttribute("data-receded", back);
    shell.style.transform = "";
    shell.style.filter = "";
    move(shell, fromPose, back ? [0, 0, scale, scale] : REST, curve);
    run(shell, "blur", fromBlur, [back ? blur : 0], curve, ([b]) => ({ filter: `blur(${b}px)` }));
    if (back) {
      shell.style.transform = `scale(${scale})`;
      shell.style.filter = `blur(${blur}px)`;
    }
  });
}

const dialogPlan: Entrance = () => {
  const factor = readToken(MOTION.panel.speed);
  const scale = readToken(MOTION.panel.scale);
  return {
    kind: "panel",
    start: [0, readToken(MOTION.panel.offset), scale, scale],
    origin: "center",
    curve: kindCurve("panel"),
    fade: readToken(MOTION.panel.fade) * factor,
    content: (panel) => follow(contents(panel), { x: -8, dim: 0.72, curve: bezier(220 * factor, 0.22, 1, 0.36, 1) }),
  };
};

/** 挂在遮罩上：遮罩淡入，里面的对话框居中弹入，背后的页面后退。 */
export function dialogEntrance(backdrop: HTMLElement | null): void | (() => void) {
  if (!backdrop || !canAnimate()) return;
  const panel = backdrop.firstElementChild as HTMLElement;
  const previous = takeOver(backdrop);
  const oldPanel = previous?.ghost.firstElementChild;
  settled.add(backdrop);
  recede(1);
  // 快捷键按下后过了 280ms 才开出来的，直接显示：再播入场只会显得更慢。
  const waited = performance.now() - keyAt;
  if (!(waited > 280 && waited < 1000)) {
    if (closing && closing !== backdrop) closing.style.background = "transparent";
    else fade(backdrop, previous?.opacity ?? opacity(backdrop) ?? 0, 1, 200);
    playPlan(panel, dialogPlan(panel)!, oldPanel ? { pose: pose(oldPanel), opacity: opacity(oldPanel) } : null);
  }
  probe?.("panel", panel, (target) => {
    for (const track of Object.values(tracks.get(target) ?? {})) track?.animation.cancel();
    tracks.delete(target);
    playPlan(target, dialogPlan(target)!);
  });
  previous?.ghost.remove();
  return () => {
    recede(-1);
    closing = backdrop;
    const parent = backdrop.parentElement;
    const scroll = scrollState(backdrop);
    afterRemoval(() => {
      closing = null;
      if (backdrop.isConnected || !parent?.isConnected) return;
      retire(backdrop);
      parent.append(backdrop);
      for (const [node, top, left] of scroll) node.scrollTo({ top, left, behavior: "instant" });
      const out = leavePlan(panel, dialogPlan(panel)!);
      out.push(fade(backdrop, opacity(backdrop) ?? 1, 0, 160, { hold: true }));
      finish(out, () => backdrop.remove());
    });
  };
}

// ---- 就地展开 ----

function openRoom(el: HTMLElement, from = 0): void {
  const curve = kindCurve("section");
  const factor = readToken(MOTION.section.speed);
  const delay = readToken(MOTION.section.stagger) * factor;
  fade(el, opacity(el) ?? 0, 1, curve.ms / 2, { delay: reducedMotion() ? 0 : delay });
  if (reducedMotion()) return;
  move(el, pose(el) ?? [0, -readToken(MOTION.section.offset), 1, 1], REST, curve, { delay });
  tracks.get(el)?.room?.animation.cancel();
  const room = measureRoom(el, true);
  if (!room) return;
  // 比一屏还高的内容只播一屏的距离，其余在屏幕外直接到位。
  const travel = Math.min(room.space, window.innerHeight);
  const height = el.offsetHeight;
  const start = Math.min(from, travel);
  run(
    el,
    "room",
    [room.empty + start, height * (1 - start / room.space)],
    [room.empty + travel, height * (1 - travel / room.space)],
    curve,
    roomFrame,
  );
}

function closeRoom(el: HTMLElement): Animation[] {
  const factor = readToken(MOTION.section.speed);
  const margin = current(el, "room")?.[0];
  const from = { pose: pose(el), opacity: opacity(el) };
  tracks.get(el)?.room?.animation.cancel();
  const room = measureRoom(el, true);
  const out = [fade(el, from.opacity ?? 1, 0, 110 * factor, { hold: true })];
  if (room) {
    const travel = Math.min(room.space, window.innerHeight);
    const shown = margin === undefined ? travel : Math.min(travel, margin - room.empty);
    const height = el.offsetHeight;
    out.push(
      run(
        el,
        "room",
        [room.empty + shown, height * (1 - shown / room.space)],
        [room.empty, height],
        { ms: 200 * factor, css: "cubic-bezier(0.22, 1, 0.36, 1)" },
        roomFrame,
        { hold: true },
      ),
    );
  }
  return out;
}

/** 就地出现的内容（展开区、行内提示）：高度让出来，后面的内容一起移动。随新论文、新对话框一起挂载的不播。 */
export function sectionEntrance(el: HTMLElement | null, animate: () => boolean): void | (() => void) {
  if (!el || !canAnimate()) return;
  const host = el.closest("#document, .ef-backdrop");
  if (animate() && (!host || settled.has(host))) {
    const previous = takeOver(el);
    let shown = 0;
    if (previous) {
      const margin = current(previous.ghost, "room")?.[0];
      tracks.get(previous.ghost)?.room?.animation.cancel();
      const room = measureRoom(previous.ghost);
      if (room && margin !== undefined) shown = Math.max(0, margin - room.empty);
      previous.ghost.remove();
    }
    openRoom(el, shown);
    probe?.("section", el, (target) => {
      for (const track of Object.values(tracks.get(target) ?? {})) track?.animation.cancel();
      tracks.delete(target);
      openRoom(target);
    });
  }
  return () => {
    const parent = el.parentElement;
    if (!animate() || reducedMotion() || !parent?.isConnected) return;
    const next = el.nextSibling;
    afterRemoval(() => {
      if (el.isConnected || !parent.isConnected) return;
      retire(el);
      parent.insertBefore(el, next?.parentNode === parent ? next : null);
      finish(closeRoom(el), () => el.remove());
    });
  };
}

/** 原生 <details>：开合都播；代码里直接写 open 属性（恢复现场、跳转）仍立即到位。 */
export function detailsMotion(details: HTMLDetailsElement | null): void | (() => void) {
  const summary = details?.querySelector("summary");
  if (!details || !summary || !canAnimate()) return;
  const onClick = (event: MouseEvent) => {
    const body = summary.nextElementSibling;
    if (event.defaultPrevented || !(body instanceof HTMLElement) || reducedMotion()) return;
    event.preventDefault();
    if (details.open && !details.hasAttribute("data-closing")) {
      details.setAttribute("data-closing", "");
      finish(closeRoom(body), () => {
        details.open = false;
        details.removeAttribute("data-closing");
        for (const track of Object.values(tracks.get(body) ?? {})) track?.animation.cancel();
        tracks.delete(body);
      });
      return;
    }
    const margin = current(body, "room")?.[0];
    details.removeAttribute("data-closing");
    details.open = true;
    let shown = 0;
    if (margin !== undefined) {
      tracks.get(body)?.room?.animation.cancel();
      const room = measureRoom(body);
      if (room) shown = Math.max(0, margin - room.empty);
    }
    openRoom(body, shown);
    probe?.("section", body, (target) => openRoom(target));
  };
  summary.addEventListener("click", onClick);
  return () => summary.removeEventListener("click", onClick);
}

/** 同一个块换了内容：高度从旧的走到新的，后面的块一起移动，新内容随后淡入。 */
export function resizeRoom(
  el: HTMLElement,
  previousHeight: number,
  content: Iterable<Element>,
  stagger = 0,
  curve: { ms: number; css: string } = kindCurve("section"),
): void {
  if (!canAnimate()) return;
  if (reducedMotion()) {
    for (const item of content) if (item instanceof HTMLElement) fade(item, 0, 1, 140);
    return;
  }
  const margin = current(el, "room")?.[0];
  const last = tracks.get(el)?.room?.to[0] ?? 0;
  tracks.get(el)?.room?.animation.cancel();
  const visible = previousHeight + (margin === undefined ? 0 : margin - last);
  const grow = Math.max(-window.innerHeight, Math.min(window.innerHeight, el.offsetHeight - visible));
  if (Math.abs(grow) >= 1) {
    const from = marginFor(el, -grow, edge(el));
    run(el, "room", [from, Math.max(0, grow)], [from + grow, 0], curve, roomFrame);
  }
  follow(content, { y: -readToken(MOTION.section.offset), lag: readToken(MOTION.section.stagger), stagger, curve });
}

/** 笔记编辑框折开、折回的节奏；同一块的高度跟着它走。 */
export const FOLD_CURVE = { ms: 460, css: "cubic-bezier(0.6, 0, 0.12, 1)" };

// ---- 滚动 ----

function scrollerOf(el: HTMLElement): HTMLElement | null {
  let box = el.parentElement;
  while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
  return box;
}

/** 刚移完还要守一会儿：上一块笔记可能才开始收起。 */
const GLIDE_HOLD = 700;
let stopGlide: (() => void) | null = null;

/**
 * 把元素移到滚动区顶部。每一帧按它此刻的位置算，所以上面的内容同时在收起或展开也停得准。
 * 用户自己滚动、按下指针或翻页，立刻让出来。
 */
export function glideToTop(el: HTMLElement): void {
  stopGlide?.();
  const scroller = scrollerOf(el);
  if (!scroller) return;
  const gap = Number.parseFloat(getComputedStyle(el).scrollMarginTop) || 0;
  const offset = () => el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - gap;
  const from = offset();
  const ms = reducedMotion() ? 0 : FOLD_CURVE.ms;
  const started = performance.now();
  let frame = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    for (const type of GLIDE_BREAKS) scroller.removeEventListener(type, stop);
    window.removeEventListener("keydown", onKey, true);
    if (stopGlide === stop) stopGlide = null;
  };
  const onKey = (event: KeyboardEvent) => {
    if (/^(Page|Home|End|Arrow)/.test(event.key)) stop();
  };
  const tick = () => {
    const passed = performance.now() - started;
    if (!el.isConnected || passed > ms + GLIDE_HOLD) return stop();
    const progress = ms ? Math.min(1, passed / ms) : 1;
    const eased = progress < 0.5 ? 4 * progress ** 3 : 1 - (2 - 2 * progress) ** 3 / 2;
    const delta = offset() - from * (1 - eased);
    if (Math.abs(delta) >= 0.5) scroller.scrollTop += delta;
    frame = requestAnimationFrame(tick);
  };
  for (const type of GLIDE_BREAKS) scroller.addEventListener(type, stop, { passive: true });
  window.addEventListener("keydown", onKey, true);
  stopGlide = stop;
  tick();
}
const GLIDE_BREAKS = ["wheel", "touchmove", "pointerdown"] as const;

/** 元素的下沿被滚动区挡住时，往上移到刚好看见。 */
export function keepInView(el: HTMLElement): void {
  const scroller = scrollerOf(el);
  if (!scroller || stopGlide || !el.isConnected) return;
  const hidden = el.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom;
  if (hidden > 0) scroller.scrollBy({ top: hidden, behavior: reducedMotion() ? "auto" : "smooth" });
}

// ---- 不卸载、只切换 hidden / display 的浮层 ----

/** 让已经被样式隐藏的元素再显示一会儿，播完退场。 */
function lingerThenHide(el: HTMLElement, display: string, play: () => Animation[], rect?: DOMRect): void {
  el.style.setProperty("display", display, "important");
  if (rect) {
    Object.assign(el.style, { position: "fixed", left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  }
  el.inert = true;
  finish(play(), () => settle(el));
}
function settle(el: HTMLElement): void {
  el.style.removeProperty("display");
  for (const name of ["position", "left", "top", "width", "height"]) el.style.removeProperty(name);
  el.inert = false;
  for (const track of Object.values(tracks.get(el) ?? {})) track?.animation.cancel();
  tracks.delete(el);
  el.style.transformOrigin = "";
}

export function toggleOverlay(el: HTMLElement, open: boolean, plan: Entrance, display = "block"): void {
  if (!canAnimate()) return;
  const made = plan(el);
  if (!made) return;
  if (!open) {
    lingerThenHide(el, display, () => leavePlan(el, made));
    return;
  }
  const from = { pose: pose(el), opacity: opacity(el) };
  settle(el);
  playPlan(el, made, from);
  probe?.(made.kind, el, (target) => {
    settle(target);
    playPlan(target, plan(target)!);
  });
}

// ---- 列表与堆叠 ----

export interface ListOptions {
  /** 默认是容器的直接子元素。 */
  items?: string;
  /** 通知堆叠用弹簧，从这条边进来；默认按列表处理。 */
  stack?: "top" | "bottom";
}
interface Spot {
  node: HTMLElement;
  left: number;
  top: number;
  width: number;
  height: number;
}
export type ListMemory = { host: HTMLElement; spots: Map<unknown, Spot> };

/** 各项的布局位置（不含正在播的位移）；列表相对容器，堆叠相对视口。 */
export function rememberList(host: HTMLElement, { items, stack }: ListOptions): ListMemory | null {
  flushRemovals();
  // 空的通知堆叠本身是 hidden 的：照样算「在」，只是没有内容。
  if (!stack && !host.getClientRects().length) return null;
  const origin = stack ? host.getBoundingClientRect() : { left: 0, top: 0 };
  const spots = new Map<unknown, Spot>();
  for (const node of items ? host.querySelectorAll(items) : host.children) {
    if (!(node instanceof HTMLElement) || node.classList.contains(LEAVING)) continue;
    const inside = node.offsetParent === host;
    spots.set(node.dataset.item ?? node, {
      node,
      left: origin.left + node.offsetLeft - (inside ? 0 : host.offsetLeft),
      top: origin.top + node.offsetTop - (inside ? 0 : host.offsetTop),
      width: node.offsetWidth,
      height: node.offsetHeight,
    });
  }
  return { host, spots };
}

export function animateList(before: ListMemory | null, after: ListMemory, { stack }: ListOptions): void {
  if (!canAnimate()) return;
  const still = reducedMotion();
  const kind = stack ? "toast" : "list";
  const curve = kindCurve(kind);
  const factor = readToken(MOTION[kind].speed);
  const hostRect = stack ? { left: 0, top: 0 } : after.host.getBoundingClientRect();
  // 列表自己就是滚动容器时，布局位置要减去滚动量才是屏幕上的位置。
  const scrolled = stack ? 0 : after.host.scrollTop;
  const onScreen = (spot: Spot) => {
    const top = hostRect.top - scrolled + spot.top;
    return top < window.innerHeight && top + spot.height > 0;
  };
  const removed = before ? [...before.spots].filter(([key, spot]) => !after.spots.has(key) && !spot.node.isConnected).map(([, spot]) => spot) : [];
  const gone = removed.filter(onScreen).slice(0, STAGGER_CAP);
  const added: Spot[] = [];
  let moved = false;

  for (const [key, spot] of after.spots) {
    const old = before?.spots.get(key);
    if (!old) {
      if (onScreen(spot)) added.push(spot);
      continue;
    }
    const dx = old.left - spot.left;
    const dy = old.top - spot.top;
    // offsetTop 是整数：1px 以内是取整误差，不是移动。
    if (still || (Math.abs(dx) <= 1 && Math.abs(dy) <= 1) || (!onScreen(old) && !onScreen(spot))) continue;
    moved = true;
    const [x, y, sx, sy] = pose(old.node) ?? REST;
    // 被移走的先淡出，缺口随后合上；堆叠里的通知立刻跟上。
    move(spot.node, [x + dx, y + dy, sx, sy], REST, curve, { delay: gone.length && !stack ? 80 * factor : 0 });
  }

  const stagger = still || stack ? 0 : readToken(MOTION.list.stagger) * factor;
  const wait = still || stack ? 0 : (before ? (moved ? 80 : 0) : FOLLOW_LAG) * factor;
  const rise = stack ? readToken(MOTION.toast.offset) * (stack === "top" ? -1 : 1) : readToken(MOTION.list.offset);
  const size = stack ? 0.96 : 1;
  const enter = (node: HTMLElement, index: number) => {
    const delay = wait + Math.min(index, STAGGER_CAP) * stagger;
    if (!still) move(node, [0, rise, size, size], REST, curve, { delay, origin: stack ? `center ${stack}` : undefined });
    fade(node, 0, 1, (stack ? 170 : 160) * factor, { delay });
  };
  added.forEach((spot, index) => enter(spot.node, index));
  if (added.length) {
    probe?.(kind, stack ? added[added.length - 1]!.node : after.host, (target) => {
      if (stack) enter(target, 0);
      else [...after.spots.values()].filter((spot) => spot.node.isConnected && onScreen(spot)).forEach((spot, index) => enter(spot.node, index));
    });
  }

  for (const spot of gone) {
    const from = { pose: pose(spot.node), opacity: opacity(spot.node) };
    retire(spot.node);
    after.host.append(spot.node);
    pin(spot.node, { ...spot, left: hostRect.left + spot.left, top: hostRect.top - scrolled + spot.top });
    const out = [fade(spot.node, from.opacity ?? 1, 0, 140 * factor, { hold: true })];
    if (!still && stack) {
      out.push(move(spot.node, from.pose ?? REST, [0, rise / 2, 0.98, 0.98], { ms: LEAVE.ms * factor, css: LEAVE.css }, { hold: true }));
    }
    finish(out, () => spot.node.remove());
  }
}

// ---- 舞台：模式、领域、论文切换，专注模式，钉住的面板 ----

/** 模式 / 领域切换只加位移；透明度仍是样式表里从 0.88 起步的 pf-mode-fade，第一帧可读。 */
let lastStage: { key: string; order: number; travel: number } | null = null;
export function stageEntrance(key: () => string, order: () => number): (el: HTMLElement | null) => void {
  return (el) => {
    if (!el || !canAnimate()) return;
    const now = key();
    if (lastStage?.key !== now) {
      lastStage = { key: now, order: order(), travel: lastStage ? Math.sign(order() - lastStage.order) : 0 };
    }
    const { travel } = lastStage;
    if (!travel || reducedMotion()) return;
    const play = (target: HTMLElement) =>
      void move(target, [0, travel * readToken(MOTION.view.offset), 1, 1], REST, kindCurve("view"));
    play(el);
    probe?.("view", el, play);
  };
}

// ---- 换论文：旧的从左往右抹去，新的再出现 ----

/** <article> 的 ref：登记后，随它一起挂载的区块不再单独播（见 settled）。 */
export function paperReady(el: HTMLElement | null): void {
  if (el) settled.add(el);
}

const WIPED = "#document, .ef-fulltext-panel-body";
const REVEALED = ".ef-document, .ef-fulltext-panel-body, .ef-context-view";

interface TurnPart {
  /** 这块内容露出来的范围（滚动容器、整条资料栏）。 */
  view: DOMRect;
  rect: DOMRect;
  node: HTMLElement;
  scroll: Array<[Element, number, number]>;
}
export interface TurnSnapshot {
  parts: TurnPart[];
  vars: Array<[string, string]>;
}

/** 正在抹的那一层；until 之前新内容还没露面，再换一篇不必重抹。 */
let turning: { stage: Element; layer: HTMLElement; animations: Animation[]; until: number } | null = null;

const stageOf = () => document.querySelector<HTMLElement>(".ef-read");
const stillTurning = (stage: Element) => turning?.stage === stage && turning.until > performance.now();

/** 复制资料栏的样子：它不随论文重挂，旧内容只能留一份副本。 */
function copyOf(el: HTMLElement): HTMLElement {
  const copy = el.cloneNode(true) as HTMLElement;
  // 同名单选框放进同一页会抢走真控件的选中状态。
  for (const field of copy.querySelectorAll("[name]")) field.removeAttribute("name");
  const selects = copy.querySelectorAll("select");
  el.querySelectorAll("select").forEach((select, index) => (selects[index]!.selectedIndex = select.selectedIndex));
  return copy;
}

/** React 改 DOM 之前调用：记下旧论文的正文与资料栏。 */
export function captureTurn(): TurnSnapshot | null {
  const stage = stageOf();
  if (!stage || !canAnimate() || reducedMotion() || keyHeld || stillTurning(stage)) return null;
  const parts: TurnPart[] = [];
  for (const node of stage.querySelectorAll<HTMLElement>(WIPED)) {
    const rect = node.getBoundingClientRect();
    // 正文在外面的滚动区里（并读时是下半屏那个）；全文面板自己就是滚动区。
    const split = stage.classList.contains("is-fulltext-split");
    const view = node.id === "document" ? node.closest(split ? ".ef-reading-grid" : ".ef-read-scroll")?.getBoundingClientRect() : rect;
    if (view) parts.push({ view, rect, node, scroll: scrollState(node) });
  }
  const context = stage.querySelector<HTMLElement>(":scope > .ef-context");
  if (context?.getClientRects().length) {
    const rect = context.getBoundingClientRect();
    const copy = copyOf(context);
    const all = [context, ...context.querySelectorAll("*")];
    const twins = [copy, ...copy.querySelectorAll("*")];
    const scroll = scrollState(context).map(([el, top, left]): [Element, number, number] => [twins[all.indexOf(el)]!, top, left]);
    parts.push({ view: rect, rect, node: copy, scroll });
  }
  // 字号与行宽按论文记忆，写在舞台上：旧内容要保持自己的。
  const style = getComputedStyle(stage);
  const vars = ["--pf-body-size", "--pf-read-scale", "--pf-read-width-scale"].map((name): [string, string] => [name, style.getPropertyValue(name)]);
  return parts.length ? { parts, vars } : null;
}

/**
 * React 改完 DOM 之后调用：一条墨线从左往右扫过正文和资料栏，扫过的地方旧内容消失；
 * 扫完新内容（或骨架）才淡入。没有快照（从骨架换成正文、减少动态效果）时只淡入；
 * 按住方向键连翻时直接换。
 */
export function releaseTurn(before: TurnSnapshot | null): void {
  const stage = stageOf();
  if (!stage || !canAnimate()) return;
  if (keyHeld || (turning && !stillTurning(stage)) || before) endTurn();
  if (keyHeld) return;
  if (before) {
    const frame = stage.getBoundingClientRect();
    const top = Math.min(...before.parts.map((part) => part.view.top));
    const bottom = Math.max(...before.parts.map((part) => part.view.bottom));
    const right = Math.max(...before.parts.map((part) => part.view.right));
    // 从文字左缘起笔：左侧留白里没有东西可抹。
    const left = Math.max(frame.left, Math.min(...before.parts.map((part) => part.rect.left)) - 24);
    const layer = document.createElement("div");
    layer.className = `ef-turn ${LEAVING}`;
    layer.inert = true;
    layer.setAttribute("aria-hidden", "true");
    const place = (el: HTMLElement, rect: { left: number; top: number; width: number; height: number }, x: number, y: number) =>
      Object.assign(el.style, { left: `${rect.left - x}px`, top: `${rect.top - y}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    place(layer, { left, top, width: right - left, height: bottom - top }, frame.left + stage.clientLeft, frame.top + stage.clientTop);
    const page = document.createElement("div");
    page.className = "ef-turn-page";
    for (const [name, value] of before.vars) page.style.setProperty(name, value);
    for (const { view, rect, node } of before.parts) {
      // 没有被 React 移走的节点还属于页面，不能拿来用。
      if (node.isConnected) continue;
      const box = document.createElement("div");
      box.className = "ef-turn-part";
      place(box, view, left, top);
      place(node, rect, view.left, view.top);
      retire(node);
      box.append(node);
      page.append(box);
    }
    const line = document.createElement("i");
    line.className = "ef-turn-line";
    // 窗口右移、里面的旧内容等量左移：看上去内容不动、左边被收走。墨线长在窗口左缘上，两者不会错开。
    const pane = document.createElement("div");
    pane.className = "ef-turn-pane";
    pane.append(page, line);
    layer.append(pane);
    stage.append(layer);
    for (const { scroll } of before.parts) for (const [el, y, x] of scroll) el.scrollTo({ top: y, left: x, behavior: "instant" });

    const width = right - left;
    const timing = { duration: readToken(MOTION.view.wipe) * readToken(MOTION.view.speed), easing: WIPE, fill: "both" } as const;
    const slide = (el: HTMLElement, to: number) =>
      el.animate([{ transform: "translateX(0px)" }, { transform: `translateX(${to}px)` }], timing);
    const animations = [slide(pane, width), slide(page, -width)];
    for (const animation of animations) animation.playbackRate = playback.rate;
    turning = { stage, layer, animations, until: performance.now() + timing.duration / playback.rate };
    finish(animations, () => layer.remove());
  }
  const delay = stillTurning(stage) ? (turning!.until - performance.now()) * playback.rate : 0;
  const ms = readToken(MOTION.view.fade) * readToken(MOTION.view.speed);
  for (const el of stage.querySelectorAll<HTMLElement>(REVEALED)) {
    if (!el.closest(`.${LEAVING}`)) fade(el, 0, 1, ms, { delay });
  }
}
const WIPE = "cubic-bezier(0.45, 0, 0.25, 1)";

function endTurn(): void {
  if (!turning) return;
  for (const animation of turning.animations) animation.cancel();
  turning.layer.remove();
  turning = null;
}

const STAGE = { nav: ".ef-shell > .ef-nav", context: ".ef-read > .ef-context", text: "#document", jobs: ".ef-shell > .ef-jobs", split: ".ef-fulltext-panel" };
type StagePart = keyof typeof STAGE;
export type StageSnapshot = Partial<Record<StagePart, { el: HTMLElement; rect: DOMRect; display: string; pinned: boolean }>>;

/** 布局要变之前记下各栏位置（在 getSnapshotBeforeUpdate 里调用）。 */
export function captureStage(): StageSnapshot {
  const snapshot: StageSnapshot = {};
  if (!canAnimate() || reducedMotion()) return snapshot;
  for (const [part, selector] of Object.entries(STAGE) as Array<[StagePart, string]>) {
    const el = document.querySelector<HTMLElement>(selector);
    if (!el || el.inert || !el.getClientRects().length) continue;
    const [x, y] = pose(el) ?? REST;
    const rect = el.getBoundingClientRect();
    snapshot[part] = {
      el,
      rect: new DOMRect(rect.x - x, rect.y - y, rect.width, rect.height),
      display: getComputedStyle(el).display,
      pinned: el.classList.contains("is-pinned"),
    };
  }
  return snapshot;
}

/** 布局变完：消失的栏滑出去，出现的栏滑进来，正文一次排好版后滑到新位置。 */
export function releaseStage(before: StageSnapshot): void {
  if (!canAnimate() || reducedMotion()) return;
  // 还在滑出去的栏又要显示：先摘掉滞留样式，才看得出它现在该不该在。
  for (const part of ["nav", "context"] as const) {
    const el = document.querySelector<HTMLElement>(STAGE[part]);
    if (!el?.inert) continue;
    const held = el.style.display;
    el.style.removeProperty("display");
    if (el.getClientRects().length) toggleOverlay(el, true, sheetEntrance(part === "nav" ? "left" : "right"));
    else el.style.setProperty("display", held, "important");
  }
  const after = captureStage();
  const curve = kindCurve("view");
  for (const [part, side] of [["nav", "left"], ["context", "right"]] as const) {
    const old = before[part];
    const now = after[part];
    const el = document.querySelector<HTMLElement>(STAGE[part]);
    // 换了节点说明整个舞台重挂了，交给模式切换的入场。
    if (!el || (old && old.el !== el)) continue;
    const plan = sheetEntrance(side);
    if (old && !now) lingerThenHide(el, old.display, () => leavePlan(el, plan(el)!), old.rect);
    else if (!old && now && !tracks.get(el)?.move) toggleOverlay(el, true, plan);
  }
  const jobs = after.jobs;
  if (jobs && before.jobs?.el === jobs.el && before.jobs.pinned !== jobs.pinned) {
    playPlan(jobs.el, jobsPlan(jobs.el)!);
  }
  const text = after.text;
  if (text && before.text?.el === text.el) {
    const dx = before.text.rect.left - text.rect.left;
    // 并读面板开合时正文整体上下让位；滚动容器换了，只按面板高度走。
    const dy = (before.split?.rect.height ?? 0) - (after.split?.rect.height ?? 0);
    if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) {
      const [x, y] = pose(text.el) ?? REST;
      move(text.el, [x + dx, y + dy, 1, 1], REST, curve);
    }
  }
}

/** 作业面板：浮动时从状态条向上展开，钉住时从右边滑入。 */
export const jobsPlan: Entrance = (el) =>
  el.classList.contains("is-pinned") ? sheetEntrance("right")(el) : menuEntrance("up", "left", 0.43)(el);
