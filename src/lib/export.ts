import { getCorrections } from "./parseCorrections";
import { loadReadingSpots, type ReadingSpot } from "./readingSpot";
import { readNextList } from "./readNext";
import { SCHEMA_VERSION } from "./schema";
import type { Domain, NoteKind, PaperDetail } from "./types";
import { NOTE_LABELS, NOTE_DISPLAY_ORDER, noteSourceLabel } from "./types";
import { isTauri } from "./util";

/**
 * 导出的 .md 会在 Typora / Obsidian 等编辑器里渲染，元数据来自外部 API 或 AI 补全，
 * 不能按 markdown 原样写入：单行字段压成一行（换行会注入标题 / 列表），
 * 再转义行内 markdown 与 HTML 元字符（链接、强调、原始 HTML 标签）。
 */
function inlineText(value: string | number | null | undefined): string {
  return escapeMarkdown(String(value ?? "").replace(/\s*[\r\n]+\s*/g, " ").trim());
}

function escapeMarkdown(line: string): string {
  return line
    .replace(/[\\`*_[\]<>~]/g, "\\$&")
    // 行首的块级标记（标题、引用、列表、分隔线、表格、代码围栏）
    .replace(/^(\s*)([#>+\-=|]|\d+[.)])/, "$1\\$2");
}

/** 多行纯文本（摘要、领域简介）：保留换行，逐行转义。 */
function blockText(value: string | null | undefined): string {
  return (value ?? "").split(/\r\n?|\n/).map(escapeMarkdown).join("\n");
}

/**
 * 笔记正文本来就是 markdown（手写或 AI 起草），保留其格式；但 AI 草稿可能复述
 * 论文全文里的注入内容，所以中和原始 HTML 标签 / 注释（`<` 前加反斜杠，渲染成字面文本）。
 * 只有顶格的代码围栏内原样保留：开栏判定只认顶格、闭栏判定放宽到缩进 3 格以内
 * 和带尾巴的行，判定偏差只会多转义、不会漏转义。行内代码里的 `<` 也会被转义（显示多一个 `\`），
 * 换来不用猜 code span 的边界。
 */
function neutralizeHtml(markdown: string): string {
  let fence: string | null = null;
  // \r 单独也算换行；统一成 \n，围栏判定与 markdown 的分行一致。
  return markdown
    .split(/\r\n?|\n/)
    .map((line) => {
      if (fence) {
        const close = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
        if (close && close[0] === fence[0] && close.length >= fence.length) fence = null;
        return line;
      }
      const open = /^(`{3,}|~{3,})(.*)$/.exec(line);
      if (open && !(open[1][0] === "`" && open[2].includes("`"))) {
        fence = open[1];
        return line;
      }
      return line.replace(/<(?=[A-Za-z/!?])/g, "\\<");
    })
    .join("\n");
}

/** 只导出库内文件名：本机绝对路径会泄露用户名与目录结构。 */
function fileBaseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? "";
}

/** 导出内容选择：默认全含（与既有「导出当前领域」行为一致）。 */
export interface ExportContentOptions {
  /** 五块现场笔记（总结 / 亮点 / 不足 / 启示 / 备注）。 */
  notes: boolean;
  abstract: boolean;
  /** MinerU 解析出的全文（可能很长，分享前可关闭）。 */
  parsedText: boolean;
}

export const DEFAULT_EXPORT_CONTENT: ExportContentOptions = {
  notes: true,
  abstract: true,
  parsedText: false,
}

