import { useEffect, useEffectEvent, useLayoutEffect, useRef, type RefObject, type TextareaHTMLAttributes } from "react";
import { foldFrame } from "../lib/foldFrame";
import { FOLD_CURVE, canAnimate, keepInView, reducedMotion } from "../lib/motion";

const SVG = "http://www.w3.org/2000/svg";
const GROW_MS = 170;
const KICK_MS = 220;
const EASE = "cubic-bezier(.23, 1, .32, 1)";

/** 把外框的线条写进 svg；没有的元素现建，之后只改属性。 */
function draw(svg: SVGSVGElement, width: number, height: number, open: number, kick: number): void {
  const frame = foldFrame(width, height, open, kick);
  const paths: Array<[name: string, d: string]> = [
    ["face", frame.face],
    ...frame.pleats.map((d): [string, string] => ["pleat", d]),
    ["thin", frame.thin],
    ["heavy", frame.heavy],
  ];
  paths.forEach(([name, d], i) => {
    const path = svg.children[i] ?? svg.appendChild(document.createElementNS(SVG, "path"));
    path.setAttribute("class", `is-${name}`);
    path.setAttribute("d", d);
    if (name === "pleat") path.setAttribute("opacity", frame.shades[i - 1]!.toFixed(3));
  });
}

/** 收起：编辑框已经卸载，留一份外框在原处折回去，露出底下的正文。 */
function foldAway(section: HTMLElement, svg: SVGSVGElement, width: number, height: number, top: number): void {
  section.querySelector(":scope > .ef-fold-ghost")?.remove();
  const ghost = document.createElement("div");
  ghost.className = "ef-fold-ghost";
  ghost.setAttribute("aria-hidden", "true");
  const copy = svg.cloneNode(true) as SVGSVGElement;
  ghost.append(copy);
  section.append(ghost);
  const head = section.querySelector<HTMLElement>(".ef-note-head");
  const end = Math.max(0, section.offsetHeight - (head?.offsetHeight ?? 0));
  const play = ghost.animate([{ opacity: 1 }, { opacity: 1, offset: 0.6 }, { opacity: 0 }], { duration: FOLD_CURVE.ms * 0.8 });
  // 编辑时上面多留了一截，跟着收掉。
  ghost.animate([{ transform: `translateY(${top - ghost.offsetTop}px)` }, { transform: "none" }], { duration: FOLD_CURVE.ms * 0.8, easing: EASE });
  const tick = () => {
    const progress = play.effect?.getComputedTiming().progress;
    if (progress === null || progress === undefined || !ghost.isConnected) return;
    const eased = 1 - (1 - progress) ** 3;
    draw(copy, width, height + (end - height) * eased, 1 - eased, 0);
    requestAnimationFrame(tick);
  };
  tick();
  const done = () => ghost.remove();
  play.finished.then(done, done);
}

/** 夹头：和译文打字机同一个形状，只是夹合的幅度小，不碰上下两行的字。 */
function Jaw() {
  return (
    <svg className="ef-fold-jaw" width="18" height="6" viewBox="0 0 18 6" focusable="false">
      <g data-fold="jaw">
        <path d="M0 0H18V2L14 6H4L0 2Z" fill="var(--pf-ink)" />
        <path d="M6 4H12V6H6Z" fill="var(--pf-signal)" />
      </g>
    </svg>
  );
}

/**
 * 笔记的编辑框。打开时纸面分四折展平；高度跟着内容走，末尾总多留一行。
 * 和译文打字机同一套动作：两条细轨夹住光标所在的行，上下夹头跟着光标走，每敲一下合一次。
 *
 * children 是框里最下面一行（状态和按钮）。只管样子：内容、草稿和保存都在外面，textarea 的属性原样传进来。
 */
