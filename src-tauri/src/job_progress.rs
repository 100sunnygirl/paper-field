//! 长操作的进度事件（`job://progress`）。系统选择框关掉、真正开始干活之后才发第一条，
//! 界面据此决定什么时候显示进度；取消选择时一条也不发。

use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

const EVENT: &str = "job://progress";
/// 文件很多很小时不必每个都通知界面。
const EMIT_EVERY: Duration = Duration::from_millis(100);

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobProgress {
    pub job: &'static str,
    /// 已完成 / 总数；total 为 0 表示这一步数不出来。
    pub done: usize,
    pub total: usize,
}

pub struct Reporter {
    app: AppHandle,
    job: &'static str,
    last: Option<Instant>,
}

impl Reporter {
    /// 位置已经选好：立即告诉界面开始了。
    pub fn begin(app: &AppHandle, job: &'static str) -> Self {
        let mut reporter = Self {
            app: app.clone(),
            job,
            last: None,
        };
        reporter.step(0, 0);
        reporter
    }

    pub fn step(&mut self, done: usize, total: usize) {
        let due = self.last.is_none_or(|at| at.elapsed() >= EMIT_EVERY);
        if !due && done != 0 && done != total {
            return;
        }
        self.last = Some(Instant::now());
        // 进度只是提示：发不出去不影响操作本身。
        let _ = self.app.emit(
            EVENT,
            JobProgress {
                job: self.job,
                done,
                total,
            },
        );
    }
}