function paperMarkdown(paper: PaperDetail, include: ExportContentOptions = DEFAULT_EXPORT_CONTENT): string {
  const authors = paper.authors
    .map((author, index) => {
      const bits = [`${index + 1}. ${inlineText(author.name)}`];
      if (author.affiliation) bits.push(inlineText(author.affiliation));
      if (author.lab) bits.push(inlineText(author.lab));
      if (author.isCorresponding) bits.push("corresponding");
      return bits.join(" — ");
    })
    .join("\n");

  const labs = paper.labs.map((lab) => `${inlineText(lab.name)} (${inlineText(lab.institution)})`).join("; ");

  const notes = include.notes
    ? NOTE_DISPLAY_ORDER.map((kind: NoteKind) => {
        const block = paper.notes[kind];
        const label = NOTE_LABELS[kind];
        return `## ${label.zh} / ${label.en} · ${noteSourceLabel(block)}\n\n${block.content ? neutralizeHtml(block.content) : "_empty_"}\n`;
      }).join("\n")
    : "";

  const parsed =
    include.parsedText && paper.parsedMarkdown.trim()
      ? `## 解析全文\n\n${neutralizeHtml(paper.parsedMarkdown.trim())}\n`
      : "";

  const pdf = paper.pdfPath ? fileBaseName(paper.pdfPath) : paper.pdfUrl;
  const field = (value: string | number | null | undefined) => (value == null || value === "" ? "—" : inlineText(value));
  // 链接用 <…> 自动链接原样写出（转义会把 a_b 变成 a\_b，链接失效）；不是干净的 http(s) 地址才按文本转义。
  const link = (value: string | null | undefined) =>
    value && /^https?:\/\/[^\s<>]+$/i.test(value.trim()) ? `<${value.trim()}>` : field(value);

  const readingMetaLines = [
    `- Status: ${inlineText(paper.readingStatus)}${paper.readAt ? ` (${inlineText(paper.readAt)})` : ""}`,
    ...(paper.readingSince ? [`- Reading since: ${inlineText(paper.readingSince)}`] : []),
    ...(paper.reReads?.length
      ? [
          `- Re-reads: ${paper.reReads.length}`,
          ...paper.reReads.map(
            (record, idx) =>
              `  ${idx + 1}. ${inlineText(record.at)}${record.note ? ` — ${inlineText(record.note)}` : ""}`,
          ),
        ]
      : []),
  ].join("\n");

  return `# ${inlineText(paper.title)}

${paper.titleZh ? `> ${inlineText(paper.titleZh)}\n` : ""}
${readingMetaLines}
- Year: ${field(paper.year)}
- Venue: ${field(paper.venue)}
- DOI: ${field(paper.doi)}
- arXiv: ${field(paper.arxivId)}
- Open source: ${inlineText(paper.codeOpenSource)}
- PDF: ${link(pdf)}
- Code: ${link(paper.codeUrl)}
- Project: ${link(paper.projectPage)}
- Tags: ${paper.tags.map(inlineText).join(", ") || "—"}
- Labs: ${labs || "—"}

## Authors

${authors || "_none_"}

${include.abstract ? `## Abstract\n\n${paper.abstract ? blockText(paper.abstract) : "_none_"}\n` : ""}
${notes}
${parsed}`;
}

function slug(value: string): string {
  return value
    .replace(/[^\w\u4e00-\u9fff]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 72) || "paper";
}

export interface ExportFile {
  relativePath: string;
  content: string;
}

/** Local-time `YYYYMMDD-HHmmss`, so each export lands in a fresh folder. */
export function exportStamp(now: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
}

export function buildDomainExport(
  domain: Domain,
  papers: PaperDetail[],
  now: Date = new Date(),
  include: ExportContentOptions = DEFAULT_EXPORT_CONTENT,
): ExportFile[] {
  // Fixed folder names made a second export overwrite the first one, including
  // any edits the user made to those files; a timestamp suffix never collides.
  const folder = `${slug(domain.code || domain.name)}-${exportStamp(now)}`;
  // 同年同标题的论文会生成相同 slug 互相覆盖；先统一分配唯一文件名，
  // README 索引与实际文件都使用这份分配结果。macOS / Windows 文件名不区分大小写，按小写去重。
  const used = new Set<string>();
  const taken = (name: string) => used.has(name.toLowerCase());
  const fileNames = papers.map((paper) => {
    const base = slug(`${paper.year ?? "n"}-${paper.title}`);
    let name = base;
    if (taken(name)) name = `${base}-${paper.id.slice(0, 4).toLowerCase()}`;
    let n = 2;
    while (taken(name)) {
      name = `${base}-${paper.id.slice(0, 4).toLowerCase()}-${n}`;
      n += 1;
    }
    used.add(name.toLowerCase());
    return `${name}.md`;
  });
  const index = `# ${inlineText(domain.name)} / ${inlineText(domain.code)}

${blockText(domain.summary)}

${papers
  .map(
    (paper, i) =>
      `${i + 1}. [${inlineText(paper.title)}](./${fileNames[i]}) — ${inlineText(paper.readingStatus)}`,
  )
  .join("\n")}
`;
  const files: ExportFile[] = [{ relativePath: `${folder}/README.md`, content: index }];
  papers.forEach((paper, i) => {
    files.push({
      relativePath: `${folder}/${fileNames[i]}`,
      content: paperMarkdown(paper, include),
    });
  });
  return files;
}

/** 浏览器下载名（多领域 / 仅已读等跨领域导出用，一次一个文件）。 */
export function browserMultiExportFilename(prefix: string, now: Date = new Date()): string {
  return `paper-field-${prefix}-${exportStamp(now)}.md`;
}

// ---------- BibTeX 导出（著录信息，不含笔记与全文） ----------

/** BibTeX 字段值：花括号包裹，内部反斜杠与花括号转义，防止注入新字段或新条目。 */
function bibtexValue(value: string | number | null | undefined): string | null {
  if (value == null || String(value).trim() === "") return null;
  return `{${String(value).replace(/[\\{}]/g, (m) => `\\${m}`)}}`;
}

/** 条目键：第一作者姓氏 + 年份 + 标题首个词；非 ASCII 字符剔除，冲突时追加序号。 */
function bibtexKey(paper: PaperDetail, used: Set<string>): string {
  const first = paper.authors[0]?.name ?? paper.labs[0]?.name ?? "";
  const last = first.split(/\s+/).pop() ?? "";
  const word = paper.title.split(/\s+/).find((token) => /[\p{L}\p{N}]/u.test(token)) ?? "";
  const clean = (value: string) => value.replace(/[^\w-]/g, "");
  const parts = [clean(last), String(paper.year ?? ""), clean(word.toLowerCase())].filter(Boolean);
  let base = parts.join("") || `entry${used.size + 1}`;
  base = base.slice(0, 60);
  let key = base;
  let n = 2;
  while (used.has(key.toLowerCase())) key = `${base}-${n++}`;
  used.add(key.toLowerCase());
  return key;
}

/** 单篇论文的 BibTeX 条目。有 venue 记为 @article，否则 @misc。 */
export function paperBibtex(paper: PaperDetail, used: Set<string> = new Set()): string {
  const type = paper.venue ? "article" : "misc";
  const key = bibtexKey(paper, used);
  const lines: string[] = [];
  const push = (field: string, value: string | null) => {
    if (value) lines.push(`  ${field} = ${value},`);
  };
  push("title", bibtexValue(paper.title));
  if (paper.authors.length) push("author", bibtexValue(paper.authors.map((author) => author.name).join(" and ")));
  push("year", bibtexValue(paper.year));
  push("journal", bibtexValue(paper.venue));
  push("doi", bibtexValue(paper.doi));
  push("eprint", bibtexValue(paper.arxivId));
  push("url", bibtexValue(paper.pdfUrl ?? paper.projectPage));
  if (paper.tags.length) push("keywords", bibtexValue(paper.tags.join(", ")));
  if (paper.titleZh) push("note", bibtexValue(paper.titleZh));
  return `@${type}{${key},\n${lines.join("\n")}\n}`;
}

/** 按领域分组的全部论文合成一个 .bib（领域名写在 % 注释行）。 */
export function buildBibtexExport(
  sections: Array<{ domain: Domain; papers: PaperDetail[] }>,
  now: Date = new Date(),
): ExportFile[] {
  const used = new Set<string>();
  const chunks: string[] = [`% Paper Field BibTeX 导出 · ${exportStamp(now)}`];
  for (const section of sections) {
    if (!section.papers.length) continue;
    chunks.push(`% 领域：${section.domain.name}${section.domain.code ? `（${section.domain.code}）` : ""}`);
    for (const paper of section.papers) chunks.push(paperBibtex(paper, used));
  }
  return [{ relativePath: `paper-field-bibtex-${exportStamp(now)}.bib`, content: `${chunks.join("\n\n")}\n` }];
}

/** 单文件合并版：各领域的 README 索引与论文正文合并进一个 .md，便于直接分享。 */
export function buildMergedMarkdownExport(
  sections: Array<{ domain: Domain; papers: PaperDetail[] }>,
  now: Date = new Date(),
  include: ExportContentOptions = DEFAULT_EXPORT_CONTENT,
): ExportFile[] {
  const parts: string[] = [`# Paper Field 导出 · ${exportStamp(now)}`];
  for (const section of sections) {
    if (!section.papers.length) continue;
    const files = buildDomainExport(section.domain, section.papers, now, include);
    parts.push(files.map((file) => file.content).join("\n\n---\n\n"));
  }
  return [
    { relativePath: `paper-field-export-${exportStamp(now)}.md`, content: `${parts.join("\n\n---\n\n")}\n` },
  ];
}

