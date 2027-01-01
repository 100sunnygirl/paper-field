import { Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { getActivity, subscribeActivity } from "../lib/activity";
import { splitAuthorList } from "../lib/authorList";
import { activePaperJobs, intakeBoard, looksLikeTitle } from "../lib/intake";
import { jobProgress, jobStageLine, jobTaskState, leadTask } from "../lib/jobsView";
import { openLocalPdf } from "../lib/mineru";
import { classifyParseError, parseErrorSummary } from "../lib/parseErrors";
import { FIELD_SOURCE_LABELS, JOB_TYPE_LABELS, type Author, type PaperDetail, type PaperListItem } from "../lib/types";
import { shortcut } from "../lib/util";
import { useField } from "../store";
import { stageMotion, useSection } from "./motion";
import { JobSilk } from "./JobSilk";
import { PdfFirstPage } from "./PdfFirstPage";
import { ScrollArea } from "./ScrollArea";
import { TaskGlyph } from "./TaskGlyph";
import { Button, Icon } from "./ui";

interface Fields {
  title: string;
  authors: string;
  venue: string;
  year: string;
  domainId: string;
}

/** 还没确认的输入：按论文记，跳过或离开入库页再回来都还在。只存本次运行。 */
const drafts = new Map<string, Partial<Fields>>();

const paperName = (paper: Pick<PaperListItem, "title" | "titleZh">) => paper.titleZh || paper.title;
const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** 标题还是文件名时：先用首页上读到的，其次文件名像题名才填，都没有就留空。 */
function fieldsOf(paper: PaperDetail, pageTitle: string | null): Fields {
  const fromFile = paper.fieldSources?.title === "file";
  return {
    title: fromFile ? (pageTitle ?? (looksLikeTitle(paper.title) ? paper.title : "")) : paper.title,
    authors: paper.authors.map((author) => author.name).join(", "),
    venue: paper.venue ?? "",
    year: paper.year == null ? "" : String(paper.year),
    domainId: paper.domainId,
  };
}

/** 名单按姓名对回原来的作者，机构、实验室和通讯标记不丢。 */
function mergeAuthors(names: string[], before: Author[]): Author[] {
  return names.map((name, order) => {
    const known = before.find((author) => author.name === name);
    return known
      ? { ...known, order }
      : { id: "", name, nameZh: null, affiliation: null, lab: null, homepage: null, orcid: null, order, isCorresponding: false };
  });
}

/** 已经填上的内容是从哪来的，一行写完。 */
function sourceLine(paper: PaperDetail, pageTitle: string | null): string {
  const bySource = new Map<string, string[]>();
  if (pageTitle && paper.fieldSources?.title === "file") bySource.set("PDF 首页", ["标题"]);
  const note = (label: string, key: "authors" | "venue" | "year", filled: boolean) => {
    const source = paper.fieldSources?.[key];
    if (!filled || !source) return;
    bySource.set(FIELD_SOURCE_LABELS[source], [...(bySource.get(FIELD_SOURCE_LABELS[source]) ?? []), label]);
  };
  note("作者", "authors", paper.authors.length > 0);
  note("发表", "venue", Boolean(paper.venue));
  note("年份", "year", paper.year != null);
  return [...bySource].map(([source, labels]) => `${labels.join("、")}：${source}`).join("；");
}

const hasInfo = (paper: PaperListItem) => Boolean(paper.firstAuthor || paper.venue || paper.year != null);

/**
 * 入库：左边是要核对的论文，中间是 PDF 首页，右边是要核对的信息，一篇一篇往下过。
 * 正在处理、解析失败和没进来的文件收在左下一行里，点开才看。
 */
export function IntakeView() {
  const intake = useField((s) => s.intake);
  const jobs = useField((s) => s.jobs);
  const deferred = useField((s) => s.deferredParses);
  const paper = useField((s) => s.paper);
  const selectedPaperId = useField((s) => s.selectedPaperId);
  const selectPaper = useField((s) => s.selectPaper);
  const setMode = useField((s) => s.setMode);
  const openDialog = useField((s) => s.openDialog);
  const setJobsOpen = useField((s) => s.setJobsOpen);
  const board = useMemo(() => intakeBoard(intake, jobs, deferred), [intake, jobs, deferred]);
  const [reviewed, setReviewed] = useState<PaperListItem[]>([]);
  // 查文献库会先存标题，论文随即不再「待核对」：确认之前仍把它留在队列里。
  const [held, setHeld] = useState<string[]>([]);
  // 核对过又删掉的不留在队列里；撤销删除后会自己回来。
  const reviewedLive = reviewed.filter((row) => intake.some((item) => item.id === row.id));
  const formRef = useRef<HTMLFormElement>(null);
  const [pageTitles, setPageTitles] = useState<Record<string, string>>({});
  // 核对过的论文只有点开才再显示；全部核对完时右边是收尾，不停在最后一篇上。
  const [reopened, setReopened] = useState<string | null>(null);
  const [focusFor, setFocusFor] = useState<string | null>(null);

  const reviewedIds = new Set(reviewedLive.map((row) => row.id));
  const waiting = intake.filter(
    (row) =>
      !reviewedIds.has(row.id) &&
      (board.review.includes(row) || held.includes(row.id) || (drafts.has(row.id) && row.readingStatus !== "read")),
  );
  const rows = [...waiting, ...reviewedLive];
  const selected = rows.find((row) => row.id === selectedPaperId) ?? null;
  const current = selected && (!reviewedIds.has(selected.id) || reopened === selected.id) ? selected : null;
  const firstId = waiting[0]?.id ?? null;

  // 选中的不在这一页（刚进来、或它已经自己补全离开）：落到第一篇要核对的。
  const lost = !selected && firstId;
  useEffect(() => {
    if (lost) void selectPaper(lost).catch(() => undefined);
  }, [lost, selectPaper]);

  // 确认或跳过之后焦点直接到下一篇的标题，不用再点。
  const formReady = paper !== null && paper.id === current?.id;
  useEffect(() => {
    if (!formReady || focusFor !== current?.id) return;
    formRef.current?.querySelector("textarea")?.focus();
    setFocusFor(null);
  }, [formReady, focusFor, current?.id]);

  async function goNext(from: string) {
    const index = waiting.findIndex((row) => row.id === from);
    const next = waiting[index + 1] ?? waiting.find((row) => row.id !== from);
    if (!next) return;
    setFocusFor(next.id);
    await selectPaper(next.id).catch(() => undefined);
  }

  async function confirmed(done: PaperListItem, title: string) {
    setReopened(null);
    setReviewed((list) => [...list.filter((row) => row.id !== done.id), { ...done, title, titleZh: null }]);
    setHeld((ids) => ids.filter((id) => id !== done.id));
    await goNext(done.id);
  }

  return (
    <div ref={stageMotion} className="ef-intake">
      <aside className="ef-intake-queue" aria-label="入库">
        <header className="ef-intake-head">
          <h1>入库</h1>
          {rows.length ? (
            <span role="status">
              已核对 {reviewedLive.length} / {rows.length}
            </span>
          ) : null}
          <Button type="button" size="sm" className="ef-intake-jobs" onClick={() => setJobsOpen(true)}>
            任务
          </Button>
        </header>
        <ScrollArea as="ul" className="ef-intake-rows" rootClassName="ef-intake-fill" aria-label="要核对的论文">
          {rows.map((row) => {
            const done = reviewedIds.has(row.id);
            return (
              <li key={row.id}>
                <button
                  type="button"
                  className="ef-intake-row"
                  aria-current={row.id === current?.id ? "true" : undefined}
                  onClick={() => {
                    setReopened(done ? row.id : null);
                    void selectPaper(row.id).catch(() => undefined);
                  }}
                >
                  <TaskGlyph state={done ? "done" : hasInfo(row) ? "confirm" : "fill"} />
                  <span>{paperName(row)}</span>
                  <small>{done ? "已核对" : hasInfo(row) ? "待确认" : "要手动填"}</small>
                </button>
              </li>
            );
          })}
        </ScrollArea>
        <IntakeTray idle={!waiting.length} />
        <div className="ef-nav-foot">
          <Button type="button" className="ef-add-paper" onClick={() => openDialog("paper")}>
            <Icon name="plus" />
            <span>添加论文</span>
            <kbd>{shortcut("N")}</kbd>
          </Button>
        </div>
      </aside>
      {current ? (
        <>
          <PdfFirstPage
            key={`page:${current.id}`}
            path={current.pdfPath}
            onOpen={() => void openPdf(current.pdfPath)}
            onTitle={(title) => setPageTitles((map) => ({ ...map, [current.id]: title }))}
          />
          {formReady ? (
            <ReviewForm
              key={`form:${current.id}`}
              ref={formRef}
              paper={paper}
              pageTitle={pageTitles[current.id] ?? null}
              reviewed={reviewedIds.has(current.id)}
              canSkip={waiting.length > 1}
              onSkip={() => void goNext(current.id)}
              onHold={() => setHeld((ids) => [...ids.filter((id) => id !== current.id), current.id])}
              onConfirmed={(title) => confirmed(current, title)}
            />
          ) : (
            <div className="ef-intake-form" aria-busy="true" />
          )}
        </>
      ) : waiting.length ? null : (
        <section className="ef-intake-done">
          <h2>{reviewedLive.length ? `${reviewedLive.length} 篇都核对完了` : "没有要核对的论文"}</h2>
          <Button type="button" variant="primary" onClick={() => void setMode("next")}>
            去接下来读
          </Button>
        </section>
      )}
    </div>
  );
}

async function openPdf(path: string | null) {
  if (!path) return;
  try {
    await openLocalPdf(path);
  } catch (err) {
    useField.getState().setFlash({ tone: "error", text: `打开 PDF 失败：${errText(err)}` });
  }
}

function ReviewForm({
  ref,
  paper,
  pageTitle,
  reviewed,
  canSkip,
  onSkip,
  onHold,
  onConfirmed,
}: {
  ref: Ref<HTMLFormElement>;
  paper: PaperDetail;
  pageTitle: string | null;
  reviewed: boolean;
  canSkip: boolean;
  onSkip: () => void;
  onHold: () => void;
  onConfirmed: (title: string) => Promise<void>;
}) {
  const domains = useField((s) => s.domains);
  const openDialog = useField((s) => s.openDialog);
  const savePaperPatch = useField((s) => s.savePaperPatch);
  const saveAuthors = useField((s) => s.saveAuthors);
  const runRefreshLinks = useField((s) => s.runRefreshLinks);
  const [draft, setDraft] = useState<Partial<Fields>>(() => drafts.get(paper.id) ?? {});
  const [busy, setBusy] = useState<"save" | "lookup" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 没动过的格子跟着库里走：后台补到了作者或年份，直接显示出来。
  const base = fieldsOf(paper, pageTitle);
  const value: Fields = { ...base, ...draft };
  const title = value.title.replace(/\s+/g, " ").trim();

  function edit(key: keyof Fields, next: string) {
    const changed = { ...draft, [key]: next };
    drafts.set(paper.id, changed);
    setDraft(changed);
    setError(null);
  }

  /** 只写改过的格子；标题总是写，写了就算本人确认过。 */
  async function save() {
    const year = value.year.trim();
    if (year && !/^\d{4}$/.test(year)) throw new Error("年份要写成四位数字");
    const names = splitAuthorList(value.authors);
    if (names.join("\n") !== paper.authors.map((author) => author.name).join("\n") && draft.authors !== undefined) {
      await saveAuthors(paper.id, mergeAuthors(names, paper.authors), { inline: true });
    }
    await savePaperPatch(
      paper.id,
      {
        title,
        ...(draft.venue !== undefined && value.venue.trim() !== base.venue ? { venue: value.venue.trim() || null } : {}),
        ...(draft.year !== undefined && year !== base.year ? { year: year ? Number(year) : null } : {}),
        ...(value.domainId !== paper.domainId ? { domainId: value.domainId } : {}),
      },
      { inline: true },
    );
    drafts.delete(paper.id);
    setDraft({});
  }

  async function run(kind: "save" | "lookup") {
    if (busy || !title) return;
    setBusy(kind);
    setError(null);
    try {
      if (kind === "lookup") onHold();
      await save();
      if (kind === "lookup") await runRefreshLinks(paper.id);
      else await onConfirmed(title);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(null);
    }
  }

  const source = sourceLine(paper, pageTitle);
  return (
    <form
      ref={ref}
      className="ef-intake-form"
      aria-label="核对信息"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void run("save");
      }}
    >
      <ScrollArea className="ef-intake-fields" rootClassName="ef-intake-fill">
        <div className="ef-intake-form-head">
          <h2>核对信息</h2>
          {paper.pdfPath ? (
            <Button type="button" size="sm" variant="text" onClick={() => void openPdf(paper.pdfPath)}>
              <Icon name="external" />
              打开 PDF
            </Button>
          ) : null}
          <Button type="button" size="sm" variant="text" onClick={() => openDialog("delete-paper", paper.id)}>
            <Icon name="trash" />
            删除…
          </Button>
        </div>
        <label className="ef-field">
          <span>标题</span>
          <textarea
            rows={3}
            placeholder={paper.pdfPath ? "照着左边的首页输入" : undefined}
            value={value.title}
            onChange={(event) => edit("title", event.target.value)}
            onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
              // 标题不换行，回车就是确认；输入法选字时的回车不算。
              if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              void run("save");
            }}
          />
        </label>
        <label className="ef-field is-row">
          <span>作者</span>
          <input value={value.authors} onChange={(event) => edit("authors", event.target.value)} />
        </label>
        <label className="ef-field is-row">
          <span>发表</span>
          <input value={value.venue} onChange={(event) => edit("venue", event.target.value)} />
        </label>
        <label className="ef-field is-row">
          <span>年份</span>
          <input inputMode="numeric" value={value.year} onChange={(event) => edit("year", event.target.value)} />
        </label>
        <label className="ef-field is-row">
          <span>领域</span>
          <select value={value.domainId} onChange={(event) => edit("domainId", event.target.value)}>
            {domains.map((domain) => (
              <option key={domain.id} value={domain.id}>
                {domain.name}
              </option>
            ))}
          </select>
        </label>
        <div className="ef-intake-lookup">
          <Button
            type="button"
            size="sm"
            disabled={!title}
            busy={busy === "lookup"}
            onClick={() => void run("lookup")}
          >
            <Icon name="search" />
            按标题查文献库
          </Button>
          {source ? <small>{source}</small> : null}
        </div>
        {error ? (
          <p className="ef-error" role="alert">
            {error}
          </p>
        ) : null}
      </ScrollArea>
      <div className="ef-intake-actions">
        {reviewed ? null : (
          <Button type="button" disabled={!canSkip} onClick={onSkip}>
            跳过
          </Button>
        )}
        <Button type="submit" variant="primary" disabled={!title} busy={busy === "save"}>
          {reviewed ? "保存" : canSkip ? "确认，下一篇" : "确认"}
        </Button>
      </div>
    </form>
  );
}

