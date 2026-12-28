import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CardIntent, LabelIntent } from "./hoverIntent";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const tick = (ms: number) => vi.advanceTimersByTime(ms);

describe("标签", () => {
  const setup = () => new LabelIntent<string>(() => {});

  it("停够 500ms 才出现，换到另一个触发点重新计时：划过一排什么都不出", () => {
    const label = setup();
    for (const target of ["a", "b", "c", "d"]) {
      label.enter(target, "bar");
      tick(200);
    }
    expect(label.shown).toBeNull();
    tick(299);
    expect(label.shown).toBeNull();
    tick(1);
    expect(label.shown).toBe("d");
  });

  it("已显示时在组内立刻换过去，经过空隙不收", () => {
    const label = setup();
    label.enter("a", "bar");
    tick(500);
    label.gap();
    tick(1000);
    expect(label.shown).toBe("a");
    label.enter("b", "bar");
    expect(label.shown).toBe("b");
  });

  it("离开立即收起；400ms 内回到同组免等，过后或换一组都要重新等", () => {
    const label = setup();
    label.enter("a", "bar");
    tick(500);
    label.leave();
    expect(label.shown).toBeNull();
    tick(399);
    label.enter("b", "bar");
    expect(label.shown).toBe("b");
    label.leave();
    tick(400);
    label.enter("a", "bar");
    expect(label.shown).toBeNull();
    tick(500);
    label.enter("x", "other");
    expect(label.shown).toBeNull();
  });

  it("按下后收起，离开这个触发点之前不再出现", () => {
    const label = setup();
    label.enter("a", "bar");
    tick(500);
    label.press("a");
    label.enter("a", "bar");
    tick(2000);
    expect(label.shown).toBeNull();
    label.leave();
    label.enter("a", "bar");
    tick(500);
    expect(label.shown).toBe("a");
  });
});

describe("卡片", () => {
  it("700ms 打开；离开后 300ms 内回来就留着", () => {
    const card = new CardIntent<string>(() => {});
    card.enter("a");
    tick(699);
    expect(card.open).toBeNull();
    tick(1);
    expect(card.open).toBe("a");
    card.leave();
    tick(299);
    card.enterCard();
    tick(1000);
    expect(card.open).toBe("a");
    card.leave();
    tick(300);
    expect(card.open).toBeNull();
  });

  it("开着时快速划过另一个触发点不换，在它上面停住才换", () => {
    const show = vi.fn();
    const card = new CardIntent<string>(show);
    card.openNow("a");
    card.leave();
    card.enter("b");
    for (let x = 0; x < 200; x += 5) {
      card.move(x, 0);
      tick(10);
    }
    expect(card.open).toBe("a");
    tick(200);
    expect(card.open).toBe("b");
    // 就地换：中间没有收起过。
    expect(show.mock.calls).toEqual([["a"], ["b"]]);
  });

  it("触发点消失：等待取消，开着的收起", () => {
    const card = new CardIntent<string>(() => {});
    card.enter("a");
    card.forget("a");
    tick(1000);
    expect(card.open).toBeNull();
    card.openNow("a");
    card.forget("a");
    expect(card.open).toBeNull();
  });
});
