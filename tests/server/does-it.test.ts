import { describe, expect, it } from "vitest";
import { todosFileSchema } from "../../src/schemas/index.js";
import { onceADay } from "../../src/pa/repeat.js";
import { makeTodo, seedStore } from "../helpers/chat-harness.js";
import { doesBoot } from "../helpers/does-harness.js";
import { hostHeader, originHeader, postForm } from "./helpers/harness.js";

const CAKE = "t_cakecake0001";
const WORDS = "t_wordsword001";
const cake = makeTodo({ id: CAKE, title: "取蛋糕", date: "2026-12-13", time: "10:00", remind: "at_time", goalId: null });
const words = makeTodo({ id: WORDS, title: "背单词", kind: "repeat", date: null, time: null, goalId: null, repeat: onceADay([1, 2, 3, 4, 5, 6, 7], "22:00") });

function pages(...todos: Parameters<typeof makeTodo>[0][]) {
  const boot = doesBoot();
  seedStore(boot.store, { todos: todos.map((todo) => makeTodo(todo)) });
  const post = async (path: string, fields: [string, string][]) => {
    const request = postForm(path, { csrf: boot.csrfToken, nonce: "abc123456789" }, { host: hostHeader(boot.port), origin: originHeader(boot.port) }, boot.port);
    const extra = new URLSearchParams(fields).toString();
    const response = await boot.handler({ ...request, body: `${String(request.body)}&${extra}` } as typeof request);
    await boot.worker.runOnce();
    return response;
  };
  return { ...boot, post };
}

describe("P-69 待办页", () => {
  it("AC-6: 详情写出具体几点提醒；编辑里是七档", async () => {
    const { page } = pages(cake);
    expect(await page(`/todos/${CAKE}`)).toContain("提醒 明天 10:00");
    const form = await page(`/todos/${CAKE}?dialog=edit:${CAKE}`);
    for (const label of ["准时", "提前 10 分钟", "提前 30 分钟", "提前 1 小时", "当天 08:00", "前一天 20:00", "不提醒"]) expect(form).toContain(label);
    expect(form.match(/name="remind"/g)).toHaveLength(7);
  });

  it("AC-8: 不认识的提醒按「不提醒」显示，看板、详情、编辑都打得开", async () => {
    const { page } = pages({ ...cake, remind: "before_45" });
    expect(await page("/")).toContain("取蛋糕");
    expect(await page(`/todos/${CAKE}`)).toContain("提醒 不提醒");
    expect(await page(`/todos/${CAKE}?dialog=edit:${CAKE}`)).toMatch(/value="none"[^>]*checked/);
  });

  it("AC-7: 每天一次的在看板上写「每天 22:00」，点一下就完成这次", async () => {
    const { page, post, todos } = pages(words);
    const before = await page("/");
    expect(before).toContain("每天 22:00");
    expect(before).toContain("完成这次「背单词」");
    expect((await post(`/todos/${WORDS}/tick`, [["ret", "/"]])).status).toBe(303);
    expect(todos()[0]).toMatchObject({ status: "open", repeatLog: { count: 1 } });
    expect(await page("/")).toContain("已达成");
    expect(await page(`/todos/${WORDS}`)).toContain("提醒 今天 22:00 起，到点提醒");
  });

  it("AC-7: 编辑每天一次的：改几点、星期几，可以不填时间，至少选一天", async () => {
    const { page, post, store } = pages(words);
    const form = await page(`/todos/${WORDS}?dialog=edit:${WORDS}`);
    expect(form.match(/name="day"/g)).toHaveLength(7);
    expect(form).toContain("不填就不提醒");
    const base: [string, string][] = [["ret", `/todos/${WORDS}`], ["title", "背单词"], ["once", "1"], ["goalId", ""]];
    await post(`/todos/${WORDS}/edit`, [...base, ["from", ""], ["day", "2"], ["day", "4"]]);
    const saved = store.read("todos", todosFileSchema, { version: 1, items: [] }).items[0];
    expect(saved?.repeat).toEqual(onceADay([2, 4], null));
    expect(await page(`/todos/${WORDS}`)).toContain("提醒 不提醒");
    const bad = await post(`/todos/${WORDS}/edit`, [...base, ["nonce", "abc123456780"], ["from", "21:00"]]);
    expect(bad.body).toContain("至少选一天");
  });

  it("AC-6: 「关于 Lumi」写明提醒只在页面上", async () => {
    expect(await pages().page("/about")).toContain("提醒只出现在 Lumi 的页面上，不会推送到手机；页面关着时到点的不补");
  });
});
