import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderReportSection } from "../../src/page/render.js";
import { requestPath } from "../../src/cli/main.js";
import { DEFAULT_RULES, parseRules } from "../../src/pa/rules.js";
import { briefingsFileSchema, eventsFileSchema, memoryFileSchema, type MemoryFile, type Report } from "../../src/schemas/index.js";
import { COPY, dateLabel } from "../../src/server/copy.js";
import { renderGoals, renderReminders, renderSuggestions, renderTodos } from "../../src/server/pages/board.js";
import { renderPage } from "../../src/server/pages/layout.js";
import { dialog } from "../../src/server/pages/parts.js";
import { themeCss } from "../../src/server/theme.js";
import {
  briefingRecord,
  createHarness,
  emptyEvents,
  getRequest,
  hostHeader,
  originHeader,
  postForm,
  tagEventAttributes,
} from "./helpers/harness.js";

function sampleReport(date: string, summary = "最新早报摘要。"): Report {
  return {
    id: `${date}-ai`,
    version: 2,
    date,
    domain: "ai",
    status: "complete",
    summary,
    cards: [
      {
        id: "c1",
        tier: "lead",
        title: "标题",
        body: "正文。",
        attribution: "confirmed",
        confidence: "multi_source",
      },
    ],
    sources: [{ id: "s1", url: "https://example.com/a", title: "来源" }],
    meta: {
      userId: "me",
      personalized: false,
      degradations: [],
      stats: { searches: 1, fetches: 1, candidates: 1, inputTokens: 1, outputTokens: 1, durationMs: 1 },
    },
  };
}

function bubbleCount(html: string): number {
  return html.match(/class="bubble"/g)?.length ?? 0;
}

