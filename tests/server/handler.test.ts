import { describe, expect, it } from "vitest";
import { clock } from "../../src/server/copy.js";
import { renderNewsList } from "../../src/server/pages/news-drawer.js";
import { briefingsFileSchema, eventsFileSchema, type Report } from "../../src/schemas/index.js";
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
import { withoutLumiScript } from "../helpers/page-script.js";

const CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self'; frame-src 'self'; form-action 'self'";

function layoutAssertions(html: string): void {
  expect(html).toContain('<html lang="zh-CN">');
  expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
  expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${CSP}">`);
  expect(html).toContain("看板");
  expect(html).toContain("追踪");
  expect(html).toContain("关于 Lumi");
}

function sampleReport(date: string, summary = "晨会新闻摘要。"): Report {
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
        title: "标题无脚本",
        body: "正文。",
        attribution: "confirmed",
        confidence: "multi_source",
      },
    ],
    sources: [{ id: "s1", url: "https://example.com/a", title: "来源标题" }],
    meta: {
      userId: "me",
      personalized: false,
      degradations: [],
      stats: {
        searches: 1,
        fetches: 1,
        candidates: 1,
        inputTokens: 1,
        outputTokens: 1,
        durationMs: 1,
      },
    },
  };
}

describe("server handler", () => {
  it("AC-1: GET / 无早报时含看板版式;生成按钮与 csrf 在 /demo", async () => {
    const { handler, port, csrfToken } = createHarness();
    const response = await handler(getRequest("/", {}, port));
    expect(response.status).toBe(200);
    layoutAssertions(response.body);
    expect(response.body).toContain("今天的早报还没生成。");
    const demo = await handler(getRequest("/demo", {}, port));
    expect(demo.status).toBe(200);
    expect(demo.body).toContain('name="csrf"');
    expect(demo.body).toContain(csrfToken);
    expect(demo.body).toContain("现在生成早报");
  });

  it("AC-2: GET / 展示最新晨会且新闻栏等于 renderReportSection", async () => {
    const date = "2026-12-03";
    const harness = createHarness({
      reports: new Map([
        ["2026-12-02-ai", sampleReport("2026-12-02", "旧晨会摘要")],
        [`${date}-ai`, sampleReport(date, "最新晨会摘要")],
      ]),
    });
    const older = briefingRecord({
      id: "b_2026-12-02_aaaa",
      date: "2026-12-02",
      reportId: "2026-12-02-ai",
      createdAt: "2026-12-02T01:00:00.000Z",
    });
    const newer = briefingRecord({
      id: "b_2026-12-03_bbbb",
      date,
      reportId: `${date}-ai`,
      createdAt: "2026-12-03T09:00:00.000Z",
    });
    harness.store.write("briefings", briefingsFileSchema, { version: 1, items: [older, newer] });
    const response = await harness.handler(getRequest("/", {}, harness.port));
    expect(response.status).toBe(200);
    expect(response.body).toContain("看板");
    expect(response.body).toContain("AI 早报");
    expect(response.body).not.toContain("最新晨会摘要");
    expect(response.body).not.toContain("旧晨会摘要");
    expect(response.body).toContain(renderNewsList(sampleReport(date, "最新晨会摘要"), "/"));
  });

  it("AC-3: 长任务运行中 /demo 显示生成中、refresh 且无按钮", async () => {
    const startedAt = "2026-12-03T08:00:00.000Z";
    const { handler, port } = createHarness({
      briefingJob: { running: true, startedAt },
    });
    const response = await handler(getRequest("/demo", {}, port));
    expect(response.status).toBe(200);
    expect(response.body).toContain("早报生成中，开始于");
    expect(response.body).toContain(clock(new Date(startedAt)));
    expect(response.body).toContain('<meta http-equiv="refresh" content="15">');
    expect(response.body).not.toContain("现在生成早报");
    expect(response.body).not.toContain("生成今天的晨会");
  });

  it("AC-4: POST /briefings/generate 检查通过时入队并 303;Host/Origin/csrf 不对各 403 不入队", async () => {
    const { handler, store, port, csrfToken } = createHarness();
    const ok = await handler(
      postForm("/briefings/generate", { csrf: csrfToken }, { origin: originHeader(port) }, port),
    );
    expect(ok.status).toBe(303);
    expect(ok.headers.location).toBe("/");
    const afterOk = store.read("events", eventsFileSchema, emptyEvents());
    expect(afterOk.items.filter((item) => item.type === "generate_briefing")).toHaveLength(1);

    const countBeforeReject = afterOk.items.length;
    const badHost = await handler(
      postForm(
        "/briefings/generate",
        { csrf: csrfToken },
        { host: "evil.test:1", origin: originHeader(port) },
        port,
      ),
    );
    expect(badHost.status).toBe(403);
    expect(badHost.body).toContain("请求被拒绝");
    expect(badHost.body).not.toContain(csrfToken);
    expect(store.read("events", eventsFileSchema, emptyEvents()).items).toHaveLength(countBeforeReject);

    const noOrigin = await handler(
      postForm(
        "/briefings/generate",
        { csrf: csrfToken },
        { host: hostHeader(port), origin: undefined },
        port,
      ),
    );
    expect(noOrigin.status).toBe(403);

    const badOrigin = await handler(
      postForm(
        "/briefings/generate",
        { csrf: csrfToken },
        { host: hostHeader(port), origin: "http://evil.test:1" },
        port,
      ),
    );
    expect(badOrigin.status).toBe(403);

    const noCsrf = await handler(
      postForm("/briefings/generate", {}, { host: hostHeader(port), origin: originHeader(port) }, port),
    );
    expect(noCsrf.status).toBe(403);

    const wrongCsrf = await handler(
      postForm(
        "/briefings/generate",
        { csrf: "deadbeef".repeat(4) },
        { host: hostHeader(port), origin: originHeader(port) },
        port,
      ),
    );
    expect(wrongCsrf.status).toBe(403);
    expect(store.read("events", eventsFileSchema, emptyEvents()).items).toHaveLength(countBeforeReject);
  });

  it("AC-5: GET 请求 Host 非本机时返回 403", async () => {
    const { handler, port } = createHarness();
    const response = await handler(
      getRequest("/", { host: "attacker.example:80" }, port),
    );
    expect(response.status).toBe(403);
    expect(response.body).toContain("请求被拒绝");
  });

  it("AC-8: reportId 为 null 时首页说今天的早报没写成", async () => {
    const date = "2026-12-03";
    const { handler, store, port } = createHarness();
    store.write("briefings", briefingsFileSchema, {
      version: 1,
      items: [
        briefingRecord({
          id: "b_2026-12-03_aaaa",
          date,
          reportId: null,
          createdAt: "2026-12-03T08:00:00.000Z",
        }),
      ],
    });
    const response = await handler(getRequest("/", {}, port));
    expect(response.status).toBe(200);
    expect(response.body).toContain("今天的早报没写成，明天再来看。");
  });

  it("AC-10: 往期列表、详情、404 与 405", async () => {
    const date = "2026-12-03";
    const { handler, store, port } = createHarness({
      reports: new Map([
        ["2026-12-01-ai", sampleReport("2026-12-01")],
        [`${date}-ai`, sampleReport(date)],
      ]),
    });
    const first = briefingRecord({
      id: "b_2026-12-01_aaaa",
      date: "2026-12-01",
      reportId: "2026-12-01-ai",
      createdAt: "2026-12-01T10:00:00.000Z",
    });
    const second = briefingRecord({
      id: "b_2026-12-03_bbbb",
      date,
      reportId: `${date}-ai`,
      createdAt: "2026-12-03T09:00:00.000Z",
    });
    store.write("briefings", briefingsFileSchema, { version: 1, items: [first, second] });
    const legacy = await handler(getRequest("/briefings", {}, port));
    expect(legacy.status).toBe(301);
    expect(legacy.headers.location).toBe("/news");
    const list = await handler(getRequest("/news", {}, port));
    expect(list.status).toBe(200);
    const newerIndex = list.body.indexOf("12月3日");
    const olderIndex = list.body.indexOf("12月1日");
    expect(newerIndex).toBeGreaterThan(-1);
    expect(olderIndex).toBeGreaterThan(-1);
    expect(newerIndex).toBeLessThan(olderIndex);

    const legacyDetail = await handler(getRequest("/briefings/b_2026-12-03_bbbb", {}, port));
    expect(legacyDetail.status).toBe(301);
    expect(legacyDetail.headers.location).toBe("/news/b_2026-12-03_bbbb");
    const detail = await handler(getRequest("/news/b_2026-12-03_bbbb", {}, port));
    expect(detail.status).toBe(200);
    expect(detail.body).toContain(renderNewsList(sampleReport(date), "/news/b_2026-12-03_bbbb"));
    expect(detail.body).not.toContain("生成今天的晨会");

    const missing = await handler(getRequest("/news/b_2099-01-01_zzzz", {}, port));
    expect(missing.status).toBe(404);
    expect(missing.body).toContain("没有这个页面");

    const badId = await handler(getRequest("/news/not-an-id", {}, port));
    expect(badId.status).toBe(404);

    const unknown = await handler(getRequest("/nope", {}, port));
    expect(unknown.status).toBe(404);

    const method = await handler({
      method: "PUT",
      path: "/",
      headers: { host: hostHeader(port) },
      body: "",
    });
    expect(method.status).toBe(405);

    const about = await handler(getRequest("/about", {}, port));
    expect(about.status).toBe(200);
    expect(about.body).toContain("关于 Lumi");
    expect(about.body).not.toContain("事件收件箱管可靠");
  });

  it("AC-11: 报告标题转义且页面无脚本标签与事件属性;非法 reportId 不读文件", async () => {
    const payload = '<script>alert(1)</script>';
    const escaped = "&lt;script&gt;alert(1)&lt;/script&gt;";
    const date = "2026-12-03";
    const report = sampleReport(date);
    report.cards[0] = { ...report.cards[0]!, title: payload };
    const harness = createHarness({
      reports: new Map([[`${date}-ai`, report]]),
    });
    harness.store.write("briefings", briefingsFileSchema, {
      version: 1,
      items: [
        briefingRecord({
          id: "b_2026-12-03_aaaa",
          date,
          reportId: "../x",
          createdAt: "2026-12-03T08:00:00.000Z",
        }),
      ],
    });
    const traversal = await harness.handler(getRequest("/", {}, harness.port));
    expect(traversal.status).toBe(200);
    expect(traversal.body).toContain("今天的早报没写成，明天再来看。");

    harness.store.write("briefings", briefingsFileSchema, {
      version: 1,
      items: [
        briefingRecord({
          id: "b_2026-12-03_bbbb",
          date,
          reportId: `${date}-ai`,
          createdAt: "2026-12-03T08:30:00.000Z",
        }),
      ],
    });
    const page = await harness.handler(getRequest("/", {}, harness.port));
    expect(page.body).toContain(escaped);
    expect(withoutLumiScript(page.body)).not.toContain("<script");
    expect(page.body).not.toContain("<iframe");
    expect(page.body).not.toContain("<img");
    expect(tagEventAttributes(page.body)).toEqual([]);
  });
});