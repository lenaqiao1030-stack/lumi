import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { runAssistant } from "../../../src/assistant/harness/call.js";
import { buildContext } from "../../../src/assistant/harness/context.js";
import { FakeModelClient, textResponse } from "../../helpers/fake-model.js";
import {
  assistantContextInput,
  baseCallDeps,
  captureTrace,
  testRules,
  type TraceRecord,
} from "../../helpers/harness-test-kit.js";

const schema = z.strictObject({ body: z.string().min(1) });

afterEach(() => {
  vi.useRealTimers();
});

function modelCalls(records: readonly TraceRecord[]): TraceRecord[] {
  return records.filter((row) => row.type === "model_call");
}

describe("模型出错 trace", () => {
  it("AC-3: complete 抛出 401 时 runAssistant 返回 model_error,trace 多一行 ok 为 false 且 output 含 401", async () => {
    const { sink, records } = captureTrace();
    const model = new FakeModelClient([
      () => {
        throw new Error("模型接口返回 401: unauthorized");
      },
    ]);
    const result = await runAssistant(
      buildContext(assistantContextInput()),
      schema,
      baseCallDeps({ model, trace: sink }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("model_error");
    expect(records.some((row) => row.type === "context")).toBe(true);
    const calls = modelCalls(records);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      type: "model_call",
      role: "assistant",
      task: "assistant",
      attempt: 1,
      ok: false,
      usage: { inputTokens: 0, outputTokens: 0 },
    });
    expect(calls[0]?.output).toContain("401");
  });

  it("AC-4: 假模型超时时 trace 多一行 output 为已超时", async () => {
    vi.useFakeTimers();
    const { sink, records } = captureTrace();
    const model = new FakeModelClient([
      () =>
        new Promise(() => {
          /* 一直不返回,等超时 */
        }),
    ]);
    const promise = runAssistant(
      buildContext(assistantContextInput()),
      schema,
      baseCallDeps({ model, trace: sink, rules: testRules({ assistantTimeoutSec: 1 }) }),
    );
    await vi.advanceTimersByTimeAsync(1100);
    const result = await promise;
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("timeout");
    const calls = modelCalls(records);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ type: "model_call", ok: false, output: "已超时" });
  });

  it("AC-4: 中止时不写 model_call", async () => {
    const controller = new AbortController();
    const { sink, records } = captureTrace();
    const model = new FakeModelClient([
      () =>
        new Promise((resolve) => {
          controller.abort();
          resolve(textResponse("{}"));
        }),
    ]);
    const result = await runAssistant(
      buildContext(assistantContextInput()),
      schema,
      baseCallDeps({ model, trace: sink, signal: controller.signal }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("aborted");
    expect(modelCalls(records)).toHaveLength(0);
  });

  it("AC-5: 错误说明超过 500 字时被截到 500 字", async () => {
    const detail = `${"错".repeat(500)}尾${"多".repeat(99)}`;
    expect(Array.from(detail)).toHaveLength(600);
    const { sink, records } = captureTrace();
    const model = new FakeModelClient([
      () => {
        throw new Error(detail);
      },
    ]);
    const result = await runAssistant(
      buildContext(assistantContextInput()),
      schema,
      baseCallDeps({ model, trace: sink }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("model_error");
      expect(result.detail).toBe(detail);
    }
    const output = modelCalls(records)[0]?.output;
    expect(output).toBe("错".repeat(500));
    expect(Array.from(String(output))).toHaveLength(500);
  });
});
