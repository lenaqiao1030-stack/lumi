import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { demoSteps, renderDemoBar } from "../../src/demo/bar.js";
import { createDemoSearch, PAGES, resolveDemoHost, URLS } from "../../src/demo/web.js";
import { reportSchema } from "../../src/schemas/index.js";
import { createSharedReports } from "../../src/cloud/reports.js";
import { createDemoModel } from "../../src/demo/model.js";
import { createDemoFetch } from "../../src/demo/web.js";
import { memoryDb, MODEL_ENV, NOW } from "../helpers/cloud-harness.js";

const FAKE = /Northwind|Contoso|Fabrikam|Litware|Adatum|Tailspin|Wingtip/;

function read(path: string): string {
  return readFileSync(join(process.cwd(), path), "utf8");
}

describe("P-38 演示换成真实内容", () => {
  it("AC-1: 演示里没有虚构公司，网页都是真实网址，模拟的页面都用保留域名", () => {
    for (const path of ["src/demo/web.ts", "src/demo/model.ts", "src/demo/bar.ts", "public/demo-guide.js"]) {
      expect(read(path), path).not.toMatch(FAKE);
    }
    const fake = PAGES.filter((page) => new URL(page.url).hostname.endsWith(".example"));
    expect(fake.map((page) => page.url)).toEqual([URLS.signup, URLS.talk, URLS.survey]);
    for (const page of fake) expect(page.title).toMatch(/模拟.*不是真实/);
    for (const page of PAGES) expect(new URL(page.url).protocol).toBe("https:");
  });

  it("AC-2: 模拟的大会在来源、步骤和说明条里都写明", () => {
    const signup = PAGES.find((page) => page.url === URLS.signup);
    expect(signup?.title).toContain("模拟");
    expect(signup?.title).toContain("不是真实活动");
    expect(read("src/demo/model.ts")).toContain("演示设定（模拟）：报名截止提前两天");
    expect(demoSteps("2026-12-22")[6]).toContain("模拟");
    expect(renderDemoBar({ start: "2026-12-22", restarted: false })).toContain("大会是模拟的");
    expect(read("public/demo-guide.js")).toContain("这条改期是模拟的，不是真实活动");
  });

  it("AC-3: 演示的网页读取只认名单里的网站", async () => {
    expect(await resolveDemoHost("openai.com")).toHaveLength(1);
    expect(await resolveDemoHost("evil.example")).toEqual([]);
    expect((await createDemoFetch()("https://openai.com/other")).status).toBe(404);
    const hits = await createDemoSearch().search("OpenAI 面试安排与公司近况", { maxResults: 6, signal: new AbortController().signal });
    expect(hits.map((hit) => hit.url)).toContain(URLS.guide);
  });

  it("AC-4: 早报的每条新闻都带真实来源和日期，没有定论的写明", async () => {
    const report = await createSharedReports({
      db: memoryDb(),
      model: createDemoModel({ today: () => "2026-12-22" }),
      search: createDemoSearch(),
      secrets: [],
      deps: {
        env: MODEL_ENV,
        stdout: () => {},
        stderr: () => {},
        writeTrace: () => {},
        fetchImpl: createDemoFetch(),
        resolveHost: resolveDemoHost,
        signal: new AbortController().signal,
        now: () => NOW,
      },
    }).today();
    const parsed = reportSchema.parse(JSON.parse(report?.content ?? "null"));
    expect(parsed.cards.map((card) => card.title)).toEqual([
      "OpenAI：研究员常说不清 Codex 做了什么决定",
      "论文：让 AI 忘掉一条来源，可能删多或删少",
      "皮尤：52% 的美国人预计 AI 会损害环境",
      "Anthropic 下一版 Opus 将限制预训练研究",
      "Google 推出新的 Gemini 智能体，重要操作先问你",
    ]);
    for (const card of parsed.cards) expect(card.body).toMatch(/12月1[4789]日/);
    expect(parsed.cards[3]?.boundary).toContain("没有定论");
    expect(parsed.sources.map((source) => source.url)).toEqual([URLS.oversight, URLS.oversightNews, URLS.revocation, URLS.pew, URLS.opus, URLS.gemini]);
  });

  it("AC-5: 自动演示发现数据没了会从头来，最多自动两次", () => {
    const js = read("public/demo-guide.js");
    expect(js).toContain("if (st.lost < 2 && (await broken())) {");
    expect(js).toContain('if (!board.querySelector(".todo-row")) return false;');
  });
});
