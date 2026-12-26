import { beforeEach, describe, expect, it } from "vitest";
import {
  browserExportFilename,
  browserMultiExportFilename,
  buildBibtexExport,
  buildDomainExport,
  buildJsonExport,
  buildMergedMarkdownExport,
  DEFAULT_EXPORT_CONTENT,
  paperBibtex,
  type PaperFieldJsonExport,
} from "./export";
import { resetCorrections, saveCorrection } from "./parseCorrections";
import { readNextAdd } from "./readNext";
import { saveReadingSpot } from "./readingSpot";
import { SCHEMA_VERSION } from "./schema";
import type { Domain, PaperDetail } from "./types";

function makeDomain(overrides: Partial<Domain> = {}): Domain {
  return {
    id: "domain-1",
    name: "多模态",
    code: "MM-01",
    summary: "领域简介",
    sortOrder: 1,
    createdAt: "2024-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makePaper(overrides: Partial<PaperDetail> = {}): PaperDetail {
  const id = overrides.id ?? "paper-0001";
  return {
    id,
    domainId: "domain-1",
    title: "Sample Paper",
    titleZh: null,
    abstract: "An abstract.",
    year: 2023,
    venue: "NeurIPS",
    doi: "10.1/sample",
    arxivId: null,
    pdfUrl: null,
    pdfPath: null,
    codeUrl: null,
    codeOpenSource: "open",
    projectPage: null,
    readingStatus: "read",
    readAt: "2024-01-02T00:00:00.000Z",
    llmPreparedAt: null,
    notesDraftedByLlm: false,
    userNotesTouched: false,
    userMetaTouched: false,
    mineruStatus: null,
    mineruParseId: null,
    mineruDocRef: null,
    mineruError: null,
    mineruParseIds: [],
    mineruProvider: null,
    mineruCredFingerprint: null,
    tags: ["tag-a"],
    labs: [{ name: "Liu Lab", institution: "UW-Madison" }],
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    authors: [
      { id: "au-1", name: "Haotian Liu", nameZh: null, affiliation: "UW-Madison", lab: "Liu Lab", homepage: null, orcid: null, order: 0, isCorresponding: true },
    ],
    notes: {
      remarks: { id: "n1", paperId: id, kind: "remarks", content: "手动备注内容", source: "manual", userEdited: true, revisedAt: null },
      summary: { id: "n2", paperId: id, kind: "summary", content: "AI 总结内容", source: "llm", userEdited: false, revisedAt: null },
      highlights: { id: "n3", paperId: id, kind: "highlights", content: "AI 亮点，人工又改过", source: "llm", userEdited: true, revisedAt: null },
      weaknesses: { id: "n4", paperId: id, kind: "weaknesses", content: "", source: "manual", userEdited: false, revisedAt: null },
      implications: { id: "n5", paperId: id, kind: "implications", content: "启示", source: "manual", userEdited: false, revisedAt: null },
    },
    domain: makeDomain(),
    parsedMarkdown: "",
    ...overrides,
  };
}

describe("buildDomainExport", () => {
  it("导出文件包含 Labs 字段（name + institution）", () => {    const files = buildDomainExport(makeDomain(), [makePaper()]);
    const paperFile = files.find((file) => file.relativePath.endsWith(".md") && !file.relativePath.endsWith("README.md"));
    expect(paperFile).toBeDefined();
    expect(paperFile!.content).toContain("- Labs: Liu Lab (UW-Madison)");
  });

  it("笔记标题带来源标注：AI 起草 / AI 起草 · 人工修订 / 手动笔记", () => {
    const files = buildDomainExport(makeDomain(), [makePaper()]);
    const paperFile = files.find((file) => !file.relativePath.endsWith("README.md"))!;
    expect(paperFile.content).toContain("总结 / SUMMARY · AI 起草");
    expect(paperFile.content).toContain("亮点 / HIGHLIGHTS · AI 起草 · 人工修订");
    expect(paperFile.content).toContain("备注 / REMARKS · 手动笔记");
    // 笔记正文保留
    expect(paperFile.content).toContain("AI 总结内容");
  });

  it("同年同题两篇文件名不互相覆盖（后缀去重，缺陷 7）", () => {
    const a = makePaper({ id: "aaaa0001-0000-4000-8000-000000000001" });
    const b = makePaper({ id: "bbbb0002-0000-4000-8000-000000000002" });
    const files = buildDomainExport(makeDomain(), [a, b]);
    const paths = files.map((file) => file.relativePath);
    expect(new Set(paths).size).toBe(paths.length);
    const paperPaths = paths.filter((path) => !path.endsWith("README.md"));
    expect(paperPaths).toHaveLength(2);
    // 第二篇带 id 前缀后缀，两篇正文都能读到
    const bodies = files.filter((file) => !file.relativePath.endsWith("README.md")).map((file) => file.content);
    expect(bodies.every((body) => body.includes("# Sample Paper"))).toBe(true);
    // README 索引引用的文件名与实际文件一一对应
    const readme = files.find((file) => file.relativePath.endsWith("README.md"))!;
    for (const path of paperPaths) {
      expect(readme.content).toContain(`(./${path.split("/").pop()}`);
    }
  });

  it("三篇同年同题也能全部唯一命名", () => {
    const papers = [
      makePaper({ id: "aaaa0001-0000-4000-8000-000000000001" }),
      makePaper({ id: "bbbb0002-0000-4000-8000-000000000002" }),
      makePaper({ id: "cccc0003-0000-4000-8000-000000000003" }),
    ];
    const files = buildDomainExport(makeDomain(), papers);
    const paths = files.map((file) => file.relativePath);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("只差大小写的同年标题在不区分大小写的磁盘上也不撞名", () => {
    const papers = [
      makePaper({ id: "aaaa0001-0000-4000-8000-000000000001", title: "Attention" }),
      makePaper({ id: "bbbb0002-0000-4000-8000-000000000002", title: "ATTENTION" }),
    ];
    const paths = buildDomainExport(makeDomain(), papers).map((file) => file.relativePath.toLowerCase());
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("链接字段以 <…> 原样写出，不被转义破坏；非 http(s) 仍按文本转义", () => {
    const body = buildDomainExport(makeDomain(), [
      makePaper({ codeUrl: "https://github.com/a_b/c_d", projectPage: "javascript:alert(1)//_x_" }),
    ])[1].content;
    expect(body).toContain("- Code: <https://github.com/a_b/c_d>");
    expect(body).toContain("- Project: javascript:alert(1)//\\_x\\_");
  });

  it("中文标题进入文件名 slug，领域目录取 code", () => {
    const files = buildDomainExport(makeDomain(), [makePaper({ title: "视觉指令微调", year: null })], new Date(2026, 0, 2, 3, 4, 5));
    expect(files[0].relativePath).toBe("MM-01-20260102-030405/README.md");
    expect(files[1].relativePath).toBe("MM-01-20260102-030405/n-视觉指令微调.md");
  });

  it("浏览器下载名是小写领域代码加 export.md，而不是 download", () => {
    expect(browserExportFilename(makeDomain())).toBe("mm-01-export.md");
    expect(browserExportFilename(makeDomain({ code: "", name: "多模态" }))).toBe("多模态-export.md");
  });

  it("README 索引包含标题与阅读状态", () => {
    const files = buildDomainExport(makeDomain(), [makePaper()]);
    const readme = files.find((file) => file.relativePath.endsWith("README.md"))!;
    expect(readme.content).toContain("1. [Sample Paper](");
    expect(readme.content).toContain("— read");
  });
});

describe("导出内容选择（笔记 / 摘要 / 解析全文）", () => {
  const paperBody = (include: Partial<typeof DEFAULT_EXPORT_CONTENT>) => {
    const files = buildDomainExport(makeDomain(), [makePaper({ parsedMarkdown: "# 全文标题\n\n正文段落 <b>x</b>" })], new Date(2026, 9, 13, 9, 5, 7), {
      ...DEFAULT_EXPORT_CONTENT,
      ...include,
    });
    return files.find((file) => !file.relativePath.endsWith("README.md"))!.content;
  };

  it("默认含笔记与摘要，不含解析全文（与既有导出行为一致）", () => {
    const body = paperBody({});
    expect(body).toContain("总结 / SUMMARY · AI 起草");
    expect(body).toContain("## Abstract");
    expect(body).not.toContain("## 解析全文");
  });

  it("关闭笔记与摘要后只剩著录信息", () => {
    const body = paperBody({ notes: false, abstract: false });
    expect(body).not.toContain("## 总结");
    expect(body).not.toContain("## Abstract");
    expect(body).toContain("## Authors");
    expect(body).toContain("# Sample Paper");
  });

  it("勾选解析全文时追加解析全文段（HTML 被中和）", () => {
    const body = paperBody({ parsedText: true });
    expect(body).toContain("## 解析全文");
    expect(body).toContain("# 全文标题");
    expect(body).toContain("\\<b>x\\</b>");
  });

  it("跨领域导出的浏览器下载名带时间戳", () => {
    expect(browserMultiExportFilename("read", new Date(2026, 9, 13, 9, 5, 7))).toBe(
      "paper-field-read-20261013-090507.md",
    );
    expect(browserMultiExportFilename("export", new Date(2026, 0, 2, 3, 4, 5))).toBe(
      "paper-field-export-20260102-030405.md",
    );
  });
});

describe("BibTeX 导出", () => {
  const now = new Date(2026, 9, 13, 9, 5, 7);

  it("生成 @article 条目：键为 姓+年份+标题首词，字段含著录信息", () => {
    const files = buildBibtexExport([{ domain: makeDomain(), papers: [makePaper()] }], now);
    expect(files).toHaveLength(1);
    expect(files[0].relativePath).toBe("paper-field-bibtex-20261013-090507.bib");
    const body = files[0].content;
    expect(body).toContain("% 领域：多模态（MM-01）");
    expect(body).toContain("@article{Liu2023sample,");
    expect(body).toContain("title = {Sample Paper}");
    expect(body).toContain("author = {Haotian Liu}");
    expect(body).toContain("year = {2023}");
    expect(body).toContain("journal = {NeurIPS}");
    expect(body).toContain("doi = {10.1/sample}");
  });

  it("标题中的花括号与反斜杠被转义，不能注入新字段或新条目", () => {
    const entry = paperBibtex(makePaper({ title: "Break} out, @misc{evil" }));
    expect(entry).toContain("title = {Break\\} out, @misc\\{evil}");
    expect(entry.match(/@misc\{evil/)).toBeNull();
  });

  it("无 venue 记为 @misc；arXiv 与链接进 eprint / url；中文标题进 note", () => {
    const entry = paperBibtex(
      makePaper({ venue: null, arxivId: "2401.00001", pdfUrl: "https://arxiv.org/pdf/2401.00001", titleZh: "样例论文" }),
    );
    expect(entry).toContain("@misc{");
    expect(entry).not.toContain("journal =");
    expect(entry).toContain("eprint = {2401.00001}");
    expect(entry).toContain("url = {https://arxiv.org/pdf/2401.00001}");
    expect(entry).toContain("note = {样例论文}");
  });

  it("同年同姓同首词的条目键自动去重", () => {
    const files = buildBibtexExport(
      [
        {
          domain: makeDomain(),
          papers: [
            makePaper({ id: "aaaa0001-0000-4000-8000-000000000001" }),
            makePaper({ id: "bbbb0002-0000-4000-8000-000000000002" }),
          ],
        },
      ],
      now,
    );
    const body = files[0].content;
    expect(body).toContain("@article{Liu2023sample,");
    expect(body).toContain("@article{Liu2023sample-2,");
  });
});

describe("单文件合并版导出", () => {
  const now = new Date(2026, 9, 13, 9, 5, 7);

  it("合并为一个 .md：顶部标题、每个领域的索引与论文正文都在", () => {
    const other = makeDomain({ id: "domain-2", name: "指令对齐", code: "IA-02" });
    const files = buildMergedMarkdownExport(
      [
        { domain: makeDomain(), papers: [makePaper()] },
        { domain: other, papers: [makePaper({ id: "p-2", domainId: "domain-2", title: "Aligned Paper" })] },
      ],
      now,
    );
    expect(files).toHaveLength(1);
    expect(files[0].relativePath).toBe("paper-field-export-20261013-090507.md");
    const body = files[0].content;
    expect(body.startsWith("# Paper Field 导出 · ")).toBe(true);
    expect(body).toContain("# 多模态 / MM-01");
    expect(body).toContain("# 指令对齐 / IA-02");
    expect(body).toContain("# Sample Paper");
    expect(body).toContain("# Aligned Paper");
  });

  it("内容选择同样生效（关闭笔记后正文不含笔记小节）", () => {
    const files = buildMergedMarkdownExport(
      [{ domain: makeDomain(), papers: [makePaper()] }],
      now,
      { notes: false, abstract: true, parsedText: false },
    );
    expect(files[0].content).not.toContain("总结 / SUMMARY");
    expect(files[0].content).toContain("## Abstract");
  });
});

describe("export folder never reuses an existing name", () => {
  it("suffixes the domain folder with a local timestamp", () => {
    const files = buildDomainExport(makeDomain(), [makePaper()], new Date(2026, 9, 13, 9, 5, 7));
    for (const f of files) expect(f.relativePath.split("/")[0]).toMatch(/-20261013-090507$/);
  });

  it("two exports a second apart go to different folders", () => {
    const a = buildDomainExport(makeDomain(), [makePaper()], new Date(2026, 0, 1, 0, 0, 0));
    const b = buildDomainExport(makeDomain(), [makePaper()], new Date(2026, 0, 1, 0, 0, 1));
    expect(a[0].relativePath.split("/")[0]).not.toBe(b[0].relativePath.split("/")[0]);
  });
});

describe("导出 markdown 不让元数据注入结构（SEC-013）", () => {
  const paperBody = (paper: PaperDetail) =>
    buildDomainExport(makeDomain(), [paper]).find((file) => !file.relativePath.endsWith("README.md"))!.content;

  it("单行元数据里的换行被压平，不能注入标题或列表项", () => {
    const body = paperBody(
      makePaper({ title: "Real\n# Injected\n- Status: fake", venue: "Conf\r\n## Notes", tags: ["a\n# b"] }),
    );
    const lines = body.split("\n");
    // 压成一行后 # 与 - 不在行首，只是普通字符。
    expect(lines[0]).toBe("# Real # Injected - Status: fake");
    expect(lines.filter((line) => line.startsWith("#") && line.includes("Injected"))).toHaveLength(1);
    expect(body).toContain("- Venue: Conf ## Notes");
    expect(body).not.toMatch(/^## Notes/m);
    expect(body).toContain("- Tags: a # b");
    expect(paperBody(makePaper({ titleZh: "\n# 标题" }))).toContain("> \\# 标题");
  });

  it("元数据里的 HTML 与 markdown 链接被转义成字面文本", () => {
    const body = paperBody(
      makePaper({
        title: '<img src=x onerror="alert(1)">',
        venue: "[click](javascript:alert(1))",
        authors: [{ id: "a", name: "<script>x</script>", nameZh: null, affiliation: "**Bold**", lab: null, homepage: null, orcid: null, order: 0, isCorresponding: false }],
      }),
    );
    expect(body).not.toMatch(/(^|[^\\])<(img|script)/);
    expect(body).toContain("# \\<img src=x onerror=\"alert(1)\"\\>");
    expect(body).toContain("- Venue: \\[click\\](javascript:alert(1))");
    expect(body).toContain("\\*\\*Bold\\*\\*");
  });

  it("摘要保留换行但逐行转义，不能起标题或插入 HTML", () => {
    const body = paperBody(makePaper({ abstract: "First line.\n# Heading\n<iframe src=x></iframe>" }));
    expect(body).toContain("First line.\n\\# Heading\n\\<iframe src=x\\>\\</iframe\\>");
  });

  it("笔记正文保留 markdown，只中和代码之外的原始 HTML", () => {
    const content = "**要点**\n- [链接](https://example.com)\n<img src=x onerror=alert(1)>\n<!-- c -->\n```html\n<b>代码</b>\n```\na < b";
    const body = paperBody(
      makePaper({ notes: { ...makePaper().notes, summary: { ...makePaper().notes.summary, content } } }),
    );
    expect(body).toContain("**要点**\n- [链接](https://example.com)\n\\<img src=x onerror=alert(1)>\n\\<!-- c -->");
    expect(body).toContain("```html\n<b>代码</b>\n```\na < b");
  });

  it("围栏内藏 \\r 换行或伪造的开栏都不能放过 HTML", () => {
    const tricks = ["```\r```\r<img src=x onerror=alert(1)>", "``` a`b\n<img src=x onerror=alert(1)>", "  ```\n<img src=x onerror=alert(1)>"];
    for (const content of tricks) {
      const body = paperBody(
        makePaper({ notes: { ...makePaper().notes, summary: { ...makePaper().notes.summary, content } } }),
      );
      expect(body).toContain("\\<img src=x");
    }
  });

  it("PDF 只导出库内文件名，不泄露本机绝对路径", () => {
    expect(paperBody(makePaper({ pdfPath: "/Users/alice/Library/PaperField/pdfs/abc.pdf" }))).toContain("- PDF: abc.pdf");
    const win = paperBody(makePaper({ pdfPath: "C:\\Users\\alice\\AppData\\pdfs\\x_y.pdf" }));
    expect(win).toContain("- PDF: x\\_y.pdf");
    expect(win).not.toContain("alice");
    expect(paperBody(makePaper({ pdfUrl: "https://arxiv.org/pdf/1" }))).toContain("- PDF: <https://arxiv.org/pdf/1");
  });

  it("README 索引里的标题与领域名同样转义", () => {
    const files = buildDomainExport(makeDomain({ name: "多模态\n# x", summary: "<b>s</b>" }), [makePaper({ title: "A](evil) [B" })]);
    const readme = files[0].content;
    expect(readme.split("\n")[0]).toBe("# 多模态 # x / MM-01");
    expect(readme).toContain("\\<b\\>s\\</b\\>");
    expect(readme).toContain("1. [A\\](evil) \\[B](./");
  });
});

describe("阅读生命周期导出（v7 reading_since + paper_rereads）", () => {
  const now = new Date(2026, 11, 19, 12, 0, 0);

  it("Markdown 导出包含 Reading since 与完整复读列表（含安全转义）", () => {
    const p = makePaper({
      readingSince: "2026-01-01T08:00:00.000Z",
      reReads: [
        { at: "2026-03-01T10:00:00.000Z", note: "重读 <script> 消融" },
        { at: "2026-06-01T10:00:00.000Z" },
      ],
    });
    const body = buildDomainExport(makeDomain(), [p], now)[1]!.content;
    expect(body).toContain("- Reading since: 2026-01-01T08:00:00.000Z");
    expect(body).toContain("- Re-reads: 2");
    expect(body).toContain("  1. 2026-03-01T10:00:00.000Z — 重读 \\<script\\> 消融");
    expect(body).toContain("  2. 2026-06-01T10:00:00.000Z");
  });
});

describe("结构化 JSON 导出", () => {
  const now = new Date(2026, 11, 19, 12, 0, 0);

  it("文本原样写出、不做 Markdown 转义；PDF 只留库内文件名，不泄露本机路径", () => {
    const rawTitle = "A_B *Title* with <tag> & $O(n^2)$";
    const rawNote = "笔记含 `code <T>` 与 [link](https://example.com)";
    const p = makePaper({
      title: rawTitle,
      pdfPath: "/Users/alice/Library/Application Support/com.paperfield.notes/library/1700-paper.pdf",
      parsedMarkdown: "# Raw Fulltext",
      notes: {
        ...makePaper().notes,
        summary: { ...makePaper().notes.summary, content: rawNote, source: "manual", userEdited: true },
      },
    });
    const files = buildJsonExport([{ domain: makeDomain(), papers: [p] }], now, {
      notes: true,
      abstract: true,
      parsedText: true,
    });
    expect(files).toHaveLength(1);
    expect(files[0]!.relativePath).toBe("paper-field-export-20261219-120000.json");

    const parsed = JSON.parse(files[0]!.content) as PaperFieldJsonExport;
    expect(parsed.format).toBe("paper-field-library");
    expect(parsed.formatVersion).toBe(1);
    expect(parsed.schemaVersion).toBe(SCHEMA_VERSION);
    expect(parsed.domains.map((d) => d.code)).toEqual(["MM-01"]);

    const out = parsed.papers[0]!;
    expect(out.title).toBe(rawTitle);
    expect(out.notes?.summary).toEqual({ content: rawNote, source: "manual", userEdited: true, revisedAt: null });
    expect(out.pdfFile).toBe("1700-paper.pdf");
    expect(files[0]!.content).not.toContain("alice");
    expect(out.readingStatus).toBe("read");
    expect(out.readAt).toBe("2024-01-02T00:00:00.000Z");
    expect(out.authors[0]).toMatchObject({ name: "Haotian Liu", affiliation: "UW-Madison", isCorresponding: true });
    expect(out.parsedMarkdown).toBe("# Raw Fulltext");
  });

  it("遵守内容勾选：关掉笔记、摘要与全文时不输出这些字段", () => {
    const files = buildJsonExport(
      [{ domain: makeDomain(), papers: [makePaper({ parsedMarkdown: "secret text" })] }],
      now,
      { notes: false, abstract: false, parsedText: false },
    );
    const out = (JSON.parse(files[0]!.content) as PaperFieldJsonExport).papers[0]!;
    expect(out.notes).toBeUndefined();
    expect(out.abstract).toBeUndefined();
    expect(out.parsedMarkdown).toBeUndefined();
    expect(files[0]!.content).not.toContain("secret text");
  });

  it("跨领域导出时每个领域只列一次", () => {
    const other = makeDomain({ id: "domain-2", name: "指令对齐", code: "IA-02" });
    const files = buildJsonExport(
      [
        { domain: makeDomain(), papers: [makePaper(), makePaper({ id: "p-2" })] },
        { domain: other, papers: [makePaper({ id: "p-3", domainId: "domain-2" })] },
        { domain: makeDomain({ id: "domain-3" }), papers: [] },
      ],
      now,
    );
    const parsed = JSON.parse(files[0]!.content) as PaperFieldJsonExport;
    expect(parsed.domains.map((d) => d.id)).toEqual(["domain-1", "domain-2"]);
    expect(parsed.papers.map((p) => [p.id, p.domainCode])).toEqual([
      ["paper-0001", "MM-01"],
      ["p-2", "MM-01"],
      ["p-3", "IA-02"],
    ]);
  });
});

describe("JSON 导出带上第 7 版的阅读记录", () => {
  it("readingSince 与复读记录原样写出，没有时为 null 与空数组", () => {
    const now = new Date(2026, 11, 19, 12, 0, 0);
    const withHistory = makePaper({
      readingSince: "2026-01-01T08:00:00.000Z",
      reReads: [{ at: "2026-03-01T10:00:00.000Z", note: "重读 <script> 消融" }, { at: "2026-06-01T10:00:00.000Z" }],
    });
    const plain = makePaper({ id: "p-plain" });
    const files = buildJsonExport([{ domain: makeDomain(), papers: [withHistory, plain] }], now, {
      notes: false,
      abstract: false,
      parsedText: false,
    });
    const papers = (JSON.parse(files[0]!.content) as PaperFieldJsonExport).papers;
    expect(papers[0]!.readingSince).toBe("2026-01-01T08:00:00.000Z");
    expect(papers[0]!.reReads).toEqual([
      { at: "2026-03-01T10:00:00.000Z", note: "重读 <script> 消融" },
      { at: "2026-06-01T10:00:00.000Z", note: null },
    ]);
    expect(papers[1]!.readingSince).toBeNull();
    expect(papers[1]!.reReads).toEqual([]);
  });
});

describe("JSON 导出带上第 8 版的阅读位置、接下来读和解析校正", () => {
  const now = new Date(2026, 11, 26, 12, 0, 0);
  const MD = "# 引言\n\n引言正文。\n\n## 方法\n\n方法正文（有误）。\n";

  beforeEach(() => {
    localStorage.clear();
    resetCorrections();
  });

  it("有记录的论文写出位置、队列名次和校正；没有记录时为 null 与空数组", () => {
    const reading = makePaper({ id: "p-reading", parsedMarkdown: MD });
    const queued = makePaper({ id: "p-queued" });
    const plain = makePaper({ id: "p-plain" });
    const spotAt = Date.UTC(2026, 11, 20, 9);
    saveReadingSpot("p-reading", { top: 812.5, section: "ft-sec-2", fulltextOpen: true, at: spotAt });
    readNextAdd("p-queued");
    readNextAdd("p-reading");
    saveCorrection({
      paperId: "p-reading",
      markdown: MD,
      sectionId: "ft-sec-2",
      sectionLabel: "§2 方法",
      note: "表 2 数字错位",
      fixed: "方法正文（已校正）。",
    });

    const files = buildJsonExport([{ domain: makeDomain(), papers: [reading, queued, plain] }], now, {
      notes: false,
      abstract: false,
      parsedText: true,
    });
    const [a, b, c] = (JSON.parse(files[0]!.content) as PaperFieldJsonExport).papers;
    expect(a!.readingSpot).toEqual({
      section: "ft-sec-2",
      top: 812.5,
      fulltextOpen: true,
      at: "2026-12-20T09:00:00.000Z",
    });
    expect(a!.readNextPosition).toBe(2);
    expect(a!.parseCorrections).toHaveLength(1);
    expect(a!.parseCorrections[0]).toMatchObject({
      sectionId: "ft-sec-2",
      sectionLabel: "§2 方法",
      note: "表 2 数字错位",
      fixed: "方法正文（已校正）。",
    });
    expect(b!.readingSpot).toBeNull();
    expect(b!.readNextPosition).toBe(1);
    expect(c!.readingSpot).toBeNull();
    expect(c!.readNextPosition).toBeNull();
    expect(c!.parseCorrections).toEqual([]);
  });

  it("没勾「解析全文」时不写校正后的正文；重新解析后作废的校正不导出", () => {
    saveCorrection({
      paperId: "p-1",
      markdown: MD,
      sectionId: "ft-sec-2",
      sectionLabel: "§2 方法",
      note: "表 2 数字错位",
      fixed: "校正后的正文不该出现",
    });
    const options = { notes: false, abstract: false, parsedText: false };
    const paper = makePaper({ id: "p-1", parsedMarkdown: MD });
    const current = buildJsonExport([{ domain: makeDomain(), papers: [paper] }], now, options);
    const out = (JSON.parse(current[0]!.content) as PaperFieldJsonExport).papers[0]!;
    expect(out.parseCorrections).toHaveLength(1);
    expect(out.parseCorrections[0]!.note).toBe("表 2 数字错位");
    expect(out.parseCorrections[0]!.fixed).toBeUndefined();
    expect(current[0]!.content).not.toContain("校正后的正文不该出现");

    const reparsed = makePaper({ id: "p-1", parsedMarkdown: `${MD}\n新解析多出的一段。` });
    const stale = buildJsonExport([{ domain: makeDomain(), papers: [reparsed] }], now, options);
    expect((JSON.parse(stale[0]!.content) as PaperFieldJsonExport).papers[0]!.parseCorrections).toEqual([]);
  });
});
