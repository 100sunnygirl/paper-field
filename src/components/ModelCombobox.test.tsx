import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { ModelCombobox, PickList } from "./ModelCombobox";

const OPTIONS = ["deepseek-chat", "deepseek-coder", "deepseek-reasoner"];

function Harness({ initial }: { initial: string }) {
  const [v, setV] = useState(initial);
  return (
    <>
      <ModelCombobox value={v} options={OPTIONS} onChange={setV} label="模型" />
      <output data-testid="v">{v}</output>
    </>
  );
}
const names = () => screen.getAllByRole("option").map((o) => o.textContent);

describe("ModelCombobox", () => {
  it("bug: with a model filled in, the toggle still lists every option", () => {
    render(<Harness initial="deepseek-chat" />);
    fireEvent.click(screen.getByRole("button", { name: "展开模型列表" }));
    expect(screen.getByRole("combobox")).toHaveAttribute("aria-expanded", "true");
    expect(names()).toEqual(OPTIONS);
    fireEvent.click(screen.getByRole("option", { name: "deepseek-reasoner" }));
    expect(screen.getByTestId("v")).toHaveTextContent("deepseek-reasoner");
    expect(screen.getByRole("combobox")).toHaveAttribute("aria-expanded", "false");
  });
  it("ArrowDown on a filled input also lists every option, starting at the current one", () => {
    render(<Harness initial="deepseek-coder" />);
    const box = screen.getByRole("combobox");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(names()).toEqual(OPTIONS);
    expect(box.getAttribute("aria-activedescendant")).toBe(screen.getByRole("option", { name: "deepseek-coder" }).id);
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(screen.getByTestId("v")).toHaveTextContent("deepseek-reasoner");
  });
  it("typing filters; Escape closes; a custom id is kept as typed", () => {
    render(<Harness initial="" />);
    const box = screen.getByRole("combobox");
    fireEvent.change(box, { target: { value: "reas" } });
    expect(names()).toEqual(["deepseek-reasoner"]);
    fireEvent.keyDown(box, { key: "Escape" });
    expect(box).toHaveAttribute("aria-expanded", "false");
    fireEvent.change(box, { target: { value: "my-custom-model" } });
    expect(box).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByTestId("v")).toHaveTextContent("my-custom-model");
  });
  it("custom id: opening highlights nothing and Enter keeps the typed value", () => {
    render(<Harness initial="my-custom-model" />);
    const box = screen.getByRole("combobox");
    fireEvent.click(screen.getByRole("button", { name: "展开模型列表" }));
    expect(names()).toEqual(OPTIONS);
    expect(box).not.toHaveAttribute("aria-activedescendant");
    fireEvent.keyDown(box, { key: "Enter" });
    expect(screen.getByTestId("v")).toHaveTextContent("my-custom-model");
  });
  it("closes when the option list changes", () => {
    const { rerender } = render(<ModelCombobox value="" options={OPTIONS} onChange={() => {}} label="模型" />);
    fireEvent.click(screen.getByRole("button", { name: "展开模型列表" }));
    expect(screen.getByRole("combobox")).toHaveAttribute("aria-expanded", "true");
    rerender(<ModelCombobox value="" options={["x", ...OPTIONS]} onChange={() => {}} label="模型" />);
    expect(screen.getByRole("combobox")).toHaveAttribute("aria-expanded", "false");
  });
});

describe("ModelCombobox · 没有匹配的候选", () => {
  it("说明会按输入的名称使用，输入保留", () => {
    render(<Harness initial="" />);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "my-own-model" } });
    expect(screen.getByText("没有匹配的候选，将使用你输入的名称")).toHaveAttribute("role", "status");
    expect(screen.getByTestId("v")).toHaveTextContent("my-own-model");
  });
});

describe("PickList", () => {
  const items = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `d-${i}`, name: `领域${i}` }));
  function renderList(count: number, onPick = vi.fn()) {
    render(
      <PickList
        label="选择领域"
        searchLabel="搜索领域"
        items={items(count)}
        value="d-1"
        textOf={(item) => item.name}
        onPick={onPick}
        render={(item) => item.name}
        viewClassName=""
        itemClassName=""
      />,
    );
    return onPick;
  }

  it("短列表：没有搜索框，焦点在列表上，方向键移动、空格或回车选中", () => {
    const onPick = renderList(3);
    const list = screen.getByRole("listbox", { name: "选择领域" });
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(list).toHaveFocus();
    expect(screen.getByRole("option", { name: "领域1" })).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(list, { key: "ArrowDown" });
    expect(list).toHaveAttribute("aria-activedescendant", screen.getByRole("option", { name: "领域2" }).id);
    fireEvent.keyDown(list, { key: "ArrowDown" });
    fireEvent.keyDown(list, { key: " " });
    expect(onPick).toHaveBeenLastCalledWith(expect.objectContaining({ id: "d-0" }));
    fireEvent.keyDown(list, { key: "End" });
    fireEvent.keyDown(list, { key: "Enter" });
    expect(onPick).toHaveBeenLastCalledWith(expect.objectContaining({ id: "d-2" }));
  });

  it("长列表：顶上有搜索框，没搜到时说明，搜到后回车选中", () => {
    const onPick = renderList(12);
    const search = screen.getByRole("combobox", { name: "搜索领域" });
    expect(search).toHaveFocus();
    fireEvent.change(search, { target: { value: "不存在" } });
    expect(screen.getByRole("status")).toHaveTextContent("没有找到「不存在」");
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.change(search, { target: { value: "领域7" } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: "d-7" }));
  });
});
