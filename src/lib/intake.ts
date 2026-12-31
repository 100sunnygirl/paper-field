import type { ImportFailureEntry } from "./importFailures";
import type { LlmJob, PaperListItem } from "./types";

/**
 * 入库页只回答一件事：刚收进来的论文，还有哪些没准备好、要我做什么。
 * 这里把未读论文分成要核对的、正在处理的、解析失败的、没有解析的四组；
 * 准备好的论文不出现在入库页，它们在「阅读」和「接下来读」里。
 */
export interface IntakeBoard {
  /** 标题仍是文件名、后台也没有在处理：要对照 PDF 首页核对。 */
  review: PaperListItem[];
  /** 解析或补全信息还在进行：等着就好。 */
  working: PaperListItem[];
  /** 解析失败，还没决定重试还是直接去读。 */
  failed: PaperListItem[];
  /** 没有提交过解析、取消了解析，或失败后选了直接去读：不催，但随时能解析。 */
  unparsed: PaperListItem[];
}

const PARSING = new Set(["queued", "submitted", "parsing"]);

export function activePaperJobs(jobs: LlmJob[]): Map<string, LlmJob> {
  const active = new Map<string, LlmJob>();
  for (const job of jobs) {
    if (job.status !== "queued" && job.status !== "running") continue;
    // 同一篇有几条作业时，显示正在跑的那条。
    if (active.get(job.paperId)?.status !== "running") active.set(job.paperId, job);
  }
  return active;
}

export function intakeBoard(items: PaperListItem[], jobs: LlmJob[], deferred: string[]): IntakeBoard {
  const active = activePaperJobs(jobs);
  const board: IntakeBoard = { review: [], working: [], failed: [], unparsed: [] };
  for (const paper of items) {
    if (active.has(paper.id) || PARSING.has(paper.mineruStatus ?? "")) {
      board.working.push(paper);
      continue;
    }
    if (paper.readingStatus === "read") continue;
    if (paper.fieldSources?.title === "file") board.review.push(paper);
    if (!paper.pdfPath) continue;
    if (paper.mineruStatus === "error" && !deferred.includes(paper.id)) board.failed.push(paper);
    else if (paper.mineruStatus !== "done") board.unparsed.push(paper);
  }
  return board;
}

/** 导航上的数字：只数要动手的——要核对的、解析失败的、没导进来的文件。一篇只数一次。 */
export function intakeTodo(board: IntakeBoard, importFailures: ImportFailureEntry[]): number {
  return new Set([...board.review, ...board.failed].map((paper) => paper.id)).size + importFailures.length;
}

/** 文件名像不像一个题名：至少三个单词，或四个以上汉字。像就先填上，不像就留空等人输入。 */
export function looksLikeTitle(name: string): boolean {
  const words = name.trim().split(/\s+/).filter((word) => /\p{L}{2,}/u.test(word));
  return words.length >= 3 || (name.match(/\p{Script=Han}/gu)?.length ?? 0) >= 4;
}
