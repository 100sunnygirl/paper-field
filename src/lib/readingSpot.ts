import { localReadingOpen, writeLocalReading } from "./localReadingDb";

/**
 * 每篇论文的阅读现场（第 8 版起存在文库数据库 paper_reading_spots，随备份走；
 * 文库打开前退回旧的本机 localStorage）：
 * - top：阅读滚动容器 .ef-read-scroll 的滚动位置
 * - section：离开时所在区段锚点（abstract / fulltext / ft-sec-N / note-*），
 *   重新打开时目录据此高亮
 * - fulltextOpen：解析全文折叠区是否展开
 * 坏数据（缺字段 / 类型不对）整条丢弃，不影响其他论文。
 */

export interface ReadingSpot {
  top: number;
  section: string;
  fulltextOpen: boolean;
  /** 记录时间（epoch ms）：只保留最近阅读的若干篇。 */
  at: number;
}

const KEY = "paper-field.reading-spot";
/** 旧 localStorage 路径的篇数上限（入库后不再裁剪）。 */
const SPOT_LIMIT = 50;

/** 文库打开后的内存表（数据库为准）；null 表示还在用旧的 localStorage。 */
let dbSpots: Record<string, ReadingSpot> | null = null;

function isSpot(value: unknown): value is ReadingSpot {
  if (!value || typeof value !== "object") return false;
  const spot = value as Partial<ReadingSpot>;
  return (
    typeof spot.top === "number" &&
    Number.isFinite(spot.top) &&
    spot.top >= 0 &&
    typeof spot.section === "string" &&
    spot.section.length > 0 &&
    typeof spot.fulltextOpen === "boolean" &&
    typeof spot.at === "number" &&
    Number.isFinite(spot.at)
  );
}

/** 读取全部阅读现场；localStorage 不可用或损坏时返回空表。 */
export function loadReadingSpots(): Record<string, ReadingSpot> {
  if (dbSpots && localReadingOpen()) return { ...dbSpots };
  return readLegacyReadingSpots();
}

/** 旧版 localStorage 里的全部现场（供第 8 版首次启动导入，不删除原键）。 */
export function readLegacyReadingSpots(): Record<string, ReadingSpot> {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(KEY);
    if (!raw) return {};
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== "object") return {};
    const spots: Record<string, ReadingSpot> = {};
    for (const [paperId, spot] of Object.entries(value as Record<string, unknown>)) {
      if (isSpot(spot)) spots[paperId] = spot;
    }
    return spots;
  } catch {
    return {};
  }
}

function persist(spots: Record<string, ReadingSpot>): void {
  try {
    if (typeof localStorage === "undefined") return;
    const ids = Object.keys(spots);
    if (ids.length) localStorage.setItem(KEY, JSON.stringify(spots));
    else localStorage.removeItem(KEY);
  } catch {
    // 存不下（隐私模式等）：本会话的现场仍由组件内存记忆。
  }
}

/** 文库打开时由 repo 调用：数据库里的现场成为唯一来源。坏行整条丢弃。 */
export function hydrateReadingSpots(
  rows: Array<{ paper_id: string; top: number; section: string; fulltext_open: number; at: number }>,
): void {
  const spots: Record<string, ReadingSpot> = {};
  for (const row of rows) {
    const spot = { top: Number(row.top), section: row.section, fulltextOpen: Boolean(row.fulltext_open), at: Number(row.at) };
    if (row.paper_id && isSpot(spot)) spots[row.paper_id] = spot;
  }
  dbSpots = spots;
}

/** 记录一篇论文的阅读现场。文库已打开时写数据库、不设上限；否则写旧 localStorage 并裁掉最久未读的条目。 */
export function saveReadingSpot(paperId: string, spot: ReadingSpot): void {
  if (!paperId || !isSpot(spot)) return;
  if (dbSpots && localReadingOpen()) {
    dbSpots[paperId] = spot;
    void writeLocalReading([
      {
        sql: `INSERT OR REPLACE INTO paper_reading_spots (paper_id, top, section, fulltext_open, at)
              SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM papers WHERE id = ?)`,
        params: [paperId, spot.top, spot.section, spot.fulltextOpen ? 1 : 0, spot.at, paperId],
      },
    ]);
    return;
  }
  const spots = readLegacyReadingSpots();
  spots[paperId] = spot;
  const ids = Object.keys(spots);
  if (ids.length > SPOT_LIMIT) {
    for (const id of ids.sort((a, b) => spots[a].at - spots[b].at).slice(0, ids.length - SPOT_LIMIT)) {
      delete spots[id];
    }
  }
  persist(spots);
}

/** 清掉一篇论文的现场（目前供测试与坏数据清理使用）。 */
export function clearReadingSpot(paperId: string): void {
  if (dbSpots && localReadingOpen()) {
    if (!(paperId in dbSpots)) return;
    delete dbSpots[paperId];
    void writeLocalReading([{ sql: "DELETE FROM paper_reading_spots WHERE paper_id = ?", params: [paperId] }]);
    return;
  }
  const spots = readLegacyReadingSpots();
  if (!(paperId in spots)) return;
  delete spots[paperId];
  persist(spots);
}
