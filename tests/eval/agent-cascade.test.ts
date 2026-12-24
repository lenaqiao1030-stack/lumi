import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ModelClient } from "../../src/agent/types.js";
import { runEvalAgent } from "../../src/cli/eval-agent.js";
import { formatReport, measure } from "../../src/eval/agent/report.js";
import type { EvalInput, EvalResult } from "../../src/eval/agent/run.js";
import { ModelHttpError } from "../../src/model/index.js";
import { devChat, devResearch, evaluate, fakeModel, PRICE, rightChat, rightCheck, type Script } from "./agent-fake.js";

const PUBLIC = { input: 13, cachedInput: 1.3, output: 68 };
const FREE = { input: 0, cachedInput: 0, output: 0 };
const pick = (...ids: string[]) => [...devChat, ...devResearch].filter((item) => ids.includes(item.id));
const CHEAP_ONCE = (4_000 * PRICE.input + 200 * PRICE.output) / 1_000_000;
const MAIN_ONCE = (4_000 * PUBLIC.input + 200 * PUBLIC.output) / 1_000_000;

async function cascade(ids: string[], cheap: Script, main: Script = {}, more: Partial<EvalInput> = {}) {
  const asked: { cheap: string[]; main: string[] } = { cheap: [], main: [] };
  const watched = (name: "cheap" | "main", model: ModelClient): ModelClient => ({
    complete: (request) => {
      asked[name].push(JSON.stringify([request.system, request.messages]));
      return model.complete(request);
    },
  });
  const result = await evaluate(pick(...ids), watched("cheap", fakeModel(cheap)), {
    concurrency: 1, cascade: { main: { client: watched("main", fakeModel(main)), price: FREE }, publicPrice: PUBLIC, names: { cheap: "小", main: "大" } }, ...more,
  });
  return { result, asked, m: measure(result), report: formatReport(result) };
}

