import { afterEach, describe, expect, it, vi } from "vitest";
import { attachScrollTracks, easeLength, groupMarks, hiddenEdges, syncWideBlocks, thumbLength } from "./scrollTrack";

describe("thumbLength", () => {
  it("内容只比视口高一点时封顶在轨道的 40%", () => {
    expect(thumbLength(768, 800, 762)).toBeCloseTo(762 * 0.4);
  });
  it("中段按可见比例，极长内容不短于 32px", () => {
    expect(thumbLength(500, 2000, 494)).toBeCloseTo(123.5);
    expect(thumbLength(500, 50_000, 494)).toBe(32);
  });
  it("轨道很短时不会超出轨道", () => {
    expect(thumbLength(30, 300, 24)).toBe(24);
    expect(thumbLength(0, 0, 0)).toBe(0);
  });
});

describe("easeLength", () => {
  it("朝目标收敛并最终落在目标上", () => {
    let length = 200;
    for (let i = 0; i < 60; i += 1) length = easeLength(length, 60, 1 / 60);
    expect(length).toBe(60);
    expect(easeLength(200, 60, 1 / 60)).toBeCloseTo(200 - 140 * (1 - Math.exp(-14 / 60)));
  });
});

describe("hiddenEdges", () => {
  it("开头只剩下面，中间两边都有，末尾只剩上面", () => {
    expect(hiddenEdges(0, 500)).toEqual([false, true]);
    expect(hiddenEdges(200, 500)).toEqual([true, true]);
    expect(hiddenEdges(499.5, 500)).toEqual([true, false]);
  });
  it("不溢出时两边都没有", () => {
    expect(hiddenEdges(0, 0)).toEqual([false, false]);
    expect(hiddenEdges(0, 1)).toEqual([false, false]);
  });
});

describe("groupMarks", () => {
  it("挨得太近的合并，且不会把一整串连成一组", () => {
    expect(groupMarks([3, 5, 20, 21, 27], 6)).toEqual([[0, 1], [2, 3], [4]]);
    expect(groupMarks([0, 4, 8, 12], 6)).toEqual([[0, 1], [2, 3]]);
    expect(groupMarks([], 6)).toEqual([]);
  });
});

describe("挂载", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("没有 ResizeObserver 的环境什么都不做", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    const root = document.createElement("div");
    const view = document.createElement("div");
    root.append(view);
    attachScrollTracks(root, view)();
    expect(root.children).toHaveLength(1);
  });

  it("细条对读屏隐藏、不可聚焦，卸载后不留痕迹；表格只包一次", () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const root = document.createElement("div");
    const view = document.createElement("div");
    root.append(view);
    document.body.append(root);
    const detach = attachScrollTracks(root, view, { axis: "both" });
    const bars = root.querySelectorAll(".ef-scroll-bar");
    expect(bars).toHaveLength(2);
    bars.forEach((bar) => {
      expect(bar).toHaveAttribute("aria-hidden", "true");
      expect(bar).not.toHaveAttribute("tabindex");
    });
    detach();
    expect(root.children).toHaveLength(1);

    view.innerHTML = "<table><tbody><tr><td>1</td></tr></tbody></table><pre>x</pre>";
    syncWideBlocks(view);
    syncWideBlocks(view);
    expect(view.querySelectorAll(".ef-md-wide")).toHaveLength(2);
    expect(view.querySelectorAll(".ef-scroll-bar")).toHaveLength(2);
    root.remove();
    syncWideBlocks(null);
  });
});
