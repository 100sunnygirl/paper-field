import { log } from "./logger";
import type { FieldProviders, FieldSource, FieldSources, PaperDetail, PreparedMeta } from "./types";
import { isTauri } from "./util";
import { safeHttpUrl } from "./urls";

interface LookupAuthor {
  name: string;
  affiliation?: string | null;
}

interface LookupHit {
  title: string;
  abstract?: string | null;
  year?: number | null;
  venue?: string | null;
  doi?: string | null;
  arxivId?: string | null;
  pdfUrl?: string | null;
  authors?: LookupAuthor[];
  confidence?: number | null;
  providers?: FieldProviders;
}

export interface LookupNotice {
  source: string;
  code: string;
  message: string;
}

export interface LookupResult {
  meta: PreparedMeta | null;
  notices: LookupNotice[];
  openalexRemainingUsd: number | null;
  openalexLimitUsd: number | null;
  /** 查询本身没有完成（不是「没有查到」）。 */
  error?: string;
}

const EMPTY_LOOKUP: LookupResult = {
  meta: null,
  notices: [],
  openalexRemainingUsd: null,
  openalexLimitUsd: null,
};

function asNotices(value: unknown): LookupNotice[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const notice = item as Partial<LookupNotice>;
    if (!notice.message) return [];
    return [{ source: notice.source ?? "", code: notice.code ?? "", message: notice.message }];
  });
}

/**
 * 查文献库。`force`（刷新链接）跳过约一天的本地缓存。来源为「模型」的 DOI / arXiv / 年份
 * 不作为查询键：模型从正文引用里抓到的别人的 id 会把整篇论文的著录带偏。
 */
export async function lookupPaper(
  paper: Pick<PaperDetail, "title" | "arxivId" | "doi" | "year" | "authors"> & Partial<Pick<PaperDetail, "fieldSources">>,
  options: { force?: boolean } = {},
): Promise<LookupResult> {
  if (!isTauri()) return EMPTY_LOOKUP;
  const trusted = <T,>(field: "doi" | "arxivId" | "year", value: T): T | null =>
    paper.fieldSources?.[field] === "llm" ? null : value;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const outcome = await invoke<{
      hit?: LookupHit | null;
      notices?: LookupNotice[];
      openalexRemainingUsd?: number | null;
      openalexLimitUsd?: number | null;
      incomplete?: boolean;
    }>("lookup_paper", {
      arxivId: trusted("arxivId", paper.arxivId),
      doi: trusted("doi", paper.doi),
      title: paper.title,
      year: trusted("year", paper.year),
      authors: paper.authors.map((author) => author.name).filter((name) => name.trim()),
      force: options.force === true,
    });
    const hit = outcome?.hit;
    const meta = hit?.title?.trim()
      ? {
          title: hit.title.trim(),
          titleZh: null,
          abstract: hit.abstract?.trim() ?? "",
          year: typeof hit.year === "number" ? hit.year : null,
          venue: hit.venue?.trim() || null,
          doi: hit.doi?.trim() || null,
          arxivId: hit.arxivId?.trim() || null,
          authors: Array.isArray(hit.authors) ? hit.authors.filter((author) => author?.name?.trim()) : [],
          labs: [],
          codeOpenSource: "unknown" as const,
          codeURL: null,
          projectPage: null,
          pdfURL: safeHttpUrl(hit.pdfUrl),
          tags: [],
          confidence: typeof hit.confidence === "number" ? hit.confidence : undefined,
          fieldProviders: hit.providers ?? {},
        }
      : null;
    return {
      meta,
      notices: asNotices(outcome?.notices),
      openalexRemainingUsd: typeof outcome?.openalexRemainingUsd === "number" ? outcome.openalexRemainingUsd : null,
      openalexLimitUsd: typeof outcome?.openalexLimitUsd === "number" ? outcome.openalexLimitUsd : null,
      // 断网或来源暂时失败：没有命中不等于查不到。
      ...(outcome?.incomplete ? { error: "有文献库没有连上" } : {}),
    };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    log.warn("llm", "文献库查询失败，已跳过", error);
    return { ...EMPTY_LOOKUP, error };
  }
}

/** Only "unreachable" (a definite 404/410, or a malformed URL) may drop a link. */
export type Reach = "reachable" | "unreachable" | "unknown";

export async function verifyReachable(url: string): Promise<Reach> {
  const safe = safeHttpUrl(url);
  if (!safe) return "unreachable";
  if (!isTauri()) return "reachable";
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const reach = await invoke<Reach>("verify_url", { url: safe });
    if (reach === "unknown") log.info("llm", "链接暂时无法校验，已保留", safe);
    return reach;
  } catch (err) {
    log.warn("llm", "链接校验出错，已保留", err instanceof Error ? err.message : String(err));
    return "unknown";
  }
}

export function filledFrom(sources: FieldSources | undefined, source: FieldSource): string[] {
  if (!sources) return [];
  return Object.entries(sources)
    .filter(([, value]) => value === source)
    .map(([key]) => key);
}
