import { useLayoutEffect, useReducer, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { createRoot } from "react-dom/client";
import { playback, reducedMotion, setMotionProbe } from "../lib/motion";
import { MOTION, bezier, curvePeak, kindCurve, readToken, type Curve, type MotionKind, type MotionToken } from "../lib/motionTokens";
import "./motionPanel.css";

/**
 * 开发版的动效调参面板（main.tsx 只在 import.meta.env.DEV 时加载，不进正式包）。
 * 滑杆直接改 :root 上的 --pf-* token，组件下一次播放就读到新值；满意后用 Copy
 * 拷出来，贴回 workstation.css 的 :root 和 motionTokens.ts 的默认值。
 */
const TABS: Record<MotionKind, { label: string; hint: string }> = {
  menu: { label: "Menu", hint: "Open a menu, dropdown or the Jobs panel first" },
  panel: { label: "Panel", hint: "Open a dialog first" },
  toolbar: { label: "Toolbar", hint: "Select some text in a paper’s full text first" },
  tip: { label: "Tooltip", hint: "Hover a disabled AI button first" },
  section: { label: "Section", hint: "Unfold a section first" },
  list: { label: "List", hint: "Filter the paper list or switch modes first" },
  toast: { label: "Toast", hint: "Trigger a notification first" },
  view: { label: "View", hint: "Switch modes or papers first" },
};
const KINDS = Object.keys(TABS) as MotionKind[];
/** 内容比容器晚多少开始：曲线图里画成第二条线。 */
const LAG: Partial<Record<MotionKind, MotionToken>> = {
  toolbar: MOTION.toolbar.lag,
  section: MOTION.section.stagger,
  list: MOTION.list.stagger,
};

// ---- 当前元素 ----

type Play = (el: HTMLElement) => void;
const shown = new Map<MotionKind, Map<HTMLElement, Play>>(KINDS.map((kind) => [kind, new Map<HTMLElement, Play>()]));
let onShown: () => void = () => undefined;

/**
 * 悬停说明在指针移向面板时就消失了：记住它和它的位置，重播时在原处放一份副本，
 * 播完再停留片刻后移除。
 */
let lastTip: { el: HTMLElement; parent: HTMLElement; play: Play } | null = null;
let tipCopy: HTMLElement | null = null;
let tipTimer = 0;
function replayTip(): void {
  if (!lastTip) return;
  tipCopy?.remove();
  tipCopy = lastTip.el.cloneNode(true) as HTMLElement;
  tipCopy.classList.remove("pf-leaving");
  tipCopy.removeAttribute("style");
  tipCopy.hidden = false;
  tipCopy.inert = false;
  lastTip.parent.append(tipCopy);
  lastTip.play(tipCopy);
  clearTimeout(tipTimer);
  tipTimer = window.setTimeout(() => tipCopy?.remove(), 900 / playback.rate);
}

/** 这一类里最近一次入场、现在还看得见的元素。 */
function current(kind: MotionKind): (() => void) | null {
  if (kind === "tip") return lastTip?.parent.getClientRects().length ? replayTip : null;
  const seen = shown.get(kind)!;
  for (const [el, play] of [...seen].reverse()) {
    if (!el.isConnected || el.classList.contains("pf-leaving")) seen.delete(el);
    else if (el.getClientRects().length) return () => play(el);
  }
  return null;
}

// ---- token 读写 ----

const root = document.documentElement;
const tokensOf = (kind: MotionKind): MotionToken[] => Object.values(MOTION[kind]);
const rowsOf = (kind: MotionKind) => tokensOf(kind).filter((token) => token.slider);
const moved = (token: MotionToken) => Math.abs(readToken(token) - token.value) > 1e-6;
const decimals = (step: number) => (String(step).split(".")[1] ?? "").length;

function write(token: MotionToken, value: number): void {
  const { min, max, step } = token.slider!;
  const next = Number(Math.min(max, Math.max(min, value)).toFixed(decimals(step)));
  if (Math.abs(next - token.value) < 1e-6) root.style.removeProperty(token.css);
  else root.style.setProperty(token.css, `${next}${token.unit}`);
}

/** 回弹写在曲线的 y1 上，但有意义的是超出终点多少：数值框按百分比显示和输入。 */
const overshoot = (y1: number) => curvePeak(bezier(1, 0.2, y1, 0.35, 1)).over * 100;
function bounceFor(percent: number): number {
  const { min, max } = MOTION.menu.bounce.slider!;
  let low = min;
  let high = max;
  for (let i = 0; i < 24; i += 1) {
    const mid = (low + high) / 2;
    if (overshoot(mid) < percent) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

function display(token: MotionToken): { text: string; unit: string } {
  const value = readToken(token);
  if (token === MOTION.menu.bounce) return { text: `+${overshoot(value).toFixed(1)}`, unit: "%" };
  return { text: value.toFixed(decimals(token.slider!.step)), unit: token.css.endsWith("-speed") ? "×" : token.unit };
}

export function tokensAsCss(kind: MotionKind): string {
  return tokensOf(kind)
    .map((token) => `  ${token.css}: ${readToken(token)}${token.unit};`)
    .join("\n");
}

// ---- 界面 ----

function Row({ token, onChange, onRelease }: { token: MotionToken; onChange: () => void; onRelease: () => void }) {
  const { label, min, max, step } = token.slider!;
  const [draft, setDraft] = useState<string | null>(null);
  const value = readToken(token);
  const { text, unit } = display(token);
  const at = (v: number) => (v - min) / (max - min);
  const commit = () => {
    if (draft === null) return;
    const typed = Number.parseFloat(draft);
    setDraft(null);
    if (!Number.isFinite(typed)) return;
    write(token, token === MOTION.menu.bounce ? bounceFor(typed) : typed);
    onChange();
    onRelease();
  };
  return (
    <div className="mp-row">
      <span className="mp-name">{label}</span>
      <span
        className="mp-track"
        style={{ "--at": at(value), "--default": at(token.value) } as CSSProperties}
      >
        <i className="mp-fill" />
        <i className="mp-default" title={`Default ${token.value}${token.unit}`} />
        <i className="mp-handle" />
        <input
          type="range"
          aria-label={label}
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(event) => {
            write(token, Number(event.target.value));
            onChange();
          }}
          onPointerUp={onRelease}
          onKeyUp={(event) => {
            if (/^(Arrow|Page|Home|End)/.test(event.key)) onRelease();
          }}
        />
      </span>
      <label className="mp-box">
        <input
          type="text"
          inputMode="decimal"
          aria-label={`${label} value`}
          value={draft ?? text}
          onChange={(event) => setDraft(event.target.value)}
          onFocus={(event) => event.target.select()}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") commit();
          }}
        />
        <span>{unit}</span>
      </label>
    </div>
  );
}

