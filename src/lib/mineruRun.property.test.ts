import fc, { type Scheduler } from "fast-check";
import { afterEach, expect, it, vi } from "vitest";
import { makeTestEngine } from "../test/helpers";
import type { SqlEngine } from "./engine";
import type { MineruSettingsV2 } from "./mineru";

const holder = vi.hoisted(() => ({ engine: null as SqlEngine | null }));

vi.mock("./engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./engine")>()),
  getEngine: () => Promise.resolve(holder.engine!),
}));

vi.mock("./mineru", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./mineru")>()),
  mineruSubmit: vi.fn(),
  mineruParseStatuses: vi.fn(),
  mineruMarkdown: vi.fn(),
  mineruCurrentFingerprint: vi.fn(async () => "fp"),
}));

import { getActivity, resetActivity } from "./activity";
import { cancelJob, liveJobsFor, resetLiveJobs } from "./jobs";
import { mineruMarkdown, mineruParseStatuses, mineruSubmit } from "./mineru";
import { cancelParses, dequeueFromBatch, enqueueMineru, enqueueMineruBatch, forgetPapers, stopBatch } from "./mineruRun";
import { repo } from "./repo";

const settings: MineruSettingsV2 = {
  version: 2,
  order: ["local"],
  local: { enabled: true, socketPath: "" },
  ssh: { enabled: false, host: "", port: 22, user: "", identityFile: "", socketPath: "", inboxDir: "" },
  api: { hasToken: false, modelVersion: "pipeline", language: "ch", enableFormula: true, enableTable: true },
  tier: "standard",
  pageRange: "all",
  configured: true,
};

const host = {
  mineru: () => settings,
  hasKey: () => false,
  refresh: async () => undefined,
  flash: () => undefined,
  notice: () => undefined,
  prepare: async () => undefined,
  autoMeta: false,
};

const operations = {
  enqueue: async (paperId: string, otherId: string) => enqueueMineruBatch(host, [paperId, otherId], false),
  reparse: async (paperId: string) => {
    await cancelParses([paperId]);
    await repo.resetMineru([paperId]);
    enqueueMineruBatch(host, [paperId], true);
  },
  cancel: async (paperId: string) => {
    for (const jobId of liveJobsFor(paperId, "mineruParse")) await cancelJob(jobId);
  },
  dequeue: async (paperId: string) => {
    const batch = getActivity().batches.find((item) => item.state === "waiting" && item.paperIds.includes(paperId));
    if (batch) await dequeueFromBatch(batch.id, paperId);
  },
  stop: async () => {
    const batch = getActivity().batches.find((item) => item.state === "running");
    if (batch) await stopBatch(batch.id);
  },
  remove: async (paperId: string) => {
    await forgetPapers([paperId]);
    // 内容一直在变时，删除重试几次后会放弃并请用户稍后再删。这是正常结果：
    // 论文还在，后面的一致性检查照样适用。别的错误仍然算失败。
    await repo.deletePapers([paperId]).catch((err: unknown) => {
      if (!(err instanceof Error) || err.message !== "论文内容还在更新，请稍后再删") throw err;
    });
  },
};

const step = fc.record({
  operation: fc.oneof(
    { weight: 1, arbitrary: fc.constant("reparse" as const) },
    { weight: 1, arbitrary: fc.constantFrom(...(Object.keys(operations) as Array<keyof typeof operations>)) },
  ),
  paper: fc.nat({ max: 1 }),
  delay: fc.nat({ max: 40 }),
});

const latency = fc.oneof({ weight: 4, arbitrary: fc.constant(0) }, { weight: 1, arbitrary: fc.nat({ max: 30 }) });

const reply = fc.record({
  submit: fc.constantFrom("running", "done", "reject"),
  poll: fc.constantFrom("done", "failed", "parsing"),
  markdown: fc.constantFrom("text", "reject"),
});

const observers = [
  "CREATE TABLE violations (message TEXT NOT NULL)",
  `CREATE TRIGGER job_left_terminal AFTER UPDATE OF status ON llm_jobs
    WHEN OLD.status IN ('done', 'error', 'cancelled') AND NEW.status <> OLD.status
    BEGIN INSERT INTO violations VALUES (OLD.status || ' job became ' || NEW.status); END`,
  ...["INSERT", "UPDATE"].map(
    (event) => `CREATE TRIGGER fulltext_${event.toLowerCase()} AFTER ${event} ON paper_parse
    WHEN NOT EXISTS (
      SELECT 1 FROM papers p JOIN llm_jobs j ON j.id = p.mineru_job_id
       WHERE p.id = NEW.paper_id AND j.status = 'done'
    )
    BEGIN INSERT INTO violations VALUES ('fulltext written without ownership'); END`,
  ),
];

