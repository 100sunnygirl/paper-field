# Paper Field / 论文现场

Local-first research-paper notes for macOS and Windows. Organize papers by research domain, let an optional LLM fill structured metadata, then write notes in your own voice and mark read yourself.

按研究领域组织的论文笔记台：入库时可用 LLM 预填基础信息，阅读后由你补全洞察并**手动**标记已读。LLM 永远不会把论文标成已读。

## Reading-workstation UI pass / 阅读工作台改版

The product chrome is a **reading workstation**: a pale mode rail with the brand mark on top, paper list, document stage, context rail and a thin status strip. Ink (`#1C1E1A`) means selected, focused or in progress everywhere: a picked option is ink with white text, the open paper has a 2px ink frame, a progress bar is ink. Pale tints never mark a selection. Signal yellow (`#FFFA00`) belongs to the brand mark, small icons on ink, and the segment or step now running, and is never a frame. Primary buttons are ink with white text; green, amber and red mark done, pending and failed. Body text uses `#30332F` on surface `#FFFFFF`.

Edges say what an element is: a region ends in one visible line; a thing you can open or act on as a whole (a paper, a settings topic, the five notes) is one outlined card; rows inside a card are split by hairlines; buttons, selects and inputs always carry an outline; floating layers add a shadow. A fixed bar sits above the content that scrolls under it: any scroll area shows a soft edge shadow on each side where content is still hidden (`ScrollArea` draws it; nothing to add per screen). Cards are not nested, except for the providers and parsing sources in settings. Empty content takes one row, not a blank block. Spacing uses a 4px scale (4 / 8 / 12 / 16 / 20 / 24 / 32 / 48px, `--pf-space-*`): one left line per column, rows of equal height within a list, equal distance above and below a divider, a heading closer to its own content than to the group before it, and tighter gaps within a group than between groups. UI type is a single stack (`Inter / PingFang SC / Noto Sans CJK SC`) on an 11 / 13 / 14 / 15 / 18 / 26px scale; numbers use tabular figures, and monospace is only for code, shortcuts and logs. The reading column holds 40 CJK characters per line and scales with the body size.

产品界面是阅读工作台：浅色导航轨（品牌标志在轨顶）、论文列表、正文舞台、资料栏和一条细状态栏。选中、聚焦和进行中都用墨色（`#1C1E1A`）：选中的选项是墨底白字，打开的论文是墨色边框，本页目录当前一节是左侧粗竖条，进度条是墨色；不用浅底表示选中。完成是绿字加勾，不加底色。信号黄（`#FFFA00`）只出现在品牌标志、墨底上的小图标，以及正在处理的一格或一步，不用来画框。主按钮是墨底白字，一屏一个；视图切换和行内的次要操作只有图标和文字，不画框；绿、琥珀、红分别表示完成、待处理、失败。

边界说明元素是什么：区域以一条看得见的线收边；能整体打开或操作的东西（一篇论文、一项设置、五块笔记）是一张描边卡片；卡片里的行用发丝线分开；按钮、选择框、输入框一律有描边；浮层再加投影。固定的栏在上层，内容从它下面滑过：滚动区哪一边还藏着内容，哪一边就有一道浅影（由 `ScrollArea` 统一画，各界面不用另写）。卡片不套卡片。设置页左侧选一类、右侧只显示这一类，每项占一行：名称在左、控件在右；字号与控件高度比其他界面大一档。没有内容的块只占一行，不留大片空白。间距以 4px 为单位，取 4 / 8 / 12 / 16 / 20 / 24 / 32 / 48px（`--pf-space-*`）：一栏只有一条左线；同一列表里每行等高；分隔线上下距离相等；标题离自己的内容比离上一组近；组内总是小于组间。界面字号走 11 / 13 / 14 / 15 / 18 / 26px，正文每行 40 个汉字、随字号一起缩放。界面上不放说明文字，用法与数据去向写在本文档。现场笔记顺序为总结 → 亮点 → 不足 → 启示 → 备注。

## Phase 1 scope

