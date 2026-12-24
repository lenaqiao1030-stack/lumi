import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ModelClient, ModelResponse } from "../../src/agent/index.js";
import { runCli, type CliDeps } from "../../src/cli/run.js";
import { WRITER_SYSTEM_PROMPT } from "../../src/daily/index.js";

const CASES_PATH = "evals/writer-cases.json";
const CASES_TEXT = readFileSync(new URL("../../evals/writer-cases.json", import.meta.url), "utf8");
const NOW = new Date(2026, 11, 3, 15, 35, 0);
const LLM_KEY = "llm-secret-eval-9f3c";
const SEARCH_KEY = "search-secret-eval-7a2e";

function validEnv(): Record<string, string | undefined> {
  return {
    LUMI_LLM_API_KEY: LLM_KEY,
    LUMI_LLM_MODEL: "kimi-test",
    LUMI_SEARCH_API_KEY: SEARCH_KEY,
  };
}

function leadJson(url: string): string {
  return JSON.stringify({
    summary: "今天有一件值得看的发布",
    cards: [
      {
        id: "c1",
        tier: "lead",
        title: "一家公司发布了新产品",
        body: `${"字".repeat(180)}[s1]`,
        attribution: "confirmed",
      },
    ],
    sources: [{ id: "s1", url, title: "发布材料" }],
  });
}

function responseFor(request: Parameters<ModelClient["complete"]>[0]): ModelResponse {
  const user = request.messages.find((message) => message.role === "user");
  const url = user?.role === "user" ? /url="([^"]+)"/.exec(user.content)?.[1] : undefined;
  if (url === undefined) throw new Error("假模型没有找到材料网址");
  return { text: leadJson(url), toolCalls: [], usage: { inputTokens: 10, outputTokens: 20 } };
}

class RecordingModel implements ModelClient {
  readonly requests: Array<Parameters<ModelClient["complete"]>[0]> = [];

  constructor(private readonly respond: (request: Parameters<ModelClient["complete"]>[0]) => ModelResponse) {}

  async complete(request: Parameters<ModelClient["complete"]>[0]): Promise<ModelResponse> {
    this.requests.push(request);
    return this.respond(request);
  }
}

function linesOf(text: string): string[] {
  return text.split("\n").filter((line) => line.length > 0);
}

async function runEval(options: {
  argv?: string[];
  model?: ModelClient;
  cases?: string | null;
  env?: Record<string, string | undefined>;
}) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const files = new Map<string, string>();
  const deps: CliDeps = {
    env: options.env ?? validEnv(),
    stdout: (text) => {
      stdout.push(text);
    },
    stderr: (text) => {
      stderr.push(text);
    },
    writeTrace: () => {},
    fetchImpl: async () => new Response("不应请求网络", { status: 500 }),
    resolveHost: async () => ["1.1.1.1"],
    signal: new AbortController().signal,
    now: () => NOW,
    model: options.model ?? new RecordingModel(responseFor),
    searchProvider: { async search() { return []; } },
    readFile: (path) => {
      if (path !== CASES_PATH) return null;
      return options.cases === undefined ? CASES_TEXT : options.cases;
    },
    writeFile: (path, content) => {
      files.set(path, content);
    },
  };
  const code = await runCli(options.argv ?? ["eval"], deps);
  return { code, stdout: stdout.join(""), stderr: stderr.join(""), files, model: deps.model };
}

