import { describe, expect, it } from "vitest";
import { NOTE_KINDS } from "./types";
import { NOTE_HINT_QUESTIONS } from "./noteHints";

describe("noteHints · 空笔记块的研究问题", () => {
  it("五块各有一条提示问题，键覆盖全部 NoteKind", () => {
    expect(Object.keys(NOTE_HINT_QUESTIONS).sort()).toEqual([...NOTE_KINDS].sort());
    for (const kind of NOTE_KINDS) {
      expect(NOTE_HINT_QUESTIONS[kind].length).toBeGreaterThan(4);
    }
  });
});
