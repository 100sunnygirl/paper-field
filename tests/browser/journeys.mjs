const CLIP_TITLE = "从自然语言监督中学习可迁移视觉模型";
const LLAVA_TITLE = "视觉指令微调";
const INSTRUCT_TITLE = "用人类反馈训练语言模型遵循指令";
const MANUAL_TITLE = "浏览器预览验收条目";
const FILENAME_TITLE = "visual-instruction-tuning.pdf";

async function openWorkstation(page) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const storageError = page.getByRole("heading", { name: "存储无法打开" });
  const nav = page.getByRole("navigation", { name: "主导航" });
  await nav.or(storageError).first().waitFor({ timeout: 45000 });
  if (await storageError.count()) {
    throw new Error(`浏览器预览无法打开存储：\n${await page.locator("body").innerText()}`);
  }
  await paperList(page).getByRole("button", { name: new RegExp(LLAVA_TITLE) }).waitFor();
}

async function clickMode(page, label) {
  await page.getByRole("navigation", { name: "主导航" }).getByRole("button", { name: label, exact: true }).click();
}

async function openSettings(page, label) {
  await page.getByRole("navigation", { name: "设置目录" }).getByRole("link", { name: label, exact: true }).click();
}

function statusStrip(page) {
  return page.locator("footer.ef-status");
}

function paperList(page) {
  return page.getByRole("listbox", { name: "论文列表" });
}

async function readingShell(page) {
  await openWorkstation(page);
  await page.getByRole("navigation", { name: "主导航" }).getByRole("button", { name: "阅读", exact: true }).waitFor();
  await page.locator("header.ef-dock").filter({ hasText: "PAPER FIELD" }).waitFor();
  await page.getByRole("button", { name: /切换领域：多模态/ }).waitFor();
  await statusStrip(page).filter({ hasText: /已读\s*1\s*\/\s*4/ }).waitFor();
  await statusStrip(page).getByRole("button", { name: "任务", exact: true }).waitFor();
  await paperList(page).getByRole("button", { name: new RegExp(CLIP_TITLE) }).waitFor();

  await clickMode(page, "归档");
  await page.getByRole("heading", { name: "归档", exact: true }).waitFor();
  await paperList(page).getByRole("button", { name: new RegExp(LLAVA_TITLE) }).waitFor();
  if (await paperList(page).getByRole("button", { name: new RegExp(CLIP_TITLE) }).count()) {
    throw new Error("归档 listed a paper that is still 在读");
  }

  await clickMode(page, "接下来读");
  await page.getByRole("heading", { name: "接下来读", exact: true }).waitFor();
  await paperList(page).getByRole("button", { name: new RegExp(INSTRUCT_TITLE) }).waitFor();
  await paperList(page).getByRole("button", { name: new RegExp(CLIP_TITLE) }).waitFor();
  if (await paperList(page).getByRole("button", { name: new RegExp(LLAVA_TITLE) }).count()) {
    throw new Error("接下来读 listed a paper already marked 已读");
  }

  // 入库只留没准备好的：标题还是文件名的那一篇。
  await clickMode(page, "入库");
  await page.getByRole("heading", { name: "入库", exact: true }).waitFor();
  const queue = page.getByRole("list", { name: "要核对的论文" }).getByRole("button");
  await queue.filter({ hasText: FILENAME_TITLE }).waitFor();
  if ((await queue.count()) !== 1) throw new Error("入库 listed papers that need no review");

  await clickMode(page, "设置");
  await page.getByRole("heading", { name: "设置", level: 1 }).waitFor();

  await clickMode(page, "阅读");
  await page.getByRole("button", { name: /切换领域：多模态/ }).waitFor();
  await paperList(page).getByRole("button", { name: new RegExp(LLAVA_TITLE) }).click();
  await page.getByRole("heading", { name: LLAVA_TITLE, level: 1 }).waitFor();
  await page.getByRole("heading", { name: "阅读笔记" }).waitFor();
}

async function paperListAndNotes(page) {
  await openWorkstation(page);
  await page.getByRole("textbox", { name: "搜索论文" }).fill("CLIP");
  const scope = page.locator('[aria-label="全部领域的搜索结果"]');
  await scope.filter({ hasText: "全部领域共" }).waitFor();
  await scope.getByRole("button", { name: new RegExp(CLIP_TITLE) }).click();
  await page.getByRole("heading", { name: CLIP_TITLE, level: 1 }).waitFor();
  await page.getByRole("button", { name: "写总结" }).click();
  const editor = page.getByRole("textbox", { name: "总结内容" });
  await editor.waitFor();
  const sentence = "浏览器验收：对照实验要记下训练数据规模。";
  await editor.fill(sentence);
  await page.getByText("未保存", { exact: true }).waitFor();
  await page.getByRole("button", { name: "保存笔记" }).click();
  await page.locator("#note-summary").filter({ hasText: sentence }).waitFor();
  await page.locator("#note-summary").filter({ hasText: "手写" }).waitFor();
}

