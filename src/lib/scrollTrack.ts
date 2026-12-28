/**
 * 细滚动条：滚动仍由浏览器完成，这里只隐藏原生条、在边上画一根自己的。
 * 不改写滚动行为：滚轮、触控板惯性、键盘、触摸、滚动锚定、页内查找都走原生。
 *
 * - 是否常显跟随系统：量一个隐藏探针，原生条占宽度 = 系统「始终显示」。
 * - 全部滚动区共用一个 requestAnimationFrame 循环，没有东西在动就停。
 * - 纵向轨道可挂标记（检索命中、小节），见 setMarks。
 * - 哪一边还藏着内容，写成外层的 data-above / data-below / data-before / data-after，边缘投影由样式画。
 * 样式在 workstation.css 的「滚动区」一节；React 用法见 components/ScrollArea.tsx。
 */

import { LabelIntent } from "./hoverIntent";

export type TrackAxis = "y" | "x";

/** 纵向轨道上的一个标记。el 惰性取：内容重绘后元素会换。 */
export interface TrackMark {
  el: () => Element | null;
  /** 悬停卡片的内容。 */
  card: () => Node;
  current?: boolean;
  onPick?: () => void;
}
export type TrackMarkKind = "match" | "landmark";

const ZONE = 16;
const INSET = 3;
/** 每根轴两端的属性：起点那边、终点那边。 */
const EDGES: Record<TrackAxis, [string, string]> = { y: ["above", "below"], x: ["before", "after"] };
export const THUMB_MIN = 32;
export const THUMB_MAX_SHARE = 0.4;
/** 命中 4px 高、小节 3px 高；挨得比这更近就合并，否则常见词会把轨道涂满。 */
const PITCH: Record<TrackMarkKind, number> = { match: 6, landmark: 5 };
const LANDMARK_EDGE = 14;
/** 指针离标记中心多近算指着它。 */
const MARK_REACH = 7;
const HIDE_AFTER = 800;
const PAGE_MS = 260;
const GO_MS = 420;

/** 滑块长度：可见比例 × 轨道，最短 32px，最长为轨道的 40%。 */
export function thumbLength(view: number, content: number, track: number): number {
  if (content <= 0 || track <= 0) return 0;
  const natural = (view / content) * track;
  return Math.min(track, Math.max(THUMB_MIN, Math.min(natural, track * THUMB_MAX_SHARE)));
}

/** 两端各自还有没有滚出去的内容；差 1px 以内算到头（缩放下 scrollTop 带小数）。 */
export function hiddenEdges(position: number, max: number): [boolean, boolean] {
  return [max > 1 && position > 1, max > 1 && max - position > 1];
}

/** 长度缓动一步：dt 为秒。 */
export function easeLength(length: number, target: number, dt: number): number {
  const next = length + (target - length) * (1 - Math.exp(-14 * dt));
  return Math.abs(target - next) < 0.25 ? target : next;
}