/** 不用逐篇核对的那些：一行小结，点开是清单。没有要核对的论文时直接摊开。 */
function IntakeTray({ idle }: { idle: boolean }) {
  const intake = useField((s) => s.intake);
  const jobs = useField((s) => s.jobs);
  const deferred = useField((s) => s.deferredParses);
  const importFailures = useField((s) => s.importFailures);
  const mineru = useField((s) => s.mineru);
  const parsePapers = useField((s) => s.parsePapers);
  const deferParse = useField((s) => s.deferParse);
  const openPaperFulltext = useField((s) => s.openPaperFulltext);
  const retryImportFailures = useField((s) => s.retryImportFailures);
  const removeImportFailure = useField((s) => s.removeImportFailure);
  const openSystemCard = useField((s) => s.openSystemCard);
  const cancelJob = useField((s) => s.cancelJob);
  const highlightJob = useField((s) => s.highlightJob);
  const activity = useSyncExternalStore(subscribeActivity, getActivity);
  const board = useMemo(() => intakeBoard(intake, jobs, deferred), [intake, jobs, deferred]);
  const active = useMemo(() => activePaperJobs(jobs), [jobs]);
  const [choice, setChoice] = useState<boolean | null>(null);
  const section = useSection();
  const { working, failed, unparsed } = board;
  const summary = [
    working.length ? `正在处理 ${working.length}` : "",
    failed.length ? `解析失败 ${failed.length}` : "",
    importFailures.length ? `导入失败 ${importFailures.length}` : "",
    unparsed.length ? `没有解析 ${unparsed.length}` : "",
  ].filter(Boolean);
  if (!summary.length) return null;
  const open = choice ?? idle;
  const workState = (paper: PaperListItem) => {
    const job = active.get(paper.id);
    if (job) return jobTaskState(job.type, job.status, activity.jobs[job.id]?.stage);
    return paper.mineruStatus === "queued" ? "wait" : "parse";
  };
  const lead = leadTask(working.map(workState));
  const ids = (papers: PaperListItem[]) => papers.map((paper) => paper.id);

  return (
    <div className="ef-intake-tray">
      <button type="button" className="ef-intake-tray-toggle" aria-expanded={open} onClick={() => setChoice(!open)}>
        {lead && !open ? <TaskGlyph state={lead} /> : null}
        <span>
          {summary.map((part, index) => (
            <Fragment key={part}>
              {index ? " · " : ""}
              <span>{part}</span>
            </Fragment>
          ))}
        </span>
        <Icon name={open ? "down" : "up"} />
      </button>
      {open ? (
        <ScrollArea className="ef-intake-tray-body" rootRef={section} rootClassName="ef-intake-tray-scroll">
          {!mineru.configured && (failed.length || unparsed.length) ? (
            <div className="ef-intake-tray-note">
              <span>还没有启用解析服务</span>
              <Button type="button" size="sm" onClick={() => openSystemCard("mineru")}>
                去设置
              </Button>
            </div>
          ) : null}
          {failed.length ? (
            <TrayGroup
              title={`解析失败 ${failed.length}`}
              action={
                failed.length > 1 ? (
                  <Button type="button" size="sm" onClick={() => void parsePapers(ids(failed)).catch(() => undefined)}>
                    全部重试
                  </Button>
                ) : null
              }
            >
              {failed.map((paper) => {
                const reason = classifyParseError(paper.mineruError);
                return (
                  <li key={paper.id}>
                    <TaskGlyph state="fail" />
                    <b>{paperName(paper)}</b>
                    <small className="is-error" data-tip={paper.mineruError ?? undefined}>
                      {reason.label}：{parseErrorSummary(paper.mineruError)}
                    </small>
                    <span>
                      <Button
                        type="button"
                        size="sm"
                        aria-label={`重试 ${paperName(paper)}`}
                        onClick={() => void parsePapers([paper.id]).catch(() => undefined)}
                      >
                        重试
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        aria-label={`直接去读 ${paperName(paper)}`}
                        onClick={() => {
                          deferParse(paper.id);
                          void openPaperFulltext(paper.id);
                        }}
                      >
                        直接去读
                      </Button>
                    </span>
                  </li>
                );
              })}
            </TrayGroup>
          ) : null}
          {importFailures.length ? (
            <TrayGroup
              title={`导入失败 ${importFailures.length}`}
              action={
                importFailures.length > 1 ? (
                  <Button type="button" size="sm" onClick={() => void retryImportFailures()}>
                    全部重试
                  </Button>
                ) : null
              }
            >
              {importFailures.map((entry) => (
                <li key={entry.path}>
                  <TaskGlyph state="fail" />
                  <b>{entry.name}</b>
                  <small className="is-error">{entry.message}</small>
                  <span>
                    <Button
                      type="button"
                      size="sm"
                      aria-label={`重试 ${entry.name}`}
                      onClick={() => void retryImportFailures([entry.path])}
                    >
                      重试
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      aria-label={`移除 ${entry.name}`}
                      onClick={() => removeImportFailure(entry.path)}
                    >
                      移除
                    </Button>
                  </span>
                </li>
              ))}
            </TrayGroup>
          ) : null}
          {working.length ? (
            <TrayGroup title={`正在处理 ${working.length}`}>
              {working.map((paper) => {
                const job = active.get(paper.id);
                const live = job ? activity.jobs[job.id] : null;
                const what = (
                  <>
                    <TaskGlyph state={workState(paper)} />
                    {job ? (
                      <button type="button" className="is-title" onClick={() => highlightJob(job.id)}>
                        {paperName(paper)}
                      </button>
                    ) : (
                      <b>{paperName(paper)}</b>
                    )}
                    <small>
                      {job
                        ? `${JOB_TYPE_LABELS[job.type]} · ${jobStageLine(job.type, job.status, live)}`
                        : paper.mineruStatus === "queued"
                          ? "等待解析"
                          : "解析中"}
                    </small>
                  </>
                );
                return (
                  <li key={paper.id}>
                    {job?.status === "running" ? (
                      <JobSilk className="is-row" progress={jobProgress(job.type, job.status, live)}>
                        {what}
                      </JobSilk>
                    ) : (
                      what
                    )}
                    {job ? (
                      <span>
                        <Button
                          type="button"
                          size="sm"
                          aria-label={`取消 ${paperName(paper)}`}
                          onClick={() => void cancelJob(job.id)}
                        >
                          取消
                        </Button>
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </TrayGroup>
          ) : null}
          {unparsed.length ? (
            <TrayGroup
              title={`没有解析 ${unparsed.length}`}
              action={
                mineru.configured ? (
                  <Button type="button" size="sm" onClick={() => void parsePapers(ids(unparsed)).catch(() => undefined)}>
                    全部解析
                  </Button>
                ) : null
              }
            >
              {unparsed.map((paper) => (
                <li key={paper.id}>
                  <TaskGlyph state="idle" />
                  <b>{paperName(paper)}</b>
                </li>
              ))}
            </TrayGroup>
          ) : null}
        </ScrollArea>
      ) : null}
    </div>
  );
}

function TrayGroup({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="ef-intake-tray-group" aria-label={title}>
      <header>
        <h2>{title}</h2>
        {action}
      </header>
      <ul>{children}</ul>
    </section>
  );
}