- Domain CRUD and paper CRUD (title, Chinese title, abstract, year, venue, DOI, arXiv, ordered authors with affiliation/lab, labs, PDF/code/project URLs, `codeOpenSource`, tags)
- Note blocks in Markdown: remarks / summary / highlights / weaknesses / implications, each with `manual|llm` source and user-edited flag
- Reading status `unread | reading | read` — **only the user** can mark read
- Add-paper flow: title and/or arXiv/DOI/PDF path → create in domain → optional `prepareMeta` → optional `draftNotes`
- User-supplied OpenAI-compatible API key (base URL + model + key). Real cancelable HTTP jobs. No key: full manual entry still works
- **Reading-first IA:** the selected paper’s title, abstract, and **现场笔记** (总结 / 亮点 / 不足 / 启示 / 备注) live on a white document stage. Authors, DOI, links, reading status, TOC, and AI actions sit in the context rail. **打开 PDF** is the page primary. LLM never auto-marks read.
- Modes: 阅读 / 接下来读 / 归档 / 入库 / 设置 — 接下来读 (every unread paper plus your own short queue) and 归档 keep the same navigator + stage shell; 设置 uses the remaining width
- **入库** answers one question: which newly added papers are not ready, and what is needed from you. Papers whose title is still a file name are reviewed one at a time — queue on the left, PDF first page in the middle, title / authors / venue / year / domain on the right. Parsing in progress, failed parses, unparsed papers and files that failed to import sit in one line below the queue. Ready papers never appear here, and the number in the navigation counts only what needs you
- Status strip: papers read (x/y), the 任务 button, and unsaved drafts when there are any. MinerU appears only when it cannot be reached
- **Jobs panel (任务面板):** click 任务 in the strip or press ⌘J to see what is running — batch progress, per-job stage and page progress, the queue and recent results
- Search and Markdown export of a domain
- Keyboard: ↑↓ list, ⌘N 添加论文, ⌘R 标记已读, ⌘K 搜索
- Move paper across domains via 工具条「⋯ 更多操作」→ 移动到领域 (stays where you are by default; the toast offers 去看看 / 撤销). Deleted papers and domains stay in 设置 → 导出与备份 → 回收站 for 30 days plus a 7-day grace period (a system clock that jumps never empties it); unsaved note drafts go with them; purging also removes the library PDF copy, never the original file

## Run from source

Prerequisites:

1. **Node.js 24+** (npm)
2. **Rust stable** via [rustup](https://rustup.rs)
3. macOS 15+: Xcode Command Line Tools (`xcode-select --install`)
4. Windows 10+ x64: Visual Studio Build Tools with **Desktop development with C++**, and Microsoft Edge WebView2 Runtime

```bash
git clone <this-repo>
cd paper-field
npm install
npm run tauri dev
```

The desktop window is the real app (`npm run tauri dev`). SQLite lives in the platform app data directory. LLM API keys and the MinerU token are stored in the macOS Keychain (Windows Credential Manager on Windows). The settings files keep provider URLs and models only; keys are not written back into `llm-settings.json` or `mineru-settings.json`. On Linux, where this repo's dev VM has no Keychain, the same values go to a mode-0600 `secrets.json` beside the settings files. Browser preview still keeps keys in `localStorage`. Plaintext keys mirrored into `tauri-plugin-store` by older versions are deleted automatically on every save.

To ship a `.app` / `.dmg` on macOS:

```bash
npm run tauri build
```

To ship the Windows NSIS installer:

```powershell
npm run tauri build -- --target x86_64-pc-windows-msvc
```

The installer is emitted under `src-tauri\target\x86_64-pc-windows-msvc\release\bundle\nsis\`.

User-facing changes per version are in [CHANGELOG.md](CHANGELOG.md).

After merging, pushing a `v*` tag triggers the Desktop workflow. GitHub builds the Windows installer and a universal macOS `.dmg` in the cloud, then attaches both plus `SHA256SUMS.txt` to the same GitHub Release.

Before building, the workflow checks the tag: it must equal the version in `package.json`, `package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and `src-tauri/Cargo.lock` (check locally with `python3 scripts/check_version.py --tag vX.Y.Z`), the tagged commit must be on `main`, and the newest CI run on `main` for that exact commit must have passed (an older success doesn't count if a later run or rerun failed). The job waits up to 20 minutes for that CI run to start and up to 45 minutes for it to finish. Bump the version on `main` first, then tag that commit. Any commit on `main` that CI passed can be tagged, including an older one, so re-releasing an old version is possible and would become the latest release.

The release is saved as a **draft**. Before that, each installer is installed and launched on Windows, Apple-silicon macOS and Intel macOS runners. Nobody gets the new version, including the in-app updater, until someone opens the draft on GitHub and clicks **Publish release**. Publishing runs `release-published.yml`, which downloads the public update files and checks them against `SHA256SUMS.txt`.

### UI-only preview (browser)

`npm run dev` serves the React shell at `http://127.0.0.1:43173` with a sql.js + IndexedDB fallback. Use this when you do not want to launch the Tauri webview stack. Browser LLM calls may fail CORS; the desktop app proxies completions in Rust.

```bash
npm install
npm run dev
```

Development builds (`npm run dev` and `npm run tauri dev`) show a **Motion** button in the middle of the status bar. It opens a panel for tuning how menus, dialogs, sections, lists and notifications come in. **Copy** gives you the values as CSS custom properties: paste them into `:root` in `src/styles/workstation.css` and update the matching defaults in `src/lib/motionTokens.ts` (a test keeps the two in step). The panel is not part of production builds.

## Continuous integration

See [CI coverage and rollout notes](.github/CI.md) for the frontend checks, native Windows/macOS Rust matrix, stable CI Gate, and remaining desktop E2E/install coverage. The existing Desktop packaging and release workflow is unchanged.

## Set API key

1. Open **设置 → AI 服务** and add a service
2. Set an OpenAI-compatible **Base URL** (default `https://api.openai.com/v1`) and **model**
3. Paste the key and save
4. Press the test button to check the connection
5. On a paper, run **补全论文信息** then optionally **起草阅读笔记**
6. When you are done reading, set **已读** in the context rail (⌘R)

Without a key, add papers and edit every field by hand. Sample domains (多模态 / 指令对齐) and three papers load automatically on first launch.

**清除已保存的 Key**：「设置 → AI 服务」里，展开已保存 Key 的服务，点「清除 Key…」，二段确认后 Keychain（或 Linux 上的 `secrets.json`）中的 Key 即被删除（`tauri-plugin-store` 里的历史镜像也会一并清掉）。所有已保存的密钥也列在「设置 → 密钥」里，可以逐项或全部清除。

**文献库**：不配置也能查。「设置 → 文献库」里的联系邮箱、OpenAlex Key、Semantic Scholar Key 都是可选项，只改变请求走公共池还是礼貌池 / 个人额度，不改变查哪些库、按什么顺序查。论文标题和 DOI 会发送到这些服务，OpenAlex 会把请求日志保留 90 天。OpenAlex 的 Key 同时是 openalex.org 的登录密码，请妥善保管。联系邮箱只发给 Crossref（`mailto` 和 User-Agent），不会发给 OpenAlex。两个 Key 进系统钥匙串（Linux 上是 `secrets.json`），不会写进设置 JSON。两个 Key 可以分别清除，同样二段确认。

查询顺序固定：有 arXiv id 时先问 arXiv，再用 Semantic Scholar 补 DOI 和期刊；有 DOI 时先问 Crossref，再问 OpenAlex 的单条 DOI（这条不占搜索额度）；只有标题时先问 OpenAlex 搜索，再问 Semantic Scholar 的标题匹配，最后问 Crossref。标题先做 NFKC、大小写和标点归一；归一后完全相同时，还要有相同标识符、年份相差不超过一年、前两位作者姓氏重合，或标题本身够独特（拉丁文 ≥4 个词或 ≥24 个字符、中日韩 ≥8 个字）之一佐证；不完全相同时，字符 3-gram Dice 与归一化编辑距离要一个 ≥0.90、另一个 ≥0.70，长度比 ≥0.85，并且必须有年份或作者佐证。标识符或年份冲突的候选直接丢掉。返回的 DOI 或 arXiv id 必须和请求的一致，对不上就记一笔原因并继续下一个来源，不会因为 429、403 或断网停掉整次查询。全部落空之后才把仍然空白的字段交给模型。来源徽章会写成「文献库 · Crossref」这样的具体库名。某个库因为没配置而失败时，结果旁边有一行说明，并链到设置里的文献库。

文献库查到的值会替换此前由模型填上的字段（包括旧库里迁移时标成「模型」的字段），也会替换导入 PDF 时从文件名取的临时标题（来源记为 `file`）。你手改过的字段仍然保留，除非在确认对话框里选择覆盖；请求发出后你又改过的字段，即使选了覆盖也不动。模型不写 DOI、arXiv id 和年份，也不会覆盖文献库写下的值。普通补全不会用一个文献库的值换掉另一个文献库已经写下的值；「刷新链接」跳过本地缓存重新查询，并允许文献库之间更新。值没有变化的字段不改来源徽章。标题对不上时仍由模型按原来的「模型」徽章补全，不另加待核实标记。

手动添加时只要填了 arXiv 或 DOI，即使没有 PDF 也会查一次。同一篇论文的查询结果会在本地缓存约一天。代码链接和项目页写入后再做 HTTP HEAD/GET 校验：只有明确的 404/410 或无效地址才会被清掉，超时、限流等不确定结果保留原值；校验期间你改过的链接不会被动。手动填写的链接不校验。资料栏的「刷新链接」只做这次查询，不调用模型。

**备份与恢复**：「设置 → 导出与备份」里有「备份」和「恢复」，保存 / 打开对话框由桌面端原生弹出。备份是一个 zip：`paper-field.db`、文库里的 PDF、不含密钥的设置 JSON，以及最后写入的 `manifest.json`（先写 `.partial` 再改名，半截的备份不会冒充完整文件）。恢复分两步：先把 zip 解到 `.restore-staging/`，对照清单核对条目、检查数据库完整性和版本，写好恢复标记后重启；下次启动、打开数据库之前，才把现有的数据库（连同 `-wal`/`-shm`）、PDF 和设置整体移进 `pre-restore-<时间>/` 目录，再换上新文件。中途失败会按标记回滚；回滚不删任何文件，挡路的文件移进 `quarantine-<时间>/`。

此外桌面版每天自动留一份校验过的数据库副本 `paper-field.db.auto-v<版本>-p<论文数>-<时间>`（不含 PDF，与文库在同一块磁盘上，不能代替备份到别处）：保留最近 3 份、最近 3 周和 2 个月各一份，以及论文最多的一份。数据库文件不见了但目录里有过文库（PDF、备份、换下来的旧库）时，应用不会新建空文库，而是在启动页列出能恢复的副本；要从空文库开始得由用户确认。

导入 PDF 时桌面版把文件复制进应用支持目录的 `library/`，数据库里只记相对路径 `library/<文件名>`（原路径留在 `pdf_original_path`），整个数据目录搬到另一台电脑或从备份恢复后仍能打开 PDF；旧库里指向 `library/` 的绝对路径会在启动时自动改写为相对路径。

## MinerU 解析服务 / MinerU providers

导入 PDF 后交给 MinerU 解析。「设置」里的「MinerU 解析服务」支持三种来源，每种占一行；「全部测试」一次测完，每行显示自己的结果：

| 来源 | 适用场景 | 关键字段 |
|---|---|---|
| 本机 | MinerU 文档库与本应用在同一台电脑 | Socket 路径（默认 `~/.mineru/doclib.sock`） |
| 远程电脑 | MinerU 部署在另一台电脑（如 iMac）——**即原有 doclib.sock 方案，字段原样保留，旧部署无需改动** | 主机 / 端口 / 用户 / 私钥 / 远程 Socket 路径 / 远程暂存目录 |
| MinerU 官网 | mineru.net 云端解析，无需本机部署 | Token（在 mineru.net 获取）、模型版本（pipeline / vlm）、语言（中 / 英） |

Windows notes: local doclib access requires a curl build with `--unix-socket` support (Windows System32 curl provides it); 远程电脑 (over SSH) requires the optional OpenSSH Client feature. The installer is currently unsigned, so Windows SmartScreen may show a warning before you choose **More info → Run anyway**.

- **使用顺序**：可以用 ↑↓ 调整，调整后立即保存（只保存顺序，表单里其他没保存的修改不受影响）；导入按这个顺序用第一个连得上的服务，正在用的那一行标「使用中」。
- **自动补全**：解析完成后若已配置 AI Key，会自动补全元数据；AI 只填空白字段，从不覆盖你手动改过的内容（`overwrite=false` 语义）。
- **解析质量 / 页码范围**：解析质量只对本机和远程电脑有效，MinerU 官网用「模型版本」；页码范围非 `all` 时，官网的请求随同一次提交带上 `page_ranges`。

### MinerU 官网的限额与错误码

单文件 ≤ 200MB、≤ 200 页、单批 ≤ 50 个文件、每账号每日 1000 页最高优先级额度。常见错误码中文对照：

| 错误码 | 含义 |
|---|---|
| A0202 / A0211 | Token 无效 / Token 过期，请到 mineru.net 重新获取 |
| -60005 | 文件超过 200MB |
| -60006 | 文件超过 200 页 |
| -60018 | 当日 1000 页额度已用尽 |
| -60012 | 任务不存在（正常情况下仅探测连接时出现） |

**Token 存储位置**：桌面端存进系统钥匙串（macOS Keychain / Windows Credential Manager；Linux 为权限 0600 的 `secrets.json`），`mineru-settings.json` 只留非密钥配置。界面上永不回显（只显示「已保存」），也不会写入 `tauri-plugin-store`。需要删除时到「设置 → 密钥」。

### 解析恢复语义（同源原则）

轮询与恢复**只在同一来源内进行**：doclib 的 short_id 与官方 API 的 batch_id 属于不同命名空间，解析中途换源在客观上只能重新提交。因此：

- 某来源失效（探测失败或轮询报错）时，论文会标记为「解析失败」并提示原因；
- 跨源切换的唯一入口是论文资料栏的「重新解析」按钮：它会重置该论文的解析状态并按使用顺序重新选择来源提交；
- 每篇论文实际使用的来源记录在数据库中（资料栏「解析来源」行），重启后仍可继续轮询。


## 入库核对 / Intake review

- 标题来自文件名、后台也没有在处理的论文进入核对队列；文献库或 AI 补全了标题的论文自动离开，不用核对。
- PDF 首页由 [pdf.js](https://github.com/mozilla/pdf.js)（Apache-2.0）在应用内画出，文件只在本机读取，不上传；不执行 PDF 里的脚本。首页文字里读得出题名时会先填好，来源写「PDF 首页」，仍要你确认。
- 「确认，下一篇」把标题记为手动填写并换到下一篇，标题框里按回车也一样；「跳过」不保存，输入的内容在本次运行里保留。
- 「按标题查文献库」先保存标题，再按它查作者、发表和年份，查完停在这一篇等你确认。
- 解析失败的论文可以重试，也可以「直接去读」：之后不再催，仍列在「没有解析」里。

## 任务面板 / Jobs panel

点底部状态条的「任务」（或按 ⌘J）打开任务面板；入库页左下「正在处理」里点论文名也能打开并定位到那个任务（窄屏的入口在入库页标题旁）。面板是非模态浮层，打开时仍可继续阅读，Esc 或再按一次 ⌘J 收起。

| 区块 | 展示什么 |
|---|---|
| 批次卡 | 一次导入、重试或自动补全提交的整批论文：一篇一格的逐篇色块（完成 / 失败 / 取消 / 处理中 / 排队，超过 48 篇改为连续分段条）、成功失败小结、已用时间，以及按已完成各篇平均耗时估算的剩余时间。连续失败熔断后显示为「已暂停」并给出指引；进行中的 MinerU 批次可「停止本批」（二次确认） |
| 进行中 | 每个任务：阶段刻度（MinerU：提交 → 解析 → 取回全文；AI：排队 → 请求模型 → 写入结果）、使用的解析服务或 AI 服务、MinerU 官网回报的「已解析 n / 总页数」进度条、总用时与本阶段用时，可取消；标题可点，直接跳到该论文 |
| 排队 | 当前批次与后续批次中尚未开始的论文，「下一篇」置顶；MinerU 排队论文可单独移出队列（轮到时跳过，不提交解析） |
| 最近结束 | 最近 12 个已结束任务的结果、失败原因、用时与结束时刻；某篇最近一次解析失败或被取消时可直接「重新解析」 |
| 最近 7 天的批次 | 默认收起，展开看每一批的结果 |

数据来源：作业状态以 `llm_jobs` 表为准；阶段、批次与页进度是运行时实况（`src/lib/activity.ts`，只存内存，重启即清空——与启动时把没跑完的作业标成失败的做法一致）。

## 从源码安装 / Install from source

前置：macOS 15+、Xcode CLT（`xcode-select --install`）或 Windows 10+ x64、Visual Studio Build Tools（Desktop development with C++）、Rust（[rustup](https://rustup.rs)，stable MSVC）、Node.js 24+。

```bash
git clone https://github.com/100sunnygirl/paper-field.git
cd paper-field
npm install

# 开发运行（桌面窗口）
npm run tauri dev

# macOS：打可双击的 .app / .dmg
npm run tauri build

# Windows：打 NSIS 安装包
npm run tauri build -- --target x86_64-pc-windows-msvc
```

安装到「应用程序」：

```bash
APP="src-tauri/target/release/bundle/macos/Paper Field.app"
rm -rf "/Applications/Paper Field.app"
cp -R "$APP" "/Applications/Paper Field.app"
xattr -dr com.apple.quarantine "/Applications/Paper Field.app"
open "/Applications/Paper Field.app"
```

Windows 直接运行 `src-tauri\target\x86_64-pc-windows-msvc\release\bundle\nsis\Paper Field_0.2.18_x64-setup.exe`。默认按当前用户安装，不需要管理员权限；安装器会在缺少 WebView2 Runtime 时在线引导安装。

首次 release 编译会较久；之后增量会快很多。

## 更新代码后如何更新软件 / Update after pulling

本地笔记数据在应用数据目录，**不在** `.app` 包内，替换应用一般不会丢数据：

应用数据目录跟 bundle identifier 走。当前标识是 `com.paperfield.notes`（不再使用以 `.app` 结尾的 `com.paperfield.app`，那个后缀会让 macOS 把数据目录当成应用程序包，Tauri 也会在打包时警告）。

- macOS：`~/Library/Application Support/com.paperfield.notes/paper-field.db`
- Windows：`%APPDATA%\com.paperfield.notes\paper-field.db`（即 `C:\Users\<你>\AppData\Roaming\com.paperfield.notes\`）
- Linux 配置（含数据库、文库与设置）：`~/.config/com.paperfield.notes/`，若设置了 `XDG_CONFIG_HOME` 则用那个目录。数据目录是 `~/.local/share/com.paperfield.notes/`（或 `XDG_DATA_HOME`）
- 文库 PDF：同目录下的 `library/`
- 设置（不含密钥）：同目录下的 `llm-settings.json`、`mineru-settings.json`、`biblio-settings.json`（界面不回显 Key）
- 密钥：macOS Keychain / Windows Credential Manager，服务名仍是 `paper-field`（不随 bundle identifier 改成 `com.paperfield.notes`，所以换包之后原来的 Key 还在同一条钥匙串记录里）。Linux 为同目录 `secrets.json`（权限 0600）。浏览器预览仍用 `localStorage`。

**从旧目录迁移（只复制一次）**：第一次启动时，如果新目录还不存在或是空的，并且旧目录 `com.paperfield.app` 还在（macOS 的 `~/Library/Application Support/com.paperfield.app`、Windows 的 `%APPDATA%\com.paperfield.app`、Linux 的 `~/.config/com.paperfield.app` 与 `~/.local/share/com.paperfield.app`），应用会在打开数据库之前把旧目录里的全部内容**复制**到新目录。这包括 `paper-field.db`、`library/`、`llm-settings.json`、`mineru-settings.json`、`biblio-settings.json`，以及 Linux 上的 `secrets.json`。钥匙串里的密钥不在这个目录里，服务名保持 `paper-field`，不会因为换 identifier 而改名。旧目录留在原地，不会被删，也不会覆盖新目录里已经有的文件。复制成功后新目录里会留下标记文件 `.migrated-from-com.paperfield.app`，之后即使把新目录清空也不会再复制一次。终端里会有一行 `[paper-field] 已将应用数据从 … 复制到 …`。

更新步骤：

```bash
cd paper-field
git pull
npm install
npm run tauri build

APP="src-tauri/target/release/bundle/macos/Paper Field.app"
rm -rf "/Applications/Paper Field.app"
cp -R "$APP" "/Applications/Paper Field.app"
xattr -dr com.apple.quarantine "/Applications/Paper Field.app"
```

若只想验证 UI、暂不重打包，可先 `npm run tauri dev`。

浏览器预览（非桌面）：`npm run dev` → `http://127.0.0.1:43173`（LLM 可能遇 CORS，完整能力以桌面为准）。

## 签名、公证和自动更新 / Signing, notarization, and updates

桌面安装包默认可以**不签名**打出来。GitHub Actions 只有在下面这些仓库 Secrets 都已经填好时才会签名；缺任何一个，对应的步骤会跳过，Windows 安装包和 macOS `.dmg` 仍然会构建成功。不要把私钥或证书提交到仓库。

### 1. Apple 签名和公证（只影响 macOS）

需要一个 [Apple Developer](https://developer.apple.com/programs/) 账号（年费，用你自己的 Apple ID 注册）。证书和公证都在这个账号下完成。

1. 用钥匙串访问或 Xcode 生成一个 **Developer ID Application** 证书，并导出为 `.p12`（导出时设一个密码，记下来）。
2. 在终端把证书编成一行文本（macOS）：

   ```bash
   base64 -i Certificates.p12 | pbcopy
   ```

3. 打开 GitHub 仓库 → **Settings → Secrets and variables → Actions → New repository secret**，逐个添加：

   | Secret | 填什么 |
   |---|---|
   | `APPLE_CERTIFICATE` | 上一步复制的整段 base64（一行，不要换行） |
   | `APPLE_CERTIFICATE_PASSWORD` | 导出 `.p12` 时设的密码 |
   | `APPLE_SIGNING_IDENTITY` | 钥匙串里证书的全名，例如 `Developer ID Application: Your Name (TEAMID)` |
   | `APPLE_ID` | 你的 Apple ID 邮箱 |
   | `APPLE_PASSWORD` | 在 [account.apple.com](https://account.apple.com) 生成的 **App 专用密码**，不是 Apple ID 登录密码 |
   | `APPLE_TEAM_ID` | 开发者账号的 Team ID，10 位，在 [developer.apple.com/account](https://developer.apple.com/account) 的会员详情里 |

   这五项（外加证书密码）必须一起存在。少一个，工作流会当作未签名构建，避免公证走到一半失败。

4. 推一个 `v*` tag（例如 `v0.2.15`）。macOS 任务会导入证书、用该身份签名，并把 `.dmg` 提交公证。公证由 Apple 异步处理，第一次可能要几分钟；Tauri 会等公证结果。没有这些 secret 时，发布说明里会保留 Gatekeeper 的打开办法。

### 2. 更新签名密钥（检查更新用）

自动更新用另一对密钥，和 Apple 证书不是同一个。公钥写进应用，私钥只放在 GitHub Secret 里。

1. 在自己的电脑上生成（不要加到 git）：

   ```bash
   npm run tauri signer generate -- -w "$HOME/.tauri/paper-field.key"
   ```

   命令会问一个密码（可以留空）。它打印两段内容：公钥，以及私钥文件路径。私钥文件在 `~/.tauri/paper-field.key`，只留在你的电脑和 GitHub Secret 里。

2. 用打印出来的公钥**替换** `src-tauri/tauri.conf.json` 里 `plugins.updater.pubkey` 的整段值。本仓库已填入正式公钥（key ID `D7BE557F51D73642`）；fork 后自己发布时要换成你自己的公钥。公钥解码后的注释里含 `PLACEHOLDER` 时，设置页的「检查更新」不会联网，只提示尚未配置公钥。

3. 把私钥文件的**全部内容**存成 Secret `TAURI_SIGNING_PRIVATE_KEY`（不是文件路径；把文件打开，从 `untrusted comment` 起整段复制）。如果生成时设了密码，再加 Secret `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。没有私钥时，工作流会把 `createUpdaterArtifacts` 关掉，安装包照常产出，只是没有 `.sig` 和 `latest.json`。

4. 再推一个 `v*` tag。带私钥的构建会多出：

   - macOS：`*.app.tar.gz` 和同名 `.sig`（通用二进制同时给 `darwin-aarch64` 和 `darwin-x86_64`）
   - Windows：`*-setup.exe` 的同名 `.sig`（更新直接用安装包，没有单独的更新包）
   - 发布任务把这些收成 `latest.json`，缺任何一个平台就失败，发布后再逐个下载核对。地址是  
     `https://github.com/100sunnygirl/paper-field/releases/latest/download/latest.json`

### 3. 用户如何更新

1. 安装的应用必须是用**你的公钥**打出来的那一版。占位公钥的版本点「检查更新」只会看到说明，不会下载。
2. 打开 **设置**，在「软件更新」里点 **检查更新**。
3. 已是最新：提示「已是最新版本。」
4. 有新版本：应用下载 GitHub Release 里的更新包，核对签名，安装后重新打开。Windows 安装更新时窗口会退出，这是安装器的限制。
5. 签名对不上、网络失败，或 Release 里还没有 `latest.json`：按钮下面显示失败原因，笔记数据不动。

本地笔记在上面的应用数据目录里，不在 `.app` 包内。换包或自动更新都不会清掉已经迁移过去的数据库。

## Keyboard

| Shortcut | Action |
|---|---|
| ↑ / ↓ | Move in the current paper list |
| ⌘N / Ctrl+N | 添加论文（选 PDF / 选文件夹 / 手动添加） |
| ⌘R / Ctrl+R | 标记已读 |
| ⌘K / Ctrl+K | 聚焦论文列表上方的搜索框；在设置页、专注模式或窄屏下会先把列表栏亮出来再聚焦 |
| ⌘J / Ctrl+J | 打开 / 收起任务面板 |
| Esc | Close dialog / 关闭抽屉 / 收起任务面板 |

## Security notes

`tauri.conf.json` 设了 `csp`（发布版）和 `devCsp`（开发期，多放行 HMR 用的 `ws://127.0.0.1:43173`）：脚本只许本地加 `wasm-unsafe-eval`，图片只许本地 / `data:` / `blob:` / `asset:`，网络只许 IPC，`object-src 'none'`、`frame-ancestors 'none'`。前端 DOMPurify 消毒层仍是第一道防线（笔记与解析全文渲染前均经 `renderMarkdown` 消毒）。

数据库只经 Rust 侧的 `db_select` / `db_execute` / `db_batch` 命令访问：读连接只读且由 SQLite authorizer 限定为 SELECT 和白名单 PRAGMA，每次调用只许一条语句，`ATTACH` / `DETACH` / `VACUUM` 一律拒绝。前端不再持有 `tauri-plugin-sql` 权限。同一数据目录只允许一个应用实例：第二次启动会把已打开的窗口提到前面然后退出，数据目录里的 `app.lock` 也挡住其他进程同时写库。

敏感信息存储：LLM API Key 与 MinerU Token 在 macOS 写入 Keychain、在 Windows 写入 Credential Manager（Linux 开发环境写入权限 0600 的 `secrets.json`）。`llm-settings.json` / `mineru-settings.json` 只留非密钥配置；首次启动会把旧文件里的明文 Key 迁出，并清掉文件本身和 `.v1.bak` 里的 `sk-` / Bearer 片段。界面不回显，且各自提供「清除已保存的…」入口。作业错误和运行日志会打掉 `sk-` 与 `Bearer` 片段。旧版本镜像进 `tauri-plugin-store` 的明文 Key 会在下次保存时被自动删除。外链只接受 `http`/`https`，由系统浏览器打开。

## Tests / 测试

五项门禁：

```bash
npm test                                                   # 前端 vitest
npm run build                                              # tsc && vite build
npm run lint                                               # React Hook 规则
npm run verify -- all                                      # 浏览器用户流程，首次先运行 npx playwright install chromium
PATH="$HOME/.cargo/bin:$PATH" cargo test --manifest-path src-tauri/Cargo.toml   # Rust 单测
```

Windows PowerShell equivalent:

```powershell
npm test
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
```

## Data

SQLite schema: `domains`, `papers`, `paper_parse`, `authors`, `paper_authors`, `notes`, `paper_rereads`, `paper_reading_spots`, `read_next`, `parse_corrections`, `llm_jobs`, `app_meta`. `papers.reading_since` and `paper_rereads` persist reading start timestamps and re-read history directly in SQLite (migrating any legacy `localStorage` entries on startup). Since schema v8 the per-paper reading position (`paper_reading_spots`), the 接下来读 queue (`read_next`) and parse corrections (`parse_corrections`, one row per paper and section) live in SQLite too, so they go into backups; the old 50-paper and 20-paper caps are gone, and legacy `localStorage` entries are imported once on startup without deleting the keys. `papers.mineru_provider` records which MinerU source parsed each paper (本地 CLI / SSH 远程 / 官方 API); `papers.mineru_job_id` records which parse job currently owns it, so a cancelled or superseded job can no longer write its result. `papers.field_sources` records per-field provenance (`api` 数据库 / `llm` 模型 / `user` 手动 / `file` 文件名). `papers.meta_rev` and `notes.rev` are bumped on every edit; AI results are written with a conditional update against the revision seen when the request started. `PRAGMA user_version` is the migration cursor (currently 8). On an existing library the app first takes a `VACUUM INTO` snapshot and checks it with `PRAGMA integrity_check` (`paper-field.db.premigrate-v<from>-to-v<to>-<时间>`, or IndexedDB `paper-field.db.premigrate` in the browser) before applying ordered migrations; each migration version runs in one transaction together with its `user_version` bump, so an interrupted upgrade leaves the previous version intact. A library whose `user_version` is newer than the app knows (an older installer opened a library a newer version already upgraded) is refused before any write: `db.rs` never hands out its connection pools and the startup page asks for the latest version, leaving the file untouched. After migrating it runs `integrity_check` and `foreign_key_check` and compares every note, domain, trash entry and paper title, and every protected paper (read, reading, hand-written or hand-edited notes, hand-edited metadata, re-reads, a saved reading position, a place in 接下来读, parse corrections) field by field with what it read before; a checkpoint in `app_meta` makes the next launch finish the comparison if the app quits before it is done; any difference moves the migrated file into `quarantine-migration-<时间>/` and puts the snapshot back. Snapshots are never deleted automatically: 设置 → 备份与恢复 lists them (locate, roll back, delete), and the startup error page offers 打开应用数据目录 and the same rollback. A corrupt settings file is left untouched; it is not treated as a v1 migration. Real libraries left by past releases (first release, 0.2.11, schema v3–v8) live in `tests/fixtures/schema/`; `src/lib/schema.fixtures.test.ts` migrates each one and requires every user row back unchanged, every column to match the recorded post-migration rows, and the same columns (type, default, NOT NULL, key), triggers and indexes as a new library; the only listed difference is the table-level foreign keys that first-release and 0.2.x tables still carry, and `db.rs`'s `migration_fixtures` replays the same reads and writes through the desktop connection pools. After changing a migration run `npm run fixtures:schema` and commit the result; a new schema version also needs a fixture of its release (`--dbs`).

`prepareMeta` writes structured JSON onto the paper and authors. It does **not** change `reading_status`. Bibliographic lookup runs first and marks filled fields `api`; library values replace earlier `llm` and `file` values. The model only fills fields that are still empty or hold the filename title (`titleZh`, tags, labs, code-link guess), never identifiers (DOI / arXiv / year), and those are marked `llm`. Only changed columns are written, in one transaction with the job's `done` state. 「用 AI 结果覆盖」 is the only path that passes `overwrite=true`, and a field edited while that request was in flight is still kept. `draftNotes` will not silently overwrite notes you already edited; an explicit overwrite marks the blocks `llm`.

Unsaved note edits are kept per paper as drafts (also in `localStorage`), so switching papers or restarting does not lose them; papers with a draft show a marker in the list. Dialogs and AI actions are bound to the paper they were opened for, not to whatever is selected when they finish.

## Phase-2 backlog

- Normalize **lab** as a first-class entity and a “same lab” archive view
- Local **PDF ingest** / section slicing to support summaries
- Optional **iCloud** sync
- Citation / route-matrix graph using real bibliography links (no fake HUD)

## License

Original application code in this repository.
