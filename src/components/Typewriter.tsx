import { Fragment, useEffect, useLayoutEffect, useRef } from "react";
import { reducedMotion } from "../lib/motion";

/** 两次敲击的最短间隔：再快就看不出是一个一个敲的。 */
const STRIKE_MS = 48;
/** 敲完整段的时间上限（不含换行和标点的停顿）：更长的摘要一次敲几个字。 */
const TYPING_MS = 16_000;
const RETURN_MS = 300;
const GROW_MS = 320;
const PAUSE_MS = 180;
/** 压印的余韵：最近这几个字还在由浓变淡。 */
const INK_MS = 460;
const INKS = 12;
const EASE = "cubic-bezier(.23, 1, .32, 1)";

/** 每次敲几个字、隔多久敲一次。 */
export function typingPace(length: number): { every: number; chars: number } {
  const perChar = Math.min(STRIKE_MS, TYPING_MS / Math.max(1, length));
  const chars = Math.max(1, Math.ceil(STRIKE_MS / perChar - 0.001));
  return { every: perChar * chars, chars };
}

/** 从 from 起这一次敲到哪里：停在标点和换行上，不拆开代理对。 */
export function strikeEnd(text: string, from: number, chars: number): number {
  let end = from;
  for (let i = 0; i < chars && end < text.length; i += 1) {
    const char = String.fromCodePoint(text.codePointAt(end)!);
    end += char.length;
    if (/[。！？；\n]/.test(char)) break;
  }
  return end;
}

/** 夹头：斜切的黑块，咬合面是黄色的。下面那个由样式翻转。 */
function Jaw() {
  return (
    <svg className="ef-tw-jaw" width="22" height="8" viewBox="0 0 22 8" focusable="false">
      <g data-tw="jaw">
        <path d="M0 0H22V3L17 8H5L0 3Z" fill="var(--pf-ink)" />
        <path d="M7 5.5H15V8H7Z" fill="var(--pf-signal)" />
      </g>
    </svg>
  );
}

/**
 * 把一段文字逐字打出来：两条细轨夹住当前这一行，上下两个夹头沿轨走。
 * text 为 null 时还在等：夹头来回走，位置留一行；文字到手后从停住的地方回到行首开打：
 * 夹头走到字的位置，上下一合，字从压扁弹成正文的样子，底下的黄格随即褪掉；
 * 到行尾时夹头回到左边，细轨下移一行。
 *
 * 全文一开始就排好版，没打到的部分只是看不见，所以打字时下面的内容不动。
 * typed 为真（打完、跳过、以前译过）时直接是全文。系统减少动态效果时仍然逐字出现，
 * 只去掉滑动、夹合和压印。
 */
