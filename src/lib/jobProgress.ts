import { isTauri } from "./util";

/** Rust `job_progress::JobProgress`：系统选择框关掉、真正开始干活后才有第一条。 */
export interface JobProgress {
  job: "export" | "backup" | "restore";
  done: number;
  /** 0 = 这一步数不出来。 */
  total: number;
}

/** 订阅某个长操作的进度；订阅不上时操作照常，只是没有进度显示。 */
export async function onJobProgress(job: JobProgress["job"], run: (progress: JobProgress) => void): Promise<() => void> {
  if (!isTauri()) return () => {};
  try {
    const { listen } = await import("@tauri-apps/api/event");
    return await listen<JobProgress>("job://progress", (event) => {
      if (event.payload.job === job) run(event.payload);
    });
  } catch {
    return () => {};
  }
}
