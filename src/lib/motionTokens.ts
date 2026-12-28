/**
 * 入场动效的可调数值。样式表 :root 里的同名自定义属性是组件实际读到的值，这里是
 * 名称、单位、默认值与调参范围的登记表（motionTokens.test.ts 保证两边一致）。
 */
export interface MotionToken {
  css: string;
  value: number;
  unit: "" | "px" | "ms";
  /** 调参面板里的滑杆；没有 slider 的只是普通 token。 */
  slider?: { label: string; min: number; max: number; step: number };
}

const num = (css: string, value: number, unit: MotionToken["unit"], slider?: [string, number, number, number]): MotionToken => ({
  css,
  value,
  unit,
  slider: slider ? { label: slider[0], min: slider[1], max: slider[2], step: slider[3] } : undefined,
});
const speed = (kind: string) => num(`--pf-${kind}-speed`, 1, "", ["Speed", 0.5, 2, 0.05]);

export const MOTION = {
  /** 从触发点展开的小浮层：菜单、下拉、来源详情、上拉面板。 */
  menu: {
    squash: num("--pf-menu-squash", 0.86, "", ["Squash", 0.5, 1, 0.01]),
    cross: num("--pf-menu-cross", 0.96, ""),
    offset: num("--pf-menu-offset", 6, "px", ["Offset", 0, 24, 1]),
    bounce: num("--pf-menu-bounce", 1.45, "", ["Bounce", 1, 2.2, 0.01]),
    duration: num("--pf-menu-duration", 360, "ms"),
    fade: num("--pf-menu-fade", 170, "ms"),
    speed: speed("menu"),
  },
  /** 居中的对话框。 */
  panel: {
    scale: num("--pf-panel-scale", 0.94, "", ["Start scale", 0.6, 1, 0.01]),
    damping: num("--pf-panel-damping", 0.68, "", ["Damping ratio", 0.35, 1, 0.01]),
    offset: num("--pf-panel-offset", 8, "px"),
    duration: num("--pf-panel-duration", 180, "ms"),
    fade: num("--pf-panel-fade", 80, "ms"),
    speed: speed("panel"),
  },
  /** 选区上方的浮动工具条。 */
  toolbar: {
    lag: num("--pf-toolbar-lag", 30, "ms", ["Lag", 0, 120, 1]),
    slide: num("--pf-toolbar-slide", 10, "px", ["Slide", 0, 40, 1]),
    duration: num("--pf-toolbar-duration", 280, "ms"),
    speed: speed("toolbar"),
  },
  /** 悬停卡片。 */
  tip: {
    duration: num("--pf-tip-duration", 200, "ms", ["Duration", 60, 400, 10]),
    offset: num("--pf-tip-offset", 4, "px", ["Offset", 0, 24, 1]),
    fade: num("--pf-tip-fade", 200, "ms"),
    speed: speed("tip"),
  },
  /** 就地展开 / 收起的内容。 */
  section: {
    duration: num("--pf-section-duration", 280, "ms", ["Duration", 100, 800, 10]),
    offset: num("--pf-section-offset", 6, "px", ["Offset", 0, 24, 1]),
    stagger: num("--pf-section-stagger", 40, "ms", ["Stagger", 0, 160, 5]),
    speed: speed("section"),
  },
  /** 列表、卡片。 */
  list: {
    duration: num("--pf-list-duration", 280, "ms", ["Duration", 100, 800, 10]),
    offset: num("--pf-list-offset", 8, "px", ["Offset", 0, 40, 1]),
    stagger: num("--pf-list-stagger", 30, "ms", ["Stagger", 0, 120, 1]),
    speed: speed("list"),
  },
  /** 短通知、通知卡片、横幅。 */
  toast: {
    offset: num("--pf-toast-offset", 12, "px", ["Offset", 0, 48, 1]),
    damping: num("--pf-toast-damping", 30, "", ["Damping", 16, 50, 1]),
    speed: speed("toast"),
  },
  /** 模式、领域、论文切换与侧栏。 */
  view: {
    duration: num("--pf-view-duration", 240, "ms", ["Duration", 100, 800, 10]),
    offset: num("--pf-view-offset", 8, "px", ["Offset", 0, 40, 1]),
    fade: num("--pf-view-fade", 160, "ms"),
    /** 换论文时从左抹到右的时长。 */
    wipe: num("--pf-view-wipe", 280, "ms", ["Paper wipe", 100, 800, 10]),
    speed: speed("view"),
  },
  /** 对话框背后的页面后退。 */
  recede: {
    scale: num("--pf-recede-scale", 0.95, ""),
    blur: num("--pf-recede-blur", 4, "px"),
    duration: num("--pf-recede-duration", 360, "ms"),
  },
} as const;

export type MotionKind = Exclude<keyof typeof MOTION, "recede">;