describe("P-76 先问便宜的、不行换大模型，怎么跑分", () => {
  it("AC-12: 便宜的都答对：每句只问它一次，升级率 0，没有升级过的题就不算做对的比例", async () => {
    const { result, asked, m, report } = await cascade(["rec-daily", "rec-goal"], {});
    expect([asked.cheap.length, asked.main.length]).toEqual([2, 0]);
    expect(m.route).toMatchObject({ escalated: { hit: 0, total: 2 }, fixed: { value: null } });
    expect(result.spent).toBeCloseTo(2 * CHEAP_ONCE);
    expect(report).toContain("| 升级率 | 0.0%（0 / 2）");
  });

  it("AC-12: 格式不对就换大模型，问的是原来的问题；升级后做对一半；两种钱分开写", async () => {
    const { result, asked, m, report } = await cascade(
      ["rec-daily", "rec-goal", "rec-typo", "rec-hourly"],
      { chat: (item, turn, prompt) => (["rec-daily", "rec-goal"].includes(item.id) ? "不是 JSON" : rightChat(item, turn, prompt)) },
      { chat: (item, turn, prompt) => (item.id === "rec-goal" ? { reply: "好的。", intent: "answer", card: null } : rightChat(item, turn, prompt)) },
    );
    expect(asked.main).toHaveLength(2);
    expect(asked.main.every((prompt) => asked.cheap.includes(prompt) && !prompt.includes("不是 JSON"))).toBe(true);
    expect(m.route).toMatchObject({ escalated: { hit: 2, total: 4 }, fixed: { hit: 1, total: 2 }, reasons: ["format", "format"] });
    expect(m.success).toMatchObject({ hit: 3, total: 4 });
    expect(result.spent).toBeCloseTo(4 * CHEAP_ONCE);
    expect(m.modelCost).toBeCloseTo(CHEAP_ONCE);
    expect(m.route?.publicCost).toBeCloseTo((4 * CHEAP_ONCE + 2 * MAIN_ONCE) / 4);
    for (const part of ["| 升级率 | 50.0%（2 / 4）", "格式不对 2", "| 升级后做对的比例 | 50.0%（1 / 2）", "只算了 小，大 是会员接口，按 0 元记", "大模型按公开价折算"]) expect(report).toContain(part);
  });

  it("AC-12: 检索也一样：来源对不上就换大模型重写", async () => {
    const { m, asked } = await cascade(["find-postponed"], { check: (item) => ({ ...rightCheck(item), body: "改期了[s9]" }) });
    expect([asked.cheap.length, asked.main.length]).toEqual([1, 1]);
    expect(m.route).toMatchObject({ escalated: { hit: 1, total: 1 }, fixed: { hit: 1, total: 1 }, reasons: ["source_mismatch"] });
  });

  it("AC-12: 便宜的被限流不等，马上换；大模型被限流照旧等", async () => {
    const waits: number[] = [];
    let count = 0;
    const busy = () => Promise.reject(new ModelHttpError("太快了", 429));
    const { result, m } = await cascade(["rec-daily"], { before: busy }, { before: () => (++count === 1 ? busy() : Promise.resolve()) }, { sleep: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    } });
    expect(waits).toEqual([2_000]);
    expect(m.route?.reasons).toEqual(["rate_limited"]);
    expect(result.trials[0]).toMatchObject({ status: "done", score: { outcome: "correct" }, calls: [{ side: "cheap", ok: false }, { side: "main", ok: true }] });
  });

  it("AC-12: 便宜的连着连不上就停一阵，后面直接问大模型，不算升级；报告写明", async () => {
    const { m, asked, report } = await cascade(["rec-daily", "rec-goal", "rec-typo"], { before: () => Promise.reject(new ModelHttpError("断线", 0)) });
    expect([asked.cheap.length, asked.main.length]).toEqual([2, 3]);
    expect(m.route?.escalated).toMatchObject({ hit: 2, total: 2 });
    expect(report).toContain("小模型连着连不上，停过 1 次");
  });

  it("AC-12: 不是这种跑法时，报告和以前一样，没有这几行", async () => {
    expect(formatReport(await evaluate(pick("rec-daily"), fakeModel()))).not.toMatch(/升级|折算 \|/);
  });
});

const KEYS = { DEEPSEEK_API_KEY: "sk-test-cheap-secret", KIMI_API_KEY: "sk-test-main-secret", KIMI_BASE_URL: "https://main.example.com/v1", KIMI_MODEL: "main-model" };
async function cli(argv: string[], env: Record<string, string | undefined> = KEYS) {
  const files = new Map<string, string>();
  const out: string[] = [];
  const seen: { url: string; key: string; body: Record<string, unknown> }[] = [];
  const code = await runEvalAgent("eval-agent", ["--model", "cascade", ...argv], {
    env, stdout: (text) => out.push(text), stderr: (text) => out.push(text), writeTrace: () => undefined, resolveHost: () => Promise.resolve([]), signal: new AbortController().signal, now: () => new Date("2026-12-24T01:02:03Z"),
    readFile: (path) => (path.startsWith("evals/agent/") ? readFileSync(path, "utf8") : null), writeFile: (path, text) => files.set(path, text),
    fetchImpl: (url, init) => {
      const [target, body] = [url instanceof Request ? url.url : String(url), JSON.parse(String(init?.body)) as Record<string, unknown>];
      seen.push({ url: target, key: new Headers(init?.headers).get("authorization") ?? "", body });
      const cheap = target.startsWith("https://api.deepseek.com");
      return Promise.resolve(Response.json({ choices: [{ finish_reason: "stop", message: { content: cheap ? " " : JSON.stringify({ reply: `好的 ${KEYS.KIMI_API_KEY}`, intent: "answer", card: null }) } }], usage: { prompt_tokens: 100, completion_tokens: 10 } }));
    },
  });
  return { code, seen, files, text: out.join("") };
}

