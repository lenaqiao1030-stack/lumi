import { describe, expect, it } from "vitest";
import type { CheckJobInput, CheckRun } from "../../src/assistant/check.js";
import { createUndoRegistry } from "../../src/pa/undo.js";
import { createWorker, type WorkerContext } from "../../src/pa/worker.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { jobsFileSchema, runsFileSchema, watchesFileSchema } from "../../src/schemas/index.js";
import { createMemoryStore } from "../../src/store/index.js";
import { CHAT_USER, enqueueChatSend, enqueueEvent, seedStore } from "../helpers/chat-harness.js";
import { answerWithAutoWatch, makeWatch } from "../helpers/chat-more-harness.js";

const NONE = { version: 1 as const, items: [] };
const NOW = new Date(2026, 11, 22, 8, 0);
const DONE: CheckRun = { ok: true, output: { outcome: "no_change", timeChange: null, body: null }, sources: [], tokens: 1 };

type Hooks = Parameters<NonNullable<WorkerContext["runCheck"]>>[1];

/** 每次检查都停在半路，由测试决定什么时候查完；被叫停就像真的那样以失败收场 */
function boot(watches = [] as ReturnType<typeof makeWatch>[], autoMax = DEFAULT_RULES.watch.autoMax) {
  const store = createMemoryStore();
  seedStore(store, { watches });
  const checks: { input: CheckJobInput; hooks: Hooks; finish: () => void }[] = [];
  const worker = createWorker({
    store, clock: { now: () => NOW }, userId: CHAT_USER, random: Math.random, undo: createUndoRegistry(),
    rules: { ...DEFAULT_RULES, watch: { ...DEFAULT_RULES.watch, autoMax } },
    runBriefingJob: async () => ({ reportId: null }),
    runChat: async (input) => ({ ok: true, output: answerWithAutoWatch({ query: input.text, todoId: null, goalId: null }), tokens: 1 }),
    runCheck: (input, hooks) => new Promise((resolve) => {
      checks.push({ input, hooks, finish: () => resolve(DONE) });
      hooks?.signal?.addEventListener("abort", () => resolve({ ok: false, error: "已中止", tokens: 0 }));
    }),
  });
  const settle = async (): Promise<void> => {
    for (let count = 0; count < 12; count += 1) {
      await worker.runOnce();
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  return {
    checks, settle,
    async say(text: string) {
      enqueueChatSend(store, text, NOW, Math.random);
      await settle();
    },
    async remove(query: string) {
      const watchId = watchOf(query)?.id ?? "";
      enqueueEvent(store, { userId: CHAT_USER, type: "watch_remove", payload: { watchId, undoId: "u_undo00000001" } }, NOW, Math.random);
      await settle();
    },
    watchOf,
    runs: () => store.read("runs", runsFileSchema, NONE).items,
    jobs: () => store.read("jobs", jobsFileSchema, NONE).items.filter((job) => job.kind === "check"),
  };
  function watchOf(query: string) {
    return store.read("watches", watchesFileSchema, NONE).items.find((item) => item.query === query);
  }
}

describe("P-56 自动追踪加上就查", () => {
  it("AC-1: 加上后马上查第一次，查完有记录；数量满了不加也不查", async () => {
    const live = boot();
    await live.say("青石美术馆 开放时间");
    expect(live.checks.map((item) => item.input.watchId)).toEqual([live.watchOf("青石美术馆 开放时间")?.id]);
    live.checks[0]?.finish();
    await live.settle();
    expect(live.runs()).toMatchObject([{ status: "ok", outcome: "no_change" }]);
    expect(live.checks).toHaveLength(1);

    const full = boot([makeWatch({ source: "auto", reason: "已有" })], 1);
    await full.say("青石美术馆 开放时间");
    expect(full.watchOf("青石美术馆 开放时间")).toBeUndefined();
    expect(full.checks).toHaveLength(0);
  });

  it("AC-2: 查到一半点「移除」就停下，不留失败记录；只停这一条，排着队的接着查", async () => {
    const live = boot();
    await live.say("第一件");
    await live.say("第二件");
    expect(live.checks).toHaveLength(1);
    expect(live.checks[0]?.hooks?.signal?.aborted).toBe(false);
    await live.remove("第一件");
    expect(live.checks[0]?.hooks?.signal?.aborted).toBe(true);
    expect(live.runs()).toEqual([]);
    expect(live.checks.map((item) => item.input.query)).toEqual(["第一件", "第二件"]);
    expect(live.checks[1]?.hooks?.signal?.aborted).toBe(false);
    live.checks[1]?.finish();
    await live.settle();
    expect(live.runs()).toHaveLength(1);
    expect(live.jobs().map((job) => job.status)).toEqual(["failed", "done"]);
  });

  it("AC-2: 还在排队就被移除的，轮到时不查", async () => {
    const live = boot();
    await live.say("第一件");
    await live.say("第二件");
    await live.remove("第二件");
    live.checks[0]?.finish();
    await live.settle();
    expect(live.checks).toHaveLength(1);
    expect(live.runs()).toHaveLength(1);
  });
});
