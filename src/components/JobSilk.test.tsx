import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { jobProgress } from "../lib/jobsView";
import { JobSilk } from "./JobSilk";

describe("运行中任务的进度", () => {
  it("有页进度才写百分比，没有就写第几步", () => {
    const pages = { done: 13, total: 30 };
    expect(jobProgress("mineruParse", "running", { stage: "parse", pages })).toMatchObject({ label: "43%", pages });
    expect(jobProgress("mineruParse", "running", { stage: "parse", pages: null })).toMatchObject({ label: "2/3", front: 0.5 });
    expect(jobProgress("mineruParse", "running", { stage: "parse", pages: { done: 0, total: 0 } }).label).toBe("2/3");
    expect(jobProgress("prepareMeta", "running").label).toBe("2/3");
  });

  it("一路只往前走，不满不写 100%", () => {
    const parse = (done: number) => jobProgress("mineruParse", "running", { stage: "parse", pages: { done, total: 300 } });
    const fronts = [
      jobProgress("mineruParse", "running", { stage: "submit", pages: null }),
      parse(0),
      parse(150),
      parse(300),
      jobProgress("mineruParse", "running", { stage: "fetch", pages: { done: 300, total: 300 } }),
    ].map((item) => item.front);
    expect(fronts).toEqual([...fronts].sort((a, b) => a - b));
    expect(parse(299).label).toBe("99%");
  });

  it("内容里的按钮不被进度条的语义吞掉；没有页进度时数字不念", () => {
    const { rerender } = render(
      <JobSilk progress={jobProgress("mineruParse", "running", { stage: "parse", pages: { done: 13, total: 30 } })}>
        <button type="button">论文</button>
      </JobSilk>,
    );
    expect(screen.getByRole("progressbar", { name: "解析页进度" })).toHaveAttribute("aria-valuenow", "13");
    expect(screen.getByRole("progressbar")).not.toContainElement(screen.getByRole("button", { name: "论文" }));
    rerender(<JobSilk progress={jobProgress("draftNotes", "running")}>论文</JobSilk>);
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getByText("2/3")).toHaveAttribute("aria-hidden", "true");
  });
});