/** 入库：照着首页填标题，确认后离开队列，论文带着新标题回到阅读。 */
async function intakeReview(page) {
  await openWorkstation(page);
  await clickMode(page, "入库");
  const title = page.getByRole("textbox", { name: "标题" });
  const confirm = page.getByRole("button", { name: "确认", exact: true });
  await title.waitFor();
  if ((await title.inputValue()) !== "") throw new Error("入库 prefilled a file name that does not read like a title");
  if (await confirm.isEnabled()) throw new Error("入库 let an empty title through");
  await title.fill("Visual Instruction Tuning, Revisited");
  await page.getByRole("textbox", { name: "作者" }).fill("Haotian Liu, Chunyuan Li");
  await page.getByRole("textbox", { name: "年份" }).fill("2023");
  await title.press("Enter");
  await page.getByRole("heading", { name: "1 篇都核对完了" }).waitFor();
  await page.getByRole("button", { name: "去接下来读" }).click();
  await page.getByRole("heading", { name: "接下来读", exact: true }).waitFor();
  await paperList(page).getByRole("button", { name: /Visual Instruction Tuning, Revisited/ }).click();
  await page.getByRole("heading", { name: "Visual Instruction Tuning, Revisited", level: 1 }).waitFor();
  await clickMode(page, "入库");
  await page.getByRole("heading", { name: "没有要核对的论文" }).waitFor();
}

/** 一块笔记开着时，按住鼠标点另一块的「写…」：按下引起的收起不能让按钮从指针底下移走。 */
async function clickWhileEditing(page) {
  await openWorkstation(page);
  await paperList(page).getByRole("button", { name: new RegExp(CLIP_TITLE) }).click();
  await page.getByRole("heading", { name: CLIP_TITLE, level: 1 }).waitFor();
  await page.getByRole("button", { name: "写总结", exact: true }).click();
  const sentence = "浏览器验收：换块之前写的一句。";
  await page.getByRole("textbox", { name: "总结内容" }).fill(sentence);
  // 开写时页面会平滑滚到这一块。等它停稳再点：滚动途中收起的位移会被滚动位置抵消，测不出落空。
  await page.waitForTimeout(800);
  const target = page.getByRole("button", { name: "写亮点", exact: true });
  // 真人按下到松手约 100ms，click() 的瞬间按放测不出来。
  await target.hover();
  await page.mouse.down();
  await page.waitForTimeout(120);
  await page.mouse.up();
  await page.getByRole("textbox", { name: "亮点内容" }).waitFor();
  await page.locator("#note-summary").filter({ hasText: sentence }).filter({ hasText: "手写" }).waitFor();
}

async function addPaperManual(page) {
  await openWorkstation(page);
  await page.getByRole("button", { name: /添加论文/ }).click();
  const dialog = page.getByRole("dialog", { name: "添加论文" });
  await dialog.waitFor();
  await dialog.getByText("导入本机 PDF 请用桌面版").waitFor();
  await dialog.getByRole("textbox", { name: "标题（必填）" }).fill(MANUAL_TITLE);
  const created = page.getByText(/已创建「浏览器预览验收条目」/).waitFor();
  await dialog.getByRole("button", { name: "创建论文" }).click();
  await created;
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("heading", { name: MANUAL_TITLE, level: 1 }).waitFor();
  await paperList(page).getByRole("button", { name: new RegExp(MANUAL_TITLE) }).waitFor();
}

