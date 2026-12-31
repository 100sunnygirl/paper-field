import { useState, useSyncExternalStore } from "react";
import { buildDiagnosticsReport, readAppVersion } from "../lib/diagnostics";
import { exportStamp } from "../lib/export";
import { clear, getEntries, getVersion, subscribe, type LogEntry, type LogLevel, type LogScope } from "../lib/logger";
import { isTauri, pad2 } from "../lib/util";
import { useField } from "../store";
import { ScrollArea } from "./ScrollArea";
import { detailsMotion } from "../lib/motion";
import { Button, Icon, Segmented, type Choice } from "./ui";

/** 级别过滤：错误 / 警告 / 信息 + 全部；关键词与模块筛选叠加。 */
type LogFilter = "all" | "error" | "warn" | "info";

const FILTERS: ReadonlyArray<Choice<LogFilter>> = [
  { value: "all", label: "全部" },
  { value: "error", label: "错误" },
  { value: "warn", label: "警告" },
  { value: "info", label: "信息" },
];

/** 模块的界面叫法；复制、保存与诊断包里仍是原来的英文代号。 */
const SCOPE_LABELS: Record<LogScope, string> = {
  app: "应用",
  store: "数据操作",
  llm: "AI 服务",
  mineru: "MinerU 解析",
  engine: "数据库",
  ui: "界面",
};

function formatStamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-- -- --:--:--";
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/** 导出为纯文本（复制 / 保存文件用）：最新在上，一行一条。 */
function asText(entries: LogEntry[]): string {
  return [...entries]
    .reverse()
    .map((e) => `${formatStamp(e.ts)} ${e.level.toUpperCase()} ${e.scope} ${e.message}${e.detail ? `：${e.detail}` : ""}`)
    .join("\n");
}

