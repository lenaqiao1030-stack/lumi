import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runServe } from "../../src/cli/serve.js";
import type { CliDeps } from "../../src/cli/run.js";
import type { AppRequest, AppResponse } from "../../src/server/handler.js";
import type { BriefRun } from "../../src/assistant/material.js";
import { visibleSuggestions } from "../../src/pa/attention.js";
import { localDate } from "../../src/pa/clock.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { renderSuggestionSection } from "../../src/server/pages/board.js";
import { escapeHtml } from "../../src/page/render.js";
import {
  materialsFileSchema,
  suggestionSchema,
  suggestionsFileSchema,
  todoSchema,
  todosFileSchema,
  type Suggestion,
  type Todo,
} from "../../src/schemas/index.js";
import {
  briefMaterial,
  briefTodo,
  readySuggestion,
} from "../helpers/brief-harness.js";
import { makeActiveWatch } from "../helpers/watch-check-harness.js";
import {
  createHarness,
  FIXED_CSRF,
  getRequest,
  hostHeader,
  postForm,
  tagEventAttributes,
} from "./helpers/harness.js";
import { withoutLumiScript } from "../helpers/page-script.js";

const NOW = new Date(2026, 11, 14, 9, 0, 0, 0);
const TODO = "t_brief0000001";
const READY = "s_briefready01";
const MATERIAL = "m_briefmat0001";
const TIME_CHANGE = "s_timechg00001";

type ListenOpts = {
  host: "127.0.0.1";
  port: number;
  handler: (req: AppRequest) => Promise<AppResponse>;
};

type ServeCliDeps = CliDeps & {
  listen?: (opts: ListenOpts) => Promise<{ close(): Promise<void> }>;
  runBrief?: (input: import("../../src/assistant/material.js").BriefJobInput) => Promise<BriefRun>;
};

const LLM_KEY = "llm-test-key";
const SEARCH_KEY = "search-test-key";

const running: { stop(): void }[] = [];

afterEach(() => {
  for (const worker of running) worker.stop();
  running.length = 0;
  rmSync("data", { recursive: true, force: true });
});

function boot(now = NOW) {
  const harness = createHarness({ realNow: () => now });
  harness.worker.start();
  running.push(harness.worker);
  return harness;
}

function todo(fields: Partial<Todo> = {}): Todo {
  return todoSchema.parse({
    ...briefTodo({ id: TODO }),
    ...fields,
  });
}

function timeChange(fields: Partial<Suggestion> = {}): Suggestion {
  return suggestionSchema.parse({
    id: TIME_CHANGE,
    userId: "me",
    kind: "time_change",
    todoId: TODO,
    goalId: null,
    materialId: null,
    runId: "r_source000001",
    headline: "截止提前",
    proposedDate: "2026-12-15",
    proposedTime: "12:00",
    status: "shown",
    queuedFor: null,
    resolution: null,
    createdAt: NOW.toISOString(),
    shownAt: NOW.toISOString(),
    resolvedAt: null,
    ...fields,
  });
}

function trimCard(): Suggestion {
  return suggestionSchema.parse({
    id: "s_trim00000001",
    userId: "me",
    kind: "trim",
    todoId: "t_idle00000001",
    goalId: null,
    materialId: null,
    runId: null,
    headline: "整理笔记",
    proposedDate: "2026-12-21",
    proposedTime: null,
    status: "shown",
    queuedFor: null,
    resolution: null,
    createdAt: NOW.toISOString(),
    shownAt: NOW.toISOString(),
    resolvedAt: null,
  });
}

function detailMaterial(now = NOW) {
  return briefMaterial(TODO, {
    id: MATERIAL,
    updatedAt: now.toISOString(),
    content: {
      type: "brief",
      recent: [
        { text: "岗位仍在招", sourceIds: ["s1"], needsDecision: false },
        { text: "面试改线上", sourceIds: ["s1"], needsDecision: true },
      ],
      questions: [{ text: "准备作品集亮点" }, { text: "复习系统题" }],
    },
    sources: [{ id: "s1", url: "https://example.com/jobs", title: "官方招聘" }],
  });
}

