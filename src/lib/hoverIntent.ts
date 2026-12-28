/**
 * 悬停弹层的共用计时。规则：弹层越大、盖住越多、里面能点的越多，打开前等得越久，
 * 离开后留得越久；已经打开过一个，就不再让人等。
 */
export const HOVER = {
  /** 标签：几个字，不能点。离开立即收起；warm 毫秒内回到同一组免等。 */
  label: { open: 500, warm: 400 },
  /** 卡片：里面有按钮。 */
  card: { open: 700, close: 300 },
} as const;

const TRACE_MS = 90;
/** 每毫秒移动不到这么多像素，算慢下来或停住。 */
const SLOW = 0.1;
const SETTLE_MS = 60;
const SETTLE_STEP = 20;

/** 最近一小段指针轨迹，用来算速度。 */
export class PointerTrace {
  private points: Array<{ x: number; y: number; at: number }> = [];

  add(x: number, y: number, at = performance.now()): void {
    this.points.push({ x, y, at });
    this.points = this.points.filter((point) => at - point.at <= TRACE_MS);
  }

  /** 每毫秒多少像素；停住不动时没有新事件，旧点过期后自然归零。 */
  speed(now = performance.now()): number {
    const recent = this.points.filter((point) => now - point.at <= TRACE_MS);
    let distance = 0;
    for (let i = 1; i < recent.length; i += 1) {
      distance += Math.hypot(recent[i].x - recent[i - 1].x, recent[i].y - recent[i - 1].y);
    }
    return distance / TRACE_MS;
  }
}

/** 标签的开合。target 是触发点，group 是它所在的一组（工具条、列表）。 */
export class LabelIntent<T> {
  shown: T | null = null;
  group: unknown = null;
  private pending: T | null = null;
  private timer = 0;
  private hiddenAt = -Infinity;
  /** 按过的触发点：指针离开它之前不再出标签。 */
  private pressed: T | null = null;
  private readonly show: (target: T | null) => void;

  constructor(show: (target: T | null) => void) {
    this.show = show;
  }

  enter(target: T, group: unknown): void {
    if (target === this.pressed || target === this.shown || target === this.pending) return;
    this.pressed = null;
    this.cancel();
    const same = group === this.group;
    if (same && (this.shown !== null || performance.now() - this.hiddenAt < HOVER.label.warm)) {
      this.set(target);
      return;
    }
    this.hide();
    this.group = group;
    this.pending = target;
    this.timer = window.setTimeout(() => {
      this.pending = null;
      this.set(target);
    }, HOVER.label.open);
  }

  /** 在组里、但不在任何触发点上（按钮之间的空隙）：已显示的留着。 */
  gap(): void {
    this.pressed = null;
    this.cancel();
  }

  leave(): void {
    this.pressed = null;
    this.cancel();
    this.hide();
  }

  press(target: T | null): void {
    this.cancel();
    this.hide();
    this.hiddenAt = -Infinity;
    this.pressed = target;
  }

  /** 键盘聚焦、长按：不等。 */
  now(target: T, group: unknown): void {
    this.cancel();
    this.pressed = null;
    this.group = group;
    this.set(target);
  }

  dispose(): void {
    this.cancel();
    this.set(null);
  }

  private set(target: T | null): void {
    if (target === this.shown) return;
    this.shown = target;
    this.show(target);
  }

  private hide(): void {
    if (this.shown === null) return;
    this.hiddenAt = performance.now();
    this.set(null);
  }

  private cancel(): void {
    window.clearTimeout(this.timer);
    this.pending = null;
  }
}

/** 卡片的开合：同一类触发点共用一张卡片。 */
export class CardIntent<T> {
  open: T | null = null;
  private pending: T | null = null;
  private timer = 0;
  private readonly trace = new PointerTrace();
  private readonly show: (target: T | null) => void;

  constructor(show: (target: T | null) => void) {
    this.show = show;
  }

  /** 从创建到 dispose 之间一直喂指针位置。 */
  move(x: number, y: number): void {
    this.trace.add(x, y);
  }

  enter(target: T): void {
    if (target === this.pending) return;
    this.cancel();
    if (target === this.open) return;
    this.pending = target;
    if (this.open === null) this.timer = window.setTimeout(() => this.openNow(target), HOVER.card.open);
    else this.settle(target, null);
  }

  enterCard(): void {
    this.cancel();
  }

  leave(): void {
    this.cancel();
    if (this.open !== null) this.timer = window.setTimeout(() => this.closeNow(), HOVER.card.close);
  }

  openNow(target: T): void {
    this.cancel();
    this.set(target);
  }

  closeNow(): void {
    this.cancel();
    this.set(null);
  }

  dispose(): void {
    this.cancel();
  }

  /** 触发点没了。 */
  forget(target: T): void {
    if (this.pending === target) this.cancel();
    if (this.open === target) this.closeNow();
  }

  /** 卡片开着时经过另一个触发点：在它上面慢下来才换过去，快速划过不算。 */
  private settle(target: T, slowSince: number | null): void {
    const now = performance.now();
    const since = this.trace.speed(now) < SLOW ? (slowSince ?? now) : null;
    if (since !== null && now - since >= SETTLE_MS) this.openNow(target);
    else this.timer = window.setTimeout(() => this.settle(target, since), SETTLE_STEP);
  }

  private set(target: T | null): void {
    if (target === this.open) return;
    this.open = target;
    this.show(target);
  }

  private cancel(): void {
    window.clearTimeout(this.timer);
    this.pending = null;
  }
}
