import { useCallback, useEffect, useState } from "react";
import { formatBytes } from "../lib/backup";
import {
  COPY_KIND_LABEL,
  deletePremigrateBackup,
  listPremigrateBackups,
  premigrateCompatible,
  premigrateVersionLabel,
  restorePremigrateBackup,
  revealPremigrateBackup,
  type CopyKind,
  type PremigrateItem,
} from "../lib/premigrate";
import { formatDate, isTauri } from "../lib/util";
import { Button } from "./ui";

const KIND_NOTE: Record<CopyKind, string> = {
  auto: "每天自动保存一份数据库，不含 PDF。只留最近几天，以及前几周、前几个月的。",
  upgrade: "每次升级前自动保存，不会自动清理。",
  replaced: "以前恢复或升级时换下来的数据。",
};

/**
 * 能换回来的数据库副本，按来历分组：支持定位文件、恢复到某一份（现在的库先移入
 * pre-restore 保护）与手动删除。换下来的旧数据在设置页另有列表，这里只在自救页出现。
 */
export function PremigrateList({
  allowDelete = true,
  kinds = ["auto", "upgrade"],
}: {
  allowDelete?: boolean;
  kinds?: CopyKind[];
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

  const groups = kinds
    .map((kind) => ({ kind, rows: (items ?? []).filter((item) => item.kind === kind) }))
    .filter((group) => group.rows.length > 0);
  if (!groups.length) return error ? <p role="status">读取备份列表失败：{error}</p> : null;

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
    <>
      {groups.map(({ kind, rows }) => (
    <div key={kind} className="pf-pre-restore pf-premigrate">
      <h4>{COPY_KIND_LABEL[kind]}</h4>
      <p className="ef-probe-line">{KIND_NOTE[kind]}</p>
      <ul>
        {rows.map((item) => {
          const compatible = premigrateCompatible(item);
          return (
            <li key={item.name}>
              <span>
                {kind === "upgrade" ? `${premigrateVersionLabel(item)} · ` : ""}
                {formatDate(new Date(item.createdMs).toISOString())}
                {item.papers !== null ? ` · ${item.papers} 篇` : ""} · {formatBytes(item.bytes)}
                {kind === "upgrade" && item === rows[0] ? "（最近一次升级）" : ""}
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
                {allowDelete && kind !== "replaced" ? (
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy}
                    aria-label={`删除备份 ${item.name}`}
                    onClick={run(async () => {
                      if (await deletePremigrateBackup(item, rows.length)) {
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
    </div>
      ))}
      {error ? <p role="status">操作失败：{error}</p> : null}
    </>
  );
}