async function turns(scheduler: Scheduler, count: number, label: string): Promise<void> {
  for (let turn = 0; turn <= count; turn += 1) await scheduler.schedule(Promise.resolve(), label);
}

function interleave(engine: SqlEngine, scheduler: Scheduler, latencies: Iterator<number>): SqlEngine {
  const wait = (label: string) => turns(scheduler, latencies.next().value, label);
  return {
    execute: (sql, params) => wait("execute").then(() => engine.execute(sql, params)),
    select: (sql, params) => wait("select").then(() => engine.select(sql, params)),
    batch: (steps) => wait("batch").then(() => engine.batch(steps)),
  };
}

afterEach(() => vi.restoreAllMocks());

it("keeps parse jobs, ownership and full text consistent under any interleaving", async () => {
  for (const method of ["log", "info", "warn", "error"] as const) vi.spyOn(console, method).mockImplementation(() => undefined);
  await fc.assert(
    fc.asyncProperty(
      fc.scheduler(),
      fc.array(step, { minLength: 1, maxLength: 5 }),
      fc.infiniteStream(reply),
      fc.infiniteStream(latency),
      async (scheduler, steps, replies, latencies) => {
        const handle = await makeTestEngine();
        const { engine } = handle;
        holder.engine = engine;
        resetActivity();
        resetLiveJobs();
        localStorage.clear();
        const domain = await repo.createDomain({ name: "多模态", code: "MM-01" });
        const papers = await Promise.all(
          ["a", "b"].map((name) => repo.createPaper({ domainId: domain.id, pdfPath: `/papers/${name}.pdf` })),
        );
        for (const sql of observers) await engine.execute(sql);
        holder.engine = interleave(engine, scheduler, latencies);

        let documents = 0;
        vi.spyOn(window, "setTimeout").mockImplementation(((callback: () => void) => {
          void scheduler.schedule(Promise.resolve(), "poll delay").then(callback);
          return 0;
        }) as unknown as typeof window.setTimeout);
        vi.mocked(mineruSubmit).mockImplementation(async () => {
          const { submit } = replies.next().value;
          await scheduler.schedule(Promise.resolve(), `submit ${submit}`);
          if (submit === "reject") throw new Error("submit failed");
          documents += 1;
          const shortId = `doc-${documents}`;
          return { provider: "local", remotePath: "", shortId, parseIds: ["1"], status: submit, tier: "standard", credFingerprint: "fp" };
        });
        vi.mocked(mineruParseStatuses).mockImplementation(async () => {
          const { poll } = replies.next().value;
          await scheduler.schedule(Promise.resolve(), `poll ${poll}`);
          return [{ id: "1", status: poll, error: null, progress: null }];
        });
        vi.mocked(mineruMarkdown).mockImplementation(async (_provider, docRef) => {
          const { markdown } = replies.next().value;
          await scheduler.schedule(Promise.resolve(), `markdown ${markdown}`);
          if (markdown === "reject") throw new Error("markdown failed");
          return `# ${docRef}`;
        });

        const running = steps.map(async ({ operation, paper, delay }) => {
          await turns(scheduler, delay, `${operation} ${paper}`);
          await operations[operation](papers[paper].id, papers[1 - paper].id);
        });
        await scheduler.waitFor(Promise.all(running));
        await scheduler.waitFor(new Promise<void>((resolve) => enqueueMineru(async () => resolve())));

        holder.engine = engine;
        const violations = await engine.select("SELECT message FROM violations");
        const activeJobs = await engine.select("SELECT status FROM llm_jobs WHERE status IN ('queued', 'running')");
        const inconsistent = await engine.select(
          `SELECT p.mineru_status AS status, p.mineru_doc_ref AS docRef, t.markdown
             FROM papers p LEFT JOIN paper_parse t ON t.paper_id = p.id
            WHERE p.mineru_status IN ('queued', 'submitted', 'parsing')
               OR (p.mineru_status = 'done' AND t.markdown IS NOT '# ' || p.mineru_doc_ref)`,
        );
        const unfinished = getActivity().batches.filter((batch) => batch.state !== "done");
        handle.close();
        expect({ violations, activeJobs, inconsistent, unfinished }).toEqual({
          violations: [],
          activeJobs: [],
          inconsistent: [],
          unfinished: [],
        });
      },
    ),
    { numRuns: 1000 },
  );
}, 60000);
