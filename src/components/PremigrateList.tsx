import { useCallback, useEffect, useState } from "react";
import { formatBytes } from "../lib/backup";
import {
  deletePremigrateBackup,
  listPremigrateBackups,
  premigrateCompatible,
  premigrateVersionLabel,
  restorePremigrateBackup,
  revealPremigrateBackup,
  type PremigrateItem,
} from "../lib/premigrate";
import { formatDate, isTauri } from "../lib/util";
import { Button } from "./ui";

/**
 * 每次数据库版本升级前自动保留的快照清单（默认永久保留，绝不自动静默删除）。
 * 支持定位文件、回滚到此快照（当前库先移入 pre-restore 保护）与手动删除。
 */
export function PremigrateList({
  allowDelete = true,
  heading = "升级前的备份",
}: {
  allowDelete?: boolean;
  heading?: string;
}) {
  const [items, setItems] = useState<PremigrateItem[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    try {
      setItems(await listPremigrateBackups());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    if (isTauri()) void refresh();
  }, [refresh]);

  if (!items || items.length === 0) return null;
  const newestName = items[0]?.name;

  const run = (fn: () => Promise<void>) => async () => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pf-pre-restore pf-premigrate">
      <h4>{heading}</h4>
      <p className="ef-probe-line">
        每次升级前自动保存，不会自动清理。
      </p>
      <ul>
        {items.map((item) => {
          const compatible = premigrateCompatible(item);
          return (
            <li key={item.name}>
              <span>
                {premigrateVersionLabel(item)} · {formatDate(new Date(item.createdMs).toISOString())}
                {item.papers !== null ? ` · ${item.papers} 篇` : ""} · {formatBytes(item.bytes)}
                {item.name === newestName ? "（最近一次升级）" : ""}
                {!compatible ? "（需要先更新应用）" : ""}
              </span>
              <span style={{ display: "inline-flex", gap: 8, flexWrap: "wrap" }}>
                <Button
                  type="button"
                  size="sm"
                  disabled={busy}
                  aria-label={`打开所在文件夹 ${item.name}`}
                  onClick={run(() => revealPremigrateBackup(item.name))}
                >
                  打开所在文件夹
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={busy || !compatible}
                  aria-label={`恢复到 ${item.name}`}
                  onClick={run(async () => {
                    await restorePremigrateBackup(item);
                  })}
                >
                  恢复到这一份
                </Button>
                {allowDelete ? (
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy}
                    aria-label={`删除备份 ${item.name}`}
                    onClick={run(async () => {
                      if (await deletePremigrateBackup(item, items.length)) {
                        await refresh();
                      }
                    })}
                  >
                    删除
                  </Button>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
      {error ? <p role="status">操作失败：{error}</p> : null}
    </div>
  );
}