async function markReadingStatus(page) {
  await openWorkstation(page);
  await paperList(page).getByRole("button", { name: new RegExp(CLIP_TITLE) }).click();
  await page.getByRole("heading", { name: CLIP_TITLE, level: 1 }).waitFor();
  const status = page.getByRole("radiogroup", { name: "阅读状态" });
  await status.waitFor();
  if (!(await status.getByRole("radio", { name: "在读" }).isChecked())) {
    throw new Error("expected CLIP to start as 在读");
  }
  await status.getByText("已读", { exact: true }).click();
  await page.getByRole("status").filter({ hasText: "已标为已读" }).waitFor();
  await statusStrip(page).filter({ hasText: /已读\s*2\s*\/\s*4/ }).waitFor();
  // 复读区出现（#59 去掉了「文库记录」小字，持久化由下面的重载检查证明）。
  await page.locator(".ef-read > .ef-context .ef-reread summary").click();
  await page.getByRole("textbox", { name: "复读备注" }).waitFor();
  const rereadNote = "二刷验证消融实验";
  await page.getByRole("textbox", { name: "复读备注" }).fill(rereadNote);
  await page.getByRole("button", { name: "记录一次复读" }).click();
  await page.getByRole("status").filter({ hasText: "已记录复读。" }).waitFor();
  await page.locator(".ef-reread-list").filter({ hasText: rereadNote }).waitFor();
  // 等 sql.js 80ms 节流落盘进 IndexedDB 后重载页面，验证复读记录从 SQLite 恢复（而非仅内存态）。
  await page.waitForTimeout(300);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("navigation", { name: "主导航" }).waitFor({ timeout: 45000 });
  await clickMode(page, "归档");
  await page.getByRole("heading", { name: "归档", exact: true }).waitFor();
  await paperList(page).getByRole("button", { name: new RegExp(CLIP_TITLE) }).waitFor();
  await paperList(page).getByRole("button", { name: new RegExp(LLAVA_TITLE) }).waitFor();
  await paperList(page).getByRole("button", { name: new RegExp(CLIP_TITLE) }).click();
  // 换论文时旧信息栏的快照还在播退场：等新论文到了，只点真正的信息栏。
  await page.getByRole("heading", { name: CLIP_TITLE, level: 1 }).waitFor();
  await page.locator(".ef-read > .ef-context .ef-reread summary").click();
  await page.locator(".ef-reread-list").filter({ hasText: rereadNote }).waitFor();
}

async function systemSettings(page) {
  await openWorkstation(page);
  await clickMode(page, "设置");
  await page.getByRole("heading", { name: "设置", level: 1 }).waitFor();
  const heading = (name) => page.getByRole("heading", { name, exact: true });
  await openSettings(page, "AI 服务");
  await heading("AI 服务").waitFor();
  await page.getByText("还没有添加 AI 服务").waitFor();
  await openSettings(page, "PDF 解析");
  await heading("MinerU 解析服务").waitFor();
  await page.getByRole("region", { name: "本机" }).waitFor();
  await page.getByRole("region", { name: "远程电脑" }).waitFor();
  await page.getByRole("region", { name: "MinerU 官网" }).waitFor();
  await openSettings(page, "导出与备份");
  await heading("导出").waitFor();
  await heading("备份与恢复").waitFor();
  await openSettings(page, "快捷键");
  await heading("快捷键").waitFor();
  await page.getByText("添加论文").waitFor();
  await page.getByText("标记已读", { exact: true }).waitFor();

  await openSettings(page, "文献库");
  const biblio = page.locator("article").filter({ has: page.getByRole("heading", { name: "文献库", exact: true }) });
  await biblio.getByRole("textbox", { name: "联系邮箱" }).fill("verify-paper-field@example.com");
  await biblio.getByRole("button", { name: "保存设置" }).click();
  await page.getByText("已保存。", { exact: true }).waitFor();
}