describe("P-76 命令和流水线", () => {
  it("AC-12: 两家各用各的地址、模型和密钥，小模型的写法和线上一样；密钥不进屏幕和文件", async () => {
    const run = await cli([]);
    expect(run.code).toBe(0);
    expect(run.seen[0]).toMatchObject({ key: `Bearer ${KEYS.DEEPSEEK_API_KEY}`, body: { model: "deepseek-flash", thinking: { type: "disabled" }, response_format: { type: "json_object" } } });
    const main = run.seen.filter((call) => call.url.startsWith(KEYS.KIMI_BASE_URL));
    expect(main[0]).toMatchObject({ key: `Bearer ${KEYS.KIMI_API_KEY}`, body: { model: "main-model", reasoning_effort: "low" } });
    const [json = "", md = ""] = [...run.files.keys()];
    expect(json).toBe("evals/results/agent-chat-dev-cascade-2026-12-24-01-02-03.json");
    expect((JSON.parse(run.files.get(json) ?? "") as EvalResult).cascade).toEqual({ cheap: "deepseek-flash", main: "main-model", pauses: 0 });
    expect((JSON.parse(run.files.get(json) ?? "") as EvalResult).numberEveryDays).toBe(1);
    expect(run.files.get(md)).toContain("LUMI_NUMBER_EVERY_DAYS=1");
    expect(run.files.get(md)).toContain("| 升级率 | 100.0%");
    expect([run.text, ...run.files.values()].join("\n")).not.toMatch(/sk-test/);
  });

  it("AC-12: 少一把密钥、拿被测的模型当裁判，都不开始", async () => {
    for (const [argv, env, why] of [
      [[], { ...KEYS, DEEPSEEK_API_KEY: undefined }, "DEEPSEEK_API_KEY"], [[], { ...KEYS, KIMI_API_KEY: undefined }, "KIMI_API_KEY"],
      [["--kind", "research", "--judge", "kimi"], KEYS, "裁判"],
    ] as const) {
      const run = await cli([...argv], env);
      expect([run.code, run.seen.length, run.files.size]).toEqual([2, 0, 0]);
      expect(run.text).toContain(why);
    }
  });

  it("AC-12: 思考档位只换小模型的，大模型照旧；报告抬头写明两边是哪一档", async () => {
    const run = await cli(["--reasoning", "high"]);
    const cheap = run.seen.find((call) => call.url.startsWith("https://api.deepseek.com"));
    expect(cheap?.body).toMatchObject({ reasoning_effort: "high" });
    expect(cheap?.body).not.toHaveProperty("thinking");
    expect(run.seen.find((call) => call.url.startsWith(KEYS.KIMI_BASE_URL))?.body).toMatchObject({ reasoning_effort: "low" });
    expect(run.text).toContain("思考 high / low");
  });

  it("AC-12: 流水线能选思考档位，默认不带这个参数，和以前一样", () => {
    const yaml = readFileSync(".github/workflows/agent-eval.yml", "utf8");
    expect(yaml).toMatch(/reasoning:\n[\s\S]*?options: \["默认", low, high, max\]\n {8}default: "默认"/);
    expect(yaml).toContain('if [ "$REASONING" != "默认" ]; then args+=(--reasoning "$REASONING"); fi');
  });

  it("AC-12: 流水线能选 cascade；这时两把密钥都给，也只给跑分那一步", () => {
    const yaml = readFileSync(".github/workflows/agent-eval.yml", "utf8");
    expect(yaml).toContain("options: [deepseek, kimi, cascade]");
    const secret = yaml.split("\n").filter((line) => line.includes("secrets."));
    expect(secret).toHaveLength(2);
    for (const line of secret) expect(line).toContain("inputs.model == 'cascade'");
    expect(yaml.split(/\n {6}- /).filter((step) => step.includes("secrets.")).map((step) => step.split("\n")[0])).toEqual(["name: score"]);
  });
});