function form(extra: Record<string, string> = {}): Record<string, string> {
  return { csrf: FIXED_CSRF, nonce: "abc123def456", ret: "/", ...extra };
}

describe("server brief", () => {
  it("AC-13: 待办详情显示资料块、角标、值得准备的与待确认链", async () => {
    const harness = boot();
    harness.store.write("todos", todosFileSchema, { version: 1, items: [todo()] });
    harness.store.write("materials", materialsFileSchema, { version: 1, items: [detailMaterial()] });
    const page = await harness.handler(getRequest(`/todos/${TODO}`, {}, harness.port));
    expect(page.body).toContain("资料");
    expect(page.body).toContain("Lumi 替你整理好的东西，有新进展会更新。");
    expect(page.body).toContain("速览 · 今天");
    expect(page.body).toContain("最近两周");
    expect(page.body).toContain("岗位仍在招");
    expect(page.body).toContain('[s1]');
    expect(page.body).toContain("值得准备的");
    expect(page.body).toContain("准备作品集亮点");
    expect(page.body).toContain("官方招聘");
    expect(page.body).toContain('href="https://example.com/jobs"');
    expect(page.body).toContain("待确认");
    expect(page.body).toContain('href="/"');
  });

  it("AC-14: 没有 question 不显示值得准备的;没有速览不显示资料块;非 http(s) 来源不加链接", async () => {
    const harness = boot();
    harness.store.write("todos", todosFileSchema, { version: 1, items: [todo(), todo({ id: "t_empty0000001", title: "无资料" })] });
    const noQuestions = detailMaterial();
    noQuestions.content = {
      type: "brief",
      recent: noQuestions.content.type === "brief" ? noQuestions.content.recent : [],
      questions: [],
    };
    harness.store.write("materials", materialsFileSchema, { version: 1, items: [noQuestions] });
    const withBrief = await harness.handler(getRequest(`/todos/${TODO}`, {}, harness.port));
    expect(withBrief.body).not.toContain("值得准备的");
    const bare = await harness.handler(getRequest("/todos/t_empty0000001", {}, harness.port));
    expect(bare.body).not.toContain("速览 ·");
    expect(bare.body).not.toMatch(/<section[^>]*>[\s\S]*资料[\s\S]*最近两周/);
    const unsafe = detailMaterial();
    unsafe.sources = [{ id: "s2", url: "https://example.com/safe", title: "ftp://evil.example/正文" }];
    harness.store.write("materials", materialsFileSchema, { version: 1, items: [unsafe] });
    const filtered = await harness.handler(getRequest(`/todos/${TODO}`, {}, harness.port));
    expect(filtered.body).toContain("ftp://evil.example/正文");
    expect(filtered.body).not.toContain('href="ftp://');
  });

  it("AC-15: 看板 ready 卡排在待确认之后、建议清理之前", async () => {
    const harness = boot();
    harness.store.write("todos", todosFileSchema, {
      version: 1,
      items: [todo(), todo({ id: "t_idle00000001", title: "整理笔记", date: null, time: null })],
    });
    const ready = readySuggestion(TODO, MATERIAL, { id: READY });
    const trim = trimCard();
    const pending = timeChange();
    harness.store.write("suggestions", suggestionsFileSchema, { version: 1, items: [trim, ready, pending] });
    const page = await harness.handler(getRequest("/", {}, harness.port));
    expect(page.body).toContain("已备好 · Anthropic 面试");
    expect(page.body).toContain("速览");
    expect(page.body).toContain(`action="/suggestions/${READY}/view"`);
    const pendingAt = page.body.indexOf("待确认");
    const readyAt = page.body.indexOf("已备好");
    const trimAt = page.body.indexOf("建议清理");
    expect(pendingAt).toBeGreaterThan(-1);
    expect(readyAt).toBeGreaterThan(pendingAt);
    expect(trimAt).toBeGreaterThan(readyAt);
  });

  it("AC-16: ready 卡超过 24 小时或待办完成后不再显示", () => {
    const open = todo();
    const oldShown = new Date(NOW.getTime() - 25 * 3_600_000).toISOString();
    const fresh = readySuggestion(TODO, MATERIAL, { id: READY, shownAt: NOW.toISOString() });
    const stale = readySuggestion(TODO, MATERIAL, { id: "s_stale0000001", shownAt: oldShown, createdAt: oldShown });
    const done = todo({ status: "done", doneAt: NOW.toISOString() });
    const today = localDate(NOW);
    expect(visibleSuggestions([fresh], [open], "me", today)).toHaveLength(1);
    expect(visibleSuggestions([stale], [open], "me", today)).toHaveLength(0);
    expect(visibleSuggestions([fresh], [done], "me", today)).toHaveLength(0);
    const html = renderSuggestionSection({
      suggestions: [stale],
      todos: [open],
      runs: [],
      userId: "me",
      now: NOW,
      csrf: FIXED_CSRF,
    });
    expect(html).toBe("");
  });

  it("AC-17: POST ready/view 标 resolved 并 303 到待办;time_change 发 view 不改;nonce 与 CSRF 校验", async () => {
    const harness = boot();
    harness.store.write("todos", todosFileSchema, { version: 1, items: [todo()] });
    const ready = readySuggestion(TODO, MATERIAL, { id: READY });
    const pending = timeChange();
    harness.store.write("suggestions", suggestionsFileSchema, { version: 1, items: [ready, pending] });
    const viewed = await harness.handler(postForm(`/suggestions/${READY}/view`, form(), {}, harness.port));
    expect(viewed.status).toBe(303);
    expect(viewed.headers.location).toBe(`/todos/${TODO}`);
    expect(harness.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items[0]).toMatchObject({
      status: "resolved",
      resolution: "viewed",
    });
    const ignored = await harness.handler(postForm(`/suggestions/${TIME_CHANGE}/view`, form({ nonce: "abc123def457" }), {}, harness.port));
    expect(ignored.status).toBe(303);
    expect(harness.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items.find((item) => item.id === TIME_CHANGE)?.status).toBe("shown");
    const missing = await harness.handler(postForm(`/suggestions/${READY}/view`, { csrf: FIXED_CSRF, ret: "/" }, {}, harness.port));
    expect(missing.status).toBe(400);
    const forged = await harness.handler(postForm(`/suggestions/${READY}/view`, form({ csrf: "not-token" }), {}, harness.port));
    expect(forged.status).toBe(403);
  });

  it("AC-19: serve 注入 runBrief,trace 写到 data/traces/<jobId>.jsonl;演示快进能建 material Job", async () => {
    const watch = makeActiveWatch({
      userId: "me",
      nextCheckAt: new Date(2026, 11, 16, 9, 0, 0).toISOString(),
    });
    const interview = briefTodo({ date: "2026-12-16" });
    const linked = makeActiveWatch({
      id: "w_briefdue0001",
      userId: "me",
      source: "with_todo",
      todoId: interview.id,
      query: "Anthropic PM",
      nextCheckAt: new Date(2026, 11, 14, 9, 0, 0).toISOString(),
    });
    mkdirSync("data", { recursive: true });
    writeFileSync("data/clock.json", JSON.stringify({ version: 1, offsetMs: 0 }));
    writeFileSync("data/watches.json", JSON.stringify({ version: 1, items: [watch, linked] }));
    writeFileSync("data/todos.json", JSON.stringify({ version: 1, items: [interview] }));
    writeFileSync("data/goals.json", JSON.stringify({ version: 1, items: [] }));
    writeFileSync("data/events.json", JSON.stringify({ version: 1, items: [] }));
    writeFileSync("data/jobs.json", JSON.stringify({ version: 1, items: [] }));
    writeFileSync("data/runs.json", JSON.stringify({ version: 1, items: [] }));
    writeFileSync(
      "data/settings.json",
      JSON.stringify({
        version: 1,
        briefing: { domain: "ai", time: "08:00", interests: "", relatedFirst: true },
        onboardedAt: null,
      }),
    );

    const ac = new AbortController();
    let runBriefInvoked = false;
    const harness = createServeDeps({
      signal: ac.signal,
      runBrief: async () => {
        runBriefInvoked = true;
        return {
          ok: true,
          output: {
            recent: [{ text: "还在招[s1]", sourceIds: ["s1"], needsDecision: false }],
            questions: [],
          },
          sources: [{ id: "s1", title: "页", url: "https://example.com/a" }],
          tokens: 3,
        };
      },
      listen: async (opts) => {
        const demo = await opts.handler({
          method: "GET",
          path: "/demo",
          headers: { host: hostHeader(opts.port) },
          body: "",
        });
        const token = /name="csrf" value="([^"]+)"/.exec(demo.body)?.[1];
        if (token === undefined) throw new Error("缺少 csrf");
        await jumpNextDue(opts.handler, opts.port, token, "briefdue0001");
        await jumpNextDue(opts.handler, opts.port, token, "briefdue0002");
        setTimeout(() => ac.abort(), 1000);
        return { close: async () => {} };
      },
    });
    const code = await runServe(harness);
    expect(code).toBe(0);
    expect(runBriefInvoked).toBe(true);
    const tracePaths = [...harness.written.keys()].filter((path) => /^data\/traces\/j_[a-z0-9]{12}\.jsonl$/.test(path));
    expect(tracePaths.length).toBeGreaterThan(0);
    expect(DEFAULT_RULES.brief.daysBefore).toBe(2);
  });

  it("AC-21: 页面文字转义;copy.ts 新增文案通过 P-04 扫描", async () => {
    const harness = boot();
    const title = "<b>面试\"特殊'";
    harness.store.write("todos", todosFileSchema, { version: 1, items: [todo({ title })] });
    harness.store.write("materials", materialsFileSchema, { version: 1, items: [detailMaterial()] });
    const page = await harness.handler(getRequest(`/todos/${TODO}`, {}, harness.port));
    expect(page.body).toContain(escapeHtml(title));
    expect(withoutLumiScript(page.body).toLowerCase()).not.toContain("<script");
    expect(tagEventAttributes(page.body)).toEqual([]);

    const source = readFileSync(join(process.cwd(), "src/server/copy.ts"), "utf8");
    const stripped = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const literals = [...stripped.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g)].map((match) => match[0].slice(1, -1));
    const added = literals.filter((text) =>
      /资料|Lumi 替你整理好的东西|最近两周|值得准备的|待确认|已备好 ·|速览写好了|查看/.test(text),
    );
    expect(added.length).toBeGreaterThan(0);
    const banned = ["稍等", "请稍候", "加载中", "请耐心等待", "演示版"];
    for (const literal of added) {
      for (const word of banned) expect(literal).not.toContain(word);
      if (/[\u3400-\u9fff]/.test(literal)) expect(literal).not.toMatch(/[,:;?!()]/);
    }
  });
});

