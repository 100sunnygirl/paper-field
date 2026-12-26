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
  heading = "升级前的数据库快照",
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
        每次数据库结构升级前自动生成并永久保留，不会随后续更新被清理。回滚前会先把当前数据库另存至恢复保护目录。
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
                {!compatible ? "（版本高于当前应用，需升级应用后才能恢复）" : ""}
              </span>
              <span style={{ display: "inline-flex", gap: 8, flexWrap: "wrap" }}>
                <Button
                  type="button"
                  size="sm"
                  disabled={busy}
                  aria-label={`定位快照 ${item.name}`}
                  onClick={run(() => revealPremigrateBackup(item.name))}
                >
                  定位文件
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={busy || !compatible}
                  title={!compatible ? "该快照版本高于当前应用支持范围，请先升级应用" : undefined}
                  aria-label={`回滚到 ${item.name}`}
                  onClick={run(async () => {
                    await restorePremigrateBackup(item);
                  })}
                >
                  回滚到此快照
                </Button>
                {allowDelete ? (
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy}
                    aria-label={`删除快照 ${item.name}`}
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
