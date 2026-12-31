import type { BatchStep } from "./engine";
import { localReadingOpen, writeLocalReading } from "./localReadingDb";

/**
 * 「接下来读」个人短队列：与入库页的技术解析队列分开展示，
 * 只记论文 id（标题等从当前列表取，论文被删时自然消失）。
 * 第 8 版起存在文库数据库 read_next（随备份走）；文库打开前退回旧的本机 localStorage。
 */

const KEY = "paper-field.read-next";
/** 队列上限：个人阅读安排是短队列，超过按最旧移出。 */
export const READ_NEXT_LIMIT = 20;

/** 文库打开后的内存队列（数据库为准）；null 表示还在用旧的 localStorage。 */
let dbQueue: string[] | null = null;

/** 旧版 localStorage 里的队列（供第 8 版首次启动导入，不删除原键）。 */
export function readLegacyReadNext(): string[] {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(KEY);
    if (!raw) return [];
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) return [];
    return value.filter((id): id is string => typeof id === "string" && Boolean(id));
  } catch {
    return [];
  }
}

/** 文库打开时由 repo 调用：按 sort_order 排好的队列成为唯一来源。 */
export function hydrateReadNext(rows: Array<{ paper_id: string }>): void {
  dbQueue = rows.map((row) => row.paper_id).filter(Boolean);
}

export function readNextList(): string[] {
  if (dbQueue && localReadingOpen()) return [...dbQueue];
  return readLegacyReadNext();
}

/** 整个队列按新顺序写回：一个事务里先清空再按位置插入（只插库里还在的论文）。 */
function persist(ids: string[]): void {
  if (dbQueue && localReadingOpen()) {
    dbQueue = [...ids];
    const steps: BatchStep[] = [{ sql: "DELETE FROM read_next" }];
    ids.forEach((id, index) => {
      steps.push({
        sql: "INSERT OR REPLACE INTO read_next (paper_id, sort_order) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM papers WHERE id = ?)",
        params: [id, index, id],
      });
    });
    void writeLocalReading(steps);
    return;
  }
  try {
    if (typeof localStorage === "undefined") return;
    if (ids.length) localStorage.setItem(KEY, JSON.stringify(ids));
    else localStorage.removeItem(KEY);
  } catch {
    // 存不下（隐私模式等）：本次会话内存态仍可用。
  }
}

/**
 * 队列里还要读的部分：已读的不算。它们的记录留着，撤销「标为已读」时回到队列；
 * 用户下次改动队列时才真正去掉（下面几个函数的 isLive）。
 */
type IsLive = (paperId: string) => boolean;
const everything: IsLive = () => true;

/** 加入队列（已存在保持原位，不重复加入）；返回新队列。 */
export function readNextAdd(paperId: string, isLive: IsLive = everything): string[] {
  if (!paperId) return readNextList();
  const current = readNextList().filter(isLive);
  if (current.includes(paperId)) return current;
  const ids = [...current, paperId].slice(-READ_NEXT_LIMIT);
  persist(ids);
  return ids;
}

/** 移出队列；返回新队列。 */
export function readNextRemove(paperId: string): string[] {
  const ids = readNextList().filter((id) => id !== paperId);
  persist(ids);
  return ids;
}

/** 调整顺序：to = top / up / down；非法移动原样返回。 */
export function readNextMove(paperId: string, to: "top" | "up" | "down", isLive: IsLive = everything): string[] {
  const ids = readNextList().filter(isLive);
  const at = ids.indexOf(paperId);
  if (at < 0) return ids;
  const target = to === "top" ? 0 : to === "up" ? at - 1 : at + 1;
  if (target < 0 || target >= ids.length || target === at) return ids;
  const next = [...ids];
  next.splice(at, 1);
  next.splice(target, 0, paperId);
  persist(next);
  return next;
}
