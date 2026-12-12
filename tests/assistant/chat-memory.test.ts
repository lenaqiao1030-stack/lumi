import { describe, expect, it } from "vitest";
import { z } from "zod";
import { buildChatInput, type ChatBuildData } from "../../src/pa/chat.js";
import { DEFAULT_RULES, parseRules } from "../../src/pa/rules.js";
import { runChat } from "../../src/assistant/chat.js";
import { runResearchPipeline } from "../../src/assistant/harness/pipeline.js";
import { buildContext } from "../../src/assistant/harness/context.js";
import { FakeModelClient, textResponse } from "../helpers/fake-model.js";
import {
  baseCallDeps,
  baseResearchDeps,
  captureTrace,
  fetchTool,
  searchTool,
  testRules,
  textStep,
  FIXED_NOW,
  FIXED_TODAY,
} from "../helpers/harness-test-kit.js";
import {
  MSG_USER,
  chatBuildData,
  makeGoal,
  makeMessage,
  makeTodo,
  validTodoOutput,
} from "../helpers/chat-harness.js";
import { largeMemoryMd, loadMemoryMd, memoryLoadLines, sampleMemoryMd } from "../helpers/memory-md-kit.js";

const NOW = new Date(2026, 11, 12, 8, 0, 0, 0);
const MEMORY_MD_TOKEN = "memory-md-leak-guard-p19";

function memoryJobInput(rules = DEFAULT_RULES) {
  const md = sampleMemoryMd(NOW);
  const loadLines = memoryLoadLines(rules);
  const loaded = loadMemoryMd(md, loadLines);
  const deep = largeMemoryMd(120, MEMORY_MD_TOKEN, NOW);
  const deepLoaded = loadMemoryMd(deep, loadLines);
  expect(deepLoaded.memory.some((row) => row.text.includes(MEMORY_MD_TOKEN))).toBe(false);

  const memoryRows = loaded.memory.map((row) => ({ line: row.line, text: row.text }));
  const data = chatBuildData({
    aboutYou: loaded.aboutYou,
    memory: memoryRows as unknown as ChatBuildData["memory"],
    messages: [makeMessage({ text: "你好" })],
    goals: [makeGoal({ title: "找工作" })],
    todos: [makeTodo({ title: "写简历" })],
  });
  return buildChatInput(data, makeMessage({ id: MSG_USER, text: "你好" }), "j_test00000001", rules, NOW);
}

describe("assistant chat memory", () => {
  it("AC-13: user 中记忆行带 L 行号;aboutYou 取自关于你;101 行后不出现", async () => {
    const model = new FakeModelClient([textResponse(JSON.stringify(validTodoOutput()))]);
    await runChat(memoryJobInput(), baseCallDeps({ model, now: () => NOW }));
    const user = model.requests[0]?.messages[0]?.content ?? "";
    const md = sampleMemoryMd(NOW);
    const loaded = loadMemoryMd(md, 100);
    const first = loaded.memory[0];
    expect(first).toBeDefined();
    const body = first!.text.startsWith("- ") ? first!.text.slice(2) : first!.text;
    expect(user).toContain(`L${first!.line} - ${body}`);
    expect(user).toContain(loaded.aboutYou);
    expect(user).not.toContain(MEMORY_MD_TOKEN);

    const aboutLines = ["# 关于你"];
    for (let lineNo = 2; lineNo <= 25; lineNo += 1) {
      aboutLines.push(lineNo === 25 ? "ABOUT-LINE25-P19-AC13" : `关于你第${lineNo}行`);
    }
    aboutLines.push("", "# Lumi 记下的", "");
    const aboutLoaded = loadMemoryMd(aboutLines.join("\n"), 20);
    const aboutModel = new FakeModelClient([textResponse(JSON.stringify(validTodoOutput()))]);
    await runChat(
      buildChatInput(
        chatBuildData({
          aboutYou: aboutLoaded.aboutYou,
          memory: [],
          messages: [makeMessage({ text: "你好" })],
        }),
        makeMessage({ id: MSG_USER, text: "你好" }),
        "j_test00000001",
        parseRules('{"memory":{"loadLines":20}}').rules,
        NOW,
      ),
      baseCallDeps({ model: aboutModel, now: () => NOW }),
    );
    const aboutUser = aboutModel.requests[0]?.messages[0]?.content ?? "";
    expect(aboutUser).not.toContain("ABOUT-LINE25-P19-AC13");
  });

  it("AC-14: 默认 loadLines 为 100;规则改为 20 时只加载前 20 行", () => {
    expect(memoryLoadLines(DEFAULT_RULES)).toBe(100);
    const deep = largeMemoryMd(18, "浅层记忆", NOW);
    const parsed = parseRules('{"memory":{"loadLines":20}}');
    expect(parsed.invalidKeys).toEqual([]);
    expect(memoryLoadLines(parsed.rules)).toBe(20);
    const loaded = loadMemoryMd(deep, memoryLoadLines(parsed.rules));
    expect(loaded.lines.length).toBe(20);
    const shallow = loaded.memory.find((row) => row.text.includes("浅层记忆"));
    expect(shallow).toBeDefined();
    const deepMark = "DEEP-ONLY-P19-AC14";
    const deeper = largeMemoryMd(120, deepMark, NOW);
    const deepLine = loadMemoryMd(deeper, 20).memory.find((row) => row.text.includes(deepMark));
    expect(deepLine).toBeUndefined();
  });

  it("AC-18: 研究员请求不含 memory.md 中的记忆正文", async () => {
    const probeSchema = z.strictObject({ body: z.string().min(1).max(120) });
    const model = new FakeModelClient([
      searchTool("t1", "query"),
      fetchTool("f1", "https://jobs.example/a"),
      textStep("研究结论"),
      textStep(JSON.stringify({ body: "ok[s1]" })),
    ]);
    const md = sampleMemoryMd(NOW);
    const loaded = loadMemoryMd(md, 100);
    const unique = `ONLY-IN-MEMORY-${loaded.memory[0]?.text ?? "x"}`;
    const writerContext = () =>
      buildContext({
        role: "writer",
        rolePrompt: "写作员",
        aboutYou: loaded.aboutYou,
        memory: loaded.memory.map((row) => ({
          line: row.line,
          text: `${unique} ${row.text}`,
        })) as unknown as { text: string; updatedAt: string }[],
        entry: null,
        goalContext: [],
        history: [],
        research: [{ id: "s1", title: "页", url: "https://jobs.example/a", text: "研究正文" }],
        task: "probe",
        now: FIXED_NOW,
        rules: testRules(),
      });
    const trace = captureTrace();
    const deps = baseResearchDeps({
      model,
      trace: trace.sink,
      hits: [{ title: "a", url: "https://jobs.example/a", snippet: "s" }],
      fetchImpl: async () => new Response("page", { status: 200, headers: { "content-type": "text/plain" } }),
    });
    await runResearchPipeline(
      {
        request: { query: "q", today: FIXED_TODAY },
        task: "probe",
        writerContext,
        schema: probeSchema,
        factFields: (value) => ({ facts: [value.body], others: [] }),
      },
      deps,
    );
    const researcher = JSON.stringify({ requests: model.requests.slice(0, 3), search: deps.search.calls });
    expect(researcher).not.toContain(unique);
  });
});