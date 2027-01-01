import { useEffect, useLayoutEffect, useRef } from "react";
import { reducedMotion } from "../lib/motion";

/** 两次敲击的最短间隔；字多时一次敲出几个字，而不是敲得看不清。 */
const STRIKE_MS = 32;
/** 敲完整段的时间上限（不含换行和标点的停顿）：长摘要不让人干等。 */
const TYPING_MS = 10_000;
const RETURN_MS = 190;
const GROW_MS = 280;
const PAUSE_MS = 110;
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

/** 导轨、齿条和打印头。位置由 Typewriter 写在元素上。 */
function Machine() {
  return (
    <span className="ef-tw-machine">
      <span className="ef-tw-rail" />
      <span className="ef-tw-head">
        <i className="ef-tw-pin" />
        <i className="ef-tw-body" />
      </span>
    </span>
  );
}

/**
 * 把一段文字逐字打出来。text 为 null 时还在等：打印头沿导轨来回走，位置留一行；
 * 文字到手后从停住的地方回到行首开打：打印头沿导轨走到字的位置、撞针上抬、字先印成墨块
 * 再显出来；到行尾时打印头回到左边，导轨下移一行。
 *
 * 全文一开始就排好版，没打到的部分只是看不见，所以打字时下面的内容不动。
 * typed 为真（打完、跳过、以前译过）或系统减少动态效果时直接是全文。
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
    if (reducedMotion()) {
      if (text !== null) finish.current();
      return;
    }
    const box = root.current!;
    const head = box.querySelector<HTMLElement>(".ef-tw-head")!;
    if (text === null) {
      head.style.transform = "";
      const sweep = head.animate([{ transform: "translateX(15px)" }, { transform: `translateX(${box.clientWidth - 15}px)` }], {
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
    // 从一行长到全文的高度：下面的内容滑下去，不是跳下去。
    const body = getComputedStyle(box.querySelector("p")!);
    const line1 = parseFloat(body.lineHeight);
    box.animate([{ height: `${line1}px` }, { height: `${box.offsetHeight}px` }], { duration: GROW_MS, easing: EASE });
    // 导轨原地不动（与样式里等待时的位置一致），等第一个字。
    const machine = box.querySelector<HTMLElement>(".ef-tw-machine")!;
    machine.style.transform = `translateY(${line1 - 0.27 * parseFloat(body.fontSize)}px)`;
    const before = shown.current!;
    const after = pending.current!;
    const rail = box.querySelector<HTMLElement>(".ef-tw-rail")!;
    const pin = box.querySelector<HTMLElement>(".ef-tw-pin")!;
    const plate = box.querySelector<HTMLElement>(".ef-tw-plate")!;
    const pace = typingPace(text.length);
    let index = 0;
    let line: number | null = null;
    let due = performance.now() + GROW_MS;
    let frame = 0;
    let leaving: Animation | null = null;

    /** 刚打出的字所在的位置；换行符没有宽度，返回 null。 */
    const locate = (from: number, to: number): { left: number; right: number; top: number; height: number } | null => {
      const range = document.createRange();
      const node = before.firstChild!;
      range.setStart(node, from);
      range.setEnd(node, to);
      const rects = [...range.getClientRects()].filter((rect) => rect.width > 0);
      const last = rects[rects.length - 1];
      if (!last) return null;
      const origin = box.getBoundingClientRect();
      // 一次敲的几个字跨行时，只落在最后一行。
      const row = rects.filter((rect) => Math.abs(rect.top - last.top) < 2);
      return { left: row[0]!.left - origin.left, right: last.right - origin.left, top: last.top - origin.top, height: last.height };
    };

    const strike = (now: number) => {
      const from = index;
      index = strikeEnd(text, from, pace.chars);
      before.textContent = text.slice(0, index);
      after.textContent = text.slice(index);
      const at = locate(from, index);
      let wait = pace.every;
      if (at) {
        const returning = line === null || Math.abs(at.top - line) > 2;
        const travel = returning ? RETURN_MS : Math.min(pace.every, 60);
        line = at.top;
        machine.style.transitionDuration = `${travel}ms`;
        head.style.transitionDuration = `${travel}ms`;
        machine.style.transform = `translateY(${at.top + at.height}px)`;
        head.style.transform = `translateX(${(at.left + at.right) / 2}px)`;
        const delay = returning ? RETURN_MS : 0;
        wait += delay;
        plate.style.transform = `translate(${at.left}px, ${at.top}px)`;
        plate.style.width = `${at.right - at.left}px`;
        plate.style.height = `${at.height}px`;
        plate.animate([{ opacity: 1 }, { opacity: 1, offset: 0.25 }, { opacity: 0 }], { duration: 150, delay, easing: EASE, fill: "backwards" });
        pin.animate([{ transform: "none" }, { transform: "translateY(-5px)", offset: 0.3 }, { transform: "none" }], { duration: 90, delay, easing: EASE });
      }
      if (/[。！？；\n]/.test(text[index - 1] ?? "")) wait += PAUSE_MS;
      // 标签页在后台时 rAF 会停：回来接着打，不补敲落下的那些。
      due = Math.max(due + wait, now);
    };

    const tick = (now: number) => {
      if (now >= due) {
        if (index >= text.length) {
          // 收场沿来路：打印头回左端，导轨跟着收回去。
          const out: KeyframeAnimationOptions = { duration: RETURN_MS, easing: EASE, fill: "forwards" };
          head.animate([{ transform: "translateX(0)", opacity: 0 }], out);
          leaving = rail.animate([{ transform: "scaleX(0)" }], out);
          leaving.onfinish = () => finish.current();
          return;
        }
        strike(now);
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
          <span className="ef-tw-plate" />
          <Machine />
        </span>
      )}
    </div>
  );
}
