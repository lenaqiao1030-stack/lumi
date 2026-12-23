import { describe, expect, it } from "vitest";
import { bootChat } from "../helpers/chat-harness.js";
import { validWatchOutput } from "../helpers/chat-more-harness.js";
import { openPanel } from "../helpers/panel-page.js";

const NOW = new Date(2026, 11, 22, 10, 0, 0);

async function open(keyboard: boolean) {
  const made = bootChat({ start: NOW, runChat: async () => ({ ok: true, output: validWatchOutput(null), tokens: 1 }) });
  // 真实版收下请求后马上就去处理
  const handler: typeof made.handler = async (req) => {
    const res = await made.handler(req);
    if (req.method === "POST") await made.worker.runOnce();
    return res;
  };
  const panel = await openPanel(handler, made.port, new Map(), keyboard);
  panel.box().value = "帮我盯着新论文";
  return { panel, posts: () => panel.sent.filter((req) => req.method === "POST").length };
}

describe("P-58 回车发送", () => {
  it("AC-1: 有实体键盘时回车发送，走原来的提交；连按只交一次", async () => {
    const { panel, posts } = await open(true);
    expect(panel.key({})).toBe(false);
    expect(panel.key({})).toBe(false);
    expect(panel.key({ repeat: true })).toBe(false);
    await panel.settle();
    expect(posts()).toBe(1);
    expect([panel.native, panel.went]).toEqual([[], []]);
    expect(panel.all(".msg-user > p").map((el) => el.textContent)).toEqual(["帮我盯着新论文"]);
  });

  it("AC-1: Shift+回车换行；空内容按回车不发送", async () => {
    const { panel, posts } = await open(true);
    expect(panel.key({ shiftKey: true })).toBe(true);
    panel.box().value = " \n ";
    expect(panel.key({})).toBe(false);
    await panel.settle();
    expect(posts()).toBe(0);
  });

  it("AC-1: 输入法选字的回车不发送，Safari 选完字才来的那一下也不发", async () => {
    const { panel, posts } = await open(true);
    expect(panel.key({ isComposing: true })).toBe(true);
    expect(panel.key({ keyCode: 229 })).toBe(true);
    panel.picked(5000);
    expect(panel.key({ timeStamp: 5004 })).toBe(true);
    await panel.settle();
    expect(posts()).toBe(0);
    expect(panel.key({ timeStamp: 5600 })).toBe(false);
    await panel.settle();
    expect(posts()).toBe(1);
  });

  it("AC-1: 手机和平板的回车照旧换行", async () => {
    const { panel, posts } = await open(false);
    expect(panel.key({})).toBe(true);
    await panel.settle();
    expect(posts()).toBe(0);
  });
});
