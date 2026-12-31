import { useEffect, useState, type ReactNode } from "react";
import type { TrashedPaper } from "../lib/repo";
import { formatDate } from "../lib/util";
import { useField } from "../store";
import { useSection } from "./motion";
import { Button } from "./ui";

type TrashedDomain = { id: string; name: string; code: string; deletedAt: string; papers: number; daysLeft: number };

/** 回收站里的一行：一个领域，或同一次删除的一篇 / 一批论文。 */
interface TrashRow {
  key: string;
  name: string;
  code?: string;
  meta: string;
  deletedAt: string;
  restoreLabel: string;
  restore: () => Promise<void>;
  purge: () => Promise<void>;
  /** 一批删了几篇时，可以展开逐篇恢复。 */
  papers?: TrashedPaper[];
}

/**
 * 回收站：删掉的论文和领域在这里留 30 天，恢复时笔记、作者与解析全文一并找回。
 * 快照存在数据库 app_meta 里（随库备份）。彻底删除走两步确认，文库里的 PDF 副本一起清掉。
 */
export function TrashCard() {
  const section = useSection();
  const listTrashedDomains = useField((s) => s.listTrashedDomains);
  const restoreTrashedDomain = useField((s) => s.restoreTrashedDomain);
  const purgeTrashedDomain = useField((s) => s.purgeTrashedDomain);
  const listTrashedPapers = useField((s) => s.listTrashedPapers);
  const restoreTrashedPapers = useField((s) => s.restoreTrashedPapers);
  const purgeTrashedPapers = useField((s) => s.purgeTrashedPapers);
  // 每次写库 stats 都会换新：在别处撤销了删除，这里跟着更新。
  const stats = useField((s) => s.stats);
  const [domains, setDomains] = useState<TrashedDomain[]>([]);
  const [papers, setPapers] = useState<TrashedPaper[]>([]);
  const [failed, setFailed] = useState(false);
  const [version, setVersion] = useState(0);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [confirmPurge, setConfirmPurge] = useState<string | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    Promise.all([listTrashedDomains(), listTrashedPapers()])
      .then(([domainRows, paperRows]) => {
        if (!alive) return;
        setDomains(domainRows);
        setPapers(paperRows);
        setFailed(false);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [listTrashedDomains, listTrashedPapers, stats, version]);

  async function run(key: string, work: () => Promise<void>, failure: string) {
    if (busyKey) return;
    setBusyKey(key);
    setError(null);
    try {
      await work();
      setConfirmPurge(null);
      setVersion((n) => n + 1);
    } catch {
      setError(failure);
    } finally {
      setBusyKey(null);
    }
  }

  const batches = new Map<string, TrashedPaper[]>();
  for (const paper of papers) batches.set(paper.deletedAt, [...(batches.get(paper.deletedAt) ?? []), paper]);
  const rows: TrashRow[] = [
    ...domains.map((row) => ({
      key: `domain:${row.id}`,
      name: row.name,
      code: row.code,
      meta: `领域 · ${row.papers} 篇论文 · 删除于 ${formatDate(row.deletedAt)} · 剩 ${row.daysLeft} 天`,
      deletedAt: row.deletedAt,
      restoreLabel: "恢复领域",
      restore: () => restoreTrashedDomain(row.id),
      purge: () => purgeTrashedDomain(row.id),
    })),
    ...[...batches].map(([deletedAt, batch]) => {
      const ids = batch.map((paper) => paper.id);
      const first = batch[0]!;
      const many = batch.length > 1;
      return {
        key: `papers:${deletedAt}`,
        name: many ? `${first.title} 等 ${batch.length} 篇` : first.title,
        meta: `${many ? "一起删除的论文" : `论文 · ${first.domainName}`} · 删除于 ${formatDate(deletedAt)} · 剩 ${first.daysLeft} 天`,
        deletedAt,
        restoreLabel: many ? `全部恢复` : "恢复论文",
        restore: () => restoreTrashedPapers(ids),
        purge: () => purgeTrashedPapers(ids),
        ...(many ? { papers: batch } : {}),
      };
    }),
  ].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));

  if (!failed && !rows.length) return null;

  const purgeActions = (row: TrashRow): ReactNode =>
    confirmPurge === row.key ? (
      <>
        <span className="ef-trash-warn">删除后不能恢复，文库里的 PDF 副本一起清掉。</span>
        <Button
          type="button"
          size="sm"
          variant="danger"
          busy={busyKey === row.key}
          onClick={() => void run(row.key, row.purge, "彻底删除失败，请重试。")}
        >
          确认彻底删除
        </Button>
        <Button type="button" size="sm" variant="text" onClick={() => setConfirmPurge(null)}>
          取消
        </Button>
      </>
    ) : (
      <>
        {row.papers ? (
          <Button
            type="button"
            size="sm"
            variant="text"
            aria-expanded={opened === row.key}
            onClick={() => setOpened(opened === row.key ? null : row.key)}
          >
            {opened === row.key ? "收起" : "逐篇查看"}
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="primary"
          busy={busyKey === row.key}
          onClick={() => void run(row.key, row.restore, "恢复失败，请重试或查看运行日志。")}
        >
          {row.restoreLabel}
        </Button>
        <Button type="button" size="sm" variant="text" onClick={() => setConfirmPurge(row.key)}>
          彻底删除…
        </Button>
      </>
    );

  return (
    <article id="settings-domain-trash" className="page-block">
      <header className="ef-block-head">
        <h3>回收站</h3>
      </header>
      {failed ? (
        <p ref={section} className="ef-probe-line">读取回收站失败。</p>
      ) : (
        <ul className="ef-trash-list">
          {rows.map((row) => (
            <li key={row.key}>
              <span className="ef-trash-main">
                <strong>{row.name}</strong>
                {row.code ? <small className="mono">{row.code}</small> : null}
              </span>
              <span className="ef-trash-meta">{row.meta}</span>
              <span className="ef-trash-actions">{purgeActions(row)}</span>
              {row.papers && opened === row.key ? (
                <ul className="ef-trash-papers" aria-label={row.name}>
                  {row.papers.map((paper) => (
                    <li key={paper.id}>
                      <span>{paper.title}</span>
                      <small>{paper.domainName}</small>
                      <Button
                        type="button"
                        size="sm"
                        aria-label={`恢复 ${paper.title}`}
                        busy={busyKey === paper.id}
                        onClick={() => void run(paper.id, () => restoreTrashedPapers([paper.id]), "恢复失败，请重试或查看运行日志。")}
                      >
                        恢复
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {error ? <p ref={section} className="ef-error">{error}</p> : null}
    </article>
  );
}
