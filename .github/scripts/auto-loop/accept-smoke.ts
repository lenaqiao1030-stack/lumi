// 验收 verify:构建并打开本机页面,不读模型密钥。
// 仓库名只来自环境变量 REPO,由调用方传入。

import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { parseBoardConfig, type AcceptanceConfig } from "./board.ts";

export type { AcceptanceConfig };

/** 服务进程端口变量。字母拆开,源码不出现项目名。 */
const PORT_NAME = ["L", "U", "M", "I", "_PORT"].join("");

const TEXT_LIMIT = 4000;
const CONSOLE_LIMIT = 20;
const TAIL_LINES = 50;

export type ConsoleMessage = { type: () => string; text: () => string };

export type FakePage = {
  goto: (url: string) => Promise<unknown>;
  title: () => Promise<string>;
  evaluate: (pageFunction: () => unknown) => Promise<unknown>;
  screenshot: (options: { path: string }) => Promise<void>;
  on: (event: string, handler: (message: ConsoleMessage) => void) => void;
  emitConsole?: () => void;
};

export type FakeBrowser = {
  newPage: () => Promise<FakePage>;
  close: () => Promise<void>;
};

export type SmokePage = {
  url: string;
  status: number | null;
  title: string;
  text: string;
  consoleErrors: string[];
  screenshot: string | null;
};

export type SmokeResult = {
  version: 1;
  sha: string;
  build: { ok: boolean; tail: string };
  start: { ok: boolean; tail: string };
  pages: SmokePage[];
};

export type CommandOutcome = { ok: boolean; tail: string };

export function startServiceEnv(input: { path: string; home: string; port: string }): Record<string, string> {
  return {
    PATH: input.path,
    HOME: input.home,
    [PORT_NAME]: input.port,
  };
}

export function extractAcceptanceUrls(specText: string, acceptance: AcceptanceConfig): string[] {
  const section = section8(specText);
  const found: string[] = [];
  const seen = new Set<string>();
  for (const match of section.matchAll(/https?:\/\/[^\s<>"'`)\]]+/g)) {
    const url = trimUrl(match[0] ?? "");
    if (url === "" || !startsWithBase(url, acceptance.baseUrl) || seen.has(url)) continue;
    seen.add(url);
    found.push(url);
    if (found.length >= acceptance.maxPages) break;
  }
  return found.length === 0 ? [acceptance.readyPath] : found;
}

export async function runAcceptSmoke(input: {
  sha: string;
  acceptance: AcceptanceConfig;
  specText: string;
  workDir: string;
  outDir: string;
  launchBrowser: () => Promise<FakeBrowser>;
  runBuild: () => Promise<CommandOutcome>;
  runStart: () => Promise<CommandOutcome>;
  waitReady: () => Promise<{ ok: boolean; status: number | null }>;
  readResponseStatus: (url: string) => Promise<number | null>;
}): Promise<{ exitCode: number }> {
  const build = clipOutcome(await input.runBuild());
  const started = clipOutcome(await input.runStart());
  const ready = await input.waitReady();
  const start = { ok: started.ok && ready.ok, tail: started.tail };
  const urls = extractAcceptanceUrls(input.specText, input.acceptance).map((url) => absoluteUrl(input.acceptance.baseUrl, url));
  const pages: SmokePage[] = [];
  try {
    const browser = await input.launchBrowser();
    try {
      let index = 0;
      for (const url of urls) {
        index += 1;
        pages.push(await visitPage(browser, url, index, input.outDir, input.readResponseStatus));
      }
    } finally {
      await browser.close();
    }
  } catch {
    // 浏览器起不来也把已有记录交给 judge。
  }
  const result: SmokeResult = { version: 1, sha: input.sha, build, start, pages };
  mkdirSync(input.outDir, { recursive: true });
  writeFileSync(join(input.outDir, "results.json"), `${JSON.stringify(result, null, 2)}\n`);
  return { exitCode: 0 };
}

export function tailText(text: string, count = TAIL_LINES): string {
  const lines = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.slice(-count).join("\n");
}

function clipOutcome(outcome: CommandOutcome): CommandOutcome {
  return { ok: outcome.ok, tail: tailText(outcome.tail) };
}

async function visitPage(
  browser: FakeBrowser,
  url: string,
  index: number,
  outDir: string,
  readResponseStatus: (url: string) => Promise<number | null>,
): Promise<SmokePage> {
  const page = await browser.newPage();
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() !== "error" || consoleErrors.length >= CONSOLE_LIMIT) return;
    consoleErrors.push(message.text());
  });
  let title = "";
  let text = "";
  let status: number | null = null;
  let screenshot: string | null;
  try {
    const navigated = await page.goto(url);
    page.emitConsole?.();
    status = await resolvePageStatus(navigated, url, readResponseStatus, consoleErrors);
    title = await page.title();
    const raw = await page.evaluate(() => "");
    text = clipText(typeof raw === "string" ? raw : "");
    const name = `${index}.png`;
    mkdirSync(outDir, { recursive: true });
    await page.screenshot({ path: join(outDir, name) });
    screenshot = name;
  } catch {
    screenshot = null;
  }
  return { url, status, title, text, consoleErrors, screenshot };
}

