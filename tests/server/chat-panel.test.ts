import { describe, expect, it } from "vitest";
import { messagesFileSchema } from "../../src/schemas/index.js";
import { bootChat, makeChatJob, makeMessage, postChat, seedStore, type ChatBoot } from "../helpers/chat-harness.js";
import { validWatchOutput } from "../helpers/chat-more-harness.js";
import { openPanel } from "../helpers/panel-page.js";
import { getRequest } from "./helpers/harness.js";

const CARD = "c_panelcard001";
const NOW = new Date(2026, 11, 12, 8, 30, 0);
function boot(): ChatBoot {
  const base = bootChat({ start: NOW, runChat: async () => ({ ok: true, output: validWatchOutput(null), tokens: 1 }) });
  // 真实版收下请求后马上就去处理
  const made: ChatBoot = {
    ...base,
    handler: async (req) => {
      const res = await base.handler(req);
      if (req.method === "POST") await base.worker.runOnce();
      return res;
    },
  };
  seedStore(made.store, {
    messages: [makeMessage({
      id: CARD, role: "lumi", text: "确认后我就开始盯", createdAt: NOW.toISOString(),
      card: { kind: "watch", status: "pending", data: validWatchOutput().card, resultIds: [] },
    })],
  });
  return made;
}
const said = (made: ChatBoot, text: string): number =>
  made.store.read("messages", messagesFileSchema, { version: 1, items: [] }).items.filter((item) => item.role === "user" && item.text === text).length;
const posts = (panel: { sent: { method: string }[] }): number => panel.sent.filter((req) => req.method === "POST").length;