async function readingHolds(page, capture) {
  await openWorkstation(page);
  await paperList(page).getByRole("button", { name: new RegExp(FILENAME_TITLE) }).click();
  await page.getByRole("heading", { name: FILENAME_TITLE, level: 1 }).waitFor();
  const pending = page.locator(".ef-title-row").getByRole("button", { name: "标题待确认" });
  await pending.waitFor();
  await page.getByRole("button", { name: "就用这个标题" }).waitFor();
  await capture("filename");
  await page.getByRole("button", { name: "就用这个标题" }).click();
  await page.getByRole("status").filter({ hasText: "标题已确认。" }).waitFor();
  await page.getByRole("button", { name: "就用这个标题" }).waitFor({ state: "hidden" });
  await page.getByRole("heading", { name: FILENAME_TITLE, level: 1 }).waitFor();
  if (await pending.count()) {
    throw new Error("pending-title badge stayed after the reader claimed the title");
  }
  await capture("claim");

  await page.getByRole("button", { name: "写总结" }).click();
  await page.getByRole("textbox", { name: "总结内容" }).waitFor();
  await page.getByRole("button", { name: "保存笔记" }).click();
  await page.locator("#note-summary").getByText("已保存", { exact: true }).waitFor();
  await page.locator("#note-summary").getByRole("button", { name: "写总结" }).waitFor();
  if (await page.locator("#note-summary").getByText("手写").count()) {
    throw new Error("unchanged empty note was labeled 手写");
  }

  await page.getByRole("button", { name: "更多操作" }).click();
  await page.getByRole("menuitem", { name: "移动到领域", exact: true }).click();
  const move = page.getByRole("dialog", { name: "移动到领域" });
  const createRow = move.getByRole("button", { name: "新建领域并移入" });
  await move.getByRole("radio", { name: "去目标领域" }).click();
  if (await createRow.count()) await createRow.click();
  await move.getByRole("textbox", { name: "新领域名称" }).fill("对齐验收");
  await move.getByRole("button", { name: "创建并移入" }).click();
  await page.getByRole("button", { name: "切换领域：对齐验收" }).waitFor();
  await move.waitFor({ state: "hidden" });
  await page.getByRole("heading", { name: FILENAME_TITLE, level: 1 }).waitFor();
  await capture("moved");

  await page.evaluate(() => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "r", ctrlKey: true, bubbles: true, cancelable: true }),
    );
  });
  const marked = page.locator(".ef-toast").filter({ hasText: `已将「${FILENAME_TITLE}」标为已读。` });
  await marked.waitFor();
  await marked.getByRole("button", { name: "撤销", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "已撤销标记已读。" }).waitFor();
  const status = page.getByRole("radiogroup", { name: "阅读状态" });
  if (!(await status.getByRole("radio", { name: "未读" }).isChecked())) {
    throw new Error("undo did not return the filename paper to 未读");
  }
  await statusStrip(page).filter({ hasText: /已读\s*1\s*\/\s*4/ }).waitFor();
  await capture("undo");

  await clickMode(page, "设置");
  await openSettings(page, "AI 服务");
  await page.getByLabel("选择 AI 服务").selectOption({ label: "Ollama 本地（免 Key）" });
  await page.getByRole("button", { name: "添加 AI 服务" }).click();
  const ai = page.locator("article").filter({ has: page.getByRole("heading", { name: "AI 服务", exact: true }) });
  await ai.getByRole("button", { name: "保存设置" }).click();
  await page.getByText("已保存。", { exact: true }).waitFor();
  await clickMode(page, "阅读");
  await page.getByRole("heading", { name: FILENAME_TITLE, level: 1 }).waitFor();
  // AI 助手默认收起。
  await page.getByRole("button", { name: "展开AI 助手" }).click();
  await page.getByRole("button", { name: "起草阅读笔记" }).click();
  const draft = page.locator(".ef-draft-controls");
  await draft.waitFor();
  for (const label of ["总结", "亮点", "不足", "启示", "备注"]) {
    await draft.getByText(label, { exact: true }).waitFor();
  }
  await draft.getByRole("button", { name: /起草选中/ }).waitFor();
  await capture("permit");
  await page.getByRole("button", { name: "起草阅读笔记" }).click();
  await draft.waitFor({ state: "hidden" });

  await clickMode(page, "设置");
  await openSettings(page, "导出与备份");
  const restore = page.getByRole("button", { name: "恢复", exact: true });
  await restore.waitFor();
  if (await restore.isEnabled()) throw new Error("browser preview left restore enabled");
  await page.getByText("备份和恢复只在桌面版可用", { exact: true }).waitFor();
  if (await page.getByRole("dialog", { name: "恢复前对比" }).count()) {
    throw new Error("browser restore opened a title diff");
  }
  await capture("restore");
}

/** 设置 → 数据导出 → 结构化 JSON：浏览器预览原样下载一个 .json，内容可直接解析、文本不经 Markdown 转义。 */
async function exportJson(page, capture) {
  await openWorkstation(page);
  await clickMode(page, "设置");
  await openSettings(page, "导出与备份");
  const card = page.locator("#settings-export");
  await card.scrollIntoViewIfNeeded();
  await card.getByRole("radio", { name: /JSON/ }).check();
  await capture("format");
  const downloading = page.waitForEvent("download");
  await card.getByRole("button", { name: /^导出/ }).click();
  const download = await downloading;
  const name = download.suggestedFilename();
  if (!/^paper-field-export-\d{8}-\d{6}\.json$/.test(name)) {
    throw new Error(`expected a paper-field-export-*.json download, got ${name}`);
  }
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(Buffer.from(chunk));
  const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (data.format !== "paper-field-library" || data.formatVersion !== 1) {
    throw new Error(`unexpected export header: ${JSON.stringify({ format: data.format, formatVersion: data.formatVersion })}`);
  }
  const titles = data.papers.map((paper) => paper.titleZh ?? paper.title);
  for (const title of [LLAVA_TITLE, CLIP_TITLE]) {
    if (!titles.includes(title)) throw new Error(`JSON export is missing ${title}: ${titles.join(", ")}`);
  }
  const llava = data.papers.find((paper) => paper.titleZh === LLAVA_TITLE);
  if (llava.readingStatus !== "read" || !llava.readAt || !llava.notes?.summary?.content) {
    throw new Error("JSON export dropped the read status, read time, or notes of the read paper");
  }
}

