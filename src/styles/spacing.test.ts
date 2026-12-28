import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(`${process.cwd()}/src/styles/workstation.css`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

const STEPS = [4, 8, 12, 16, 20, 24, 32, 48];

/** 光学对齐与给箭头、复选框让位的距离，由控件尺寸算出，不在阶梯上。 */
const OPTICAL = [
  "padding-right: 28px !important",
  "padding: 0 5px",
  "margin-left: -5px",
  "margin-left: -28px",
  "margin-left: -6px",
  "margin-left: 88px",
  "margin-block: -6px",
  "padding: 0 calc(var(--pf-note-outdent) + 52px) 0 0",
  "margin: var(--pf-space-1) 0 0 28px",
  "margin: 0 var(--pf-set-pad) var(--pf-space-3) calc(var(--pf-set-pad) + 28px)",
  "margin: calc(-1 * var(--pf-space-2)) var(--pf-set-pad) var(--pf-space-4) calc(var(--pf-set-pad) + 28px)",
];

describe("间距", () => {
  it("阶梯是 4px 网格上的八档", () => {
    const tokens = [...css.matchAll(/--pf-space-(\d+): (\d+)px;/g)].map((match) => [Number(match[1]), Number(match[2])]);
    expect(tokens.map(([, px]) => px)).toEqual(STEPS);
    for (const [step, px] of tokens) expect(px).toBe(step! * 4);
  });

  it("margin / padding / gap 不写阶梯以外的数值", () => {
    const loose = [...css.matchAll(/(?<![\w-])((?:scroll-)?(?:margin|padding|gap|row-gap|column-gap)(?:-[a-z]+)*):\s*([^;}]+)/g)]
      .filter((match) => !match[1]!.startsWith("scroll-"))
      .map((match) => `${match[1]}: ${match[2]!.trim()}`)
      .filter((rule) => [...rule.matchAll(/(\d+(?:\.\d+)?)px/g)].some((px) => Number(px[1]) > 2 && !STEPS.includes(Number(px[1]))))
      .filter((rule) => !OPTICAL.includes(rule));
    expect(loose).toEqual([]);
  });
});