describe("P-45 面板里的对话原地换内容", () => {
  it("AC-13: 发送以后旧内容不动,只加新的;输入框和焦点还是同一个,连点两下只交一次", async () => {
    const made = boot();
    const panel = await openPanel(made.handler, made.port);
    const old = panel.find("article");
    const main = panel.find("main");
    panel.box().value = "帮我盯着新论文";
    panel.box().focus();
    void panel.send();
    void panel.send();
    expect(old?.isConnected).toBe(true);
    await panel.settle();
    expect(panel.find("main")).toBe(main);
    expect(main?.getAttribute("aria-live")).toBe("polite");
    expect(panel.find("article")).toBe(old);
    expect(panel.all(".msg-user > p").map((el) => el.textContent)).toEqual(["帮我盯着新论文"]);
    expect([posts(panel), said(made, "帮我盯着新论文")]).toEqual([1, 1]);
    expect([panel.native, panel.went]).toEqual([[], []]);
  });

  it.each([["confirm", "已开始追踪"], ["decline", "不追踪"]])("AC-13: 点卡片上的按钮(%s)也原地换,没写完的字还在", async (what) => {
    const made = boot();
    const panel = await openPanel(made.handler, made.port);
    const box = panel.box();
    box.value = "没写完的一句";
    box.focus();
    const heading = panel.find("h1");
    await panel.press(panel.find(`form[action="/cards/${CARD}/${what}"]`));
    await panel.settle();
    expect(panel.find(`form[action="/cards/${CARD}/${what}"]`)).toBeNull();
    expect(panel.find("h1")).toBe(heading);
    expect(panel.box()).toBe(box);
    expect([box.value, panel.active()]).toEqual(["没写完的一句", box]);
    expect([posts(panel), panel.native.length, panel.went.length]).toEqual([1, 0, 0]);
  });

  it("AC-14: 正在想的时候,面板里由脚本每 2 秒取一次、原地换;单独打开的对话页照旧整页刷新", async () => {
    const made = bootChat({ start: NOW });
    const talk = makeMessage({ role: "user", text: "帮我想想" });
    seedStore(made.store, { jobs: [makeChatJob({ startedAt: NOW.toISOString() })], messages: [talk] });
    const full = await made.handler(getRequest("/chat", { "sec-fetch-dest": "document" }, made.port));
    expect(full.body).toContain('<meta http-equiv="refresh" content="2">');
    const panel = await openPanel(made.handler, made.port);
    expect(panel.html).not.toContain("http-equiv=\"refresh\"");
    expect(panel.html).toContain('<meta name="lumi-refresh" content="2">');
    expect(panel.delays()).toEqual([2000]);
    const old = panel.find("article");
    await panel.tick();
    expect(panel.find("article")).toBe(old);
    expect(panel.delays()).toEqual([2000]);
    panel.breakWhen(() => "before");
    await panel.tick();
    expect(panel.find("article")).toBe(old);
    // P-68：连不上时旧内容留着、说一句，越隔越久
    expect(panel.delays()).toEqual([2000]);
    expect(panel.find(".lumi-lost")?.textContent).toBe("没连上，正在重试");
    await panel.tick();
    expect(panel.delays()).toEqual([4000]);
    panel.breakWhen(() => null);
    seedStore(made.store, { jobs: [], messages: [talk, makeMessage({ id: "c_panelreply01", role: "lumi", text: "想好了" })] });
    await panel.tick();
    expect(panel.find("article")).toBe(old);
    expect(panel.find(".msg-lumi > p")?.textContent).toBe("想好了");
    expect(panel.box().value).toBe("");
    expect([panel.delays(), panel.went, panel.find(".lumi-lost")]).toEqual([[], [], null]);
  });

  it("AC-15: 断了就自己再交,编号相同,服务端只记一次;不整页提交(P-68)", async () => {
    for (const cut of ["before", "after"] as const) {
      const made = boot();
      const panel = await openPanel(made.handler, made.port);
      panel.box().value = "别丢了这句";
      let cuts = 2;
      panel.breakWhen((req) => (req.method === "POST" && cuts-- > 0 ? cut : null));
      await panel.send();
      await panel.settle();
      expect(panel.find(".lumi-lost")?.textContent).toBe("没连上，正在重试");
      expect(panel.box().value).toBe("别丢了这句");
      await panel.tick();
      await panel.tick();
      expect(new Set(panel.sent.filter((req) => req.method === "POST").map((req) => req.body)).size).toBe(1);
      expect([posts(panel), said(made, "别丢了这句"), panel.native, panel.went]).toEqual([3, 1, [], []]);
      expect(panel.find(".lumi-lost")).toBeNull();
      expect(panel.all("textarea").every((el) => el.value === "")).toBe(true);
    }
  });

  it("AC-15: 一直连不上:字留在输入框里;连上以后看看到没到,到了的不再说第二遍(P-68)", async () => {
    for (const cut of ["before", "after"] as const) {
      const made = boot();
      const panel = await openPanel(made.handler, made.port);
      panel.box().value = "别丢了这句";
      panel.breakWhen(() => cut);
      await panel.send();
      for (let n = 0; n < 6; n++) await panel.tick();
      expect([panel.box().value, panel.native, panel.went]).toEqual(["别丢了这句", [], []]);
      expect(panel.find(".lumi-lost")).not.toBeNull();
      panel.breakWhen(() => null);
      await panel.send();
      await panel.settle();
      expect(said(made, "别丢了这句")).toBe(1);
      expect(panel.all("textarea").every((el) => el.value === "")).toBe(true);
    }
  });

  it("AC-15: 交成了但新页面取不回来,接着取,不再交一次,也不整页重开", async () => {
    const made = boot();
    const panel = await openPanel(made.handler, made.port);
    panel.box().value = "交成了";
    panel.breakWhen((req) => (req.method === "GET" ? "before" : null));
    await panel.send();
    for (let n = 0; n < 6; n++) await panel.tick();
    panel.breakWhen(() => null);
    await panel.tick();
    expect([panel.went, panel.native, posts(panel), said(made, "交成了")]).toEqual([[], [], 1, 1]);
    expect(panel.all("textarea").every((el) => el.value === "")).toBe(true);
  });

  it("AC-15: 没有脚本时,发送仍是普通的整页提交", async () => {
    const made = boot();
    const done = await postChat(made.handler, made.port, made.csrfToken, "没有脚本");
    expect([done.status, done.headers.location]).toEqual([303, "/chat"]);
    expect(said(made, "没有脚本")).toBe(1);
  });
});
