import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useField } from "../store";
import { PersistBanner } from "./PersistBanner";

describe("PersistBanner", () => {
  it("存不进本机时一直在，附原因与导出入口；恢复后撤下", () => {
    const openSystemCard = vi.fn();
    useField.setState({ openSystemCard });
    const { rerender } = render(<PersistBanner reason={null} />);
    expect(screen.queryByRole("alert")).toBeNull();
    rerender(<PersistBanner reason="配额已满" />);
    expect(screen.getByRole("alert")).toHaveTextContent("改动没有存到本机。");
    expect(screen.getByRole("alert")).toHaveTextContent("配额已满");
    fireEvent.click(screen.getByRole("button", { name: "去导出" }));
    expect(openSystemCard).toHaveBeenCalledWith("export");
    rerender(<PersistBanner reason={null} />);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
