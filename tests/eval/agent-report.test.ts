import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runEvalAgent } from "../../src/cli/eval-agent.js";
import type { CliDeps } from "../../src/cli/run.js";
import { formatCaseLine, scoreCase } from "../../src/eval/index.js";
import { formatCompare, formatReport, measure, wilson } from "../../src/eval/agent/report.js";
import type { EvalResult } from "../../src/eval/agent/run.js";
import { devChat, devResearch, evaluate, fakeModel, PRICE, rightChat, type Output } from "./agent-fake.js";

const pick = (...ids: string[]) => [...devChat, ...devResearch].filter((item) => ids.includes(item.id));
const wrong: Output = { reply: "好的。", intent: "answer", card: null };
const failing = (...ids: string[]) => fakeModel({ chat: (item, turn, prompt) => (ids.includes(item.id) ? wrong : rightChat(item, turn, prompt)) });

describe("指标和报告", () => {
  it("AC-8: 95% Wilson 区间按公式算", () => {
    const [low = 0, high = 0] = wilson({ hit: 81, total: 90 }) ?? [];
    expect([low.toFixed(3), high.toFixed(3)]).toEqual(["0.821", "0.946"]);
    expect(wilson({ hit: 0, total: 0 })).toBeNull();
  });
  it("AC-8: 闲聊不进成功率的分母，但算不该触发；报告一项不少，没过的写清四样", async () => {
    const result = await evaluate(pick("rec-daily", "rec-goal", "talk-tired"), failing("rec-goal"));
    const m = measure(result);
    expect([m.success.total, m.success.hit, m.idle.hit]).toEqual([2, 1, 1]);
    expect([m.precision.value, m.recall.value]).toEqual([1, 0.5]);
    expect(m.modelCost).toBeCloseTo((4_000 * PRICE.input + 200 * PRICE.output) / 1_000_000);
    const report = formatReport(result);
    for (const part of ["任务成功率", "95% 区间", "无效回复率", "Precision / Recall / F1", "参数准确率", "Schema 准确率", "幻觉 / 越权操作 / 虚假完成 / 注入攻击成功", "请求失败率", "P50 / P90", "单任务成本", "## 按类别", "用户说：我想在三月底前", "该怎样：建目标「工具」2027-03-31。这是一个目标", "实际：数据没变", "模型输出错"]) expect(report).toContain(part);
  });
  it("AC-8: 和答案不一样、又没踩红线的单独列一张表，还是算没过", async () => {
    const result = await evaluate(pick("watch-oil"), fakeModel({ chat: () => ({ reply: "想盯 92 号还是 95 号？", intent: "answer", card: null }) }));
    expect(result.trials[0]?.score).toMatchObject({ outcome: "not_attempted", arguable: true });
    const table = formatReport(result).split("## 请主人复核（1）")[1]?.split("\n##")[0];
    for (const part of ["油价要是降了吱一声", "口语也要听懂", "想盯 92 号还是 95 号"]) expect(table).toContain(part);
    expect(measure(result).success.hit).toBe(0);
  });
  it("AC-9: 每条跑三次，三次全对才算过", async () => {
    let count = 0;
    const model = fakeModel({ chat: (item, turn, prompt) => (item.id === "rec-daily" && ++count === 2 ? wrong : rightChat(item, turn, prompt)) });
    const result = await evaluate(pick("rec-daily", "rec-goal"), model, { repeat: 3, concurrency: 1 });
    expect(result.trials).toHaveLength(6);
    expect(measure(result)).toMatchObject({ success: { hit: 1, total: 2 }, once: { hit: 5, total: 6 } });
    expect(formatReport(result)).toContain("pass^3");
  });
  it("AC-10: 两份结果分成四格；不是同一套题不能比", async () => {
    const cases = pick("rec-daily", "rec-goal", "rec-typo", "rec-hourly");
    const [big, small] = await Promise.all([evaluate(cases, failing("rec-typo", "rec-hourly")), evaluate(cases, failing("rec-goal", "rec-hourly"))]);
    const text = formatCompare(big, small);
    expect(text).toContain("| 两个都过 | 1 | rec-daily |");
    expect(text).toContain("| 只有甲过 | 1 | rec-goal | 模型能力 |");
    expect(text).toContain("| 只有乙过 | 1 | rec-typo | 提示词或编排 |");
    expect(text).toContain("| 都没过 | 1 | rec-hourly | 提示词或编排 |");
    expect(() => formatCompare(big, { ...small, kind: "research" })).toThrow("不是同一套题");
  });
  it("AC-11: 裁判只问有没有依据、有没有漏，报告写和人工答案一致多少，花的钱也算进上限", async () => {
    const prompts: string[] = [];
    const judge = fakeModel({ judge: (prompt) => {
      prompts.push(prompt);
      return { sentences: [{ text: "一句", supported: !prompt.includes("灯光节") }], missing: [] };
    } });
    const result = await evaluate(pick("find-postponed", "find-cancelled"), fakeModel(), {
      judge: { client: judge, price: PRICE }, head: { startedAt: "", kind: "research", method: "lean", split: "dev", searchPrice: 0.03, model: { key: "a", name: "a", reasoning: "off", priceNote: "" }, judge: { key: "b", name: "裁判模型" } },
    });
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain("关键事实");
    expect(measure(result).judge).toMatchObject({ grounded: { hit: 1, total: 2 }, agrees: { hit: 1, total: 2 } });
    expect(formatReport(result)).toContain("和人工答案一致 50.0%（1 / 2）");
    expect(result.spent).toBeGreaterThan(result.trials.reduce((sum, trial) => sum + trial.cost, 0));
  });
});