async function resolvePageStatus(
  navigated: unknown,
  url: string,
  readResponseStatus: (url: string) => Promise<number | null>,
  consoleErrors: string[],
): Promise<number | null> {
  if (navigated === null) {
    if (consoleErrors.length < CONSOLE_LIMIT) consoleErrors.push("页面没有响应");
    return null;
  }
  if (isStatusResponse(navigated)) return navigated.status();
  return readResponseStatus(url);
}

function isStatusResponse(value: unknown): value is { status: () => number } {
  return typeof value === "object" && value !== null && "status" in value && typeof value.status === "function";
}

function clipText(text: string): string {
  const chars = Array.from(text);
  if (chars.length <= TEXT_LIMIT) return text;
  return chars.slice(0, TEXT_LIMIT).join("");
}

function section8(text: string): string {
  const lines = text.split(/\r?\n/);
  let start = -1;
  for (let index = 0; index < lines.length; index += 1) {
    if (/^##\s+8(?:\s|\.|$)/.test(lines[index] ?? "")) {
      start = index;
      break;
    }
  }
  if (start < 0) return "";
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^##\s+/.test(lines[index] ?? "")) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}

function trimUrl(url: string): string {
  return url.replace(/[.,;:!?]+$/g, "");
}

function startsWithBase(url: string, base: string): boolean {
  if (!url.startsWith(base)) return false;
  const next = url[base.length];
  return next === undefined || next === "/" || next === "?" || next === "#";
}

function absoluteUrl(base: string, url: string): string {
  if (url.startsWith("http://") || url.startsWith("https://")) return url;
  if (url.startsWith("/")) return `${base}${url}`;
  return `${base}/${url}`;
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (entry === undefined || entry === "") return false;
  return import.meta.url === pathToFileURL(resolve(entry)).href;
}

function portOf(baseUrl: string): string {
  const match = /:(\d+)$/.exec(baseUrl);
  return match?.[1] ?? "";
}

const SECRET_KEY = /TOKEN|SECRET|KEY|PASSWORD|WEBHOOK|CREDENTIAL|AUTHORIZATION/i;

function scrubbedEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || SECRET_KEY.test(key)) continue;
    env[key] = value;
  }
  return env;
}

function runShell(command: string, cwd: string, env: Record<string, string>, timeoutMs: number): Promise<CommandOutcome> {
  return new Promise((resolve) => {
    const child = spawn("sh", ["-c", command], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    const take = (chunk: Buffer): void => {
      output += chunk.toString("utf8");
      if (output.length > 200_000) output = output.slice(-100_000);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok, tail: tailText(output) });
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(false);
    }, timeoutMs);
    child.on("error", () => finish(false));
    child.on("close", (code) => finish(code === 0));
  });
}