export function LogPanel({ focused = false }: { focused?: boolean }) {
  const setFlash = useField((s) => s.setFlash);
  const settings = useField((s) => s.settings);
  const mineru = useField((s) => s.mineru);
  const biblio = useField((s) => s.biblio);
  const [filter, setFilter] = useState<LogFilter>("all");
  const [scope, setScope] = useState<LogScope | "all">("all");
  const [keyword, setKeyword] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  // 两段式订阅：getSnapshot 返回版本号原始值（返回新数组会无限重渲染），列表另行读取。
  // 订阅本身就是为了版本号变化时触发重渲染，返回值无需接收。
  useSyncExternalStore(subscribe, getVersion);
  const all = getEntries();
  const q = keyword.trim().toLowerCase();
  const entries = [...all]
    .reverse()
    .filter(
      (e) =>
        (filter === "all" || e.level === (filter as LogLevel)) &&
        (scope === "all" || e.scope === scope) &&
        (!q || `${e.scope} ${SCOPE_LABELS[e.scope]} ${e.message}${e.detail ? `：${e.detail}` : ""}`.toLowerCase().includes(q)),
    );

  async function copyResults() {
    try {
      await navigator.clipboard.writeText(asText(entries));
      setFlash({ tone: "ok", text: `已复制 ${entries.length} 条日志。` });
    } catch {
      // 非安全上下文 / 无剪贴板权限时 clipboard 可能不可用：降级为提示即可。
      setFlash({ tone: "warn", text: "没有复制成功：无法使用剪贴板。" });
    }
  }

  async function saveToFile() {
    const name = `paper-field-log-${exportStamp(new Date())}.txt`;
    const content = asText(entries);
    try {
      if (isTauri()) {
        const { invoke } = await import("@tauri-apps/api/core");
        // 保存目录由系统对话框弹出；取消返回 null。
        const dir = await invoke<string | null>("export_files", {
          files: [{ relativePath: name, content }],
        });
        if (!dir) return;
        setFlash({ tone: "ok", text: `日志已保存到 ${dir}`, durationMs: 10_000 });
        return;
      }
      if (typeof URL.createObjectURL !== "function") {
        setFlash({ tone: "warn", text: "这里不能下载，请改用「复制」。" });
        return;
      }
      const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      URL.revokeObjectURL(url);
      setFlash({ tone: "ok", text: `日志已下载为 ${name}` });
    } catch (err) {
      setFlash({ tone: "warn", text: `保存日志失败：${err instanceof Error ? err.message : String(err)}` });
    }
  }

  /** 一键诊断包：版本 + 平台 + 去密钥设置摘要 + 最近日志，复制后可直接贴进 issue。 */
  async function copyDiagnostics() {
    try {
      const version = await readAppVersion();
      const report = buildDiagnosticsReport({
        version,
        platform: typeof navigator !== "undefined" ? navigator.platform : "未知",
        runtime: isTauri() ? "桌面版" : "浏览器预览",
        llm: settings,
        mineru,
        biblio,
        logs: all,
      });
      await navigator.clipboard.writeText(report);
      setFlash({ tone: "ok", text: "诊断信息已复制，不含密钥。" });
    } catch {
      setFlash({ tone: "warn", text: "没有复制成功：无法使用剪贴板。" });
    }
  }

  async function clearLogs() {
    setConfirmClear(false);
    await clear();
    setFlash({ tone: "ok", text: "日志已清空。" });
  }

  return (
    <article
      id="settings-logs"
      className={`page-block${focused ? " is-focused" : ""}`}
    >
      <header className="ef-block-head">
        <h3>日志</h3>
      </header>
      <div className="ef-set-list">
        <div className="ef-set-row">
          <b>反馈问题时附上这份信息</b>
          <Button type="button" onClick={() => void copyDiagnostics()}>
            复制诊断信息
          </Button>
        </div>
      </div>
      <details ref={detailsMotion} className="ef-metadata-details ef-log-details">
        <summary>
          <Icon name="right" />
          查看日志
        </summary>
        <div className="ef-log-body">
      <div className="ef-log-filters">
        <input
          type="search"
          value={keyword}
          placeholder="筛选日志"
          aria-label="日志关键词筛选"
          onChange={(e) => setKeyword(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setKeyword("");
          }}
        />
        <select aria-label="日志模块筛选" value={scope} onChange={(e) => setScope(e.target.value as LogScope | "all")}>
          <option value="all">全部模块</option>
          {(Object.keys(SCOPE_LABELS) as LogScope[]).map((key) => (
            <option key={key} value={key}>
              {SCOPE_LABELS[key]}
            </option>
          ))}
        </select>
        {/* 按总数的位数留宽（末尾 1.75em 是「/」与「 条」）：筛选时搜索框不变宽。 */}
        <span
          className="ef-log-count"
          style={{ minWidth: `calc(${String(all.length).length * 2}ch + 1.75em)` }}
        >
          {entries.length}/{all.length} 条
        </span>
      </div>
      <div className="ef-log-toolbar">
        <Segmented label="日志级别" value={filter} options={FILTERS} onChange={setFilter} />
        <span className="ef-log-actions">
          <Button type="button" size="sm" onClick={() => void copyResults()}>
            复制
          </Button>
          <Button type="button" size="sm" onClick={() => void saveToFile()}>
            存为文件
          </Button>
          {confirmClear ? (
            <Button type="button" size="sm" className="ef-btn-danger-solid" onClick={() => void clearLogs()}>
              确认清空
            </Button>
          ) : (
            <Button type="button" size="sm" variant="danger" onClick={() => setConfirmClear(true)}>
              清空…
            </Button>
          )}
        </span>
      </div>
      <ScrollArea className="ef-log-list" lane="list" role="log" aria-label="日志">
        {entries.length ? (
          entries.map((entry) => (
            <div key={entry.seq} className={`ef-log-row is-${entry.level}`}>
              <span className="ef-log-stamp">{formatStamp(entry.ts)}</span>
              <span className="ef-log-level">{entry.level.toUpperCase()}</span>
              <span className="ef-log-scope">{SCOPE_LABELS[entry.scope]}</span>
              <span className="ef-log-msg">
                {entry.message}
                {entry.detail ? `：${entry.detail}` : ""}
              </span>
            </div>
          ))
        ) : (
          <p className="ef-log-empty">{q || scope !== "all" || filter !== "all" ? "没有符合条件的日志" : "暂无日志"}</p>
        )}
      </ScrollArea>
        </div>
      </details>
    </article>
  );
}