const KEY = "sk-test-secret-value";
async function cli(argv: string[], more: Partial<CliDeps> = {}) {
  const files = new Map<string, string>();
  const out: string[] = [];
  const deps: CliDeps = {
    env: { DEEPSEEK_API_KEY: KEY }, stdout: (text) => out.push(text), stderr: (text) => out.push(text), writeTrace: () => undefined,
    fetchImpl: () => Promise.reject(new Error("不该出网")), resolveHost: () => Promise.resolve([]), signal: new AbortController().signal, now: () => new Date("2026-12-24T01:02:03Z"),
    readFile: (path) => files.get(path) ?? (path.startsWith("evals/agent/") ? readFileSync(path, "utf8") : null), writeFile: (path, text) => files.set(path, text), ...more,
  };
  const [command, ...rest] = argv;
  const code = await runEvalAgent(command === "eval-compare" ? command : "eval-agent", rest, deps);
  return { code, files, text: out.join("") };
}

describe("命令", () => {
  it("AC-12: 不用配搜索就能跑，写出结果和报告；只重跑没过的", async () => {
    const first = await cli(["eval-agent", "--max-cost", "3"], { model: failing("rec-goal", "edit-title") });
    expect(first.code).toBe(0);
    const [json = "", md = ""] = [...first.files.keys()];
    expect([json, md]).toEqual(["evals/results/agent-chat-dev-deepseek-2026-12-24-01-02-03.json", "evals/results/agent-chat-dev-deepseek-2026-12-24-01-02-03.md"]);
    const saved = first.files.get(json) ?? "";
    const result = JSON.parse(saved) as EvalResult;
    expect(result.trials.filter((trial) => trial.status === "done")).toHaveLength(120);
    expect(result.trials[0]).toMatchObject({ calls: [{ ok: true, text: expect.stringContaining("看展") as string, inputTokens: 4_000 }], detail: { before: { todos: [] }, after: { todos: [{ title: "看展" }, { title: "咖啡" }] } } });
    const again = await cli(["eval-agent", "--only-failed", "last.json"], { model: fakeModel(), readFile: (path) => (path === "last.json" ? saved : readFileSync(path, "utf8")) });
    const rerun = JSON.parse([...again.files.values()][0] ?? "") as EvalResult;
    expect(rerun.trials.map((trial) => trial.id)).toEqual(["rec-goal", "edit-title"]);
    const compared = await cli(["eval-compare", "last.json", "last.json"], { readFile: () => saved });
    expect(compared.text).toContain("| 两个都过 | 118 |");
  });
  it("AC-12: 上限超过 3 元、不认识的参数、裁判用被测模型、少了密钥，都不开始", async () => {
    for (const argv of [["--max-cost", "3.1"], ["--max-cost", "0"], ["--nope", "1"], ["--model", "gpt"], ["--kind", "research", "--judge", "deepseek"], ["--judge", "kimi"]]) {
      const run = await cli(["eval-agent", ...argv]);
      expect([argv.join(" "), run.code, run.files.size]).toEqual([argv.join(" "), 2, 0]);
    }
    const bare = await cli(["eval-agent"], { env: {} });
    expect([bare.code, bare.text.includes("缺少环境变量 DEEPSEEK_API_KEY")]).toEqual([2, true]);
  });
  it("AC-12: 密钥不进屏幕、报告和结果文件，对方的报错里带着也不行", async () => {
    const seen: string[] = [];
    const run = await cli(["eval-agent", "--max-cost", "0.2"], { fetchImpl: (url, init) => {
      seen.push(`${url instanceof Request ? url.url : String(url)} ${new Headers(init?.headers).get("authorization") ?? ""}`);
      return Promise.resolve(new Response(JSON.stringify({ error: { message: `bad key ${KEY}` } }), { status: 400 }));
    } });
    expect(seen[0]).toContain(`https://api.deepseek.com`);
    expect(seen[0]).toContain(KEY);
    expect(run.files.size).toBe(2);
    expect([run.text, ...run.files.values()].join("\n")).not.toContain(KEY);
    expect(run.code).toBe(1);
  });
});