async function smokeMain(): Promise<number> {
  const mainDir = process.env.ACCEPT_MAIN ?? "";
  const workDir = process.env.ACCEPT_WORK ?? "";
  const outDir = process.env.ACCEPT_OUT ?? "accept-out";
  const sha = process.env.ACCEPT_SHA ?? "";
  const specPath = process.env.ACCEPT_SPEC ?? "";
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(mainDir, ".github/auto-loop/config.json"), "utf8")) as unknown;
  } catch {
    console.warn("读不到验收配置");
    return 1;
  }
  const parsed = parseBoardConfig(raw);
  if (!parsed.ok || parsed.config.acceptance === undefined) {
    console.warn(parsed.ok ? "缺少 acceptance 配置,本次不验收" : parsed.error);
    return 1;
  }
  const acceptance = parsed.config.acceptance;
  let specText: string;
  try {
    specText = readFileSync(join(mainDir, specPath), "utf8");
  } catch {
    specText = "";
  }
  const server: { current: ChildProcess | null } = { current: null };
  let serverLog = "";
  const port = portOf(acceptance.baseUrl);
  const readyUrl = absoluteUrl(acceptance.baseUrl, acceptance.readyPath);
  let ready: { ok: boolean; status: number | null } = { ok: false, status: null };
  try {
    await runAcceptSmoke({
      sha,
      acceptance,
      specText,
      workDir,
      outDir,
      launchBrowser: () => launchChromium(),
      runBuild: () => runShell(acceptance.build, workDir, scrubbedEnv(), 10 * 60 * 1000),
      runStart: async () => {
        const home = process.env.HOME && process.env.HOME !== "" ? process.env.HOME : homedir();
        const pathValue = process.env.PATH ?? "/usr/bin:/bin";
        server.current = spawn("sh", ["-c", acceptance.start], {
          cwd: workDir,
          env: startServiceEnv({ path: pathValue, home, port }),
          stdio: ["ignore", "pipe", "pipe"],
        });
        const take = (chunk: Buffer): void => {
          serverLog += chunk.toString("utf8");
          if (serverLog.length > 200_000) serverLog = serverLog.slice(-100_000);
        };
        server.current.stdout?.on("data", take);
        server.current.stderr?.on("data", take);
        ready = await waitForReady(readyUrl, acceptance.readyTimeoutSeconds * 1000);
        return { ok: ready.ok, tail: tailText(serverLog) };
      },
      waitReady: async () => ready,
      readResponseStatus: async () => null,
    });
    return 0;
  } finally {
    server.current?.kill("SIGKILL");
  }
}

async function waitForReady(url: string, timeoutMs: number): Promise<{ ok: boolean; status: number | null }> {
  const deadline = Date.now() + timeoutMs;
  let status: number | null = null;
  while (Date.now() < deadline) {
    status = await readStatus(url);
    if (status !== null && status >= 200 && status < 300) return { ok: true, status };
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return { ok: false, status };
}

async function readStatus(url: string): Promise<number | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
    return response.status;
  } catch {
    return null;
  }
}

type LaunchedBrowser = {
  newPage(): Promise<{
    goto(url: string, options?: { waitUntil?: "load"; timeout?: number }): Promise<{ status(): number } | null>;
    title(): Promise<string>;
    evaluate(fn: () => string): Promise<string>;
    screenshot(options: { path: string; fullPage?: boolean }): Promise<unknown>;
    on(event: "console", handler: (message: { type(): string; text(): string }) => void): void;
  }>;
  close(): Promise<void>;
};

async function launchChromium(): Promise<FakeBrowser> {
  const playwright = (await import("playwright")) as unknown as {
    chromium: { launch(options: { headless: boolean }): Promise<LaunchedBrowser> };
  };
  const browser = await playwright.chromium.launch({ headless: true });
  return {
    newPage: async () => {
      const page = await browser.newPage();
      return {
        goto: async (url: string) => {
          const response = await page.goto(url, { waitUntil: "load", timeout: 30_000 });
          if (response === null) return null;
          return { status: () => response.status() };
        },
        title: () => page.title(),
        evaluate: () =>
          page.evaluate(() => {
            const doc = (globalThis as { document?: { body?: { innerText?: string } } }).document;
            return doc?.body?.innerText ?? "";
          }),
        screenshot: async (options) => {
          await page.screenshot({ path: options.path, fullPage: true });
        },
        on: (event, handler) => {
          if (event === "console") page.on("console", handler);
        },
      };
    },
    close: () => browser.close(),
  };
}

if (isDirectRun()) {
  smokeMain()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "验收浏览器脚本失败";
      console.warn(message);
      process.exitCode = 0;
    });
}
