import { readFileSync } from "node:fs";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { jobTaskState, leadTask, type TaskState } from "../lib/jobsView";
import { TaskGlyph } from "./TaskGlyph";

const css = readFileSync(`${process.cwd()}/src/styles/workstation.css`, "utf8");
const block = css.slice(css.indexOf("---- 任务状态小动画"), css.indexOf("/* ---- Shell ----"));

describe("任务状态小动画", () => {
  it("动画跟着任务所在的阶段走，没轮到的都是等待", () => {
    expect(jobTaskState("mineruParse", "queued", "parse")).toBe("wait");
    expect(jobTaskState("mineruParse", "running")).toBe("submit");
    expect(jobTaskState("mineruParse", "running", "parse")).toBe("parse");
    expect(jobTaskState("mineruParse", "running", "fetch")).toBe("save");
    expect(jobTaskState("prepareMeta", "running", "queue")).toBe("wait");
    expect(jobTaskState("prepareMeta", "running")).toBe("think");
    expect(jobTaskState("refreshLinks", "running")).toBe("search");
    expect(jobTaskState("draftNotes", "running", "apply")).toBe("save");
  });

  it("只放一个时先放在跑的，都在排队才放等待", () => {
    expect(leadTask(["wait", "parse", "think"])).toBe("parse");
    expect(leadTask(["wait", "wait"])).toBe("wait");
    expect(leadTask([])).toBeNull();
  });

  it("对读屏隐藏；换状态时重新开始", () => {
    const { container, rerender } = render(<TaskGlyph state="wait" />);
    const glyph = container.querySelector(".ef-glyph")!;
    const before = glyph.querySelector("svg");
    expect(glyph).toHaveAttribute("aria-hidden", "true");
    rerender(<TaskGlyph state="parse" />);
    expect(container.querySelector(".ef-glyph")).toBe(glyph);
    expect(glyph).toHaveAttribute("data-state", "parse");
    expect(glyph.querySelector("svg")).not.toBe(before);
  });

  it("每种状态的静止画面都不一样，用到的关键帧都有定义", () => {
    const states: TaskState[] = ["fill", "confirm", "wait", "submit", "parse", "save", "think", "search", "idle", "fail", "done"];
    const drawn = states.map((state) => render(<TaskGlyph state={state} />).container.querySelector("svg")!.innerHTML);
    expect(new Set(drawn).size).toBe(states.length);
    const used = [...block.matchAll(/\b(glyph-[a-z0-9-]+)(?= var|;)/g)].map((match) => match[1]!);
    expect(used.length).toBeGreaterThan(10);
    for (const name of used) expect(css, name).toContain(`@keyframes ${name} {`);
  });
});