function validEnv(): Record<string, string | undefined> {
  return {
    LUMI_LLM_API_KEY: LLM_KEY,
    LUMI_LLM_MODEL: "kimi-test",
    LUMI_SEARCH_API_KEY: SEARCH_KEY,
  };
}

function createServeDeps(
  partial: Partial<ServeCliDeps> = {},
): ServeCliDeps & { written: Map<string, string> } {
  const written = new Map<string, string>();
  const deps: ServeCliDeps = {
    env: validEnv(),
    stdout: () => {},
    stderr: () => {},
    writeTrace: () => {},
    writeFile: (path, content) => {
      written.set(path, content);
    },
    fetchImpl: async () => new Response(""),
    resolveHost: async () => ["127.0.0.1"],
    signal: new AbortController().signal,
    now: () => new Date(2026, 11, 14, 8, 0, 0, 0),
    ...partial,
  };
  return { ...deps, written };
}

async function jumpNextDue(
  handler: (req: AppRequest) => Promise<AppResponse>,
  port: number,
  csrf: string,
  nonce: string,
): Promise<AppResponse> {
  return handler(
    postForm(
      "/clock",
      { action: "next_due", ret: "/demo", csrf, nonce },
      { host: hostHeader(port), origin: `http://127.0.0.1:${port}` },
      port,
    ),
  );
}