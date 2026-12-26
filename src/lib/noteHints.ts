import type { NoteKind } from "./types";

/**
 * 空笔记块的研究问题：作为编辑框占位文字出现，开写即消失，不在页面上常驻。
 */
export const NOTE_HINT_QUESTIONS: Record<NoteKind, string> = {
  summary: "用一句话概括：这篇论文解决了什么问题，答案是什么？",
  highlights: "哪些方法或结果让你眼前一亮？它为什么有效？",
  weaknesses: "实验没有覆盖哪些条件？结论有没有超出数据能支撑的范围？",
  implications: "它对你的研究有什么启发？哪些思路可以借到你的问题上？",
  remarks: "还想记点什么？引用、待查的文献、和谁讨论过，都行。",
};
