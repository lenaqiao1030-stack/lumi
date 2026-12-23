import { describe, expect, it } from "vitest";
import type { ModelClient, ModelResponse } from "../../src/agent/index.js";
import { ModelConfigError, ModelHttpError, createTaskModelRouter, type ModelRoute, type ModelTask } from "../../src/model/index.js";

const response: ModelResponse = {
  text: "ok",
  toolCalls: [],
  usage: { inputTokens: 10, outputTokens: 2 },
};

function recordingClient(
  id: string,
  calls: string[],
  result: ModelResponse | Error = response,
): ModelClient {
  return {
    async complete() {
      calls.push(id);
      if (result instanceof Error) throw result;
      return result;
    },
  };
}

const request = {
  system: "system",
  messages: [{ role: "user" as const, content: "hello" }],
  tools: [],
  signal: new AbortController().signal,
};

describe("P-47 任务分流", () => {
  it("AC-5: 候选默认关闭；显式启用后只路由简单对话和结构化解析", async () => {
    const calls: string[] = [];
    const providers = [
      { id: "reliable", role: "original" as const, client: recordingClient("reliable", calls) },
      { id: "cheap", role: "candidate" as const, client: recordingClient("cheap", calls) },
    ];
    const disabled = createTaskModelRouter({
      defaultProvider: "reliable",
      providers,
      routes: { simple_chat: { provider: "cheap" } },
    });
    await disabled.forTask("simple_chat").complete(request);
    expect(calls).toEqual(["reliable"]);

    calls.length = 0;
    const enabled = createTaskModelRouter({
      defaultProvider: "reliable",
      providers: [providers[0]!, { ...providers[1]!, enabled: true }],
      routes: {
        simple_chat: { provider: "cheap" },
        structured_parse: { provider: "cheap" },
      },
    });
    await enabled.forTask("simple_chat").complete(request);
    await enabled.forTask("structured_parse").complete(request);
    await enabled.forTask("research").complete(request);
    await enabled.forTask("final_writing").complete(request);
    expect(calls).toEqual(["cheap", "cheap", "reliable", "reliable"]);
  });

  it("AC-5: 别的任务指到备用模型或回退到备用模型，创建时就报配置错误", () => {
    const create = (route: ModelRoute, task: ModelTask, enabled: boolean) => () => createTaskModelRouter({
      defaultProvider: "reliable",
      providers: [
        { id: "reliable", role: "original", client: recordingClient("reliable", []) },
        { id: "cheap", role: "candidate", enabled, client: recordingClient("cheap", []) },
      ],
      routes: { [task]: route },
    });
    for (const task of ["complex_reasoning", "research", "final_writing"] as const) {
      for (const enabled of [true, false]) {
        expect(create({ provider: "cheap" }, task, enabled)).toThrow(ModelConfigError);
        expect(create({ provider: "reliable", fallback: "cheap" }, task, enabled)).toThrow(ModelConfigError);
      }
      expect(create({ provider: "reliable" }, task, true)).not.toThrow();
    }
    for (const task of ["simple_chat", "structured_parse"] as const) {
      expect(create({ provider: "cheap", fallback: "reliable" }, task, true)).not.toThrow();
    }
  });

  it("AC-6: 瞬时失败最多回退一次，并把两次尝试都留在审计回调", async () => {
    const calls: string[] = [];
    const attempts: Array<{ provider: string; status: string }> = [];
    const router = createTaskModelRouter({
      defaultProvider: "reliable",
      providers: [
        { id: "reliable", role: "original", client: recordingClient("reliable", calls) },
        {
          id: "cheap",
          role: "candidate",
          enabled: true,
          client: recordingClient("cheap", calls, new ModelHttpError("暂时不可用", 503)),
        },
      ],
      routes: { simple_chat: { provider: "cheap", fallback: "reliable", fallbackOnTransient: true } },
      onAttempt: (attempt) => attempts.push({ provider: attempt.provider, status: attempt.status }),
    });

    await expect(router.forTask("simple_chat").complete(request)).resolves.toEqual(response);
    expect(calls).toEqual(["cheap", "reliable"]);
    expect(attempts).toEqual([
      { provider: "cheap", status: "error" },
      { provider: "reliable", status: "success" },
    ]);
  });

  it.each([401, 403, 429])("AC-7: %i 缺配额或权限错误不偷偷切换供应商", async (status) => {
    const calls: string[] = [];
    const router = createTaskModelRouter({
      defaultProvider: "reliable",
      providers: [
        { id: "reliable", role: "original", client: recordingClient("reliable", calls) },
        {
          id: "cheap",
          role: "candidate",
          enabled: true,
          client: recordingClient("cheap", calls, new ModelHttpError("拒绝", status)),
        },
      ],
      routes: { simple_chat: { provider: "cheap", fallback: "reliable", fallbackOnTransient: true } },
    });

    await expect(router.forTask("simple_chat").complete(request)).rejects.toMatchObject({ status });
    expect(calls).toEqual(["cheap"]);
  });
});
