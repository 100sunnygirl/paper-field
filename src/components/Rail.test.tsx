import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useField } from "../store";
import { repo } from "../lib/repo";
import { SIDEBAR_WIDTH, getSidebar, setSidebar } from "../lib/sidebarPrefs";
import type { Domain, DomainCensus, PaperListItem } from "../lib/types";
import { Rail } from "./Shell";

vi.mock("../lib/repo", () => ({ repo: { domainCensus: vi.fn() } }));

const domain = (id: string, name: string): Domain => ({
  id,
  name,
  code: id.toUpperCase(),
  summary: null,
  sortOrder: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
});
const row = (domainId: string, total: number, read: number) => ({ domainId, total, read }) as DomainCensus;
const setMode = vi.fn(async () => {});
const selectDomain = vi.fn(async () => {});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(repo.domainCensus).mockResolvedValue([row("a", 5, 2)]);
  useField.setState(useField.getInitialState(), true);
  useField.setState({
    mode: "field",
    domains: [domain("a", "多模态"), domain("b", "指令对齐")],
    selectedDomainId: "a",
    setMode,
    selectDomain,
  });
  setSidebar({ open: true, width: SIDEBAR_WIDTH.default, domainsFolded: false });
});

const button = (name: string) => screen.getByRole("button", { name });

describe("Rail · 展开的侧边栏", () => {
  it("行尾数字等于点进去会看到的篇数，没有论文的领域是 0", async () => {
    render(<Rail mode="field" open />);
    await waitFor(() => expect(button("多模态")).toHaveAccessibleDescription("5"));
    expect(button("指令对齐")).toHaveAccessibleDescription("0");
    expect(button("归档")).toHaveAccessibleDescription("2");
    expect(button("接下来读")).toHaveAccessibleDescription("3");
    expect(button("入库")).not.toHaveAttribute("aria-describedby");
  });

  it("入库的数字只数要动手的：核对标题、解析失败、没导进来", async () => {
    const paper = (id: string, extra: object) =>
      ({ id, title: id, readingStatus: "unread", pdfPath: `/x/${id}.pdf`, mineruStatus: "done", ...extra }) as PaperListItem;
    useField.setState({
      intake: [
        paper("ready", {}),
        paper("title", { fieldSources: { title: "file" } }),
        paper("both", { fieldSources: { title: "file" }, mineruStatus: "error" }),
        paper("failed", { mineruStatus: "error" }),
        paper("later", { mineruStatus: "error" }),
        paper("busy", { fieldSources: { title: "file" }, mineruStatus: "parsing" }),
      ],
      deferredParses: ["later"],
      importFailures: [{ path: "/x/bad.pdf", name: "bad.pdf", domainId: "a", message: "磁盘已满", at: 1 }],
    });
    render(<Rail mode="field" open />);
    await waitFor(() => expect(button("入库")).toHaveAccessibleDescription("4"));
  });

  it("读不到统计时照样能切换，只是没有数字", async () => {
    vi.mocked(repo.domainCensus).mockRejectedValue(new Error("no engine"));
    render(<Rail mode="field" open />);
    await act(async () => {});
    expect(button("归档")).not.toHaveAttribute("aria-describedby");
    fireEvent.click(button("指令对齐"));
    await waitFor(() => expect(selectDomain).toHaveBeenCalledWith("b"));
  });

  it("只在阅读页标出当前领域；在别的页点当前领域会回到阅读", async () => {
    const { rerender } = render(<Rail mode="field" open />);
    expect(button("多模态")).toHaveAttribute("aria-current", "true");
    useField.setState({ mode: "archive" });
    rerender(<Rail mode="archive" open />);
    expect(button("多模态")).not.toHaveAttribute("aria-current");
    fireEvent.click(button("多模态"));
    await waitFor(() => expect(setMode).toHaveBeenCalledWith("field"));
    expect(selectDomain).not.toHaveBeenCalled();
  });

  it("设置页有未保存修改时，点领域被离开确认拦下", async () => {
    useField.setState({ mode: "system" });
    render(<Rail mode="system" open />);
    fireEvent.click(button("指令对齐"));
    await act(async () => {});
    expect(setMode).toHaveBeenCalledWith("field");
    expect(selectDomain).not.toHaveBeenCalled();
  });

  it("领域列表可以收起，收起状态会记住", () => {
    render(<Rail mode="field" open />);
    fireEvent.click(button("收起领域列表"));
    expect(screen.queryByRole("list", { name: "研究领域" })).toBeNull();
    expect(getSidebar().domainsFolded).toBe(true);
    fireEvent.click(button("展开领域列表"));
    expect(within(screen.getByRole("list", { name: "研究领域" })).getAllByRole("button")).toHaveLength(2);
  });

  it("边线用方向键调宽度，不越界；双击回到默认", () => {
    render(<Rail mode="field" open />);
    const edge = screen.getByRole("separator", { name: "侧边栏宽度" });
    fireEvent.keyDown(edge, { key: "ArrowRight" });
    expect(edge).toHaveAttribute("aria-valuenow", String(SIDEBAR_WIDTH.default + 8));
    for (let i = 0; i < 20; i += 1) fireEvent.keyDown(edge, { key: "ArrowLeft" });
    expect(getSidebar().width).toBe(SIDEBAR_WIDTH.min);
    fireEvent.doubleClick(edge);
    expect(getSidebar().width).toBe(SIDEBAR_WIDTH.default);
  });
});

it("收起时只剩五个入口和展开按钮", () => {
  render(<Rail mode="field" open={false} />);
  expect(screen.getAllByRole("button").map((el) => el.getAttribute("aria-label") ?? el.querySelector("span")?.textContent)).toEqual([
    "阅读",
    "接下来读",
    "归档",
    "入库",
    "设置",
    "展开侧边栏",
  ]);
  expect(screen.queryByRole("separator")).toBeNull();
});
