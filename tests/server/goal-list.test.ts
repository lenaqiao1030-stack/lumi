import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { briefOutputSchema } from "../../src/assistant/material.js";
import { runServe } from "../../src/cli/serve.js";
import type { CliDeps } from "../../src/cli/run.js";
import type { AppRequest, AppResponse } from "../../src/server/handler.js";
import type { ListRun } from "../../src/assistant/material.js";
import { visibleSuggestions } from "../../src/pa/attention.js";
import { localDate } from "../../src/pa/clock.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { renderGoalMaterials } from "../../src/server/pages/goals.js";
import { escapeHtml } from "../../src/page/render.js";
import {
  goalsFileSchema,
  materialsFileSchema,
  suggestionsFileSchema,
  type Goal,
} from "../../src/schemas/index.js";
import {
  goalListReady,
  listMaterial,
  sampleGoal,
  withGoalWatch,
} from "../helpers/list-harness.js";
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
const GOAL = "g_brief0000001";
const READY = "s_listready001";
const MATERIAL = "m_listpage0001";

type ListenOpts = {
  host: "127.0.0.1";
  port: number;
  handler: (req: AppRequest) => Promise<AppResponse>;
};

type ServeCliDeps = CliDeps & {
  listen?: (opts: ListenOpts) => Promise<{ close(): Promise<void> }>;
  runList?: (input: import("../../src/assistant/material.js").ListJobInput) => Promise<ListRun>;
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

function form(extra: Record<string, string> = {}): Record<string, string> {
  return { csrf: FIXED_CSRF, nonce: "abc123def456", ret: "/", ...extra };
}

function pageMaterial(now = NOW) {
  return listMaterial(GOAL, {
    id: MATERIAL,
    updatedAt: now.toISOString(),
    content: {
      type: "list",
      items: [
        { title: "Northwind AI PM", meta: "Northwind · 上海", sourceId: "s1" },
        { title: "备用岗位", meta: "无来源", sourceId: "s2" },
      ],
    },
    sources: [{ id: "s1", url: "https://example.com/jobs", title: "官方招聘" }],
  });
}

describe("server goal list", () => {
  it("AC-9: 目标详情显示资料、清单 · 今天、条目与原文 ↗;items 为空时显示这一周没有找到匹配的", async () => {
    const harness = boot();
    const goal = sampleGoal();
    harness.store.write("goals", goalsFileSchema, { version: 1, items: [goal] });
    harness.store.write("materials", materialsFileSchema, { version: 1, items: [pageMaterial()] });
    const page = await harness.handler(getRequest(`/goals/${GOAL}`, {}, harness.port));
    expect(page.body).toContain("资料");
    expect(page.body).toContain("Lumi 替你整理好的东西，有新进展会更新。");
    expect(page.body).toContain("清单 · 今天");
    expect(page.body).toContain("Northwind AI PM");
    expect(page.body).toContain("Northwind · 上海");
    expect(page.body).toContain("原文 ↗");
    expect(page.body).toContain('href="https://example.com/jobs"');
    expect(page.body).toContain("要投哪个，跟 Lumi 说一声就记成待办。");

    const empty = listMaterial(GOAL, {
      id: "m_listempty001",
      content: { type: "list", items: [] },
      sources: [],
    });
    harness.store.write("materials", materialsFileSchema, { version: 1, items: [empty] });
    const bare = await harness.handler(getRequest(`/goals/${GOAL}`, {}, harness.port));
    expect(bare.body).toContain("这一周没有找到匹配的。");
  });

  it("AC-10: 非 http(s) 来源不显示原文 ↗;页面文字全部转义", async () => {
    const harness = boot();
    const script = "<script>alert(1)</script>";
    const goal: Goal = { ...sampleGoal(), title: script };
    harness.store.write("goals", goalsFileSchema, { version: 1, items: [goal] });
    const material = pageMaterial();
    material.content = {
      type: "list",
      items: [{ title: script, meta: script, sourceId: "s2" }],
    };
    harness.store.write("materials", materialsFileSchema, { version: 1, items: [material] });
    const page = await harness.handler(getRequest(`/goals/${GOAL}`, {}, harness.port));
    expect(page.body).not.toContain('href="javascript:');
    expect(page.body).not.toContain("原文 ↗");
    expect(withoutLumiScript(page.body).toLowerCase()).not.toContain("<script");
    expect(page.body).toContain(escapeHtml(script));
    expect(tagEventAttributes(page.body)).toEqual([]);
  });

  it("AC-11: 看板显示已备好 · 目标标题、清单、查看;点查看后 resolved/viewed 并跳到 /goals/目标编号", async () => {
    const harness = boot();
    const goal = sampleGoal();
    harness.store.write("goals", goalsFileSchema, { version: 1, items: [goal] });
    harness.store.write("materials", materialsFileSchema, { version: 1, items: [pageMaterial()] });
    const ready = goalListReady(GOAL, MATERIAL, { id: READY });
    harness.store.write("suggestions", suggestionsFileSchema, { version: 1, items: [ready] });
    const board = await harness.handler(getRequest("/", {}, harness.port));
    expect(board.body).toContain("已备好 · 清单");
    expect(board.body).toContain("清单");
    expect(board.body).toContain(`action="/suggestions/${READY}/view"`);

    const viewed = await harness.handler(postForm(`/suggestions/${READY}/view`, form(), {}, harness.port));
    expect(viewed.status).toBe(303);
    expect(viewed.headers.location).toBe(`/goals/${GOAL}`);
    expect(harness.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items[0]).toMatchObject({
      status: "resolved",
      resolution: "viewed",
    });
  });

  it("AC-12: 目标达成或结束后 ready 卡不再显示", async () => {
    const goal = sampleGoal();
    const ended: Goal = { ...goal, status: "achieved", endedAt: NOW.toISOString() };
    const ready = goalListReady(GOAL, MATERIAL, { id: READY });
    const today = localDate(NOW);
    expect(visibleSuggestions([ready], [], "me", today, NOW, [goal])).toHaveLength(1);
    expect(visibleSuggestions([ready], [], "me", today, NOW, [ended])).toHaveLength(0);
  });

  it("AC-14: serve 注入 runList,trace 写到 data/traces/<jobId>.jsonl;演示快进走过 list 到点能建 material Job", async () => {
    const watch = withGoalWatch(GOAL, { nextCheckAt: new Date(2026, 11, 16, 9, 0, 0).toISOString() });
    const goal = sampleGoal();
    mkdirSync("data", { recursive: true });
    writeFileSync("data/clock.json", JSON.stringify({ version: 1, offsetMs: 0 }));
    writeFileSync("data/goals.json", JSON.stringify({ version: 1, items: [goal] }));
    writeFileSync("data/watches.json", JSON.stringify({ version: 1, items: [watch] }));
    writeFileSync("data/todos.json", JSON.stringify({ version: 1, items: [] }));
    writeFileSync("data/events.json", JSON.stringify({ version: 1, items: [] }));
    writeFileSync("data/jobs.json", JSON.stringify({ version: 1, items: [] }));
    writeFileSync("data/runs.json", JSON.stringify({ version: 1, items: [] }));
    writeFileSync("data/materials.json", JSON.stringify({ version: 1, items: [] }));
    writeFileSync(
      "data/settings.json",
      JSON.stringify({
        version: 1,
        briefing: { domain: "ai", time: "08:00", interests: "", relatedFirst: true },
        onboardedAt: null,
      }),
    );

    const ac = new AbortController();
    let runListInvoked = false;
    const LIST_TRACE = /^data\/traces\/j_[a-z0-9]{12}\.jsonl$/;
    const harness = createServeDeps({
      signal: ac.signal,
      runList: async () => {
        runListInvoked = true;
        return {
          ok: true,
          output: { items: [{ title: "岗位开放", meta: "公司", sourceId: "s1" }] },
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
        await jumpNextDue(opts.handler, opts.port, token, "listdue00001");
        await jumpNextDue(opts.handler, opts.port, token, "listdue00002");
        // 等到清单做完、过程写下来为止；慢的机器最多等 10 秒
        void vi.waitFor(() => expect(runListInvoked && [...harness.written.keys()].some((path) => LIST_TRACE.test(path))).toBe(true), 10_000)
          .catch(() => {})
          .finally(() => ac.abort());
        return { close: async () => {} };
      },
    });
    const code = await runServe(harness);
    expect(code).toBe(0);
    expect(runListInvoked).toBe(true);
    const tracePaths = [...harness.written.keys()].filter((path) => LIST_TRACE.test(path));
    expect(tracePaths.length).toBeGreaterThan(0);
    expect(DEFAULT_RULES.list.at).toBe("09:00");
  }, 20_000);

  it("AC-15: P-12 速览行为不变(briefOutputSchema 仍拒绝空 recent)", () => {
    expect(
      briefOutputSchema.safeParse({
        recent: [{ text: "动态[s1]", sourceIds: ["s1"], needsDecision: false }],
        questions: [],
      }).success,
    ).toBe(true);
    expect(
      briefOutputSchema.safeParse({
        recent: [],
        questions: [],
      }).success,
    ).toBe(false);
  });

  it("AC-16: copy.ts 新增清单文案通过 P-04 扫描", () => {
    const source = readFileSync(join(process.cwd(), "src/server/copy.ts"), "utf8");
    const stripped = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const literals = [...stripped.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g)].map((match) => match[0].slice(1, -1));
    const added = literals.filter((text) =>
      /清单整理好了|这一周没有找到匹配的|要投哪个，跟 Lumi 说一声就记成待办|清单 ·/.test(text),
    );
    expect(added.length).toBeGreaterThan(0);
    const banned = ["稍等", "请稍候", "加载中", "请耐心等待", "演示版"];
    for (const literal of added) {
      for (const word of banned) expect(literal).not.toContain(word);
      if (/[\u3400-\u9fff]/.test(literal)) expect(literal).not.toMatch(/[,:;?!()]/);
    }
  });

  it("AC-9: 没有 list 资料时 renderGoalMaterials 返回空字符串", () => {
    expect(renderGoalMaterials()).toBe("");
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