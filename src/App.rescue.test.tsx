// 文库打不开时的自救页：数据库文件不见了时给出备份，新建空文库必须由用户确认。
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ask } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => undefined) }));
vi.mock("./lib/repo", () => ({
  repo: {
    init: vi.fn(async () => {
      throw new Error("找不到文库的数据库文件，没有新建空文库。可以从下面的备份里恢复。");
    }),
  },
}));

import App from "./App";
import { repo } from "./lib/repo";
import { useField } from "./store";

const called = (cmd: string) => vi.mocked(invoke).mock.calls.filter(([name]) => name === cmd).length;

beforeEach(() => {
  // 几处同时动态导入时 vitest 偶尔给出真的 core 模块：让它也落到同一个替身上。
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: (cmd: string, args?: Record<string, unknown>) => invoke(cmd, args),
  };
  useField.setState(useField.getInitialState(), true);
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (cmd: string) => {
    if (cmd === "db_lost") return true;
    if (cmd === "restore_status") return { kind: "none" };
    if (cmd === "appdir_migration_notices") return [];
    if (cmd === "list_premigrate_backups") {
      const base = { fromVersion: null, toVersion: null, bytes: 1024, schemaVersion: 8 };
      return [{ ...base, name: "pre-restore-1750000000000", kind: "replaced", createdMs: 1750000000000, papers: 5 }];
    }
    return undefined;
  });
});

afterEach(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

it("列出能恢复的旧数据；确认之前不新建空文库", async () => {
  render(<App />);
  await screen.findByText(/没有新建空文库/);
  await screen.findByRole("button", { name: "恢复到 pre-restore-1750000000000" });
  const create = await screen.findByRole("button", { name: "新建空文库" });

  vi.mocked(ask).mockResolvedValueOnce(false);
  fireEvent.click(create);
  await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
  expect(called("db_start_new")).toBe(0);

  const opened = vi.mocked(repo.init).mock.calls.length;
  vi.mocked(ask).mockResolvedValueOnce(true);
  fireEvent.click(create);
  await waitFor(() => expect(vi.mocked(repo.init).mock.calls.length).toBe(opened + 1));
  expect(called("db_start_new")).toBe(1);
});