export function FoldedField({
  value,
  textareaRef,
  children,
  ...rest
}: { value: string; textareaRef: RefObject<HTMLTextAreaElement | null> } & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "value">) {
  const sheet = useRef<HTMLDivElement>(null);
  const frame = useRef<SVGSVGElement>(null);
  const field = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  const before = useRef<HTMLSpanElement>(null);
  const caret = useRef<HTMLSpanElement>(null);
  const after = useRef<HTMLSpanElement>(null);
  const machine = useRef<HTMLSpanElement>(null);
  const head = useRef<HTMLSpanElement>(null);
  const cell = useRef<HTMLSpanElement>(null);
  /** 画面此刻的状态；高度是露出来的高度，长高途中比内容矮。 */
  const now = useRef({ open: 1, kick: 0, width: 0, height: 0, top: 0 });
  const grow = useRef<Animation | null>(null);
  const spot = useRef({ x: 0, y: 0 });
  const length = useRef(value.length);

  const paint = () => {
    const { open, kick, width, height } = now.current;
    if (!frame.current || !width) return;
    draw(frame.current, width, height * open, open, kick);
  };

  /** 影子文本在光标处断开：撑出高度，也量出光标的位置。 */
  const measure = () => {
    const at = textareaRef.current?.selectionEnd ?? value.length;
    before.current!.textContent = value.slice(0, at);
    after.current!.textContent = `${value.slice(at)}\n\u200b\n\u200b`;
  };

  const follow = () => {
    measure();
    const mark = caret.current!;
    const last = spot.current;
    // 空 span 的盒子只有字高：取它的中线，对到整行的中间。
    const next = { x: mark.offsetLeft, y: mark.offsetTop + (mark.offsetHeight - machine.current!.offsetHeight) / 2 };
    spot.current = next;
    machine.current!.style.transform = `translateY(${next.y}px)`;
    head.current!.style.transform = `translateX(${next.x}px)`;
    return last;
  };

  const strike = (last: { x: number; y: number }) => {
    if (!canAnimate() || reducedMotion()) return;
    for (const jaw of machine.current!.querySelectorAll('[data-fold="jaw"]')) {
      jaw.animate([{ transform: "none" }, { transform: "translateY(2.5px)", offset: 0.35 }, { transform: "none" }], { duration: 120, easing: EASE });
    }
    const { x, y } = spot.current;
    if (y !== last.y || x <= last.x) return;
    const ink = cell.current!;
    Object.assign(ink.style, { left: `${last.x}px`, top: `${y}px`, width: `${x - last.x}px` });
    ink.animate([{ opacity: 1 }, { opacity: 0 }], 320);
  };

  // 内容变了：量高度，从露出来的高度长到新的高度。
  const sync = useEffectEvent((value: string) => {
    const el = sheet.current!;
    const shown = now.current.height;
    const last = follow();
    const typed = value.length !== length.current;
    length.current = value.length;
    grow.current?.cancel();
    grow.current = null;
    const height = el.offsetHeight;
    if (!typed) return;
    const composing = textareaRef.current?.dataset.composing === "true";
    if (!composing && document.activeElement === textareaRef.current) strike(last);
    if (!shown || Math.abs(height - shown) < 1 || now.current.open < 1 || !canAnimate() || reducedMotion()) return;
    const play = el.animate([{ height: `${shown}px` }, { height: `${height}px` }], { duration: GROW_MS, easing: EASE });
    grow.current = play;
    // 按钮行贴着下边线一起走。
    foot.current?.animate([{ transform: `translateY(${shown - height}px)` }, { transform: "none" }], { duration: GROW_MS, easing: EASE });
    if (height > shown) {
      const started = performance.now();
      const kick = (time: number) => {
        now.current.kick = Math.max(0, 1 - (time - started) / KICK_MS);
        paint();
        if (now.current.kick && frame.current?.isConnected) requestAnimationFrame(kick);
      };
      requestAnimationFrame(kick);
    }
    // 在末尾写：按钮行也要留在视线里。
    const note = el.closest<HTMLElement>(".ef-note");
    if (note && height > shown && textareaRef.current?.selectionEnd === value.length) {
      play.finished.then(() => keepInView(note), () => {});
    }
  });
  useLayoutEffect(() => sync(value), [value]);

  // 展开，以及宽度变化时重画。
  const unfold = useEffectEvent(() => {
    const el = sheet.current!;
    const svg = frame.current!;
    const section = el.closest<HTMLElement>(".ef-note");
    const state = now.current;
    state.width = el.offsetWidth;
    state.height = el.offsetHeight;
    let timer: Animation | null = null;
    let request = 0;
    const settle = () => {
      state.open = 1;
      field.current?.style.removeProperty("transform");
      el.removeAttribute("data-folding");
      paint();
    };
    if (canAnimate() && !reducedMotion()) {
      section?.querySelector(":scope > .ef-fold-ghost")?.remove();
      el.setAttribute("data-folding", "");
      timer = el.animate([{ opacity: 1 }, { opacity: 1 }], { duration: FOLD_CURVE.ms, easing: FOLD_CURVE.css });
      const tick = () => {
        const progress = timer!.effect?.getComputedTiming().progress;
        if (progress === null || progress === undefined) return settle();
        state.open = progress;
        if (field.current) field.current.style.transform = `scaleY(${Math.max(0.001, progress)})`;
        paint();
        request = requestAnimationFrame(tick);
      };
      tick();
    } else settle();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
      const width = el.offsetWidth;
      if (width !== state.width) follow();
      state.width = width;
      state.height = el.offsetHeight;
      state.top = el.offsetTop;
      paint();
    }) : null;
    observer?.observe(el);
    return () => {
      cancelAnimationFrame(request);
      timer?.cancel();
      observer?.disconnect();
      const { width, height, top } = state;
      queueMicrotask(() => {
        if (svg.isConnected || !section?.isConnected || !width || !canAnimate() || reducedMotion()) return;
        foldAway(section, svg, width, height, top);
      });
    };
  });
  useLayoutEffect(() => unfold(), []);

  // 光标移动（方向键、点击、撤销）：夹头跟过去。
  const onSelect = useEffectEvent(() => {
    if (document.activeElement === textareaRef.current) follow();
  });
  useEffect(() => {
    const listen = () => onSelect();
    document.addEventListener("selectionchange", listen);
    return () => document.removeEventListener("selectionchange", listen);
  }, []);

  return (
    <div ref={sheet} className="ef-fold">
      <svg ref={frame} className="ef-fold-frame" aria-hidden="true" focusable="false" />
      <div ref={field} className="ef-fold-field">
        <div className="ef-fold-mirror" aria-hidden="true">
          <span ref={before} />
          <span ref={caret} />
          <span ref={after} />
        </div>
        <span ref={cell} className="ef-fold-cell" aria-hidden="true" />
        <textarea
          {...rest}
          ref={textareaRef}
          value={value}
          onCompositionStart={(e) => (e.currentTarget.dataset.composing = "true")}
          onCompositionEnd={(e) => {
            delete e.currentTarget.dataset.composing;
            strike(spot.current);
          }}
        />
        <span ref={machine} className="ef-fold-machine" aria-hidden="true">
          <span className="ef-fold-rails" />
          <span ref={head} className="ef-fold-head">
            <Jaw />
            <Jaw />
          </span>
        </span>
      </div>
      <div ref={foot} className="ef-fold-foot">
        {children}
      </div>
    </div>
  );
}
