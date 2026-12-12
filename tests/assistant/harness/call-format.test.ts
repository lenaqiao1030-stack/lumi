import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { runAssistant, runWriter } from "../../../src/assistant/harness/call.js";
import { buildContext } from "../../../src/assistant/harness/context.js";
import { FakeModelClient, textResponse } from "../../helpers/fake-model.js";
import {
  assistantContextInput,
  baseCallDeps,
  captureTrace,
  testRules,
  writerContextInput,
} from "../../helpers/harness-test-kit.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const FORMAT_MARKER = "只输出一个 JSON 对象";
const SCHEMA_FOOTER = "以系统提示里的 JSON Schema 为准";

function ctxForWriter() {
  return buildContext(writerContextInput());
}

function ctxForAssistant() {
  return buildContext(assistantContextInput());
}

function lastUserContent(messages: { role: string; content: string }[] | undefined): string | undefined {
  return [...(messages ?? [])].reverse().find((m) => m.role === "user")?.content;
}

describe("harness call output format in prompt (P-17)", () => {
  it("AC-1: runWriter 第一次请求的 system 含 ctx.system 与 body 的 JSON Schema 约束", async () => {
    const schema = z.strictObject({ body: z.string().min(1).max(120) });
    const ctx = ctxForWriter();
    const model = new FakeModelClient([textResponse(JSON.stringify({ body: "结论[s1]" }))]);
    await runWriter("probe", ctx, schema, baseCallDeps({ model }));

    const first = model.requests[0];
    expect(first?.system.startsWith(ctx.system)).toBe(true);
    expect(first?.system).toContain(FORMAT_MARKER);
    expect(first?.system).toContain('"body"');
    expect(first?.system).toContain('"maxLength":120');
    expect(first?.system).toContain('"additionalProperties":false');
  });

  it("AC-2: runAssistant 第一次请求的 system 含格式说明与 reply 字段", async () => {
    const schema = z.strictObject({ reply: z.string().min(1) });
    const ctx = ctxForAssistant();
    const model = new FakeModelClient([textResponse(JSON.stringify({ reply: "你好" }))]);
    await runAssistant(ctx, schema, baseCallDeps({ model }));

    const first = model.requests[0];
    expect(first?.system.startsWith(ctx.system)).toBe(true);
    expect(first?.system).toContain(FORMAT_MARKER);
    expect(first?.system).toContain('"reply"');
  });

  it("AC-3: 修复重试时两次 system 相同,修复 user 消息含 Schema 提醒", async () => {
    const schema = z.strictObject({ body: z.string().min(1).max(120) });
    const bad = JSON.stringify({ body: "" });
    const good = JSON.stringify({ body: "修好[s1]" });
    const model = new FakeModelClient([textResponse(bad), textResponse(good)]);
    const result = await runWriter(
      "probe",
      ctxForWriter(),
      schema,
      baseCallDeps({ model, rules: testRules({ repairRetries: 1 }) }),
    );
    expect(result.ok).toBe(true);

    expect(model.requests).toHaveLength(2);
    expect(model.requests[0]?.system).toBe(model.requests[1]?.system);

    const repairUser = lastUserContent(model.requests[1]?.messages);
    expect(repairUser?.startsWith("上一次输出有以下问题")).toBe(true);
    expect(repairUser).toContain(SCHEMA_FOOTER);
  });

  it("AC-4: 无法转成 JSON Schema 时 system 不变且修复消息不含 Schema 提醒", async () => {
    const schema = z.strictObject({ at: z.date() });
    const ctx = ctxForWriter();
    const bad = JSON.stringify({ at: "2026-12-12" });
    const model = new FakeModelClient([textResponse(bad), textResponse(bad)]);
    const result = await runWriter(
      "probe",
      ctx,
      schema,
      baseCallDeps({ model, rules: testRules({ repairRetries: 1 }) }),
    );
    expect(result.ok).toBe(false);

    expect(model.requests[0]?.system).toBe(ctx.system);
    expect(model.requests[1]?.system).toBe(ctx.system);

    const repairUser = lastUserContent(model.requests[1]?.messages);
    expect(repairUser).toBeDefined();
    expect(repairUser).not.toContain(SCHEMA_FOOTER);
  });

  it("AC-5: trace 的 context blocks 与 buildContext 一致,且不含格式说明原文", async () => {
    const schema = z.strictObject({ body: z.string().min(1).max(120) });
    const ctx = ctxForWriter();
    const { sink, records } = captureTrace();
    const model = new FakeModelClient([textResponse(JSON.stringify({ body: "OK[s1]" }))]);
    await runWriter("probe", ctx, schema, baseCallDeps({ model, trace: sink }));

    const contextRow = records.find((row) => row.type === "context");
    expect(contextRow?.blocks).toEqual(ctx.blocks);

    const serialized = JSON.stringify(records);
    expect(serialized).not.toContain("输出格式:");
    expect(serialized).not.toContain(FORMAT_MARKER);
  });

  it(
    "AC-6: P-08 与 P-16 已有 harness/probe 测试仍全部通过",
    () => {
      const files = [
        "tests/assistant/harness/boundaries.test.ts",
        "tests/assistant/harness/call.test.ts",
        "tests/assistant/harness/context.test.ts",
        "tests/assistant/harness/pipeline.test.ts",
        "tests/assistant/harness/researcher.test.ts",
        "tests/assistant/harness/sources.test.ts",
        "tests/assistant/harness/trace-detail.test.ts",
        "tests/cli/probe.test.ts",
        "tests/cli/probe-detail.test.ts",
      ];
      execSync(`pnpm vitest run ${files.join(" ")}`, {
        cwd: repoRoot,
        stdio: "pipe",
        encoding: "utf8",
      });
    },
    120_000,
  );
});