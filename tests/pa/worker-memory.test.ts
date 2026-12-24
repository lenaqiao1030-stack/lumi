import { afterEach, describe, expect, it } from "vitest";
import { goalsFileSchema, messagesFileSchema } from "../../src/schemas/index.js";
import { getRequest } from "../server/helpers/harness.js";
import {
  bootChat,
  flushMicrotasks,
  makeGoal,
  seedStore,
} from "../helpers/chat-harness.js";
import {
  EMPTY_MEMORY_MD,
  loadMemoryMd,
  memoryBullet,
  readMemoryMd,
  sampleMemoryMd,
  writeMemoryMd,
} from "../helpers/memory-md-kit.js";
import {
  enqueueChatSendWithContext,
  forgetOutput,
  postUndo,
  rememberOutput,
} from "../helpers/worker-memory-harness.js";

const DEC_12 = new Date(2026, 11, 12, 9, 0, 0);
const ISO = "2026-12-12T09:00:00.000Z";

afterEach(() => {
  // no long-running workers
});

function lumiMessages(boot: ReturnType<typeof bootChat>) {
  return boot.store
    .read("messages", messagesFileSchema, { version: 1, items: [] })
    .items.filter((item) => item.role === "lumi");
}

describe("pa worker memory", () => {
  it("AC-7: job_done remember 写入 memory.md;额外「记下了」消息带撤销;30 秒内可恢复", async () => {
    const before = EMPTY_MEMORY_MD;
    const boot = bootChat({
      start: DEC_12,
      runChat: async () => ({ ok: true, output: rememberOutput("中文来源优先"), tokens: 1 }),
    });
    writeMemoryMd(boot.store, before);
    enqueueChatSendWithContext(boot.store, "以后优先中文", null, boot.clock.now());
    await boot.worker.runOnce();
    await flushMicrotasks();
    await boot.worker.runOnce();

    const after = readMemoryMd(boot.store);
    expect(after).not.toBe(before);
    expect(after).toContain("中文来源优先");

    const saved = lumiMessages(boot).find((item) => item.text.startsWith("记下了："));
    expect(saved).toBeDefined();
    expect(saved?.card?.kind).toBe("memory_saved");
    expect(saved?.card?.status).toBe("confirmed");
    const undoId = (saved?.card?.data as { undoId?: string })?.undoId;
    expect(undoId).toMatch(/^u_/);

    const chatPage = await boot.handler(getRequest("/chat", {}, boot.port));
    expect(chatPage.body).toContain("撤销");
    expect(chatPage.body).toContain(`action="/undo/${undoId}"`);

    const undo = await postUndo(boot, undoId!);
    expect(undo.status).toBe(303);
    await boot.worker.runOnce();
    expect(readMemoryMd(boot.store)).toBe(before);
  });

  it("AC-8: replaceLine 替换已加载记忆;非法行号按新增;提示「改了一条记忆」", async () => {
    const seed = sampleMemoryMd(DEC_12);
    const loaded = loadMemoryMd(seed, 100);
    const firstMemory = loaded.memory[0]?.line;
    expect(firstMemory).toBeDefined();
    const titleLine = loaded.lines.find((row) => row.text === "# 关于你")?.line;
    expect(titleLine).toBeDefined();

    const bootReplace = bootChat({
      start: DEC_12,
      runChat: async () => ({ ok: true, output: rememberOutput("改成英文优先", firstMemory!), tokens: 1 }),
    });
    writeMemoryMd(bootReplace.store, seed);
    enqueueChatSendWithContext(bootReplace.store, "改偏好", null, bootReplace.clock.now());
    await bootReplace.worker.runOnce();
    await flushMicrotasks();
    await bootReplace.worker.runOnce();
    expect(readMemoryMd(bootReplace.store)).toContain("改成英文优先");
    expect(lumiMessages(bootReplace).some((item) => item.text.startsWith("改了一条记忆："))).toBe(true);

    const bootAdd = bootChat({
      start: DEC_12,
      runChat: async () => ({ ok: true, output: rememberOutput("新增一条", titleLine!), tokens: 1 }),
    });
    writeMemoryMd(bootAdd.store, seed);
    enqueueChatSendWithContext(bootAdd.store, "再加", null, bootAdd.clock.now());
    await bootAdd.worker.runOnce();
    await flushMicrotasks();
    await bootAdd.worker.runOnce();
    expect(readMemoryMd(bootAdd.store)).toContain("新增一条");
    expect(lumiMessages(bootAdd).some((item) => item.text.startsWith("记下了："))).toBe(true);
  });

  it("AC-9: 与已有行重复时不写文件、不追加记下消息", async () => {
    const seed = sampleMemoryMd(DEC_12);
    const boot = bootChat({
      start: DEC_12,
      runChat: async () => ({ ok: true, output: rememberOutput("资料优先给中文来源"), tokens: 1 }),
    });
    writeMemoryMd(boot.store, seed);
    enqueueChatSendWithContext(boot.store, "再说一次", null, boot.clock.now());
    await boot.worker.runOnce();
    await flushMicrotasks();
    await boot.worker.runOnce();
    expect(readMemoryMd(boot.store)).toBe(seed);
    expect(lumiMessages(boot).some((item) => item.text.startsWith("记下了："))).toBe(false);
  });

  it("AC-10: 入口为 news 时丢弃 memory,文件不变", async () => {
    const boot = bootChat({
      start: DEC_12,
      runChat: async () => ({ ok: true, output: rememberOutput("不应写入"), tokens: 1 }),
    });
    writeMemoryMd(boot.store, EMPTY_MEMORY_MD);
    enqueueChatSendWithContext(
      boot.store,
      "从新闻记住",
      { kind: "news", id: "b_newsnews001" },
      boot.clock.now(),
    );
    await boot.worker.runOnce();
    await flushMicrotasks();
    await boot.worker.runOnce();
    expect(readMemoryMd(boot.store)).toBe(EMPTY_MEMORY_MD);
  });

  it("AC-11: forget 删记忆行与目标情况;代码生成回复;撤销后全部恢复", async () => {
    const ctxKeep = "k_cccccccccccc";
    const ctxDrop = "k_dddddddddddd";
    const seed = [
      "# 关于你",
      "",
      "# Lumi 记下的",
      "",
      memoryBullet("周末消息", DEC_12),
      memoryBullet("中文资料", DEC_12),
    ].join("\n");
    const numbered = loadMemoryMd(`${seed}\n`, 100);
    const memoryLines = numbered.memory.map((row) => row.line);
    expect(memoryLines.length).toBeGreaterThanOrEqual(2);

    const goal = makeGoal({
      context: [
        { id: ctxDrop, label: "城市", text: "广州", sourceMessageId: null, updatedAt: ISO },
        { id: ctxKeep, label: "方向", text: "企业代理", sourceMessageId: null, updatedAt: ISO },
      ],
    });
    const boot = bootChat({
      start: DEC_12,
      runChat: async () => ({
        ok: true,
        output: forgetOutput([memoryLines[0]!, memoryLines[1]!, 999], [ctxDrop, "k_deaddeaddead"], "模型回话不应展示"),
        tokens: 1,
      }),
    });
    const beforeMd = `${seed}\n`;
    writeMemoryMd(boot.store, beforeMd);
    seedStore(boot.store, { goals: [goal] });
    enqueueChatSendWithContext(boot.store, "忘掉这些", null, boot.clock.now());
    await boot.worker.runOnce();
    await flushMicrotasks();
    await boot.worker.runOnce();

    const body = readMemoryMd(boot.store);
    expect(body).not.toContain("周末消息");
    expect(body).not.toContain("中文资料");
    const goals = boot.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items[0];
    expect(goals?.context.some((row) => row.id === ctxDrop)).toBe(false);
    expect(goals?.context.some((row) => row.id === ctxKeep)).toBe(true);

    const forgetMsg = lumiMessages(boot).find((item) => item.text.startsWith("已忘掉 3 条："));
    expect(forgetMsg).toBeDefined();
    expect(forgetMsg?.text).toContain("周末消息");
    expect(forgetMsg?.text).toContain("中文资料");
    expect(forgetMsg?.text).toContain("广州");
    expect(forgetMsg?.text).not.toMatch(/- |[:;(]|\d+月\d+日/);
    expect(lumiMessages(boot).some((item) => item.text === "模型回话不应展示")).toBe(false);

    const undoId = (forgetMsg?.card?.data as { undoId?: string })?.undoId;
    await postUndo(boot, undoId!);
    await boot.worker.runOnce();
    expect(readMemoryMd(boot.store)).toBe(beforeMd);
    const restored = boot.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items[0];
    expect(restored?.context.some((row) => row.id === ctxDrop)).toBe(true);
  });

  it("AC-12: 无效 forget 返回未找到提示且数据不变", async () => {
    const seed = sampleMemoryMd(DEC_12);
    const boot = bootChat({
      start: DEC_12,
      runChat: async () => ({
        ok: true,
        output: forgetOutput([999], ["k_deaddeaddead"], "忽略"),
        tokens: 1,
      }),
    });
    writeMemoryMd(boot.store, seed);
    seedStore(boot.store, { goals: [makeGoal()] });
    enqueueChatSendWithContext(boot.store, "忘掉不存在的", null, boot.clock.now());
    await boot.worker.runOnce();
    await flushMicrotasks();
    await boot.worker.runOnce();
    expect(readMemoryMd(boot.store)).toBe(seed);
    const note = lumiMessages(boot).find((item) => item.text.startsWith("没找到"));
    expect(note?.text).toBe("没找到「不存在」这条记忆，所以没有删。");
  });
});