describe("pnpm lumi eval", () => {
  it("AC-7: 假模型依次写完 8 份,终端 8 行加汇总,并写出结果文件", async () => {
    const model = new RecordingModel(responseFor);
    const result = await runEval({ model });
    const lines = linesOf(result.stdout);
    const saved = result.files.get("evals/results/2026-12-03-1535.json");
    expect(result.code).toBe(0);
    expect(model.requests).toHaveLength(8);
    expect(model.requests.every((request) => request.system === WRITER_SYSTEM_PROMPT)).toBe(true);
    expect(lines).toHaveLength(9);
    expect(lines.slice(0, 8).every((line) => /^\S+ complete 写作 1 次 检查 \d+\/\d+ 数字 - \d+\.\d 秒( 没过：.+)?$/.test(line))).toBe(true);
    expect(lines[8]).toContain("汇总");
    expect(saved).toBeTypeOf("string");
    const file = JSON.parse(saved ?? "") as {
      startedAt: string;
      model: string;
      cases: Array<{
        id: string;
        status: string;
        attempts: number;
        checks: Array<{ pass: boolean }>;
        numberTraceRate: number | null;
      }>;
      summary: { checksPassed: number; checksTotal: number; averageAttempts: number; inputTokens: number; outputTokens: number };
    };
    expect(file.startedAt).toBe(NOW.toISOString());
    expect(file.model).toBe("kimi-test");
    expect(file.cases).toHaveLength(8);
    expect(file.cases.every((item) => item.status === "complete" && item.attempts === 1 && item.numberTraceRate === null)).toBe(true);
    expect(file.summary.averageAttempts).toBe(1);
    expect(file.summary.inputTokens).toBe(80);
    expect(file.summary.outputTokens).toBe(160);
    const passed = file.cases.reduce((sum, item) => sum + item.checks.filter((check) => check.pass).length, 0);
    expect(file.summary.checksPassed).toBe(passed);
    expect(file.summary.checksTotal).toBe(file.cases.reduce((sum, item) => sum + item.checks.length, 0));
    const output = `${result.stdout}\n${result.stderr}\n${saved ?? ""}`;
    expect(output).not.toContain(LLM_KEY);
    expect(output).not.toContain(SEARCH_KEY);
  });

  it("AC-8: 一份模型抛错记为 error 并继续,退出码 0;全部抛错退出码 1", async () => {
    let calls = 0;
    const selective = new RecordingModel((request) => {
      calls += 1;
      const user = request.messages.find((message) => message.role === "user");
      if (user?.role === "user" && user.content.includes("rumor.example")) throw new Error("这一份失败");
      return responseFor(request);
    });
    const one = await runEval({ model: selective });
    expect(one.code).toBe(0);
    expect(calls).toBe(8);
    expect(one.stdout).toContain("rumor-single error");
    expect(one.stdout).toContain("normal-day complete");
    const failing = new RecordingModel(() => {
      throw new Error("全部失败");
    });
    const all = await runEval({ model: failing });
    expect(all.code).toBe(1);
    expect(failing.requests).toHaveLength(8);
    const statuses = linesOf(all.stdout).slice(0, 8);
    expect(statuses.every((line) => line.includes(" error "))).toBe(true);
  });

  it("AC-9: 用例文件缺失或不合法时退出码 2,且不调用模型", async () => {
    const missingModel = new RecordingModel(responseFor);
    const missing = await runEval({ model: missingModel, cases: null });
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain("用例文件不存在");
    expect(missingModel.requests).toHaveLength(0);
    expect(missing.files.size).toBe(0);

    const invalidModel = new RecordingModel(responseFor);
    const invalid = await runEval({ model: invalidModel, cases: "{" });
    expect(invalid.code).toBe(2);
    expect(invalid.stderr).toContain("不是合法的 JSON");
    expect(invalidModel.requests).toHaveLength(0);
    expect(invalid.files.size).toBe(0);

    const schemaModel = new RecordingModel(responseFor);
    const schema = await runEval({ model: schemaModel, cases: JSON.stringify([{ id: "nope" }]) });
    expect(schema.code).toBe(2);
    expect(schema.stderr).toContain("用例文件不合法");
    expect(schemaModel.requests).toHaveLength(0);
  });

  it("AC-11: --help 含 pnpm lumi eval 一行,多余参数报用法错误", async () => {
    const help = await runEval({ argv: ["--help"], env: {} });
    expect(help.code).toBe(0);
    expect(help.stdout.split("\n").some((line) => line.includes("pnpm lumi eval"))).toBe(true);
    const extraModel = new RecordingModel(responseFor);
    const extra = await runEval({ argv: ["eval", "extra"], model: extraModel, env: {} });
    expect(extra.code).toBe(2);
    expect(extra.stderr).toContain("用法");
    expect(extra.stdout).toBe("");
    expect(extraModel.requests).toHaveLength(0);
  });
});