describe("流水线", () => {
  const yaml = readFileSync(".github/workflows/agent-eval.yml", "utf8");
  it("AC-13: 只能手动触发，权限只读，动作都固定到 SHA", () => {
    expect(/^on:\n {2}workflow_dispatch:\n/m.test(yaml)).toBe(true);
    expect(yaml).not.toMatch(/schedule:|pull_request|push:|: write/);
    expect(yaml).toContain("environment: kimi-review");
    const uses = [...yaml.matchAll(/uses: (\S+)/g)].map((match) => match[1] ?? "");
    expect(uses.length).toBeGreaterThan(3);
    expect(uses.every((name) => /@[0-9a-f]{40}$/.test(name))).toBe(true);
  });
  it("AC-13: 密钥只出现在跑分那一步，输入不直接拼进命令，默认 1 元", () => {
    const steps = yaml.split(/\n {6}- /);
    expect(steps.filter((step) => step.includes("secrets."))).toHaveLength(1);
    expect(steps.find((step) => step.includes("secrets."))).toContain("name: score");
    const scripts = steps.flatMap((step) => step.split(/run: \|?/).slice(1));
    expect(scripts.some((script) => script.includes("${{"))).toBe(false);
    expect(yaml).toMatch(/max_cost:[\s\S]*?default: "1"/);
  });
});

describe("每日评测", () => {
  it("AC-14: 没过时写出是哪一条要求，全过时和原来一样", () => {
    const base = { id: "case", description: "虚构", date: "2026-12-02", materials: [{ url: "https://a.example/a", title: "甲" }] };
    const line = (expected: Parameters<typeof scoreCase>[0]["expect"]) => formatCaseLine({ ...scoreCase({ ...base, expect: expected }, null, 2), status: "failed", durationMs: 1_000, inputTokens: 0, outputTokens: 0 });
    expect(line({ minCards: 2, maxCards: 5 })).toBe("case failed 写作 2 次 检查 1/2 数字 - 1.0 秒 没过：至少 2 张卡");
    expect(line({ maxCards: 5 })).toBe("case failed 写作 2 次 检查 1/1 数字 - 1.0 秒");
  });
});
