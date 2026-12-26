import type { Paper } from "./types";

/** 可以先改界面、再落库的论文字段：几乎总会成功，也都能改回来。 */
export type InstantPatch = Partial<
  Pick<Paper, "readingStatus" | "readAt" | "readingSince" | "codeOpenSource" | "tags" | "domainId">
>;
type InstantKey = keyof InstantPatch;

interface PendingField {
  value: unknown;
  /** 库里确认过的值：失败时退回到这里，而不是退回到另一个还没存成的值。 */
  saved: unknown;
  known: boolean;
  seq: number;
}

const pending = new Map<string, Map<InstantKey, PendingField>>();
const tails = new Map<string, Promise<void>>();
let nextSeq = 1;

export interface InstantEdit {
  /** 同一篇论文的写入排队：等前一次写完再写，后改的不会被先改的盖掉。 */
  turn: Promise<void>;
  saved: () => void;
  /** 返回要退回界面的字段；已被更新的修改接手的字段不退。 */
  failed: () => InstantPatch;
}

export function beginEdit(paperId: string, patch: InstantPatch, current: Paper | null | undefined): InstantEdit {
  const seq = nextSeq++;
  const fields = pending.get(paperId) ?? new Map<InstantKey, PendingField>();
  pending.set(paperId, fields);
  for (const key of Object.keys(patch) as InstantKey[]) {
    const before = fields.get(key);
    fields.set(key, {
      value: patch[key],
      saved: before ? before.saved : current?.[key],
      known: before ? before.known : Boolean(current),
      seq,
    });
  }
  const turn = tails.get(paperId) ?? Promise.resolve();
  let release = () => {};
  const done = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = turn.then(() => done);
  tails.set(paperId, tail);

  const settle = (ok: boolean): InstantPatch => {
    const back: Record<string, unknown> = {};
    for (const key of Object.keys(patch) as InstantKey[]) {
      const field = fields.get(key);
      if (!field) continue;
      if (field.seq !== seq) {
        if (ok) Object.assign(field, { saved: patch[key], known: true });
        continue;
      }
      if (!ok && field.known) back[key] = field.saved;
      fields.delete(key);
    }
    if (!fields.size && pending.get(paperId) === fields) pending.delete(paperId);
    if (tails.get(paperId) === tail) tails.delete(paperId);
    release();
    return back as InstantPatch;
  };
  return { turn, saved: () => void settle(true), failed: () => settle(false) };
}

/** 还没存完的修改盖在刚读出来的行上：后台刷新不会把界面短暂改回旧值。 */
export function pendingPatch(paperId: string): InstantPatch | null {
  const fields = pending.get(paperId);
  if (!fields?.size) return null;
  return Object.fromEntries([...fields].map(([key, field]) => [key, field.value])) as InstantPatch;
}

export const hasPendingEdits = (): boolean => pending.size > 0;