/** 组件此刻读到的值（调参面板改的就是它）；没有样式表时（单元测试）回落默认值。 */
export function readToken(token: MotionToken): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(token.css).trim();
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) return token.value;
  // WebKit 把样式表里的毫秒序列化成秒（360ms 读回 .36s）：带 s 单位的换算回毫秒。
  return token.unit === "ms" && /[\d.]s$/i.test(raw) ? value * 1000 : value;
}

// ---- 曲线 ----

export type Curve = { ms: number; css: string; at: (t: number) => number };

function bezierAt(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const axis = (a: number, b: number, u: number) => 3 * a * u * (1 - u) ** 2 + 3 * b * u * u * (1 - u) + u ** 3;
  return (t) => {
    let low = 0;
    let high = 1;
    for (let i = 0; i < 24; i += 1) {
      const mid = (low + high) / 2;
      if (axis(x1, x2, mid) < t) low = mid;
      else high = mid;
    }
    return axis(y1, y2, (low + high) / 2);
  };
}

export function bezier(ms: number, x1: number, y1: number, x2: number, y2: number): Curve {
  return { ms, css: `cubic-bezier(${x1}, ${y1}, ${x2}, ${y2})`, at: bezierAt(x1, y1, x2, y2) };
}

/** 欠阻尼弹簧在 phase = ω·t 处的位置（0 → 1）。 */
function springAt(ratio: number, phase: number): number {
  if (ratio >= 0.999) return 1 - (1 + phase) * Math.exp(-phase);
  const damped = Math.sqrt(1 - ratio * ratio);
  return 1 - Math.exp(-ratio * phase) * (Math.cos(damped * phase) + (ratio / damped) * Math.sin(damped * phase));
}

/** 弹簧此后不再偏离终点 0.5% 的相位。 */
function settlePhase(ratio: number): number {
  let phase = 40;
  while (phase > 0 && Math.abs(springAt(ratio, phase) - 1) < 0.005) phase -= 0.02;
  return phase;
}

const LINEAR_EASING = typeof CSS !== "undefined" && Boolean(CSS.supports?.("transition-timing-function", "linear(0, 1)"));

function spring(ratio: number, ms: number, span: number): Curve {
  const at = (t: number) => (t >= 1 ? 1 : springAt(ratio, t * span));
  const steps = Math.min(60, Math.max(20, Math.round(ms / 9)));
  const points = Array.from({ length: steps + 1 }, (_, i) => Number(at(i / steps).toFixed(4)));
  // 采样进 linear()，合成器线程就能跑；不支持 linear() 时退回一条相近的贝塞尔。
  if (!LINEAR_EASING) return bezier(Math.min(ms, 150), 0.18, 1.32, 0.32, 1);
  return { ms, css: `linear(${points.join(", ")})`, at };
}

/** 阻尼比 + 默认阻尼下的落定时长：频率不变，阻尼越小晃得越久。 */
const PANEL_PHASE = 7.7;
export function ratioSpring(ratio: number, landing: number): Curve {
  const base = settlePhase(MOTION.panel.damping.value);
  const span = (PANEL_PHASE * settlePhase(ratio)) / base;
  return spring(ratio, (landing * span) / PANEL_PHASE, span);
}

/** 刚度 / 阻尼弹簧（质量 1）。 */
export function stiffSpring(stiffness: number, damping: number, factor = 1): Curve {
  const omega = Math.sqrt(stiffness);
  const ratio = Math.min(1, damping / (2 * omega));
  const span = settlePhase(ratio);
  return spring(ratio, (span / omega) * 1000 * factor, span);
}

/** 每一类入场的主曲线：组件和调参面板的曲线图读同一份。 */
export function kindCurve(kind: MotionKind): Curve {
  const factor = readToken(MOTION[kind].speed);
  const out = (ms: number) => bezier(ms * factor, 0.22, 1, 0.36, 1);
  switch (kind) {
    case "menu":
      return bezier(readToken(MOTION.menu.duration) * factor, 0.2, readToken(MOTION.menu.bounce), 0.35, 1);
    case "panel":
      return ratioSpring(readToken(MOTION.panel.damping), readToken(MOTION.panel.duration) * factor);
    case "toast":
      return stiffSpring(TOAST_STIFFNESS, readToken(MOTION.toast.damping), factor);
    default:
      return out(readToken(MOTION[kind].duration));
  }
}
export const TOAST_STIFFNESS = 600;

/** 曲线最高点：超出终点多少、在第几毫秒。 */
export function curvePeak(curve: Curve): { over: number; ms: number } {
  let over = 0;
  let ms = curve.ms;
  for (let i = 0; i <= 240; i += 1) {
    const value = curve.at(i / 240) - 1;
    if (value > over + 1e-6) {
      over = value;
      ms = (curve.ms * i) / 240;
    }
  }
  return { over, ms };
}
