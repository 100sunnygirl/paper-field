import { describe, expect, it } from "vitest";
import { foldFrame } from "./foldFrame";

const xs = (d: string) => [...d.matchAll(/[ML](-?[\d.]+) /g)].map((match) => Number(match[1]));

describe("foldFrame · 笔记编辑框的外框", () => {
  it("展平时两侧是直线、没有折痕阴影", () => {
    const frame = foldFrame(600, 200, 1);
    expect(new Set(xs(frame.face))).toEqual(new Set([0, 600]));
    expect(frame.shades.every((shade) => shade === 0)).toBe(true);
  });

  it("合拢时折痕向里收，四折首尾相接", () => {
    const frame = foldFrame(600, 200, 0);
    expect(new Set(xs(frame.face))).toEqual(new Set([0, 22, 578, 600]));
    expect(frame.pleats).toHaveLength(4);
    expect(frame.shades[0]).toBeGreaterThan(frame.shades[1]!);
  });

  it("多出一行时只有右下的粗角往外顶", () => {
    expect(foldFrame(600, 200, 1, 1).heavy).toContain("612.0 212.0");
    expect(foldFrame(600, 200, 1, 1).thin).toBe(foldFrame(600, 200, 1, 0).thin);
  });
});
