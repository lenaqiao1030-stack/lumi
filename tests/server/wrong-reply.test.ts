import { describe, expect, it } from "vitest";
import { renderWrong } from "../../src/server/pages/wrong.js";
import type { AppRequest, AppResponse } from "../../src/server/handler.js";
import { bootChat, makeMessage, seedStore } from "../helpers/chat-harness.js";
import { openPanel } from "../helpers/panel-page.js";

const NOW = new Date(2026, 11, 22, 10, 0);
const said = makeMessage({ id: "c_panelsaid001", role: "user", text: "周六去看牙" });
const answer = makeMessage({ id: "c_panelreply01", role: "lumi", text: "记下了" });

/** 真实版的页面：最后一条回复下面有「不对」 */
async function open(real = true) {
  const made = bootChat({ start: NOW });
  seedStore(made.store, { jobs: [], messages: [said, answer] });
  let version = 1;
  let reply = answer.id;
  let told = false;
  const panel = await openPanel(async (req: AppRequest): Promise<AppResponse> => {
    const res = await made.handler(req);
    if (!real) return res;
    const wrong = renderWrong({ replyId: reply, told, ret: "/chat", csrf: "x" });
    const body = res.body.replace("<head>", `<head><meta name="lumi-seen" content="v${String(version)}"><meta name="lumi-refresh" content="2">`).replace(/(<form method="post" action="\/chat">)/, `${wrong}$1`);
    return { ...res, body };
  }, made.port);
  return {
    panel,
    row: () => panel.find(".wrong > details"),
    show(messages: Parameters<typeof seedStore>[1]["messages"], next: string, isTold = false): void {
      seedStore(made.store, { jobs: [], messages });
      [reply, told] = [next, isTold];
      version += 1;
    },
  };
}

describe("P-75 「不对」展开着，页面自己更新", () => {
  it("AC-17: 内容变了也不收起、不滚走；还是同一个", async () => {
    const { panel, row, show } = await open();
    const old = row();
    old?.setAttribute("open", "");
    show([said, { ...answer, text: "记下了，周五提醒你" }], answer.id);
    await panel.tick();
    expect(panel.find(".msg-lumi > p")?.textContent).toBe("记下了，周五提醒你");
    expect(row()).toBe(old);
    expect(row()?.getAttribute("open")).toBe("");
    expect(panel.moved).toEqual([0]);
  });

  it("AC-17: 别处又说了一句，展开着的那行也不收；自己接着说话才收", async () => {
    const { panel, row, show } = await open();
    const old = row();
    old?.setAttribute("open", "");
    const more = makeMessage({ id: "c_panelsaid002", role: "user", text: "买猫粮" });
    show([said, answer, more, makeMessage({ id: "c_panelreply02", role: "lumi", text: "好" })], "c_panelreply02");
    await panel.tick();
    expect(row()).toBe(old);
    expect(panel.all(".wrong").map((el) => el.dataset.reply)).toEqual([answer.id, "c_panelreply02"]);
    panel.box().value = "交电费";
    panel.send();
    await panel.settle();
    expect(old?.isConnected).toBe(false);
  });

  it("AC-17: 在别处已经发过了，就换成「已收到」，不会有两行", async () => {
    const { panel, row, show } = await open();
    row()?.setAttribute("open", "");
    show([said, answer], answer.id, true);
    await panel.tick();
    expect(panel.all(".wrong").map((el) => el.querySelector("span")?.textContent)).toEqual(["已收到"]);
  });
});

describe("P-75 从发出到看见回答", () => {
  const ask = async (page: Awaited<ReturnType<typeof open>>, hidden = false): Promise<string[]> => {
    page.panel.box().value = "买猫粮";
    page.panel.send();
    await page.panel.settle();
    expect(page.panel.beacons).toEqual([]);
    if (hidden) {
      await page.panel.hide(true);
      await page.panel.hide(false);
    }
    const more = makeMessage({ id: "c_panelsaid002", role: "user", text: "买猫粮" });
    page.show([said, answer, more, makeMessage({ id: "c_panelreply02", role: "lumi", text: "好" })], "c_panelreply02");
    await page.panel.tick();
    return page.panel.beacons;
  };

  it("AC-18: 看见回答才记，只有一个毫秒数，只记一次", async () => {
    const page = await open();
    const sent = await ask(page);
    await page.panel.tick();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/^\/took\?ms=\d+$/);
  });

  it("AC-18: 中途藏到后台的不记；演示版不记，也没有「不对」", async () => {
    expect(await ask(await open(), true)).toEqual([]);
    const demo = await open(false);
    expect(await ask(demo)).toEqual([]);
    expect(demo.panel.all(".wrong")).toEqual([]);
  });
});
