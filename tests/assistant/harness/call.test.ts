import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ModelHttpError } from "../../../src/model/index.js";
import { runAssistant, runWriter } from "../../../src/assistant/harness/call.js";
import { buildContext } from "../../../src/assistant/harness/context.js";
import { FakeModelClient, textResponse } from "../../helpers/fake-model.js";
import {
  assistantContextInput,
  baseCallDeps,
  emptyBuiltContext,
  testRules,
  writerContextInput,
} from "../../helpers/harness-test-kit.js";

const schema = z.strictObject({ body: z.string().min(1) });

afterEach(() => {
  vi.useRealTimers();
});

function ctxForWriter() {
  return buildContext(writerContextInput());
}

function validJson(body: string): string {
  return JSON.stringify({ body });
}

describe("harness call", () => {
  it("AC-1: 模型返回整段合格 JSON 时 runWriter 返回 ok、attempts=1", async () => {
    const model = new FakeModelClient([textResponse(validJson("结论一[s1]"))]);
    const result = await runWriter("probe", ctxForWriter(), schema, baseCallDeps({ model }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.attempts).toBe(1);
      expect(result.value.body).toBe("结论一[s1]");
    }
  });

  it("P-66 AC-7: 结论写到上限被截断，不原样再问：带一句写短一点，写了一半的不带回去", async () => {
    const model = new FakeModelClient([{ ...textResponse('{"body":"写到一半'), truncated: true }, textResponse(validJson("短的[s1]"))]);
    const result = await runWriter("probe", ctxForWriter(), schema, baseCallDeps({ model }));
    expect(result).toMatchObject({ ok: true, attempts: 2, value: { body: "短的[s1]" } });
    const [first, second] = model.requests;
    expect(second?.messages.slice(0, -1)).toEqual(first?.messages.slice(0, 1));
    expect(second?.messages.at(-1)?.content).toContain("这次写短一点");
  });

  it("AC-1: 模型返回 ```json 代码块时 runWriter 返回 ok", async () => {
    const model = new FakeModelClient([textResponse(`\`\`\`json\n${validJson("块内[s1]")}\n\`\`\``)]);
    const result = await runWriter("probe", ctxForWriter(), schema, baseCallDeps({ model }));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.body).toBe("块内[s1]");
  });

  it("AC-1: 模型返回前后带文字时 runWriter 返回 ok", async () => {
    const model = new FakeModelClient([textResponse(`说明 ${validJson("夹杂[s1]")} 收尾`)]);
    const result = await runWriter("probe", ctxForWriter(), schema, baseCallDeps({ model }));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.body).toBe("夹杂[s1]");
  });

  it("AC-2: 第一次不合格、第二次合格时 attempts=2 且含修复消息", async () => {
    const bad = JSON.stringify({ body: "" });
    const good = validJson("修好[s1]");
    const model = new FakeModelClient([textResponse(bad), textResponse(good)]);
    const result = await runWriter("probe", ctxForWriter(), schema, baseCallDeps({ model }));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.attempts).toBe(2);
    const second = model.requests[1];
    expect(second?.messages.at(-2)?.role).toBe("assistant");
    const lastUser = [...(second?.messages ?? [])].reverse().find((m) => m.role === "user");
    expect(lastUser?.content).toMatch(/^上一次输出有以下问题/);
    expect(lastUser?.content).toContain("body");
  });

  it("AC-3: repairRetries=1 时连续两次不合格返回 invalid_output、attempts=2", async () => {
    const bad = JSON.stringify({ body: "" });
    const model = new FakeModelClient([textResponse(bad), textResponse(bad)]);
    const result = await runWriter(
      "probe",
      ctxForWriter(),
      schema,
      baseCallDeps({ model, rules: testRules({ repairRetries: 1 }) }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("invalid_output");
      expect(result.attempts).toBe(2);
    }
  });

  it("AC-3: repairRetries=0 时一次不合格就返回、attempts=1", async () => {
    const model = new FakeModelClient([textResponse(JSON.stringify({ body: "" }))]);
    const result = await runWriter(
      "probe",
      ctxForWriter(),
      schema,
      baseCallDeps({ model, rules: testRules({ repairRetries: 0 }) }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("invalid_output");
      expect(result.attempts).toBe(1);
    }
    expect(model.requests).toHaveLength(1);
  });

  it("AC-4: runAssistant 在 assistant.timeoutSec 到时返回 timeout", async () => {
    vi.useFakeTimers();
    const model = new FakeModelClient([
      () => new Promise(() => {
        /* never resolves */
      }),
    ]);
    const promise = runAssistant(
      buildContext(assistantContextInput()),
      schema,
      baseCallDeps({ model, rules: testRules({ assistantTimeoutSec: 1 }) }),
    );
    await vi.advanceTimersByTimeAsync(1100);
    const result = await promise;
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("timeout");
  });

  it("AC-4: runWriter 在 writer.timeoutSec 到时返回 timeout 且覆盖修复重试", async () => {
    vi.useFakeTimers();
    const bad = JSON.stringify({ body: "" });
    const model = new FakeModelClient([
      () => new Promise((resolve) => {
        setTimeout(() => resolve(textResponse(bad)), 50);
      }),
      () => new Promise(() => {
        /* second attempt hangs */
      }),
    ]);
    const promise = runWriter(
      "probe",
      ctxForWriter(),
      schema,
      baseCallDeps({ model, rules: testRules({ writerTimeoutSec: 1, repairRetries: 1 }) }),
    );
    await vi.advanceTimersByTimeAsync(1200);
    const result = await promise;
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("timeout");
  });

  it("AC-5: 模型请求抛错返回 model_error 且不再发请求", async () => {
    const model = {
      requests: [] as Parameters<typeof FakeModelClient.prototype.complete>[0][],
      async complete(request: Parameters<typeof FakeModelClient.prototype.complete>[0]) {
        this.requests.push(request);
        throw new ModelHttpError("boom", 500, "key");
      },
    };
    const result = await runWriter("probe", ctxForWriter(), schema, baseCallDeps({ model }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("model_error");
    expect(model.requests).toHaveLength(1);
  });

  it("AC-5: 外部 signal 中止返回 aborted", async () => {
    const controller = new AbortController();
    const model = new FakeModelClient([
      () =>
        new Promise((resolve) => {
          controller.abort();
          resolve(textResponse(validJson("x")));
        }),
    ]);
    const result = await runWriter(
      "probe",
      ctxForWriter(),
      schema,
      baseCallDeps({ model, signal: controller.signal }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("aborted");
  });

  it("AC-6: token 达到 writer.maxTokens 时不发修复请求", async () => {
    const bad = JSON.stringify({ body: "" });
    const model = new FakeModelClient([
      {
        text: bad,
        toolCalls: [],
        usage: { inputTokens: 6, outputTokens: 5 },
      },
    ]);
    const result = await runWriter(
      "probe",
      ctxForWriter(),
      schema,
      baseCallDeps({ model, rules: testRules({ writerMaxTokens: 10, repairRetries: 2 }) }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("invalid_output");
      expect(result.detail).toMatch(/token/i);
    }
    expect(model.requests).toHaveLength(1);
  });

  it("AC-7: usage 是所有尝试的累加且不抛异常", async () => {
    const model = new FakeModelClient([
      { text: JSON.stringify({ body: "" }), toolCalls: [], usage: { inputTokens: 2, outputTokens: 3 } },
      { text: validJson("OK[s1]"), toolCalls: [], usage: { inputTokens: 5, outputTokens: 7 } },
    ]);
    const result = await runWriter(
      "probe",
      ctxForWriter(),
      schema,
      baseCallDeps({ model, rules: testRules({ repairRetries: 1 }) }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.usage).toEqual({ inputTokens: 7, outputTokens: 10 });
    }
    const thrown = await runWriter(
      "probe",
      emptyBuiltContext(),
      schema,
      baseCallDeps({ model: new FakeModelClient([textResponse("not json")]) }),
    );
    expect(thrown.ok).toBe(false);
  });
});