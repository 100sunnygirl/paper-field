import { describe, expect, it } from "vitest";
import { extractFulltextHeadings, highlightFulltextMatches } from "./fulltext";
import { fulltextLandmarks, fulltextMatchMarks, matchExcerpt } from "./fulltextTrack";

function text(node: Node): string {
  const host = document.createElement("div");
  host.append(node);
  return host.textContent ?? "";
}

describe("matchExcerpt", () => {
  it("英文在词边界截断并加省略号", () => {
    const source = `${"alpha ".repeat(20)}needle ${"omega ".repeat(20)}`;
    const at = source.indexOf("needle");
    const { before, hit, after } = matchExcerpt(source, at, at + 6);
    expect(hit).toBe("needle");
    expect(before).toMatch(/^…(alpha )+$/);
    expect(after).toMatch(/^( omega)+…$/);
  });
  it("中文没有空格也照样截断，短文本不加省略号", () => {
    const source = `${"前".repeat(60)}命中${"后".repeat(60)}`;
    const cut = matchExcerpt(source, 60, 62);
    expect(cut.before).toBe(`…${"前".repeat(30)}`);
    expect(cut.after).toBe(`${"后".repeat(44)}…`);
    expect(matchExcerpt("就这一句", 1, 2)).toEqual({ before: "就", hit: "这", after: "一句" });
  });
});

describe("轨道标记", () => {
  const root = document.createElement("div");
  root.innerHTML =
    '<h2 id="ft-sec-0">方法</h2><p>第一段讲注意力。</p><h2 id="ft-sec-1">结果</h2><table><thead><tr><th>注意力头数</th></tr></thead></table>';

  it("命中带上下文与位置，点选回传序号", () => {
    highlightFulltextMatches(root, "注意力", 1);
    const picked: number[] = [];
    const marks = fulltextMatchMarks(root, 1, (index) => picked.push(index));
    expect(marks.map((mark) => mark.current)).toEqual([false, true]);
    expect(text(marks[0].card())).toBe("第一段讲注意力。");
    expect(text(marks[1].card())).toBe("注意力头数表头");
    marks[1].onPick?.();
    expect(picked).toEqual([1]);
    highlightFulltextMatches(root, "");
  });

  it("小节卡片给标题和第一行正文，没有正文就只有标题", () => {
    const marks = fulltextLandmarks(root, extractFulltextHeadings("## 方法\n\n正文\n\n## 结果"));
    expect(text(marks[0].card())).toBe("方法第一段讲注意力。");
    expect(text(marks[1].card())).toBe("结果");
    expect(marks[1].el()?.id).toBe("ft-sec-1");
  });
});