/** 滚动区：长列表能滚到底、细条不占宽度；宽表横向滚动且条吸在可视区底部；轨道上的命中与小节点了就到。 */
async function scrollAreas(page, capture) {
  await openWorkstation(page);
  const title = "滚动区验收长文";
  await page.evaluate(async (name) => {
    const { repo } = await import("/src/lib/repo.ts");
    const [domain] = await repo.listDomains();
    for (let i = 1; i <= 24; i += 1) await repo.createPaper({ domainId: domain.id, title: `列表占位 ${i}` });
    const paper = await repo.createPaper({ domainId: domain.id, title: name });
    const columns = Array.from({ length: 16 }, (_, i) => `Metric${i + 1}`);
    const row = (cells) => `| ${cells.join(" | ")} |`;
    const table = [row(columns), row(columns.map(() => "---"))]
      .concat(Array.from({ length: 60 }, (_, r) => row(columns.map((_, c) => `value${r}.${c}`))))
      .join("\n");
    const prose = "Attention relates positions of a sequence. ".repeat(40);
    const sections = Array.from({ length: 8 }, (_, i) => `## Part ${i + 1}\n\n${prose}\n\n${i === 2 ? table : prose}`);
    await repo.saveParsedMarkdown(paper.id, `${sections.join("\n\n")}\n\nThe needle sits here.`);
  }, title);
  await page.waitForTimeout(300);
  await page.reload({ waitUntil: "domcontentloaded" });

  const list = paperList(page);
  await list.getByRole("button", { name: /列表占位 24/ }).waitFor({ timeout: 45000 });
  // 边缘投影跟着位置走：开头只有下边藏着内容，滚到底只剩上边。
  const listEdges = (edges) => page.locator(`.ef-scroll${edges}:has(> .ef-paper-list)`).waitFor({ state: "attached" });
  await listEdges("[data-below]:not([data-above])");
  await list.hover();
  await page.mouse.wheel(0, 20000);
  await page.waitForFunction(() => {
    const el = document.querySelector(".ef-paper-list");
    return el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
  });
  await listEdges("[data-above]:not([data-below])");
  await list.evaluate((el) => {
    if (el.offsetWidth !== el.clientWidth) throw new Error("the paper list lost width to a scroll bar");
  });
  await page.mouse.wheel(0, -20000);

  // ↑↓ 选到列表外的论文时，列表跟过去。
  const selectedInView = () =>
    page.waitForFunction(() => {
      const view = document.querySelector(".ef-paper-list").getBoundingClientRect();
      const row = document.querySelector('.ef-paper-list [aria-current="true"]')?.getBoundingClientRect();
      return row && row.top >= view.top && row.bottom <= view.bottom;
    });
  for (let i = 0; i < 16; i += 1) await page.keyboard.press("ArrowDown");
  await selectedInView();
  if (!(await list.evaluate((el) => el.scrollTop))) throw new Error("16 presses of ArrowDown never scrolled the list");
  for (let i = 0; i < 16; i += 1) await page.keyboard.press("ArrowUp");
  await selectedInView();
  await page.mouse.wheel(0, -20000);

  await list.getByRole("button", { name: new RegExp(title) }).click();
  await page.getByRole("heading", { name: title, level: 1 }).waitFor();
  await page.locator("#fulltext > summary").click();
  await page.locator("#fulltext table").evaluate((table) => {
    table.scrollIntoView({ block: "start" });
    if (table.scrollWidth <= table.clientWidth) throw new Error("a 16-column table was squeezed instead of scrolling");
  });
  await page.locator(".ef-md-wide > .ef-scroll-bar[data-stuck]").waitFor({ state: "attached" });
  await capture("wide-table");

  await page.getByRole("searchbox", { name: "检索全文" }).fill("needle");
  const match = page.locator("#read-scroll ~ .ef-scroll-bar > .is-match");
  await match.waitFor();
  const at = await match.boundingBox();
  await page.mouse.move(at.x + 6, at.y + 2);
  await page.locator(".ef-scroll-card").filter({ hasText: "The needle sits here." }).waitFor();
  await capture("match-card");
  await page.mouse.click(at.x + 6, at.y + 2);
  await page.waitForFunction(() => {
    const view = document.querySelector("#read-scroll").getBoundingClientRect();
    const hit = document.querySelector("mark.ef-ft-hit").getBoundingClientRect();
    return hit.top >= view.top && hit.bottom <= view.bottom;
  });

  const tick = await page.locator("#read-scroll ~ .ef-scroll-bar > .is-landmark").nth(1).boundingBox();
  const right = await page.locator("#read-scroll").evaluate((el) => el.getBoundingClientRect().right);
  await page.mouse.move(right - 15, tick.y + 1);
  await page.locator(".ef-scroll-card").filter({ hasText: "Part 2" }).waitFor();
  await page.mouse.click(right - 15, tick.y + 1);
  await page.waitForFunction(() => {
    const view = document.querySelector("#read-scroll").getBoundingClientRect();
    return Math.abs(document.querySelector("#ft-sec-1").getBoundingClientRect().top - view.top - 24) < 2;
  });
}

