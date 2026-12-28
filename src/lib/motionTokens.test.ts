import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { MOTION, bezier, curvePeak, ratioSpring, readToken, stiffSpring, type MotionToken } from "./motionTokens";

// jsdom 没有 CSS.supports：按支持 linear() 的真实浏览器测弹簧，而不是测退路的贝塞尔。
vi.hoisted(() => {
  globalThis.CSS = { supports: () => true } as unknown as typeof CSS;
});

const css = readFileSync(`${process.cwd()}/src/styles/workstation.css`, "utf8");
const root = css.slice(css.indexOf(":root {"), css.indexOf("\n}\n"));
const tokens = Object.values(MOTION).flatMap((kind) => Object.values(kind) as MotionToken[]);

describe("动效 token", () => {
  it("样式表 :root 与登记表的默认值逐项一致", () => {
    for (const token of tokens) {
      expect(root, token.css).toContain(`  ${token.css}: ${token.value}${token.unit};`);
    }
    const names = new Set(tokens.map((token) => token.css));
    const declared = [...root.matchAll(/^ {2}(--pf-(?:menu|panel|toolbar|tip|section|list|toast|view|recede)-[a-z]+):/gm)].map(
      (match) => match[1]!,
    );
    expect(declared.filter((name) => !names.has(name))).toEqual([]);
  });

  it("readToken：样式表里的毫秒在 WebKit 读回秒，按单位换算", () => {
    for (const [css, expected] of [[".28s", 280], ["1.5s", 1500], ["360ms", 360], ["240", 240]] as const) {
      document.documentElement.style.setProperty("--pf-view-wipe", css);
      expect(readToken(MOTION.view.wipe), css).toBe(expected);
    }
    document.documentElement.style.removeProperty("--pf-view-wipe");
  });

  it("默认值落在滑杆范围内", () => {
    for (const { slider, value } of tokens) {
      if (!slider) continue;
      expect(value).toBeGreaterThanOrEqual(slider.min);
      expect(value).toBeLessThanOrEqual(slider.max);
    }
  });

  it("菜单曲线超出约 6.6%；滑杆两端是 0 与约 33%", () => {
    const over = (y1: number) => curvePeak(bezier(360, 0.2, y1, 0.35, 1)).over;
    expect(over(1.45)).toBeCloseTo(0.066, 2);
    expect(over(1)).toBeLessThan(0.001);
    expect(over(2.2)).toBeCloseTo(0.33, 1);
  });

  it("对话框弹簧在 180ms 落定、超出约 5.4%；临界阻尼不回弹，阻尼越小越久", () => {
    const panel = ratioSpring(0.68, 180);
    expect(panel.ms).toBeCloseTo(180, 5);
    expect(curvePeak(panel).over).toBeCloseTo(0.054, 2);
    expect(curvePeak(ratioSpring(1, 180)).over).toBeLessThan(0.001);
    expect(ratioSpring(0.4, 180).ms).toBeGreaterThan(180);
  });

  it("每条曲线都从 0 开始、停在 1", () => {
    for (const curve of [bezier(100, 0.22, 1, 0.36, 1), ratioSpring(0.35, 180), stiffSpring(600, 30), stiffSpring(600, 16, 2)]) {
      expect(curve.at(0)).toBeCloseTo(0, 3);
      expect(curve.at(1)).toBeCloseTo(1, 3);
    }
  });
});