// ---------- 无损结构化 JSON 导出（供脱离应用被任意脚本 / 工具直接读取） ----------

export interface PaperFieldJsonExport {
  format: "paper-field-library";
  formatVersion: 1;
  exportedAt: string;
  schemaVersion: number;
  include: ExportContentOptions;
  domains: Array<{
    id: string;
    name: string;
    code: string;
    summary: string | null;
    keyQuestion: string | null;
    accent: string | null;
    sortOrder: number;
    createdAt: string;
  }>;
  papers: Array<{
    id: string;
    domainId: string;
    domainName: string;
    domainCode: string;
    title: string;
    titleZh: string | null;
    abstract?: string;
    year: number | null;
    venue: string | null;
    doi: string | null;
    arxivId: string | null;
    pdfFile: string | null;
    pdfUrl: string | null;
    codeUrl: string | null;
    codeOpenSource: string;
    projectPage: string | null;
    tags: string[];
    labs: Array<{ name: string; institution: string }>;
    readingStatus: string;
    readAt: string | null;
    /** 第 7 版起：开始在读的时间与复读记录（之前只在本机缓存）。 */
    readingSince: string | null;
    reReads: Array<{ at: string; note: string | null }>;
    /** 第 8 版起：上次读到哪儿（小节 id、滚动位置、是否展开全文、记录时间）；没有记录时为 null。 */
    readingSpot: { section: string; top: number; fulltextOpen: boolean; at: string } | null;
    /** 第 8 版起：在「接下来读」队列里排第几（从 1 起）；不在队列里为 null。 */
    readNextPosition: number | null;
    /**
     * 第 8 版起：对当前解析结果仍有效的人工校正（重新解析后作废的不导出）。
     * 校正后的小节正文 `fixed` 属于全文内容，只在勾选「解析全文」时写出。
     */
    parseCorrections: Array<{ sectionId: string; sectionLabel: string; note: string; fixed?: string; at: string }>;
    authors: Array<{
      name: string;
      nameZh: string | null;
      affiliation: string | null;
      lab: string | null;
      homepage: string | null;
      orcid: string | null;
      order: number;
      isCorresponding: boolean;
    }>;
    notes?: Record<
      NoteKind,
      {
        content: string;
        source: string;
        userEdited: boolean;
        revisedAt: string | null;
      }
    >;
    parsedMarkdown?: string;
    createdAt: string;
    updatedAt: string;
  }>;
}