/** 入场退场是 Web Animations，jsdom 里不播：连续开合后不能留下残影、半透明或错位。 */
async function interruptedMotion(page, capture) {
  await openWorkstation(page);
  await paperList(page).getByRole("button", { name: new RegExp(LLAVA_TITLE) }).click();
  // 指针移开论文行：停在上面会按时弹出悬停标签，它的淡入不是残留。
  await page.mouse.move(0, 0);
  const hammer = async (selector, times) => {
    for (let i = 0; i < times; i += 1) {
      await page.evaluate((s) => document.querySelector(s).click(), selector);
      await page.waitForTimeout([30, 70, 15, 110, 45][i % 5]);
    }
  };
  await hammer(".ef-domain-picker", 8);
  await hammer(".ef-more-btn", 8);
  await hammer("#jobs-toggle", 8);
  await hammer(".ef-note-fold", 8);
  await hammer(".ef-context-fold", 8);
  for (let i = 0; i < 5; i += 1) {
    await page.evaluate(() => document.querySelector(".ef-add-paper").click());
    await page.waitForTimeout(40 + i * 25);
    await page.keyboard.press("Escape");
  }
  await page.waitForTimeout(900);
  const left = await page.evaluate(() => ({
    ghosts: document.querySelectorAll(".pf-leaving").length,
    inert: document.querySelectorAll("[inert]").length,
    dialogs: document.querySelectorAll(".ef-dialog").length,
    shell: document.querySelector(".ef-shell").style.cssText,
    running: document
      .getAnimations()
      .filter((a) => a.effect?.getTiming().iterations === 1 && a.playState === "running").length,
  }));
  if (left.ghosts || left.inert || left.dialogs || left.shell || left.running) {
    throw new Error(`连续开合后有残留：${JSON.stringify(left)}`);
  }

  // 编辑框一边展开一边滚到顶部：滚动不能被还没长出来的高度截短。
  await page.getByRole("button", { name: "编辑总结" }).click();
  await page.waitForTimeout(1200);
  const gap = await page.evaluate(
    () =>
      document.querySelector(".ef-note.is-editing").getBoundingClientRect().top -
      document.querySelector("#read-scroll").getBoundingClientRect().top,
  );
  if (gap > 40) throw new Error(`编辑中的笔记没有滚到顶部，差 ${Math.round(gap)}px`);

  // 编辑框随内容长高：框里不滚动，写到底时按钮行仍然看得见。
  // macOS 上 Control+End 不移动 textarea 的光标，在 Windows 与 Linux 上移动；macOS 用 ⌘↓。
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End");
  for (let i = 1; i <= 30; i += 1) await page.keyboard.type(`\n第 ${i} 行`);
  await page.waitForTimeout(900);
  const grown = await page.evaluate(() => {
    const field = document.querySelector(".ef-fold textarea");
    const view = document.querySelector("#read-scroll").getBoundingClientRect();
    const actions = document.querySelector(".ef-edit-actions").getBoundingClientRect();
    return { hidden: field.scrollHeight - field.clientHeight, below: Math.round(actions.bottom - view.bottom) };
  });
  if (grown.hidden > 1 || grown.below > 0) throw new Error(`编辑框没有跟着内容长高：${JSON.stringify(grown)}`);
  await capture("note-grown");

  // 直接点另一块：上一块存好并收起，不留外框；新的一块在视线里。
  await page.getByRole("button", { name: "编辑亮点" }).click();
  await page.waitForTimeout(1600);
  const moved = await page.evaluate(() => ({
    editing: [...document.querySelectorAll(".ef-note.is-editing")].map((el) => el.id).join(),
    ghosts: document.querySelectorAll(".ef-fold-ghost").length,
    saved: document.querySelector("#note-summary .ef-note-text")?.textContent.includes("第 30 行"),
    top: Math.round(
      document.querySelector("#note-highlights").getBoundingClientRect().top -
        document.querySelector("#read-scroll").getBoundingClientRect().top,
    ),
  }));
  if (moved.editing !== "note-highlights" || moved.ghosts || !moved.saved || moved.top < 0 || moved.top > 400) {
    throw new Error(`切换笔记后状态不对：${JSON.stringify(moved)}`);
  }
  await capture("note-switched");
}

