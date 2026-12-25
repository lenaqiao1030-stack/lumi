import { describe, expect, it } from "vitest";
import { messagesFileSchema, type Message } from "../../src/schemas/index.js";
import type { AppRequest } from "../../src/server/handler.js";
import { bootChat, makeChatJob, makeMessage, makeTodo, seedStore, validTodoOutput } from "../helpers/chat-harness.js";
import { openPanel } from "../helpers/panel-page.js";
import { getRequest } from "./helpers/harness.js";

const NOW = new Date(2026, 11, 24, 10, 0);
const idOf = (index: number): string => `c_line${String(index).padStart(8, "0")}`;
const line = (index: number, more: Partial<Message> = {}): Message => makeMessage({ id: idOf(index), role: index % 2 === 0 ? "user" : "lumi", text: `第${String(index)}句`, ...more });
const lines = (count: number): Message[] => Array.from({ length: count }, (_, index) => line(index));

function boot(messages: Message[], running = false) {
  const made = bootChat({ start: NOW, random: Math.random });
  const seed = (next: Message[], busy = false): void => seedStore(made.store, { messages: next, jobs: busy ? [makeChatJob({ startedAt: NOW.toISOString(), messageId: next.at(-1)?.id ?? null })] : [] });
  seed(messages, running);
  const get = async (path: string): Promise<string> => (await made.handler(getRequest(path, {}, made.port))).body;
  return { ...made, seed, get };
}
const shown = (html: string): string[] => [...html.matchAll(/<article [^>]*id="c_line0*(\d+)"/g)].map((match) => match[1] ?? "");
const range = (from: number, to: number): string[] => Array.from({ length: to - from }, (_, index) => String(from + index));

async function panel(count: number, running = false) {
  const made = boot(lines(count), running);
  const opened = await openPanel(async (req: AppRequest) => {
    const res = await made.handler(req);
    if (req.method === "POST") await made.worker.runOnce();
    return res;
  }, made.port);
  const said = (): string[] => opened.all("article").map((node) => (node.getAttribute("id") ?? "").replace(/^c_line0*(?=\d)/, ""));
  const older = async (): Promise<void> => {
    opened.find("[data-older] > a")?.fire("click");
    await opened.settle();
  };
  return { ...opened, made, said, older };
}

describe("P-78 看更早的", () => {
  it("AC-11: 超过 50 条时最上面有「看更早的」，一次多 50 条；到头就没有了；没有脚本也打得开", async () => {
    const made = boot(lines(120));
    const first = await made.get("/chat");
    expect(shown(first)).toEqual(range(70, 120));
    expect(first).toContain(`<a href="/chat?from=${idOf(20)}#${idOf(70)}">看更早的</a>`);
    const second = await made.get(`/chat?from=${idOf(20)}`);
    expect(shown(second)).toEqual(range(20, 120));
    const third = await made.get(`/chat?from=${idOf(0)}`);
    expect(shown(third)).toEqual(range(0, 120));
    expect(third).not.toContain("看更早的");
    expect(await boot(lines(50)).get("/chat")).not.toContain("看更早的");
  });

  it("AC-11: 只要那一段时只画那一段；编号不认识就照旧显示最近 50 条；关于哪件事的不丢", async () => {
    const made = boot(lines(120));
    expect(shown(await made.get(`/chat?from=${idOf(20)}&before=${idOf(70)}`))).toEqual(range(20, 70));
    expect(shown(await made.get("/chat?from=c_nobody000000"))).toEqual(range(70, 120));
    expect(shown(await made.get(`/chat?from=${idOf(20)}&before=c_nobody000000`))).toEqual(range(20, 120));
    made.store.write("todos", (await import("../../src/schemas/index.js")).todosFileSchema, { version: 1, items: [makeTodo()] });
    expect(await made.get("/chat?ctx=todo:t_todotodo0001")).toContain(`href="/chat?ctx=todo:t_todotodo0001&amp;from=${idOf(20)}#${idOf(70)}"`);
  });

  it("AC-11: 点一次当场多出 50 条，不换页；点一次只取一次，只取那一段", async () => {
    const page = await panel(120);
    expect(page.said()).toEqual(range(70, 120));
    const kept = page.all("article")[0];
    await page.older();
    expect(page.said()).toEqual(range(20, 120));
    expect(page.all("article")[50]).toBe(kept);
    expect(page.sent).toEqual([{ method: "GET", path: `/chat?from=${idOf(20)}&before=${idOf(70)}`, body: "" }]);
    await page.older();
    expect(page.said()).toEqual(range(0, 120));
    expect(page.find("[data-older]")).toBeNull();
    expect([page.went, page.native]).toEqual([[], []]);
  });

  it("AC-11: 没点的时候一次都不多取；点开以后，平时看的还是最近的那一页", async () => {
    const page = await panel(120, true);
    await page.tick();
    expect(page.sent.map((one) => one.path)).toEqual(["/chat"]);
    await page.older();
    await page.tick();
    await page.tick();
    expect(page.sent.map((one) => one.path).filter((path) => path !== "/chat")).toHaveLength(1);
    expect(page.said()).toEqual(range(20, 120));
  });

  it("AC-11: 点开以后来了新的几句：早的都还在，顺序不乱，一条都不重", async () => {
    const page = await panel(120, true);
    await page.older();
    page.made.seed(lines(124));
    await page.tick();
    expect(page.said()).toEqual(range(20, 124));
    expect(page.all("[data-older]")).toHaveLength(1);
    await page.older();
    expect(page.said()).toEqual(range(0, 124));
  });

  it("AC-11: 没点开时正好 50 条，又说了几句：上面的不会一条条消失", async () => {
    const page = await panel(50, true);
    page.made.seed(lines(53));
    await page.tick();
    expect(page.said()).toEqual(range(0, 53));
    expect(page.find("[data-older]")).toBeNull();
  });

  it("AC-11: 取不到时留在原处、说没连上，再点还能取", async () => {
    const page = await panel(120);
    page.breakWhen(() => "before");
    await page.older();
    expect(page.said()).toEqual(range(70, 120));
    expect(page.find(".lumi-lost")?.textContent).toContain("没连上");
    page.breakWhen(() => null);
    await page.older();
    expect(page.said()).toEqual(range(20, 120));
    expect(page.find(".lumi-lost")).toBeNull();
  });

  it("AC-11: 早的那段里还没点的卡片，点了当场变样", async () => {
    const made = boot(lines(120).map((message, index) => (index === 31 ? { ...message, card: { kind: "todo", status: "pending" as const, data: validTodoOutput().card, resultIds: [] } } : message)));
    const page = await openPanel(async (req) => {
      const res = await made.handler(req);
      if (req.method === "POST") await made.worker.runOnce();
      return res;
    }, made.port);
    page.find("[data-older] > a")?.fire("click");
    await page.settle();
    const old = (): string => page.find(`#${idOf(31)}`)?.textContent ?? "";
    expect(old()).toContain("加入待办");
    await page.press(page.find(`form[action="/cards/${idOf(31)}/decline"]`));
    await page.settle();
    expect(made.store.read("messages", messagesFileSchema, { version: 1, items: [] }).items[31]?.card?.status).toBe("declined");
    expect(old()).toContain("没有加入");
    expect(page.all("article")).toHaveLength(100);
  });
});
