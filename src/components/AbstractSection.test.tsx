import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { completeChat } from "../lib/settings";
import { useTranslations } from "../lib/translate";
import { AbstractSection } from "./AbstractSection";
import { strikeEnd, typingPace } from "./Typewriter";

const configured = vi.hoisted(() => ({ on: true }));
vi.mock("../lib/settings", async (original) => ({
  ...(await original<typeof import("../lib/settings")>()),
  hasUsableProvider: () => configured.on,
  completeChat: vi.fn(),
}));

const show = (abstract: string) =>
  render(<AbstractSection paperId="p1" abstract={abstract} changed={false} badge={null} onEdit={() => {}} />);

beforeEach(() => {
  configured.on = true;
  localStorage.clear();
  useTranslations.setState({ byPaper: {} });
  // 减少动态效果：jsdom 没有 Element.animate，走不带动画的那条路。
  window.matchMedia = (() => ({ matches: true })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollIntoView = () => {};
  // jsdom 不排版：没有字框，只验证文字逐步出现。
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});

it("still types character by character under reduced motion, can be skipped, and folds", async () => {
  vi.mocked(completeChat).mockResolvedValue('{"translation":"一段译文。"}');
  show("An abstract.");
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "翻译摘要" })));
  expect(document.querySelector(".ef-tw-pending")).toHaveTextContent("一段译文。");
  await waitFor(() => expect(document.querySelector(".ef-tw p > span")?.textContent).toMatch(/^一段?译?文?$/));
  fireEvent.click(screen.getByRole("button", { name: "直接显示" }));
  expect(screen.getByText("一段译文。")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "收起译文" }));
  expect(screen.queryByText("一段译文。")).toBeNull();
  expect(screen.getByText("An abstract.")).toBeVisible();
});

it("says what went wrong and can be tried again", async () => {
  vi.mocked(completeChat).mockRejectedValue(new Error("请求太频繁"));
  show("An abstract.");
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "翻译摘要" })));
  expect(screen.getByRole("alert")).toHaveTextContent("请求太频繁");
  expect(screen.getByRole("button", { name: "翻译摘要" })).toBeEnabled();
});

it("offers no translation for Chinese or missing abstracts", () => {
  const view = show("我们提出一种方法。");
  expect(screen.queryByRole("button", { name: "翻译摘要" })).toBeNull();
  view.unmount();
  show("");
  expect(screen.queryByRole("button", { name: "翻译摘要" })).toBeNull();
});

it("explains why it is unavailable without an AI service", () => {
  configured.on = false;
  show("An abstract.");
  expect(screen.getByRole("button", { name: "翻译摘要" })).toHaveAttribute("aria-disabled", "true");
});

it("keeps long abstracts within the time limit and never splits a character", () => {
  for (const length of [1, 80, 400, 3000]) {
    const { every, chars } = typingPace(length);
    expect((length / chars) * every).toBeLessThanOrEqual(16_001);
    expect(every).toBeGreaterThanOrEqual(47.9);
  }
  expect(strikeEnd("好。下一句", 0, 4)).toBe(2);
  expect(strikeEnd("𝑥y", 0, 1)).toBe(2);
});