/** 左侧导航栏：点领域直接切换，拖宽、收起、专注阅读，重开后记得宽度和开合。 */
async function sidebar(page, capture) {
  await openWorkstation(page);
  const nav = page.getByRole("navigation", { name: "主导航" });
  const width = () => nav.evaluate((el) => el.offsetWidth);
  const expectWidth = async (want, when) => {
    const got = await width();
    if (got !== want) throw new Error(`${when}：导航栏宽 ${got}px，应为 ${want}px`);
  };
  await clickMode(page, "归档");
  await nav.getByRole("button", { name: "指令对齐", exact: true }).click();
  await page.getByRole("button", { name: /切换领域：指令对齐/ }).waitFor();
  await paperList(page).getByRole("button", { name: new RegExp(INSTRUCT_TITLE) }).waitFor();
  await capture("domain-switched");

  const edge = page.getByRole("separator", { name: "侧边栏宽度" });
  const box = await edge.boundingBox();
  const x = box.x + box.width / 2;
  const before = await width();
  await page.mouse.move(x, 500);
  await page.mouse.down();
  await page.mouse.move(x + 40, 500, { steps: 4 });
  await page.mouse.up();
  await expectWidth(before + 40, "拖动边线后");

  await page.getByRole("button", { name: "专注阅读" }).click();
  await nav.getByRole("list", { name: "研究领域" }).waitFor({ state: "detached" });
  await page.getByRole("button", { name: "退出专注" }).click();
  await expectWidth(before + 40, "退出专注后");

  await nav.getByRole("button", { name: "收起侧边栏" }).click();
  await expectWidth(72, "收起后");
  await page.reload({ waitUntil: "domcontentloaded" });
  await nav.getByRole("button", { name: "展开侧边栏" }).click();
  await expectWidth(before + 40, "重开并展开后");
}

const TRANSLATION = "LLaVA 把 CLIP 视觉编码器与 Vicuna 语言模型连接起来。它用 GPT-4 生成的多模态指令数据训练，让模型能在开放式对话中遵循视觉指令。";

/** 翻译摘要：打字时下面不动、可以直接显示，译文重载后还在。 */
async function translateAbstract(page) {
  await page.addInitScript(() => {
    const provider = { id: "t", presetId: "custom", label: "测试", baseUrl: "https://llm.test/v1", model: "m", enabled: true, requiresKey: true, apiKey: "k" };
    localStorage.setItem("paper-field.llm", JSON.stringify({ version: 2, providers: [provider] }));
  });
  let calls = 0;
  let release = () => {};
  await page.route("https://llm.test/**", async (route) => {
    calls += 1;
    await new Promise((resolve) => (release = resolve));
    const message = { content: JSON.stringify({ translation: TRANSLATION }) };
    await route.fulfill({ json: { choices: [{ finish_reason: "stop", message }] }, headers: { "access-control-allow-origin": "*" } }).catch(() => {});
  });
  const waitForCall = async (count) => {
    for (let i = 0; calls < count; i += 1) {
      if (i > 100) throw new Error("翻译请求没有发出");
      await page.waitForTimeout(50);
    }
  };
  await openWorkstation(page);
  await paperList(page).getByRole("button", { name: new RegExp(LLAVA_TITLE) }).click();
  await page.getByRole("heading", { name: LLAVA_TITLE, level: 1 }).waitFor();
  const abstract = page.locator("#abstract");
  await abstract.getByRole("button", { name: "翻译摘要" }).click();
  await waitForCall(1);
  await abstract.getByRole("button", { name: "取消" }).click();
  await abstract.getByRole("button", { name: "翻译摘要" }).click();
  await waitForCall(2);
  release();
  await abstract.locator(".ef-tw.is-typing").waitFor();
  // 高度先长到全文，之后不再变。
  await page.waitForTimeout(400);
  const height = () => abstract.evaluate((el) => el.getBoundingClientRect().height);
  const before = await height();
  await page.waitForTimeout(600);
  const shown = await abstract.locator(".ef-tw p > span").first().textContent();
  if (!shown || shown.length >= TRANSLATION.length) throw new Error(`打字没有逐步进行：${shown}`);
  if ((await height()) !== before) throw new Error("打字时版面在动");
  await abstract.getByRole("button", { name: "直接显示" }).click();
  await abstract.getByText(TRANSLATION).waitFor();
  if ((await height()) !== before) throw new Error("打完时版面跳了一下");
  await page.reload({ waitUntil: "domcontentloaded" });
  await paperList(page).getByRole("button", { name: new RegExp(LLAVA_TITLE) }).click();
  await abstract.getByText(TRANSLATION).waitFor();
  await abstract.getByRole("button", { name: "收起译文" }).click();
  await abstract.getByText(TRANSLATION).waitFor({ state: "detached" });
}

