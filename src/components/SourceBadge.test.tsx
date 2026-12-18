import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SourceBadge } from "./ui";

const detail = { fieldLabel: "年份", preparedAt: null, confidence: null };

afterEach(() => vi.restoreAllMocks());

it("removes its document listeners when the source disappears while open", () => {
  const add = vi.spyOn(document, "addEventListener");
  const remove = vi.spyOn(document, "removeEventListener");
  const { rerender } = render(<SourceBadge source="api" detail={detail} />);
  fireEvent.click(screen.getByRole("button"));
  const listener = add.mock.calls.find(([type]) => type === "mousedown")?.[1];
  expect(listener).toBeTypeOf("function");
  rerender(<SourceBadge source={null} detail={detail} />);
  expect(remove).toHaveBeenCalledWith("mousedown", listener);
});