describe("P-04 页面骨架", () => {
  it("AC-1: 四页有三项导航且当前页带 aria-current;对话和演示没有导航也没有气泡", async () => {
    const { handler, port } = createHarness();
    const board = await handler(getRequest("/", {}, port));
    const watches = await handler(getRequest("/watches", {}, port));
    const about = await handler(getRequest("/about", {}, port));
    const news = await handler(getRequest("/news", {}, port));
    const chat = await handler(getRequest("/chat", {}, port));
    const demo = await handler(getRequest("/demo", {}, port));

    expect(board.body).toContain('<a href="/" aria-current="page">看板</a>');
    expect(watches.body).toContain('<a href="/watches" aria-current="page">追踪</a>');
    expect(about.body).toContain('<a href="/about" aria-current="page">关于 Lumi</a>');
    for (const page of [board, watches, about, news]) {
      expect(page.body).toContain('href="/"');
      expect(page.body).toContain('href="/watches"');
      expect(page.body).toContain('href="/about"');
      expect(page.body).toContain(">看板</a>");
      expect(page.body).toContain(">追踪</a>");
      expect(page.body).toContain(">关于 Lumi</a>");
      expect(page.body).toContain("<nav>");
    }
    const newsNav = /<nav>([\s\S]*?)<\/nav>/.exec(news.body)?.[1] ?? "";
    expect(newsNav).toContain("看板");
    expect(newsNav).toContain("追踪");
    expect(newsNav).toContain("关于 Lumi");
    expect(news.body).toContain('<a href="/" aria-current="page">看板</a>');
    expect(watches.body).toContain(COPY.watchesEmpty);
    expect(chat.body).not.toContain("<nav>");
    expect(demo.body).not.toContain("<nav>");
    expect(bubbleCount(chat.body)).toBe(0);
    expect(bubbleCount(demo.body)).toBe(0);
    expect(chat.body).toContain(COPY.chatHello);
    expect(chat.body).toContain(COPY.backBoard);
  });

  it("AC-2: 导航页恰好一个默认气泡;待办与目标上下文的文字、链接和转义正确", async () => {
    const { handler, port } = createHarness();
    for (const path of ["/", "/watches", "/about", "/news"]) {
      const page = await handler(getRequest(path, {}, port));
      expect(bubbleCount(page.body)).toBe(1);
      expect(page.body).toContain(COPY.bubbleDefault1);
      expect(page.body).toContain(COPY.bubbleDefault2);
      expect(page.body).toContain('href="/chat"');
      expect(page.body).not.toContain('href="/chat?');
    }
    const todo = renderPage({
      title: "看板",
      nav: "board",
      body: "",
      bubble: { label: "A<B", ctx: "todo:t_1" },
    });
    expect(bubbleCount(todo)).toBe(1);
    expect(todo).toContain("关于「A&lt;B」，");
    expect(todo).toContain(COPY.bubbleAsk);
    expect(todo).toContain('href="/chat?ctx=todo%3At_1"');
    expect(todo).not.toContain("A<B");
    const goal = renderPage({
      title: "看板",
      nav: "board",
      body: "",
      bubble: { kind: "goal", ctx: "goal:g_1" },
    });
    expect(goal).toContain(COPY.bubbleGoal);
    expect(goal).toContain(COPY.bubbleAsk);
    expect(goal).not.toContain("关于「");
    expect(goal).toContain('href="/chat?ctx=goal%3Ag_1"');
  });

  it("AC-3: 没有早报时显示未生成;可读时正文等于 renderReportSection;含往期与新建订阅", async () => {
    const empty = createHarness();
    const bare = await empty.handler(getRequest("/", {}, empty.port));
    expect(bare.body).toContain(`<div class="news-body"><p>${COPY.newsEmpty}</p></div>`);
    expect(bare.body).toContain('href="/news">往期 →</a>');
    expect(bare.body).toContain("<details><summary>+ 新建订阅</summary>开发中，敬请期待</details>");
    expect(renderReminders()).toBe("");
    expect(renderGoals()).toBe("");
    expect(renderTodos()).toBe("");
    expect(renderSuggestions()).toBe("");

    const date = "2026-12-03";
    const report = sampleReport(date);
    const ready = createHarness({ reports: new Map([[`${date}-ai`, report]]) });
    ready.store.write("briefings", briefingsFileSchema, {
      version: 1,
      items: [briefingRecord({ id: "b_2026-12-03_bbbb", date, reportId: `${date}-ai`, createdAt: "2026-12-03T09:00:00.000Z" })],
    });
    const page = await ready.handler(getRequest("/", {}, ready.port));
    const section = renderReportSection(report);
    expect(page.body).toContain(`<div class="news-body">${section}</div>`);
    expect(page.body).not.toContain(COPY.newsEmpty);
    const detail = await ready.handler(getRequest("/news/b_2026-12-03_bbbb", {}, ready.port));
    expect(detail.body).toContain('<a href="/" aria-current="page">看板</a>');
  });

  it("AC-4: 没有记忆时显示空状态和五条原则;dailyMax 与记忆日期来自数据和规则", async () => {
    const harness = createHarness();
    const page = await harness.handler(getRequest("/about", {}, harness.port));
    expect(page.body).toContain(COPY.aboutYouEmpty);
    expect(page.body).toContain(COPY.memoryEmpty);
    expect(page.body).toContain(COPY.aboutYouHint);
    expect(page.body).toContain(COPY.memoryHint);
    expect(page.body).toContain(COPY.principle1);
    expect(page.body).toContain("每天最多 10 件");
    expect(page.body).toContain(COPY.principle3);
    expect(page.body).toContain(COPY.principle4);
    expect(page.body).toContain(COPY.principle5);
    expect(page.body).toContain('<p class="muted">版本 0.1</p>');

    const parsed = parseRules('{"decide":{"dailyMax":7}}');
    expect(parsed.invalidKeys).toEqual([]);
    const tuned = createHarness({ rules: parsed.rules });
    const updatedAt = "2026-12-16T03:00:00.000Z";
    const memory: MemoryFile = {
      version: 1,
      nextFactNumber: 3,
      aboutYou: { text: "住在<上海>", savedAt: null },
      items: [
        {
          id: "m1",
          userId: "me",
          text: "喜欢早起",
          kind: "preference",
          source: { messageId: null, at: updatedAt },
          createdAt: updatedAt,
          updatedAt,
        },
        {
          id: "m2",
          userId: "other",
          text: "不该看见",
          kind: "fact",
          source: { messageId: null, at: updatedAt },
          createdAt: updatedAt,
          updatedAt,
        },
      ],
    };
    tuned.store.write("memory", memoryFileSchema, memory);
    const about = await tuned.handler(getRequest("/about", {}, tuned.port));
    expect(about.body).toContain("每天最多 7 件");
    expect(about.body).not.toContain("每天最多 10 件");
    expect(about.body).toContain("住在&lt;上海&gt;");
    expect(about.body).not.toContain("住在<上海>");
    expect(about.body).toContain("喜欢早起");
    expect(about.body).toContain(dateLabel(new Date(updatedAt)) + " 更新 · 来自对话");
    expect(about.body).not.toContain("不该看见");
    expect(about.body).not.toContain(COPY.aboutYouEmpty);
  });

  it("AC-5: /briefings 301 到 /news;不存在的往期 404", async () => {
    const { handler, port } = createHarness();
    const list = await handler(getRequest("/briefings", {}, port));
    expect(list.status).toBe(301);
    expect(list.headers.location).toBe("/news");
    const detail = await handler(getRequest("/briefings/b_2026-12-03_bbbb", {}, port));
    expect(detail.status).toBe(301);
    expect(detail.headers.location).toBe("/news/b_2026-12-03_bbbb");
    const missing = await handler(getRequest("/news/b_2099-01-01_zzzz", {}, port));
    expect(missing.status).toBe(404);
    expect(missing.body).toContain(COPY.notFound);
  });

  it("AC-6: /demo 显示演示时间和生成按钮;提交后跳回 /demo;生成中刷新", async () => {
    const harness = createHarness();
    harness.worker.start();
    try {
      const page = await harness.handler(getRequest("/demo", {}, harness.port));
      expect(page.body).toContain("2026-12-03 08:00");
      expect(page.body).toContain(COPY.demoGenerate);
      expect(page.body).toContain('action="/briefings/generate"');
      expect(page.body).toContain('name="ret" value="/demo"');
      const nonce = /name="nonce" value="([^"]+)"/.exec(page.body)?.[1];
      expect(nonce).toHaveLength(12);
      const sent = await harness.handler(
        postForm(
          "/briefings/generate",
          { csrf: harness.csrfToken, nonce: nonce ?? "", ret: "/demo" },
          { origin: originHeader(harness.port) },
          harness.port,
        ),
      );
      expect(sent.status).toBe(303);
      expect(sent.headers.location).toBe("/demo");
    } finally {
      harness.worker.stop();
    }

    const startedAt = "2026-12-03T08:00:00.000Z";
    const running = createHarness({ briefingJob: { running: true, startedAt } });
    const demo = await running.handler(getRequest("/demo", {}, running.port));
    expect(demo.body).toContain("早报生成中，开始于");
    expect(demo.body).toContain('<meta http-equiv="refresh" content="15">');
    expect(demo.body).not.toContain(COPY.demoGenerate);
  });

  it("AC-7: 同一个 nonce 提交两次只入队一条,两次都 303", async () => {
    const harness = createHarness();
    harness.worker.start();
    try {
      const page = await harness.handler(getRequest("/demo", {}, harness.port));
      const nonce = /name="nonce" value="([^"]+)"/.exec(page.body)?.[1] ?? "";
      const fields = { csrf: harness.csrfToken, nonce, ret: "/demo" };
      const headers = { origin: originHeader(harness.port) };
      const first = await harness.handler(postForm("/briefings/generate", fields, headers, harness.port));
      const second = await harness.handler(postForm("/briefings/generate", fields, headers, harness.port));
      expect(first.status).toBe(303);
      expect(second.status).toBe(303);
      const events = harness.store.read("events", eventsFileSchema, emptyEvents());
      expect(events.items.filter((item) => item.type === "generate_briefing")).toHaveLength(1);
    } finally {
      harness.worker.stop();
    }
  });

  it("AC-8: ret 为本站路径时跳回该路径;外链、协议相对路径或缺失时跳回 /", async () => {
    const harness = createHarness();
    harness.worker.start();
    try {
      const send = async (fields: Record<string, string>) => {
        const response = await harness.handler(
          postForm(
            "/briefings/generate",
            { csrf: harness.csrfToken, ...fields },
            { origin: originHeader(harness.port) },
            harness.port,
          ),
        );
        expect(response.status).toBe(303);
        return response;
      };
      expect((await send({ ret: "/watches" })).headers.location).toBe("/watches");
      expect((await send({ ret: "https://x.com" })).headers.location).toBe("/");
      expect((await send({ ret: "//x.com" })).headers.location).toBe("/");
      expect((await send({ ret: "/\\x.com" })).headers.location).toBe("/");
      expect((await send({})).headers.location).toBe("/");
    } finally {
      harness.worker.stop();
    }
  });

  it("AC-9: ?dialog=test: 渲染测试弹窗,取消链接去掉 dialog 参数", async () => {
    const part = dialog({
      id: "preview",
      title: "测试",
      body: "<p>正文</p>",
      actions: "",
      closeHref: "/watches",
    });
    expect(part).toContain('role="dialog"');
    expect(part).toContain('aria-modal="true"');
    expect(part).toContain('aria-labelledby="preview-title"');
    expect(part).toContain('id="preview-title"');
    expect(part).toContain('href="/watches">取消</a>');

    const { handler, port } = createHarness();
    const page = await handler(getRequest("/watches?x=1&dialog=test:abc", {}, port));
    expect(page.status).toBe(200);
    expect(page.body).toContain('role="dialog"');
    expect(page.body).toContain('aria-modal="true"');
    expect(page.body).toContain('aria-labelledby="preview-title"');
    expect(page.body).toContain('href="/watches?x=1">取消</a>');
    expect(page.body).not.toContain("dialog=");

    const realPath = requestPath("/?dialog=test");
    expect(realPath).toBe("/?dialog=test");
    const entered = await handler(getRequest(realPath, {}, port));
    expect(entered.status).toBe(200);
    expect(entered.body).toContain('role="dialog"');
    expect(entered.body).toContain("测试");
  });

  it("AC-10: undo 仍有效时输出提示条和撤销表单;无效或不提供时不输出", async () => {
    const shown = createHarness({
      rules: { ...DEFAULT_RULES, undo: { seconds: 9 } },
      undoState: {
        isActive(undoId) {
          return undoId === "u_1" ? { text: "已删掉一条" } : null;
        },
      },
    });
    const active = await shown.handler(getRequest("/?undo=u_1", {}, shown.port));
    expect(active.body).toContain("已删掉一条");
    expect(active.body).toContain("撤销");
    expect(active.body).toContain('action="/undo/u_1"');
    expect(active.body).toContain('style="animation-delay: 9s"');
    const inactive = await shown.handler(getRequest("/?undo=u_2", {}, shown.port));
    expect(inactive.body).not.toContain("撤销");
    expect(inactive.body).not.toContain("已删掉一条");

    const plain = createHarness();
    const hidden = await plain.handler(getRequest("/?undo=u_1", {}, plain.port));
    expect(hidden.body).not.toContain('action="/undo/');
  });

  it("AC-11: 页面与处理函数没有十六进制颜色和 px;主题关闭减少动态效果", () => {
    const root = process.cwd();
    const files = readdirSync(join(root, "src/server/pages"))
      .filter((name) => name.endsWith(".ts"))
      .map((name) => join(root, "src/server/pages", name));
    files.push(join(root, "src/server/handler.ts"));
    const hex = /#[0-9a-fA-F]{3,8}(?![0-9a-fA-F])/;
    const px = /\d+px/;
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(hex);
      expect(source, file).not.toMatch(px);
    }
    expect(readFileSync(join(root, "src/server/theme.ts"), "utf8")).toContain("prefers-reduced-motion");
    expect(themeCss()).toContain("prefers-reduced-motion");
  });

  it("AC-12: 含汉字的文案不用半角标点,也没有等待套话和演示版", () => {
    const source = readFileSync(join(process.cwd(), "src/server/copy.ts"), "utf8");
    const stripped = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const literals = [...stripped.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g)].map((match) =>
      match[0].slice(1, -1),
    );
    expect(literals.some((item) => item.includes("待办只由你添加"))).toBe(true);
    const banned = ["稍等", "请稍候", "加载中", "请耐心等待", "演示版"];
    for (const literal of literals) {
      for (const word of banned) expect(literal).not.toContain(word);
      if (/[\u3400-\u9fff]/.test(literal)) expect(literal).not.toMatch(/[,:;?!()]/);
    }
  });

  it("AC-13: 页面没有脚本、框架和图片;所有 POST 仍检查 Host、Origin 和 csrf", async () => {
    const date = "2026-12-03";
    const report = sampleReport(date);
    report.cards[0] = { ...report.cards[0]!, title: "<script>alert(1)</script>" };
    const harness = createHarness({ reports: new Map([[`${date}-ai`, report]]) });
    harness.store.write("briefings", briefingsFileSchema, {
      version: 1,
      items: [
        briefingRecord({
          id: "b_2026-12-03_bbbb",
          date,
          reportId: `${date}-ai`,
          createdAt: "2026-12-03T09:00:00.000Z",
        }),
      ],
    });
    const paths = ["/", "/watches", "/about", "/chat", "/news", "/news/b_2026-12-03_bbbb", "/demo", "/nope"];
    for (const path of paths) {
      const page = await harness.handler(getRequest(path, {}, harness.port));
      const lower = page.body.toLowerCase();
      expect(lower).not.toContain("<script");
      expect(lower).not.toContain("<iframe");
      expect(lower).not.toContain("<img");
      expect(tagEventAttributes(page.body)).toEqual([]);
    }
    const before = harness.store.read("events", eventsFileSchema, emptyEvents()).items.length;
    const badHost = await harness.handler(
      postForm("/watches", { csrf: harness.csrfToken }, { host: "evil.test:1", origin: originHeader(harness.port) }, harness.port),
    );
    expect(badHost.status).toBe(403);
    const badOrigin = await harness.handler(
      postForm("/about", { csrf: harness.csrfToken }, { host: hostHeader(harness.port), origin: "http://evil.test" }, harness.port),
    );
    expect(badOrigin.status).toBe(403);
    const badCsrf = await harness.handler(
      postForm("/demo", {}, { host: hostHeader(harness.port), origin: originHeader(harness.port) }, harness.port),
    );
    expect(badCsrf.status).toBe(403);
    expect(harness.store.read("events", eventsFileSchema, emptyEvents()).items).toHaveLength(before);
  });

  it("AC-15: 工作循环 1 秒内处理完时,跳回前事件已是 done", async () => {
    const harness = createHarness();
    const responsePromise = harness.handler(
      postForm("/briefings/generate", { csrf: harness.csrfToken }, { origin: originHeader(harness.port) }, harness.port),
    );
    const deadline = Date.now() + 500;
    let pending = false;
    while (Date.now() < deadline) {
      const items = harness.store.read("events", eventsFileSchema, emptyEvents()).items;
      if (items.some((item) => item.type === "generate_briefing" && item.status === "pending")) {
        pending = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(pending).toBe(true);
    const early = await Promise.race([
      responsePromise.then(() => "returned" as const),
      new Promise<"waiting">((resolve) => setTimeout(() => resolve("waiting"), 40)),
    ]);
    expect(early).toBe("waiting");
    expect(await harness.worker.runOnce()).toBe(true);
    const response = await responsePromise;
    expect(response.status).toBe(303);
    const done = harness.store.read("events", eventsFileSchema, emptyEvents()).items.find((item) => item.type === "generate_briefing");
    expect(done?.status).toBe("done");
  });

  it("AC-15: 工作循环停住时,1 秒后仍 303", async () => {
    const harness = createHarness();
    const started = Date.now();
    const response = await harness.handler(
      postForm("/briefings/generate", { csrf: harness.csrfToken }, { origin: originHeader(harness.port) }, harness.port),
    );
    expect(response.status).toBe(303);
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    const event = harness.store.read("events", eventsFileSchema, emptyEvents()).items[0];
    expect(event?.status).toBe("pending");
  });
});