export function Typewriter({ text, typed, onTyped }: { text: string | null; typed: boolean; onTyped: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const shown = useRef<HTMLSpanElement>(null);
  const pending = useRef<HTMLSpanElement>(null);
  const finish = useRef(onTyped);
  useEffect(() => {
    finish.current = onTyped;
  });

  useLayoutEffect(() => {
    if (typed) return;
    const calm = reducedMotion();
    const box = root.current!;
    const part = <T extends Element = HTMLElement>(name: string) => box.querySelector<T>(`[data-tw="${name}"]`)!;
    const head = part("head");
    if (text === null) {
      head.style.transform = "translateX(12px)";
      if (calm) return;
      const sweep = head.animate([{ transform: "translateX(12px)" }, { transform: `translateX(${box.clientWidth - 12}px)` }], {
        duration: 2400,
        easing: "cubic-bezier(.45, 0, .55, 1)",
        direction: "alternate",
        iterations: Infinity,
      });
      return () => {
        // 停在此刻的位置，接下来从这里走。
        head.style.transitionDuration = "0ms";
        head.style.transform = getComputedStyle(head).transform;
        sweep.cancel();
      };
    }

    const row = parseFloat(getComputedStyle(box.querySelector("p")!).lineHeight);
    // 从一行长到全文的高度：下面的内容滑下去，不是跳下去。
    if (!calm) box.animate([{ height: `${row}px` }, { height: `${box.offsetHeight}px` }], { duration: GROW_MS, easing: EASE });
    const machine = part("machine");
    const before = shown.current!;
    const after = pending.current!;
    const rails = part("rails");
    const jaws = [...box.querySelectorAll<SVGGElement>('[data-tw="jaw"]')];
    const inks = [...box.querySelectorAll<HTMLElement>(".ef-tw-ink")];
    const cells = [...box.querySelectorAll<HTMLElement>(".ef-tw-cell")];
    const pace = typingPace(text.length);
    let index = 0;
    let strikes = 0;
    let line: number | null = null;
    // 只用动画帧给的时间，第一帧起算。
    let due: number | null = null;
    let frame = 0;
    let leaving: Animation | null = null;

    /** 接下来这几个字要落在哪里（它们已经排好版，只是看不见）；换行符没有宽度，返回 null。 */
    const locate = (length: number): { left: number; right: number; top: number; height: number } | null => {
      const range = document.createRange();
      const node = after.firstChild!;
      range.setStart(node, 0);
      range.setEnd(node, length);
      const rects = [...range.getClientRects()].filter((rect) => rect.width > 0);
      const last = rects[rects.length - 1];
      if (!last) return null;
      const origin = box.getBoundingClientRect();
      // 一次敲的几个字跨行时，只落在最后一行。
      const same = rects.filter((rect) => Math.abs(rect.top - last.top) < 2);
      return { left: same[0]!.left - origin.left, right: last.right - origin.left, top: last.top - origin.top, height: last.height };
    };

    const step = (now: number) => {
      const end = strikeEnd(text, index, pace.chars);
      const struck = text.slice(index, end);
      const at = locate(struck.length);
      const returning = at !== null && (line === null || Math.abs(at.top - line) > 2);
      if (at) {
        const travel = returning ? RETURN_MS : Math.min(pace.every, 70);
        machine.style.transitionDuration = `${travel}ms`;
        head.style.transitionDuration = `${travel}ms`;
        machine.style.transform = `translateY(${at.top + (at.height - row) / 2}px)`;
        head.style.transform = `translateX(${(at.left + at.right) / 2}px)`;
        line = at.top;
      }
      if (returning) {
        // 夹头先到行首，下一次再压字。
        due = now + RETURN_MS;
        return;
      }
      index = end;
      before.textContent = text.slice(0, index);
      after.textContent = text.slice(index);
      strikes += 1;
      if (at && struck.trim() && !calm) {
        const cell = cells[strikes % INKS]!;
        const ink = inks[strikes % INKS]!;
        for (const layer of [cell, ink]) {
          layer.style.left = `${at.left}px`;
          layer.style.top = `${at.top}px`;
          layer.style.width = `${at.right - at.left}px`;
          layer.style.height = layer.style.lineHeight = `${at.height}px`;
        }
        ink.textContent = struck;
        cell.animate([{ opacity: 1 }, { opacity: 0 }], 260);
        ink.animate(
          [
            { opacity: 1, transform: "scale(1.5, .35)" },
            { opacity: 1, transform: "scale(1, 1.15)", offset: 0.25, easing: EASE },
            { opacity: 1, transform: "none", offset: 0.5 },
            { opacity: 0, transform: "none" },
          ],
          INK_MS,
        );
        for (const jaw of jaws) {
          jaw.animate([{ transform: "none" }, { transform: "translateY(4px)", offset: 0.35 }, { transform: "none" }], { duration: 120, easing: EASE });
        }
      }
      // 标签页在后台时 rAF 会停：回来接着打，不补敲落下的那些。
      due = Math.max(due! + pace.every + (/[。！？；\n]/.test(struck.at(-1)!) ? PAUSE_MS : 0), now);
    };

    const tick = (now: number) => {
      due ??= now + GROW_MS;
      if (now >= due) {
        if (index >= text.length) {
          if (calm) {
            finish.current();
            return;
          }
          // 收场：等最后一个字的墨收干，夹头和细轨沿来路退回左端。
          const out: KeyframeAnimationOptions = { duration: RETURN_MS, delay: INK_MS - pace.every, easing: EASE, fill: "forwards" };
          head.animate([{ transform: "translateX(0)", opacity: 0 }], out);
          leaving = rails.animate([{ transform: "none" }, { transform: "scaleX(0)" }], out);
          leaving.onfinish = () => finish.current();
          return;
        }
        step(now);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      if (leaving) leaving.onfinish = null;
      // 打到一半切走：再回来时直接看全文，不从头打。
      if (index > 0) finish.current();
    };
  }, [text, typed]);

  return (
    <div ref={root} className={`ef-tw${typed ? "" : text === null ? " is-waiting" : " is-typing"}`} aria-hidden={text === null || undefined}>
      {/* key：打字时文字节点由上面直接改，结束后换一份新的，React 不接着改旧节点。 */}
      {typed ? (
        <p key="text">{text}</p>
      ) : text === null ? (
        <p key="waiting">{"\u00a0"}</p>
      ) : (
        <p key="typing">
          <span ref={shown} />
          <span ref={pending} className="ef-tw-pending">
            {text}
          </span>
        </p>
      )}
      {typed ? null : (
        <span aria-hidden="true">
          {Array.from({ length: INKS }, (_, i) => (
            <Fragment key={i}>
              <span className="ef-tw-cell" />
              <span className="ef-tw-ink" />
            </Fragment>
          ))}
          <span className="ef-tw-machine" data-tw="machine">
            <span className="ef-tw-rails" data-tw="rails" />
            <span className="ef-tw-head" data-tw="head">
              <Jaw />
              <Jaw />
            </span>
          </span>
        </span>
      )}
    </div>
  );
}