export const journeys = [
  {
    name: "reading-shell",
    entry: "主导航：阅读、接下来读、归档、入库、设置",
    proves: "五个页面可切换，状态栏计数正确，归档只列已读论文，入库只列要核对的论文",
    sources: ["src/App.tsx", "src/components/Shell.tsx", "src/components/FieldView.tsx", "src/lib/seed.ts"],
    run: readingShell,
  },
  {
    name: "intake-review",
    entry: "入库 → 填标题 → 确认",
    proves: "核对一篇后离开队列，标题、作者、年份存进文库",
    sources: ["src/components/IntakeView.tsx", "src/lib/intake.ts", "src/App.tsx"],
    run: intakeReview,
  },
  {
    name: "sidebar",
    entry: "主导航 → 领域列表、右边线、收起按钮",
    proves: "点领域直接切换，拖宽与收起生效，重开后保持",
    sources: ["src/components/Shell.tsx", "src/lib/sidebarPrefs.ts", "src/App.tsx"],
    run: sidebar,
  },
  {
    name: "paper-list-and-notes",
    entry: "阅读 → 搜索论文 → 写总结 → 保存笔记",
    proves: "跨领域搜索能打开论文，手写保存后显示来源",
    sources: ["src/components/PaperSearch.tsx", "src/components/Dossier.tsx", "src/lib/searchQuery.ts"],
    run: paperListAndNotes,
  },
  {
    name: "click-while-editing",
    entry: "阅读 → 写总结 → 直接点「写亮点」",
    proves: "编辑框开着时点另一块笔记，点击不落空，前一块自动保存",
    sources: ["src/components/Dossier.tsx", "src/lib/press.ts"],
    run: clickWhileEditing,
  },
  {
    name: "add-paper-manual",
    entry: "阅读 → 添加论文 → 创建论文",
    proves: "没有 PDF 也能创建论文，标题保持用户输入",
    sources: ["src/components/Dialogs.tsx", "src/store.ts"],
    run: addPaperManual,
  },
  {
    name: "mark-reading-status",
    entry: "阅读 → 资料栏 → 修改阅读状态 → 记录复读",
    proves: "改为已读后状态栏计数增加、复读记录入 SQLite 重载不丢，论文进入归档",
    sources: ["src/components/Dossier.tsx", "src/components/FieldView.tsx", "src/store.ts"],
    run: markReadingStatus,
  },
  {
    name: "system-settings",
    entry: "主导航 → 设置",
    proves: "设置分区完整，文献库联系邮箱可保存",
    sources: ["src/components/SystemView.tsx", "src/lib/biblio.ts", "src/lib/settings.ts"],
    run: systemSettings,
  },
  {
    name: "reading-holds",
    entry: "打开文件名论文 → 就用这个标题 → 移动领域 → Ctrl R → 设置",
    proves: "就用这个标题、空笔记、移动领域、撤销已读、起草清单和浏览器内禁用恢复",
    sources: ["src/components/Dossier.tsx", "src/components/Dialogs.tsx", "src/components/SystemView.tsx", "src/store.ts"],
    run: readingHolds,
  },
  {
    name: "export-json",
    entry: "主导航 → 设置 → 导出 → JSON",
    proves: "导出一个可直接解析的 .json，含阅读状态、已读时间与笔记",
    sources: ["src/lib/export.ts", "src/components/SystemView.tsx", "src/store.ts"],
    run: exportJson,
  },
  {
    name: "scroll-areas",
    entry: "阅读 → 滚动论文列表 → 打开长文 → 展开全文 → 检索全文",
    proves: "列表能滚到底、不丢宽度、边缘投影随位置出现，跟随 ↑↓ 选中，宽表横向滚动，轨道上的命中与小节可指可点",
    sources: ["src/components/ScrollArea.tsx", "src/lib/scrollTrack.ts", "src/lib/fulltextTrack.ts"],
    run: scrollAreas,
  },
  {
    name: "interrupted-motion",
    entry: "快速连续开合领域菜单、更多操作、任务面板、笔记、资料栏小节与对话框 → 编辑总结",
    proves: "打断入场或退场后没有残影、停在半路的动画或缩小的页面，编辑中的笔记滚到顶部",
    sources: ["src/lib/motion.ts", "src/components/motion.tsx", "src/components/ui.tsx"],
    run: interruptedMotion,
  },
  {
    name: "translate-abstract",
    entry: "阅读 → 翻译摘要 → 取消 → 再翻译 → 直接显示 → 重载",
    proves: "译文逐字打出且版面不动，能取消和跳过，重载后还在",
    sources: ["src/components/AbstractSection.tsx", "src/components/Typewriter.tsx", "src/lib/translate.ts"],
    run: translateAbstract,
  },
];
