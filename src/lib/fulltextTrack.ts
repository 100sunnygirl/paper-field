import type { FulltextHeading } from "./fulltext";
import type { TrackMark } from "./scrollTrack";

/** 解析全文挂到滚动轨道上的两类标记：检索命中与小节；悬停卡片的内容也在这里取。 */

const BEFORE = 30;
const AFTER = 44;
const LETTER = /[\p{L}\p{N}]/u;
/** 中日韩文字之间哪里都能断；其余文字只在词边界断。 */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

function splitsWord(text: string, index: number): boolean {
  const left = text[index - 1] ?? "";
  const right = text[index] ?? "";
  return LETTER.test(left) && LETTER.test(right) && !CJK.test(left) && !CJK.test(right);
}

/** 命中前后的上下文：约 30 / 44 字，在词边界截断，截断处加省略号。 */
export function matchExcerpt(text: string, start: number, end: number): { before: string; hit: string; after: string } {
  let from = Math.max(0, start - BEFORE);
  while (from > 0 && from < start && splitsWord(text, from)) from += 1;
  let to = Math.min(text.length, end + AFTER);
  while (to < text.length && to > end && splitsWord(text, to)) to -= 1;
  const tidy = (part: string) => part.replace(/\s+/g, " ");
  return {
    before: (from > 0 ? "…" : "") + tidy(text.slice(from, start)).replace(/^ /, ""),
    hit: tidy(text.slice(start, end)),
    after: tidy(text.slice(end, to)).replace(/ $/, "") + (to < text.length ? "…" : ""),
  };
}

function line(tag: string, className: string, ...content: (Node | string)[]): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...content);
  return node;
}

function placeOf(el: Element): string {
  if (el.closest("th")) return "表头";
  if (el.closest("td")) return "表格";
  if (el.closest("pre")) return "代码";
  if (el.closest("h1, h2, h3, h4, h5, h6")) return "小节标题";
  return "";
}

function matchCard(el: Element): Node {
  const block = el.closest("p, li, th, td, pre, h1, h2, h3, h4, h5, h6, blockquote") ?? el.parentElement ?? el;
  const range = document.createRange();
  range.setStart(block, 0);
  range.setEndBefore(el);
  const start = range.toString().length;
  const { before, hit, after } = matchExcerpt(block.textContent ?? "", start, start + (el.textContent ?? "").length);
  const card = document.createDocumentFragment();
  card.append(line("p", "", before, line("mark", "", hit), after));
  const place = placeOf(el);
  if (place) card.append(line("small", "", place));
  return card;
}

/** 小节的第一行正文；下一个标题之前没有正文就留空。 */
function firstLine(heading: Element | null): string {
  for (let node = heading?.nextElementSibling ?? null; node; node = node.nextElementSibling) {
    if (/^H[1-6]$/.test(node.tagName)) return "";
    const text = /^(P|UL|OL|BLOCKQUOTE)$/.test(node.tagName) ? (node.textContent ?? "").replace(/\s+/g, " ").trim() : "";
    if (text) return text.slice(0, 160);
  }
  return "";
}

export function fulltextMatchMarks(root: Element, current: number, onPick: (index: number) => void): TrackMark[] {
  return Array.from(root.querySelectorAll("mark.ef-ft-hit")).map((el, index) => ({
    el: () => el,
    card: () => matchCard(el),
    current: index === current,
    onPick: () => onPick(index),
  }));
}

export function fulltextLandmarks(root: Element, headings: FulltextHeading[]): TrackMark[] {
  return headings.map((heading) => {
    const el = () => root.querySelector(`#${heading.id}`);
    return {
      el,
      card: () => {
        const card = document.createDocumentFragment();
        card.append(line("strong", "", heading.text));
        const text = firstLine(el());
        if (text) card.append(line("p", "", text));
        return card;
      },
    };
  });
}