const W = 560;
const H = 96;
/** 上方留出回弹的余量：最多约 33%。 */
const TOP = 1.38;
const y = (progress: number) => H - (progress / TOP) * H;

function line(curve: Curve, lag: number, span: number): string {
  const points = Array.from({ length: 121 }, (_, i) => {
    const t = i / 120;
    return `${(((lag + t * curve.ms) / span) * W).toFixed(1)},${y(curve.at(t)).toFixed(1)}`;
  });
  return `M0,${H} L${points.join(" L")} L${W},${y(1)}`;
}

function CurveChart({ kind }: { kind: MotionKind }) {
  const curve = kindCurve(kind);
  const lagToken = LAG[kind];
  const lag = lagToken ? readToken(lagToken) * readToken(MOTION[kind].speed) : 0;
  const span = Math.max(400, Math.ceil((curve.ms + lag) / 100) * 100);
  const peak = curvePeak(curve);
  const peakX = (peak.ms / span) * W;
  const bounces = peak.over > 0.0005;
  return (
    <figure className="mp-curve">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Progress over time">
        <line className="mp-goal" x1="0" x2={W} y1={y(1)} y2={y(1)} />
        {lag > 0 && <path className="mp-line is-late" d={line(curve, lag, span)} />}
        <path className="mp-line" d={line(curve, 0, span)} />
        {bounces && (
          <>
            <line className="mp-peak" x1={peakX} x2={peakX} y1={y(1 + peak.over)} y2={H} />
            <circle cx={peakX} cy={y(1 + peak.over)} r="3.5" />
          </>
        )}
      </svg>
      <figcaption>
        <span>0 ms</span>
        <span className="mp-note">
          {bounces
            ? `Peak +${(peak.over * 100).toFixed(1)}% at ${Math.round(peak.ms)} ms`
            : "No overshoot"}
          {lag > 0 && ` · content starts ${Math.round(lag)} ms later`}
          {` · lands at ${Math.round(curve.ms + lag)} ms`}
        </span>
        <span>{span} ms</span>
      </figcaption>
    </figure>
  );
}

function setRate(rate: number): void {
  playback.rate = rate;
  // 箭头与块内边距是 CSS 过渡，不经过 playback：同一条复合 token 跟着放慢。
  if (rate === 1) root.style.removeProperty("--pf-t-section");
  else
    root.style.setProperty(
      "--pf-t-section",
      `calc(var(--pf-section-duration) * var(--pf-section-speed) * ${1 / rate}) cubic-bezier(0.22, 1, 0.36, 1)`,
    );
}

