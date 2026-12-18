import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";
import { assertDistinctButtons } from "./button-names.mjs";
import { journeys } from "./journeys.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const evidence = path.join(root, "test-results", "browser");

function listJourneys() {
  for (const { name, entry, proves, sources } of journeys) {
    console.log(`${name}\n  入口：${entry}\n  验证：${proves}\n  源码：${sources.join(", ")}`);
  }
}

function doctor() {
  const checks = [
    ["Chromium（npx playwright install chromium）", existsSync(chromium.executablePath())],
    ["sql.js（npm ci）", existsSync(path.join(root, "public/vendor/sql-wasm.wasm"))],
    ...journeys.flatMap(({ name, sources }) =>
      sources.map((file) => [`${name} 源码 ${file}`, existsSync(path.join(root, file))]),
    ),
  ];
  const missing = checks.filter(([, ok]) => !ok).map(([label]) => label);
  for (const label of missing) console.error(`缺少 ${label}`);
  if (!missing.length) console.log("环境就绪");
  return missing.length === 0;
}

function git(...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

async function drive(browser, baseURL, journey) {
  const dir = path.join(evidence, journey.name);
  await mkdir(dir, { recursive: true });
  const context = await browser.newContext({ baseURL, viewport: { width: 1600, height: 1000 }, locale: "zh-CN" });
  await context.tracing.start({ screenshots: true, snapshots: true });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") pageErrors.push(message.text());
  });
  const capture = async (name) => {
    await page.screenshot({ path: path.join(dir, `${name}.png`), animations: "disabled" });
    await assertDistinctButtons(page);
  };
  let error = null;
  try {
    await journey.run(page, capture);
    await capture("final");
    if (pageErrors.length) throw new Error(`页面异常：\n${pageErrors.join("\n")}`);
  } catch (cause) {
    error = cause.message;
    await page.screenshot({ path: path.join(dir, "failed.png"), animations: "disabled" });
  }
  await context.tracing.stop({ path: path.join(dir, "trace.zip") });
  await context.close();
  console.log(`${error ? "FAIL" : "PASS"} ${journey.name}${error ? `\n${error}` : ""}`);
  return { name: journey.name, ok: !error, error };
}

async function verify(selected) {
  await rm(evidence, { recursive: true, force: true });
  const server = await createServer({
    root,
    logLevel: "silent",
    server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false },
  });
  let browser;
  try {
    await server.listen();
    const baseURL = `http://127.0.0.1:${server.httpServer.address().port}`;
    browser = await chromium.launch();
    const results = [];
    for (const journey of selected) results.push(await drive(browser, baseURL, journey));
    const ok = results.every((result) => result.ok);
    const report = { ok, commit: git("rev-parse", "HEAD"), dirty: git("status", "--porcelain") !== "", results };
    await writeFile(path.join(evidence, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    console.log(`证据：${path.relative(process.cwd(), evidence)}`);
    return ok;
  } finally {
    await browser?.close();
    await server.close();
  }
}

const args = process.argv.slice(2);
const names = args.includes("all") ? journeys.map(({ name }) => name) : args;
const selected = journeys.filter(({ name }) => names.includes(name));

if (args[0] === "list") {
  listJourneys();
} else if (args[0] === "doctor") {
  process.exitCode = doctor() ? 0 : 1;
} else if (!names.length || selected.length !== names.length) {
  console.error("用法：npm run verify -- list | doctor | all | <journey>...");
  process.exitCode = 2;
} else {
  process.exitCode = doctor() && (await verify(selected)) ? 0 : 1;
}