function jsonReadingSpot(spot: ReadingSpot | undefined): PaperFieldJsonExport["papers"][number]["readingSpot"] {
  if (!spot) return null;
  return {
    section: spot.section,
    top: spot.top,
    fulltextOpen: Boolean(spot.fulltextOpen),
    at: new Date(spot.at).toISOString(),
  };
}

/** 生成不经 Markdown 转义的无损结构化 JSON 文件（本机绝对路径仍只保留文库内 PDF 文件名）。 */
export function buildJsonExport(
  sections: Array<{ domain: Domain; papers: PaperDetail[] }>,
  now: Date = new Date(),
  include: ExportContentOptions = DEFAULT_EXPORT_CONTENT,
): ExportFile[] {
  const seenDomains = new Set<string>();
  const domains: PaperFieldJsonExport["domains"] = [];
  const papers: PaperFieldJsonExport["papers"] = [];
  const spots = loadReadingSpots();
  const readNext = readNextList();

  for (const section of sections) {
    if (!section.papers.length) continue;
    if (!seenDomains.has(section.domain.id)) {
      seenDomains.add(section.domain.id);
      domains.push({
        id: section.domain.id,
        name: section.domain.name,
        code: section.domain.code,
        summary: section.domain.summary ?? null,
        keyQuestion: section.domain.keyQuestion ?? null,
        accent: section.domain.accent ?? null,
        sortOrder: section.domain.sortOrder,
        createdAt: section.domain.createdAt,
      });
    }
    for (const paper of section.papers) {
      const notes = include.notes
        ? (Object.fromEntries(
            NOTE_DISPLAY_ORDER.map((kind) => {
              const block = paper.notes[kind];
              return [
                kind,
                {
                  content: block?.content ?? "",
                  source: block?.source ?? "manual",
                  userEdited: Boolean(block?.userEdited),
                  revisedAt: block?.revisedAt ?? null,
                },
              ];
            }),
          ) as NonNullable<PaperFieldJsonExport["papers"][number]["notes"]>)
        : undefined;

      papers.push({
        id: paper.id,
        domainId: paper.domainId,
        domainName: section.domain.name,
        domainCode: section.domain.code,
        title: paper.title,
        titleZh: paper.titleZh ?? null,
        ...(include.abstract ? { abstract: paper.abstract } : {}),
        year: paper.year ?? null,
        venue: paper.venue ?? null,
        doi: paper.doi ?? null,
        arxivId: paper.arxivId ?? null,
        pdfFile: paper.pdfPath ? fileBaseName(paper.pdfPath) : null,
        pdfUrl: paper.pdfUrl ?? null,
        codeUrl: paper.codeUrl ?? null,
        codeOpenSource: paper.codeOpenSource,
        projectPage: paper.projectPage ?? null,
        tags: [...paper.tags],
        labs: paper.labs.map((lab) => ({ name: lab.name, institution: lab.institution })),
        readingStatus: paper.readingStatus,
        readAt: paper.readAt ?? null,
        readingSince: paper.readingSince ?? null,
        reReads: (paper.reReads ?? []).map((r) => ({ at: r.at, note: r.note ?? null })),
        readingSpot: jsonReadingSpot(spots[paper.id]),
        readNextPosition: readNext.includes(paper.id) ? readNext.indexOf(paper.id) + 1 : null,
        parseCorrections: (getCorrections(paper.id, paper.parsedMarkdown)?.corrections ?? []).map((c) => ({
          sectionId: c.sectionId,
          sectionLabel: c.sectionLabel,
          note: c.note,
          ...(include.parsedText ? { fixed: c.fixed } : {}),
          at: new Date(c.at).toISOString(),
        })),
        authors: paper.authors.map((author) => ({
          name: author.name,
          nameZh: author.nameZh ?? null,
          affiliation: author.affiliation ?? null,
          lab: author.lab ?? null,
          homepage: author.homepage ?? null,
          orcid: author.orcid ?? null,
          order: author.order,
          isCorresponding: author.isCorresponding,
        })),
        ...(notes ? { notes } : {}),
        ...(include.parsedText ? { parsedMarkdown: paper.parsedMarkdown } : {}),
        createdAt: paper.createdAt,
        updatedAt: paper.updatedAt,
      });
    }
  }

  const payload: PaperFieldJsonExport = {
    format: "paper-field-library",
    formatVersion: 1,
    exportedAt: now.toISOString(),
    schemaVersion: SCHEMA_VERSION,
    include: { ...include },
    domains,
    papers,
  };

  return [
    {
      relativePath: `paper-field-export-${exportStamp(now)}.json`,
      content: `${JSON.stringify(payload, null, 2)}\n`,
    },
  ];
}