function MotionPanel() {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<MotionKind>("menu");
  const [slow, setSlow] = useState(false);
  const [copied, setCopied] = useState<"" | "Copied" | "Copy failed">("");
  const [spot, setSpot] = useState<{ x: number; y: number } | null>(null);
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const box = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const knob = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    if (!open) return;
    onShown = refresh;
    // 元素关掉时没有通知，每隔一会儿看一眼，让 Replay 跟着变灰。
    const timer = setInterval(refresh, 400);
    return () => {
      onShown = () => undefined;
      clearInterval(timer);
    };
  }, [open]);

  useLayoutEffect(() => {
    const tab = tabs.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!tab || !knob.current) return;
    knob.current.style.width = `${tab.offsetWidth}px`;
    knob.current.style.transform = `translateX(${tab.offsetLeft}px)`;
  }, [kind, open]);

  const drag = (event: ReactPointerEvent<HTMLElement>) => {
    if ((event.target as Element).closest("button") || !box.current) return;
    const handle = event.currentTarget;
    const start = box.current.getBoundingClientRect();
    const { width } = start;
    const grab = { x: event.clientX - start.x, y: event.clientY - start.y };
    handle.setPointerCapture(event.pointerId);
    handle.onpointermove = (move) =>
      setSpot({
        x: Math.min(innerWidth - 80, Math.max(80 - width, move.clientX - grab.x)),
        y: Math.min(innerHeight - 40, Math.max(0, move.clientY - grab.y)),
      });
    handle.onpointerup = handle.onpointercancel = () => {
      handle.onpointermove = handle.onpointerup = handle.onpointercancel = null;
    };
  };

  if (!open) {
    return (
      <button type="button" className="mp-pill" onClick={() => setOpen(true)}>
        Motion
      </button>
    );
  }

  const target = current(kind);
  const changed = rowsOf(kind).some(moved);
  return (
    <div
      ref={box}
      className="mp-panel"
      role="region"
      aria-label="Motion tuning"
      style={spot ? { left: spot.x, top: spot.y, bottom: "auto", translate: "none" } : undefined}
    >
      <header onPointerDown={drag}>
        <strong>Motion</strong>
        <span className="mp-note">{reducedMotion() ? "Reduced motion is on: fades only" : "Development only"}</span>
        <button type="button" onClick={() => setOpen(false)}>
          Hide
        </button>
      </header>
      <div className="mp-bar">
        <div ref={tabs} className="mp-tabs" role="tablist" aria-label="Kind">
          <i ref={knob} className="mp-knob" />
          {KINDS.map((id) => (
            <button key={id} type="button" role="tab" aria-selected={id === kind} onClick={() => setKind(id)}>
              {TABS[id].label}
            </button>
          ))}
        </div>
        <button
          type="button"
          aria-pressed={slow}
          title="Playback speed"
          onClick={() => {
            setRate(slow ? 1 : 0.25);
            setSlow(!slow);
          }}
        >
          {slow ? "0.25x" : "1x"}
        </button>
        <button type="button" disabled={!target} title={target ? undefined : TABS[kind].hint} onClick={() => current(kind)?.()}>
          Replay
        </button>
      </div>
      <div className="mp-rows">
        {rowsOf(kind).map((token) => (
          <Row key={token.css} token={token} onChange={refresh} onRelease={() => current(kind)?.()} />
        ))}
      </div>
      <CurveChart kind={kind} />
      <footer>
        <span className="mp-note" aria-live="polite">
          {copied || (target ? "" : TABS[kind].hint)}
        </span>
        {changed && (
          <button
            type="button"
            onClick={() => {
              rowsOf(kind).forEach((token) => root.style.removeProperty(token.css));
              refresh();
              current(kind)?.();
            }}
          >
            Reset
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            navigator.clipboard.writeText(tokensAsCss(kind)).then(
              () => setCopied("Copied"),
              () => setCopied("Copy failed"),
            );
            setTimeout(() => setCopied(""), 1600);
          }}
        >
          Copy
        </button>
      </footer>
    </div>
  );
}

export function mountMotionPanel(): () => void {
  const host = document.createElement("div");
  host.className = "mp-host";
  // 面板里的点击和按键不外传：产品的「点外面关闭」与快捷键不会因为调参而触发。
  for (const type of ["mousedown", "click", "keydown"]) host.addEventListener(type, (event) => event.stopPropagation());
  document.body.append(host);
  // 进顶层：对话框与通知都盖不住它。
  host.popover = "manual";
  host.showPopover?.();
  setMotionProbe((kind, el, play) => {
    if (host.contains(el)) return;
    if (kind === "tip" && el.parentElement) lastTip = { el, parent: el.parentElement, play };
    const seen = shown.get(kind)!;
    seen.delete(el);
    seen.set(el, play);
    // 入场发生在产品的提交阶段里，面板等它结束再更新。
    queueMicrotask(() => onShown());
  });
  const view = createRoot(host);
  view.render(<MotionPanel />);
  return () => {
    setMotionProbe(null);
    setRate(1);
    view.unmount();
    host.remove();
  };
}
