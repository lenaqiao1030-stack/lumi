import { describe, expect, it } from "vitest";
import type { ModelClient, ModelResponse } from "../../src/agent/index.js";
import { ModelHttpError, createLane, createModelRouter, type ModelAttemptAudit, type Routes } from "../../src/model/index.js";

const response: ModelResponse = { text: "ok", toolCalls: [], usage: { inputTokens: 10, outputTokens: 2 } };
const CHEAP: Routes = { chat: "candidate", research: "candidate", recheck: "candidate" };
const request = { system: "system", messages: [{ role: "user" as const, content: "hello" }], tools: [], signal: new AbortController().signal };

function client(id: string, calls: string[], result: ModelResponse | Error = response): ModelClient {
  return { async complete() {
    calls.push(id);
    if (result instanceof Error) throw result;
    return result;
  } };
}

function setup(routes: Partial<Routes>, cheap: ModelResponse | Error = response) {
  const calls: string[] = [];
  const attempts: ModelAttemptAudit[] = [];
  const router = createModelRouter({
    original: client("main", calls),
    candidate: { client: client("cheap", calls, cheap), lane: createLane({ now: () => new Date(), log: () => {}, event: "candidate_model_paused" }) },
    routes: { chat: "original", research: "original", recheck: "original", ...routes },
    onAttempt: (attempt) => attempts.push(attempt),
  });
  return { calls, attempts, router };
}

describe("P-76 每一类先问谁", () => {
  it.each([
    ["chat", ["cheap", "main", "main", "main"]],
    ["research", ["main", "cheap", "main", "main"]],
    ["recheck", ["main", "main", "cheap", "main"]],
  ] as const)("AC-2: 只开 %s，另外两类不变；让模型一步步查的旧路永远不换", async (kind, expected) => {
    const { calls, router } = setup({ [kind]: "candidate" });
    for (const task of ["complex_reasoning", "final_writing", "structured_parse", "research"] as const) await router.forTask(task).complete(request);
    expect(calls).toEqual(expected);
  });

  it("AC-1: 没有备用模型时原样交给主模型，不加时限、不加记号", async () => {
    const seen: unknown[] = [];
    const attempts: ModelAttemptAudit[] = [];
    const router = createModelRouter({ original: { complete: async (given) => {
      seen.push(given);
      return response;
    } }, onAttempt: (attempt) => attempts.push(attempt) });
    expect(await router.forTask("complex_reasoning").complete(request)).toBe(response);
    expect(seen[0]).toBe(request);
    expect(attempts[0]).not.toHaveProperty("route");
  });

  it("AC-3: 400 也升级；带着上一份不合格的回答再问时直接问主模型", async () => {
    const { calls, attempts, router } = setup(CHEAP, new ModelHttpError("x", 400));
    await router.forTask("complex_reasoning").complete(request);
    expect(calls).toEqual(["cheap", "main"]);
    expect(attempts[1]?.route).toEqual({ kind: "chat", first: "candidate", switched: { from: "candidate", reason: "error" } });
    calls.length = 0;
    await router.forTask("complex_reasoning").complete({ ...request, repair: true });
    expect(calls).toEqual(["main"]);
  });
});