/** 靠得太近的标记合成一组；输入须按位置升序，返回每组包含的下标。 */
export function groupMarks(positions: number[], pitch: number): number[][] {
  const groups: number[][] = [];
  let start = -Infinity;
  positions.forEach((position, index) => {
    if (position - start < pitch) groups[groups.length - 1].push(index);
    else {
      groups.push([index]);
      start = position;
    }
  });
  return groups;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function div(className: string, parent?: Element): HTMLDivElement {
  const node = document.createElement("div");
  node.className = className;
  parent?.append(node);
  return node;
}

function reducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

// ---- 跟随系统设置 ----

let always = false;

function measureMode(): void {
  const probe = document.createElement("div");
  probe.style.cssText = "position:absolute;top:-200px;width:100px;height:100px;overflow:scroll;visibility:hidden";
  document.body.append(probe);
  always = probe.offsetWidth - probe.clientWidth > 0;
  probe.remove();
  document.documentElement.dataset.scrollbars = always ? "always" : "scrolling";
  tracks.forEach((track) => track.touch());
}

// ---- 共用循环 ----

const tracks = new Set<ScrollTrack>();
const byView = new WeakMap<Element, ScrollTrack>();
let frame = 0;
let lastTick = 0;
let resize: ResizeObserver | null = null;

function wake(): void {
  if (!frame) frame = requestAnimationFrame(tick);
}

function tick(now: number): void {
  // 停过之后的第一帧没有可用的间隔，按一帧算。
  const dt = lastTick ? Math.min(0.05, (now - lastTick) / 1000) : 1 / 60;
  const active = [...tracks].filter((track) => track.dirty);
  // 先统一读、再统一写，避免来回触发布局。
  active.forEach((track) => track.read(now));
  active.forEach((track) => track.write(now, dt));
  const more = [...tracks].some((track) => track.dirty);
  frame = more ? requestAnimationFrame(tick) : 0;
  lastTick = more ? now : 0;
}

function start(): void {
  if (resize) return;
  resize = new ResizeObserver((entries) => {
    for (const { target } of entries) {
      // 观察的是视口和它的直接子元素。
      const view = byView.has(target) ? target : target.parentElement;
      tracks.forEach((track) => {
        if (track.view === view) track.touch();
      });
    }
  });
  // scroll 不冒泡但会捕获：一处监听管全部滚动区；外层滚动时吸底的横向条也要重算。
  document.addEventListener(
    "scroll",
    (event) => {
      const target = event.target as Node;
      tracks.forEach((track) => {
        if (track.view === target || (track.sticky && target.contains(track.view))) track.touch();
      });
    },
    { capture: true, passive: true },
  );
  window.addEventListener("resize", measureMode);
  window.addEventListener("focus", measureMode);
  measureMode();
}

interface Placed {
  kind: TrackMarkKind;
  marks: TrackMark[];
  node: HTMLElement;
  /** 轨道上的中心位置。 */
  at: number;
}

export class ScrollTrack {
  readonly view: HTMLElement;
  readonly axis: TrackAxis;
  readonly sticky: boolean;
  dirty = true;

  private readonly root: HTMLElement;
  private readonly bar: HTMLElement;
  private readonly thumb: HTMLElement;
  private readonly both: boolean;
  private card: HTMLElement | null = null;
  private readonly children: MutationObserver;

  // 读到的几何。
  private client = 0;
  private content = 0;
  private position = -1;
  private rect: DOMRect | null = null;
  /** 横向条正压在内容上（吸底，或对照表没滚到底）。 */
  private stuck = false;
  /** 块刚露头、还放不下吸底的条。 */
  private peeking = false;

  // 画出的状态。
  private length = 0;
  private offset = 0;
  private movedAt = -Infinity;
  private hideTimer = 0;
  private glide: { from: number; to: number; start: number; ms: number } | null = null;

  private pointer: { x: number; y: number; touch: boolean } | null = null;
  private press: { at: number; from: number; dragging: boolean; onThumb: boolean; mark: Placed | null } | null = null;

  private marks: Record<TrackMarkKind, TrackMark[]> = { match: [], landmark: [] };
  private placed: Placed[] = [];
  private marksDirty = false;
  /** 与其他悬停标签同一套计时；一根条上的标记是一组。 */
  private readonly label = new LabelIntent<Placed>((item) => this.showCard(item));
  /** 按下的位置：指针离开那个标记之前不再出卡片（点击后标记会重建，不能按对象记）。 */
  private pressedAt: number | null = null;

  constructor(root: HTMLElement, view: HTMLElement, axis: TrackAxis, options: { sticky?: boolean; both?: boolean }) {
    this.root = root;
    this.view = view;
    this.axis = axis;
    this.sticky = options.sticky ?? false;
    this.both = options.both ?? false;
    this.bar = div(`ef-scroll-bar is-${axis}${this.sticky ? " is-sticky" : ""}`);
    this.bar.setAttribute("aria-hidden", "true");
    div("ef-scroll-rail", this.bar);
    this.thumb = div("ef-scroll-thumb", this.bar);
    root.append(this.bar);

    this.bar.addEventListener("pointerenter", this.onPointer);
    this.bar.addEventListener("pointermove", this.onPointer);
    this.bar.addEventListener("pointerleave", this.onLeave);
    this.bar.addEventListener("pointerdown", this.onDown);
    this.bar.addEventListener("pointerup", this.onUp);
    this.bar.addEventListener("pointercancel", this.onCancel);
    // 不抢焦点、不起选区；输入框失焦会收起的候选列表也因此保持打开。
    this.bar.addEventListener("mousedown", (event) => event.preventDefault());
    this.bar.addEventListener("wheel", this.onWheel, { passive: false });
    // 用户自己动手滚动时，放弃进行中的缓动。
    for (const type of ["wheel", "touchstart", "keydown"]) {
      view.addEventListener(type, this.stopGlide, { passive: true });
    }

    const observe = () => {
      Array.from(view.children).forEach((child) => resize?.observe(child));
      this.touch();
    };
    resize?.observe(view);
    this.children = new MutationObserver(observe);
    this.children.observe(view, { childList: true });
    observe();
  }

  destroy(): void {
    tracks.delete(this);
    this.children.disconnect();
    resize?.unobserve(this.view);
    Array.from(this.view.children).forEach((child) => resize?.unobserve(child));
    for (const type of ["wheel", "touchstart", "keydown"]) this.view.removeEventListener(type, this.stopGlide);
    window.clearTimeout(this.hideTimer);
    this.label.dispose();
    this.bar.remove();
    this.card?.remove();
    // data-x / data-y 留着：浮层退场时节点还在页面上，让出的那条不能突然收回去。
  }

  /** 有东西可能变了：下一帧重算。 */
  touch = (): void => {
    this.dirty = true;
    wake();
  };

  setMarks(kind: TrackMarkKind, marks: TrackMark[]): void {
    if (!marks.length && !this.marks[kind].length) return;
    this.marks[kind] = marks;
    this.marksDirty = true;
    this.touch();
  }

  // ---- 每帧：读 ----

  read(now: number): void {
    const { view } = this;
    const vertical = this.axis === "y";
    const client = vertical ? view.clientHeight : view.clientWidth;
    const content = vertical ? view.scrollHeight : view.scrollWidth;
    if (client !== this.client || content !== this.content) this.marksDirty = true;
    this.client = client;
    this.content = content;

    if (this.glide) {
      const { from, to, start, ms } = this.glide;
      const t = clamp((now - start) / ms, 0, 1);
      this.scrollTo(from + (to - from) * (1 - (1 - t) ** 3));
      if (t >= 1) this.glide = null;
    }
    const position = clamp(vertical ? view.scrollTop : view.scrollLeft, 0, this.max);
    if (this.position >= 0 && Math.abs(position - this.position) > 0.5) this.movedAt = now;
    this.position = position;

    if (this.sticky || this.pointer) this.rect = this.bar.getBoundingClientRect();
    if (this.sticky && this.rect) {
      const block = this.root.getBoundingClientRect();
      this.stuck = block.bottom - this.rect.bottom > 1;
      this.peeking = this.rect.top < block.top;
    } else if (this.both && !vertical) {
      this.stuck = view.scrollHeight - view.clientHeight - view.scrollTop > 1;
    }
  }

  // ---- 每帧：写 ----

  write(now: number, dt: number): void {
    const { bar, root, thumb, axis } = this;
    const overflows = this.max > 1;
    if (overflows !== axis in root.dataset) {
      if (overflows) root.dataset[axis] = "";
      else delete root.dataset[axis];
      // 横向滚动的表格和代码块里没有可聚焦元素，键盘要能停在它上面才能左右滚。
      if (this.sticky) {
        if (overflows) this.view.tabIndex = 0;
        else this.view.removeAttribute("tabindex");
      }
    }
    const hidden = hiddenEdges(this.position, this.max);
    EDGES[axis].forEach((edge, index) => root.toggleAttribute(`data-${edge}`, hidden[index]));
    if (!overflows) {
      this.length = 0;
      this.dirty = false;
      this.label.leave();
      return;
    }

    const target = thumbLength(this.client, this.content, this.track);
    this.length = this.length && !reducedMotion() ? easeLength(this.length, target, dt) : target;
    this.offset = INSET + (this.position / this.max) * (this.track - this.length);
    thumb.style[axis === "y" ? "height" : "width"] = `${this.length}px`;
    thumb.style.transform = axis === "y" ? `translateY(${this.offset}px)` : `translateX(${this.offset}px)`;

    const dragging = this.press?.dragging ?? false;
    const hovering = this.pointer !== null && !this.pointer.touch;
    const rest = HIDE_AFTER - (now - this.movedAt);
    bar.toggleAttribute("data-hover", hovering);
    bar.toggleAttribute("data-drag", dragging);
    bar.toggleAttribute("data-stuck", this.stuck);
    bar.style.visibility = this.peeking ? "hidden" : "";
    bar.toggleAttribute("data-on", always || hovering || dragging || rest > 0);
    window.clearTimeout(this.hideTimer);
    if (!always && rest > 0) this.hideTimer = window.setTimeout(this.touch, rest + 16);

    if (this.marksDirty) this.placeMarks();
    if (this.placed.length) this.paintMarks(hovering);
    this.dirty = this.glide !== null || this.length !== target;
  }

  private get max(): number {
    return Math.max(0, this.content - this.client);
  }

  private get track(): number {
    return Math.max(0, this.client - (this.both ? ZONE : 0) - 2 * INSET);
  }

  private scrollTo(value: number): void {
    if (this.axis === "y") this.view.scrollTop = value;
    else this.view.scrollLeft = value;
  }

  private glideTo(value: number, ms: number): void {
    const to = clamp(value, 0, this.max);
    if (reducedMotion()) this.scrollTo(to);
    else this.glide = { from: this.position, to, start: performance.now(), ms };
    this.touch();
  }

  private stopGlide = (): void => {
    this.glide = null;
  };

  // ---- 标记 ----

  /** 按内容里的位置摆到轨道上；折叠或已移除的内容不标。 */
  private placeMarks(): void {
    this.marksDirty = false;
    const top = this.view.getBoundingClientRect().top - this.view.scrollTop;
    const next: Placed[] = [];
    for (const kind of ["landmark", "match"] as const) {
      const found = this.marks[kind].flatMap((mark) => {
        const el = mark.el();
        if (!el || !this.view.contains(el) || el.closest("details:not([open])")) return [];
        const box = el.getBoundingClientRect();
        const middle = kind === "match" ? box.top + box.height / 2 : box.top;
        return [{ mark, at: INSET + ((middle - top) / this.content) * this.track }];
      });
      const groups = groupMarks(found.map((item) => item.at), PITCH[kind]);
      groups.forEach((group, index) => {
        const node = div(`ef-scroll-mark is-${kind}`);
        const marks = group.map((i) => found[i].mark);
        node.toggleAttribute("data-current", marks.some((mark) => mark.current));
        node.style.setProperty("--pf-i", String(Math.min(index, 12)));
        const at = found[group[0]].at;
        node.style.transform = `translateY(${at}px) translateY(-50%)`;
        next.push({ kind, marks, node, at });
      });
    }
    this.placed.forEach((item) => item.node.remove());
    // 滑块画在标记之上。
    this.thumb.before(...next.map((item) => item.node));
    this.placed = next;
    this.label.leave();
  }

  private paintMarks(hovering: boolean): void {
    const pointer = this.pointer && this.rect ? this.pointer.y - this.rect.top : null;
    const line = this.position + this.client * 0.3;
    let reading: Placed | null = null;
    for (const item of this.placed) {
      if (item.kind !== "landmark") continue;
      if (((item.at - INSET) / this.track) * this.content <= line + 1) reading = item;
      const near = pointer === null ? 0 : Math.max(0, 1 - Math.abs(pointer - item.at) / 100);
      item.node.style.width = pointer === null ? "" : `${6 + 20 * near ** 1.6}px`;
    }
    for (const item of this.placed) {
      if (item.kind === "landmark") item.node.toggleAttribute("data-current", item === reading);
    }
    const under = hovering && !this.press?.dragging ? this.markAt() : null;
    for (const item of this.placed) item.node.toggleAttribute("data-hover", item === under);
    this.bar.toggleAttribute("data-landmarks", this.placed.some((item) => item.kind === "landmark"));
    this.timeCard(under, pointer);
  }

  private timeCard(under: Placed | null, pointer: number | null): void {
    if (this.pressedAt !== null && (pointer === null || Math.abs(pointer - this.pressedAt) > MARK_REACH)) this.pressedAt = null;
    if (this.press || this.pressedAt !== null) this.label.press(null);
    else if (under) this.label.enter(under, this);
    // 小节刻度之间的空隙仍在这一组里；移到滑块上就算离开。
    else if (pointer !== null && !this.pointer!.touch && this.rect!.right - this.pointer!.x >= LANDMARK_EDGE - 2) this.label.gap();
    else this.label.leave();
  }

  /** 指针下的标记：命中贴边、小节在内侧，各自上下多让 5px。 */
  private markAt(): Placed | null {
    if (!this.pointer || !this.rect) return null;
    const fromEdge = this.rect.right - this.pointer.x;
    const y = this.pointer.y - this.rect.top;
    const nearest = (kind: TrackMarkKind, reach: number) => {
      let best: Placed | null = null;
      for (const item of this.placed) {
        const distance = Math.abs(item.at - y);
        if (item.kind === kind && distance <= reach && (!best || distance < Math.abs(best.at - y))) best = item;
      }
      return best;
    };
    return (
      (fromEdge <= ZONE + 1 ? nearest("match", MARK_REACH) : null) ??
      (fromEdge >= LANDMARK_EDGE - 2 ? nearest("landmark", 6.5) : null)
    );
  }

  private showCard(item: Placed | null): void {
    if (!item) {
      this.card?.removeAttribute("data-open");
      return;
    }
    if (!this.card) {
      this.card = div("ef-scroll-card", this.root);
      this.card.setAttribute("aria-hidden", "true");
    }
    this.card.replaceChildren(this.pickFrom(item).card());
    const height = this.card.offsetHeight;
    const top = clamp(item.at - height / 2, 8, Math.max(8, this.client - height - 8));
    this.card.style.transform = `translateY(${top}px)`;
    this.card.setAttribute("data-open", "");
  }

  /** 合并的一组里，当前命中优先，否则取第一处。 */
  private pickFrom(item: Placed): TrackMark {
    return item.marks.find((mark) => mark.current) ?? item.marks[0];
  }

  private go(item: Placed): void {
    const mark = this.pickFrom(item);
    const el = mark.el();
    if (!el) return;
    const top = el.getBoundingClientRect().top - this.view.getBoundingClientRect().top + this.view.scrollTop;
    this.glideTo(top - (item.kind === "match" ? this.client * 0.35 : 24), GO_MS);
    // 命中可能在横向滚走的表格列里：把那一块也滚到能看见。
    const wide = el.closest<HTMLElement>(".ef-md-wide > .ef-scroll-view");
    if (wide && this.view.contains(wide)) {
      const box = el.getBoundingClientRect();
      const frameBox = wide.getBoundingClientRect();
      if (box.left < frameBox.left) wide.scrollLeft += box.left - frameBox.left - 24;
      else if (box.right > frameBox.right) wide.scrollLeft += box.right - frameBox.right + 24;
    }
    mark.onPick?.();
  }

  // ---- 指针 ----

  private along(event: PointerEvent): number {
    return this.axis === "y" ? event.clientY : event.clientX;
  }

  private onPointer = (event: PointerEvent): void => {
    this.pointer = { x: event.clientX, y: event.clientY, touch: event.pointerType === "touch" };
    const { press } = this;
    if (press?.onThumb) {
      const moved = this.along(event) - press.at;
      if (Math.abs(moved) > 3) press.dragging = true;
      const free = this.track - this.length;
      if (press.dragging && free > 0) this.scrollTo(press.from + (moved / free) * this.max);
    }
    this.touch();
  };

  private onLeave = (): void => {
    if (this.press) return;
    this.pointer = null;
    this.touch();
  };

  private onDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    this.stopGlide();
    this.pointer = { x: event.clientX, y: event.clientY, touch: event.pointerType === "touch" };
    this.rect = this.bar.getBoundingClientRect();
    const at = this.along(event) - (this.axis === "y" ? this.rect.top : this.rect.left);
    const reach = this.pointer.touch ? 8 : 0;
    const onThumb =
      at >= this.offset - reach &&
      at <= this.offset + this.length + reach &&
      (this.axis === "x" || this.rect.right - event.clientX <= (this.pointer.touch ? Infinity : ZONE));
    const mark = this.pointer.touch ? null : this.markAt();
    this.pressedAt = at;
    this.press = { at: this.along(event), from: this.position, dragging: false, onThumb, mark };
    this.bar.setPointerCapture(event.pointerId);
    if (!onThumb && !mark) {
      this.glideTo(this.position + (at < this.offset ? -0.9 : 0.9) * this.client, PAGE_MS);
    }
    this.touch();
  };

  private onUp = (event: PointerEvent): void => {
    const { press } = this;
    this.press = null;
    if (press?.mark && !press.dragging) this.go(press.mark);
    this.releaseAt(event);
  };

  private onCancel = (event: PointerEvent): void => {
    this.press = null;
    this.releaseAt(event);
  };

  /** 拖动可能在条外松手：那时不再算悬停。 */
  private releaseAt(event: PointerEvent): void {
    const box = this.bar.getBoundingClientRect();
    const inside =
      event.type === "pointerup" &&
      event.pointerType !== "touch" &&
      event.clientX >= box.left &&
      event.clientX <= box.right &&
      event.clientY >= box.top &&
      event.clientY <= box.bottom;
    if (!inside) this.pointer = null;
    this.movedAt = performance.now();
    this.touch();
  }

  /** 条盖在内容旁边，滚轮事件不会落到滚动区：原样转交；到头了就让外层接手。 */
  private onWheel = (event: WheelEvent): void => {
    if (event.ctrlKey) return;
    this.stopGlide();
    const { view } = this;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.client : 1;
    const sideways = event.shiftKey && !event.deltaX;
    const top = view.scrollTop;
    const left = view.scrollLeft;
    if (this.axis === "y" && !sideways) view.scrollTop += event.deltaY * unit;
    view.scrollLeft += (sideways ? event.deltaY : event.deltaX) * unit;
    if (view.scrollTop !== top || view.scrollLeft !== left) event.preventDefault();
  };
}

