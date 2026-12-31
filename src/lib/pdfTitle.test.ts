import { describe, expect, it } from "vitest";
import { guessTitle, type PageText } from "./pdfTitle";

const at = (text: string, size: number, y: number, horizontal = true): PageText => ({ text, size, y, horizontal });

describe("从 PDF 首页猜题名", () => {
  it("取上半页最大字号的几行，换行接成一句", () => {
    expect(
      guessTitle(
        [
          at("Published as a conference paper at ICLR 2024", 9, 760),
          at("Learning Transferable Visual Models", 17.2, 700),
          at("From Natural Language Supervision", 17.2, 679),
          at("Alec Radford", 11, 640),
          at("Abstract", 12, 600),
        ],
        792,
      ),
    ).toBe("Learning Transferable Visual Models From Natural Language Supervision");
  });

  it("跳过竖排的 arXiv 编号和比题名还大的页眉", () => {
    expect(
      guessTitle(
        [at("arXiv:2103.00020v1 [cs.CV] 26 Feb 2021", 20, 400, false), at("arXiv preprint", 24, 760), at("Visual Instruction Tuning", 17, 700)],
        792,
      ),
    ).toBe("Visual Instruction Tuning");
  });

  it("小型大写：首字母略大也接成完整的词", () => {
    expect(
      guessTitle([at("L", 17, 700), at("O", 17, 700), at("RA: ", 17, 700), at("A", 17, 700), at("DAPTATION OF MODELS", 13.8, 700)], 792),
    ).toBe("LORA: ADAPTATION OF MODELS");
  });

  it("中文题名", () => {
    expect(guessTitle([at("基于草图的图像检索综述", 18, 700), at("张三", 12, 660)], 842)).toBe("基于草图的图像检索综述");
  });

  it("扫描件没有文字时不猜", () => {
    expect(guessTitle([], 792)).toBeNull();
    expect(guessTitle([at("7", 30, 700)], 792)).toBeNull();
  });
});
