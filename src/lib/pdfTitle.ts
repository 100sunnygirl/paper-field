/** 首页上的一段文字：内容、字号、基线位置（PDF 坐标，y 向上）、是否横排。 */
export interface PageText {
  text: string;
  size: number;
  y: number;
  horizontal: boolean;
}

/** 期刊页眉、预印本编号这类比题名更大也不是题名。 */
const NOT_TITLE = /^(?:arxiv\b|doi\b|https?:|vol(?:ume|\.)|proceedings of|journal of|contents lists)/i;

/**
 * 从首页猜题名：上半页里字号最大的那几行横排文字连起来。
 * 只是先填好等人对照首页确认，拿不准就返回 null。
 */
export function guessTitle(items: PageText[], pageHeight: number): string | null {
  const upper = items.filter((item) => item.horizontal && item.text.trim() && item.y > pageHeight * 0.45);
  const sizes = [...new Set(upper.map((item) => Math.round(item.size * 2) / 2))].sort((a, b) => b - a);
  for (const size of sizes.slice(0, 3)) {
    // 小型大写的题名首字母略大，差一成半以内算同一行题名。
    const lines = upper.filter((item) => item.size <= size + 0.5 && item.size >= size * 0.78);
    const top = lines.findIndex((item) => Math.abs(item.size - size) <= 0.5);
    const picked: string[] = [];
    let lastY = lines[top]?.y ?? 0;
    for (const item of lines.slice(top)) {
      if (Math.abs(lastY - item.y) > size * 2) break;
      picked.push(Math.abs(lastY - item.y) > size * 0.6 && picked.length ? ` ${item.text}` : item.text);
      lastY = item.y;
    }
    const title = picked
      .join("")
      .replace(/(\p{L})-\s+(?=\p{Ll})/gu, "$1-")
      .replace(/\s+/g, " ")
      .replace(/[*†‡§]+$/, "")
      .trim();
    const letters = title.match(/\p{L}/gu)?.length ?? 0;
    const words = title.split(" ").length;
    const han = title.match(/\p{Script=Han}/gu)?.length ?? 0;
    if (title.length <= 300 && letters >= 8 - Math.min(han, 4) && (words >= 2 || han >= 4) && !NOT_TITLE.test(title)) return title;
  }
  return null;
}