/**
 * 给一个滚动区挂上细条。root 是定位容器，view 是真正滚动的元素。
 * 没有布局的环境（jsdom）直接跳过。
 */
export function attachScrollTracks(
  root: HTMLElement,
  view: HTMLElement,
  options: { axis?: TrackAxis | "both"; sticky?: boolean } = {},
): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  start();
  const { axis = "y", sticky } = options;
  const axes: TrackAxis[] = axis === "both" ? ["y", "x"] : [axis];
  const made = axes.map((each) => new ScrollTrack(root, view, each, { sticky, both: axis === "both" }));
  made.forEach((track) => tracks.add(track));
  byView.set(view, made[0]);
  wake();
  return () => {
    made.forEach((track) => track.destroy());
    byView.delete(view);
  };
}

/** 元素所在的、真正在纵向滚动的那个滚动区（并读与单栏的滚动层不同）。 */
export function scrollTrackFor(el: Element | null): ScrollTrack | null {
  for (let node = el?.parentElement ?? null; node; node = node.parentElement) {
    const track = byView.get(node);
    if (track?.axis === "y" && /auto|scroll/.test(getComputedStyle(node).overflowY)) return track;
  }
  return null;
}

const wideBlocks = new Map<HTMLElement, () => void>();

/**
 * 渲染出的 Markdown 里的表格和代码块：各包一层，横向条吸在可视区底部。
 * 幂等，每次渲染后调用；innerHTML 换掉的旧块顺手清理。
 */
export function syncWideBlocks(root: Element | null): void {
  if (typeof ResizeObserver === "undefined") return;
  wideBlocks.forEach((detach, view) => {
    if (view.isConnected) return;
    detach();
    wideBlocks.delete(view);
  });
  if (!root) return;
  for (const view of Array.from(root.querySelectorAll<HTMLElement>("table, pre"))) {
    if (wideBlocks.has(view) || view.parentElement?.closest("table, pre")) continue;
    const wrap = div("ef-scroll ef-md-wide");
    view.before(wrap);
    wrap.append(view);
    view.classList.add("ef-scroll-view");
    wideBlocks.set(view, attachScrollTracks(wrap, view, { axis: "x", sticky: true }));
  }
}
