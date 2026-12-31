import { describe, expect, it } from "vitest";
import { DEFAULT_MINERU, type MineruSettingsV2 } from "./mineru";
import { mineruPreflight, parsePageRange } from "./mineruPreflight";

function settingsWith(patch: Partial<MineruSettingsV2>): MineruSettingsV2 {
  return { ...DEFAULT_MINERU, ...patch } as MineruSettingsV2;
}

describe("parsePageRange", () => {
  it("all 与空串按全部页（页数未知），写法有效", () => {
    expect(parsePageRange("all")).toEqual({ pages: null, valid: true });
    expect(parsePageRange("ALL")).toEqual({ pages: null, valid: true });
    expect(parsePageRange("  ")).toEqual({ pages: null, valid: true });
  });

  it("区间与单页混合求和；容忍空格", () => {
    expect(parsePageRange("1-3,5").pages).toBe(4);
    expect(parsePageRange("1 - 20").pages).toBe(20);
    expect(parsePageRange("7").pages).toBe(1);
    expect(parsePageRange("1-3, 8-10,12").pages).toBe(7);
  });

  it("非法写法 valid=false（页数不给猜测值）", () => {
    expect(parsePageRange("abc").valid).toBe(false);
    expect(parsePageRange("5-1").valid).toBe(false);
    expect(parsePageRange("1-3,,5").valid).toBe(false);
    expect(parsePageRange("第1-5页").valid).toBe(false);
  });
});

describe("mineruPreflight", () => {
  it("MinerU 官网 未启用：不报限额，也不给额度提示（本地 / SSH 无此约束）", () => {
    const view = mineruPreflight({ files: 5, settings: settingsWith({ pageRange: "1-300" }) });
    expect(view.apiInChain).toBe(false);
    expect(view.warnings).toEqual([]);
  });

  it("MinerU 官网 启用 + 页码范围超 200 页：标红并给选页建议", () => {
    const settings = settingsWith({ pageRange: "1-250", api: { ...DEFAULT_MINERU.api, hasToken: true } });
    const view = mineruPreflight({ files: 1, settings });
    expect(view.apiInChain).toBe(true);
    expect(view.pageRange.pages).toBe(250);
    expect(view.warnings.join("\n")).toContain("250 页");
    expect(view.warnings.join("\n")).toContain("最多 200 页");
    expect(view.warnings.join("\n")).toContain("缩小页码范围");
  });

  it("本批预计页数 = 文件数 × 每篇页数，超每天最多 1000 页给出警示", () => {
    const settings = settingsWith({ pageRange: "1-60", api: { ...DEFAULT_MINERU.api, hasToken: true } });
    const view = mineruPreflight({ files: 20, settings });
    expect(view.estPages).toBe(1200);
    expect(view.warnings.join("\n")).toContain("1200 页");
    expect(view.warnings.join("\n")).toContain("每天最多 1000 页");
  });

  it("页码范围 all：预计页数未知，不提醒", () => {
    const settings = settingsWith({ api: { ...DEFAULT_MINERU.api, hasToken: true } });
    const view = mineruPreflight({ files: 3, settings });
    expect(view.estPages).toBeNull();
    expect(view.warnings).toEqual([]);
  });

  it("写法无法解析：无论哪个源都提示写法问题", () => {
    const view = mineruPreflight({ files: 2, settings: settingsWith({ pageRange: "1..9" }) });
    expect(view.warnings.join("\n")).toContain("写法不对");
  });
});

describe("mineruPreflight · 单次指定解析服务", () => {
  const settings = settingsWith({ pageRange: "1-250", api: { ...DEFAULT_MINERU.api, hasToken: true } });
  it("指定本地或 SSH 时不套用 MinerU 官网 的限额", () => {
    for (const provider of ["local", "ssh"] as const) {
      const view = mineruPreflight({ files: 1, settings, provider });
      expect(view.apiInChain).toBe(false);
      expect(view.warnings).toEqual([]);
    }
  });
  it("指定 MinerU 官网 时照常提醒超限", () => {
    expect(mineruPreflight({ files: 1, settings, provider: "api" }).warnings).not.toEqual([]);
  });
});
