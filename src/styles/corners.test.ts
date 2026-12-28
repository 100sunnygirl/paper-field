import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(`${process.cwd()}/src/styles/workstation.css`, "utf8");

describe("直角", () => {
  it("圆角 token 为 0，样式里只有状态圆点可以写 50%", () => {
    expect(css).toMatch(/--pf-radius: 0px;/);
    expect(css).toMatch(/--pf-radius-card: 0px;/);
    const literal = [...css.matchAll(/border-radius:\s*([^;}]+)/g)]
      .map((match) => match[1]!.trim())
      // inherit 只是沿用容器的圆角（滚动区投影层这样写），不引入数值。
      .filter((value) => !value.includes("var(--pf-radius") && value !== "0" && value !== "50%" && value !== "inherit");
    expect(literal).toEqual([]);
  });
});