/**
 * 统一写出：桌面端弹出系统目录对话框写入全部文件（多领域时按各自文件夹落盘）；
 * 浏览器预览没有目录对话框：单个 JSON 原样下载，其余格式降级为单个 .md（文件之间用路径分隔行拼合）。
 * 取消返回的 Error 与既有 exportDomain 相同（EXPORT_CANCELLED），由调用方统一处理。
 */
export async function writeExportFiles(files: ExportFile[], browserFilename: string): Promise<string> {
  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    // 选择文件夹的对话框由 Rust 侧弹出，导出根目录只来自系统对话框。
    const dir = await invoke<string | null>("export_files", { files });
    if (!dir) throw new Error("EXPORT_CANCELLED");
    return dir;
  }

  const singleJson = files.length === 1 && files[0]!.relativePath.toLowerCase().endsWith(".json");
  const blob = singleJson
    ? new Blob([files[0]!.content], { type: "application/json;charset=utf-8" })
    : new Blob(
        [files.map((file) => `--- ${file.relativePath} ---\n${file.content}`).join("\n\n")],
        { type: "text/markdown;charset=utf-8" },
      );
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = browserFilename;
  a.click();
  URL.revokeObjectURL(url);
  return browserFilename;
}

/** Browser download name. Shown in the success toast instead of the word "download". */
export function browserExportFilename(domain: Pick<Domain, "code" | "name">): string {
  const base = slug(domain.code || domain.name).toLowerCase();
  return `${base}-export.md`;
}

export async function exportDomain(domain: Domain, papers: PaperDetail[]): Promise<string> {
  const files = buildDomainExport(domain, papers);
  return writeExportFiles(files, browserExportFilename(domain));
}
