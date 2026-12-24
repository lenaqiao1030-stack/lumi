import { describe, expect, it } from "vitest";
import type { AppRequest, AppResponse } from "../../src/server/handler.js";
import { bootChat, makeChatJob, makeMessage, seedStore } from "../helpers/chat-harness.js";
import { openPanel } from "../helpers/panel-page.js";

const NOW = new Date(2026, 11, 22, 10, 0);
const talk = makeMessage({ role: "user", text: "帮我想想" });

/** 真实版在外面套的那一层：页面带版本号，没变就回 204 */
async function open(wait: () => string | undefined = () => undefined) {
  const made = bootChat({ start: NOW });
  seedStore(made.store, { jobs: [makeChatJob({ startedAt: NOW.toISOString() })], messages: [talk] });
  let version = 1;
  const asked: (string | undefined)[] = [];
  const panel = await openPanel(async (req: AppRequest): Promise<AppResponse> => {
    const slow = wait();
    const extra: Record<string, string> = slow === undefined ? {} : { "x-lumi-wait": slow };
    if (req.method === "GET") asked.push(req.headers["x-lumi-seen"]);
    if (req.headers["x-lumi-seen"] === `v${String(version)}`) return { status: 204, headers: extra, body: "" };
    const res = await made.handler(req);
    return { ...res, headers: { ...res.headers, ...extra }, body: res.body.replace("<head>", `<head><meta name="lumi-seen" content="v${String(version)}">`) };
  }, made.port);
  const reply = (): void => {
    seedStore(made.store, { jobs: [], messages: [talk, makeMessage({ id: "c_panelreply01", role: "lumi", text: "想好了" })] });
    version += 1;
  };
  return { panel, asked, reply };
}

describe("P-64 小窗只问变没变", () => {
  it("AC-1: 带着版本号来问；没变就照原来的节奏再来，变了当场换上", async () => {
    const { panel, asked, reply } = await open();
    const old = panel.find("article");
    await panel.tick();
    await panel.tick();
    expect(asked).toEqual([undefined, "v1", "v1"]);
    expect(panel.delays()).toEqual([2000]);
    expect(panel.find("article")).toBe(old);
    reply();
    await panel.tick();
    expect(panel.find(".msg-lumi > p")?.textContent).toBe("想好了");
    expect([panel.delays(), panel.went]).toEqual([[], []]);
  });

  it("AC-4: 服务器说慢一点，就隔那么久再来；不说就恢复", async () => {
    let wait: string | undefined = "6.5";
    const { panel } = await open(() => wait);
    await panel.tick();
    expect(panel.delays()).toEqual([6500]);
    wait = undefined;
    await panel.tick();
    expect(panel.delays()).toEqual([2000]);
  });

  it("AC-3: 藏到后台就不来了，回到前台马上看一次", async () => {
    const { panel, asked, reply } = await open();
    await panel.hide(true);
    await panel.tick();
    expect(asked).toHaveLength(1);
    expect(panel.delays()).toEqual([]);
    reply();
    await panel.hide(false);
    expect(asked).toEqual([undefined, "v1"]);
    expect(panel.find(".msg-lumi > p")?.textContent).toBe("想好了");
    await panel.hide(false);
    expect(asked).toHaveLength(2);
  });

  it("AC-3: 演示和本地版没有版本号，藏到后台也照旧", async () => {
    const made = bootChat({ start: NOW });
    seedStore(made.store, { jobs: [makeChatJob({ startedAt: NOW.toISOString() })], messages: [talk] });
    const panel = await openPanel(made.handler, made.port);
    await panel.hide(true);
    await panel.tick();
    expect(panel.sent).toEqual([{ method: "GET", path: "/chat", body: "" }]);
    expect(panel.delays()).toEqual([2000]);
  });
});
