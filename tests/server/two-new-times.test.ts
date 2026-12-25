import { describe, expect, it } from "vitest";
import { checkOutputSchema, checkTask, type CheckJobInput, type CheckRun } from "../../src/assistant/check.js";
import { countDays } from "../../src/pa/signals.js";
import { runsFileSchema, suggestionsFileSchema, todosFileSchema, watchesFileSchema, type Suggestion, type Todo, type Watch } from "../../src/schemas/index.js";
import { CHAT_USER, GOAL_A, makeGoal, makeTodo, seedStore } from "../helpers/chat-harness.js";
import { makeWatch } from "../helpers/chat-more-harness.js";
import { steps } from "../helpers/does-harness.js";
import { openPicker } from "../helpers/picker-page.js";
import { bootChatWithRunCheck } from "../helpers/watch-check-harness.js";
import { getRequest, hostHeader, originHeader, postForm } from "./helpers/harness.js";

const EMPTY = { version: 1 as const, items: [] };
const NOW = new Date(2026, 11, 16, 9);
const [FIRST, SECOND, THIRD] = ["t_round0000001", "t_round0000002", "t_round0000003"];
const WATCH = "w_rounds000001";
const first = makeTodo({ id: FIRST, title: "资格赛", date: "2026-12-20", time: "10:00" });
const second = makeTodo({ id: SECOND, title: "决赛", date: "2026-12-27", time: "10:00" });
type More = { todo: number; date: string; time: string | null }[];

function boot(more: More, timeChange: { date: string; time: string | null } | null, todos: Todo[] = [first, second], watch: Partial<Watch> = {}, body = "两场都改期了[s1]") {
  const asked: CheckJobInput[] = [];
  const random = steps();
  const app = bootChatWithRunCheck({
    start: NOW, random,
    runCheck: async (input): Promise<CheckRun> => {
      asked.push(input);
      return { ok: true, output: checkOutputSchema.parse({ outcome: "relevant", timeChange, body, moreChanges: more }), sources: [{ id: "s1", title: "赛事公告", url: "https://race.example/a" }], tokens: 1 };
    },
  });
  seedStore(app.store, { goals: [makeGoal()], todos, watches: [makeWatch({ id: WATCH, source: "with_todo", todoId: FIRST, until: null, ...watch })] });
  let nonces = 0;
  const settle = async (): Promise<void> => {
    for (let round = 0; round < 4; round += 1) {
      await app.worker.runOnce();
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  return {
    ...app, asked,
    cards: (): Suggestion[] => app.store.read("suggestions", suggestionsFileSchema, EMPTY).items,
    todos: (): Todo[] => app.store.read("todos", todosFileSchema, EMPTY).items,
    async check(): Promise<void> {
      app.worker.enqueueTimer({ kind: "watch", targetId: WATCH, scheduledFor: NOW.toISOString() });
      await settle();
    },
    async post(path: string, fields: Record<string, string> = {}): Promise<string> {
      nonces += 1;
      const sent = app.handler(postForm(path, { csrf: app.csrfToken, nonce: `two${String(nonces).padStart(9, "0")}`, ret: "/", ...fields }, { host: hostHeader(app.port), origin: originHeader(app.port) }, app.port));
      await settle();
      return (await sent).headers.location ?? "";
    },
    async board(): Promise<string> {
      return (await app.handler(getRequest("/", {}, app.port))).body;
    },
  };
}
const articles = (html: string): string[] => html.match(/<article class="suggestion"[\s\S]*?<\/article>/g) ?? [];
const text = (html: string): string => html.replace(/<form[\s\S]*?<\/form>/g, "").replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");

describe("P-78 一次检查查到两处改期", () => {
  it("AC-7: 两件待办各一张卡，都问到", async () => {
    const app = boot([{ todo: 1, date: "2026-12-29", time: "14:00" }], { date: "2026-12-22", time: "10:00" });
    await app.check();
    expect(app.asked[0]?.others).toEqual([{ id: SECOND, title: "决赛", date: "2026-12-27", time: "10:00" }]);
    expect(app.cards().map((card) => [card.todoId, card.proposedDate, card.proposedTime, card.status])).toEqual([
      [FIRST, "2026-12-22", "10:00", "shown"], [SECOND, "2026-12-29", "14:00", "shown"],
    ]);
    const shown = articles(await app.board());
    expect(shown.map((html) => /data-todo="([^"]+)"/.exec(html)?.[1])).toEqual([FIRST, SECOND]);
    for (const html of shown) expect(html).toContain("改日期");
  });

  it("AC-7: 关联的那件没改、只有别的那件改了，也问得到；盯的是目标时一样", async () => {
    const app = boot([{ todo: 1, date: "2026-12-29", time: null }], null);
    await app.check();
    expect(app.cards().map((card) => card.todoId)).toEqual([SECOND]);
    const goal = boot([{ todo: 2, date: "2026-12-30", time: null }], null, [first, second], { source: "with_goal", todoId: null, goalId: GOAL_A });
    await goal.check();
    expect(goal.asked[0]?.others?.map((item) => item.id)).toEqual([FIRST, SECOND]);
    expect(goal.cards().map((card) => [card.todoId, card.proposedDate])).toEqual([[SECOND, "2026-12-30"]]);
  });

  it("AC-8: 同一件待办的两个新时间写在同一张卡里，每个都能点开选好的日期；看板算一件", async () => {
    const app = boot([{ todo: 0, date: "2026-12-23", time: "14:00" }], { date: "2026-12-22", time: "10:00" });
    await app.check();
    expect(app.cards()).toHaveLength(2);
    const html = await app.board();
    expect(articles(html)).toHaveLength(1);
    const [card = ""] = articles(html);
    expect(text(card)).toContain("新时间有 2 个：|12月22日 周二 10:00|、|12月23日 周三 14:00|");
    expect(card).toContain('data-moved="有 2 个新时间"');
    expect(card).toContain(`href="/?dialog=date:${FIRST}&amp;d=2026-12-22&amp;t=10:00"`);
    expect(card).toContain(`href="/?dialog=date:${FIRST}&amp;d=2026-12-23&amp;t=14:00"`);
    expect(card.match(/<button/g)?.length).toBe(1);
    expect(card.match(/>改日期</g)?.length).toBe(1);
    expect(html).toContain("1 件要你定");
  });

  it("AC-8: 有脚本时，泡泡上写出两个新时间；点「改日期」，两个都在快捷选项里，点哪个改成哪个", async () => {
    const app = boot([{ todo: 0, date: "2026-12-23", time: "14:00" }], { date: "2026-12-22", time: "10:00" }, [first, { ...second, title: "交表", date: "2026-12-22", goalId: null }]);
    await app.check();
    const html = await app.board();
    expect(html).toContain('data-note="12月22日、12月23日"');
    const page = openPicker(html, "/", app.post);
    const link = page.links().find((one) => one.getAttribute("class") === "btn-primary");
    if (link === undefined) throw new Error("卡片上没有「改日期」");
    page.open(link);
    const quick = () => page.get(".pick-q").querySelectorAll("button").map((node) => [node.textContent, node.getAttribute("aria-pressed")]);
    expect(quick()).toEqual([["12月22日 周二 10:00（和「交表」撞了）", "true"], ["12月23日 周三 14:00", "false"]]);
    page.button("12月23日 周三 14:00").fire("click");
    expect(quick().map((one) => one[1])).toEqual(["false", "true"]);
    await page.ok();
    expect(app.todos().find((todo) => todo.id === FIRST)).toMatchObject({ date: "2026-12-23", time: "14:00" });
    expect(app.cards().map((card) => card.resolution)).toEqual(["changed", "changed"]);
  });

  it("AC-8: 选一个或保持不变，两个一起收起，能一起撤销", async () => {
    const app = boot([{ todo: 0, date: "2026-12-23", time: "14:00" }], { date: "2026-12-22", time: "10:00" });
    await app.check();
    const kept = await app.post(`/suggestions/${app.cards()[1]?.id ?? ""}/keep`);
    expect(app.cards().map((card) => card.resolution)).toEqual(["kept", "kept"]);
    expect(articles(await app.board())).toEqual([]);
    await app.post(`/undo/${/undo=(u_[a-z0-9]+)/.exec(kept)?.[1] ?? ""}`);
    expect(app.cards().map((card) => card.status)).toEqual(["shown", "shown"]);
    await app.post(`/todos/${FIRST}/date`, { date: "2026-12-23", time: "14:00" });
    expect(app.todos().find((todo) => todo.id === FIRST)).toMatchObject({ date: "2026-12-23", time: "14:00" });
    expect(app.cards().map((card) => card.resolution)).toEqual(["changed", "changed"]);
  });

  it("AC-8: 第二天又查到一样的两个，不再问一遍；找上来问的次数只算一次", async () => {
    const app = boot([{ todo: 0, date: "2026-12-23", time: "14:00" }], { date: "2026-12-22", time: "10:00" });
    await app.check();
    await app.check();
    expect(app.cards().map((card) => card.status)).toEqual(["shown", "shown"]);
    const [day] = countDays({ messages: [], events: [], watches: [], suggestions: app.cards(), todos: app.todos() } as unknown as Parameters<typeof countDays>[0], NOW);
    expect(day?.asksTotal).toBe(1);
  });

  it("AC-8: 过去的、和现在一样的、编号对不上的不问；换成新的时间后旧的收起", async () => {
    const app = boot([{ todo: 1, date: "2026-12-27", time: "10:00" }, { todo: 1, date: "2026-12-01", time: null }, { todo: 5, date: "2026-12-29", time: null }], { date: "2026-12-22", time: "10:00" });
    app.store.write("suggestions", suggestionsFileSchema, { version: 1, items: [{
      id: "s_old000000001", userId: CHAT_USER, kind: "time_change", todoId: FIRST, goalId: null, materialId: null, runId: null, headline: "旧的", proposedDate: "2026-12-21", proposedTime: null,
      status: "shown", queuedFor: null, resolution: null, createdAt: NOW.toISOString(), shownAt: NOW.toISOString(), resolvedAt: null,
    }] });
    await app.check();
    expect(app.cards().map((card) => [card.todoId, card.proposedDate, card.status])).toEqual([[FIRST, "2026-12-21", "expired"], [FIRST, "2026-12-22", "shown"]]);
  });

  it("AC-9: 旧格式照样能读；多出来的那几处不写进记录，旧版本读得了", async () => {
    const old = { outcome: "relevant", timeChange: { date: "2026-12-22", time: null }, body: "改期了[s1]" };
    expect(checkOutputSchema.safeParse(old).success).toBe(true);
    expect(checkOutputSchema.safeParse({ ...old, moreChanges: null }).success).toBe(true);
    expect(checkOutputSchema.safeParse({ outcome: "no_change", timeChange: null, body: null, moreChanges: [{ todo: 1, date: "2026-12-22", time: null }] }).success).toBe(false);
    const app = boot([{ todo: 1, date: "2026-12-29", time: "14:00" }], { date: "2026-12-22", time: "10:00" });
    await app.check();
    expect(JSON.stringify(app.store.read("runs", runsFileSchema, EMPTY))).not.toContain("moreChanges");
  });

  it("AC-9: 只有同目标下真有别的待办时才多写几句", () => {
    const input = { query: "赛程", today: "2026-12-16", target: { kind: "todo" as const, title: "资格赛", date: "2026-12-20", time: "10:00" } };
    expect(checkTask(input)).not.toContain("同一个目标");
    expect(checkTask({ ...input, others: [{ id: SECOND, title: "决赛", date: "2026-12-27", time: null }] })).toContain("同一个目标下的其他待办:\n1. 决赛,时间 2026-12-27");
  });

  it("AC-7: 没有目标的待办不带别的待办；做完的、重复的、没日期的、过去的不带", async () => {
    const alone = boot([], null, [{ ...first, goalId: null }, second]);
    await alone.check();
    expect(alone.asked[0]?.others).toBeUndefined();
    const app = boot([], null, [first,
      { ...second, status: "done", doneAt: NOW.toISOString() },
      { ...second, id: THIRD, date: null, time: null },
      { ...second, id: "t_round0000004", date: "2026-12-10" }]);
    await app.check();
    expect(app.asked[0]?.others).toBeUndefined();
    expect(app.store.read("watches", watchesFileSchema, EMPTY).items).toHaveLength(1);
  });
});

describe("P-78 卡上的标题说的是自己的事", () => {
  const titles = async (body: string, more: More, timeChange: { date: string; time: string | null } | null = { date: "2026-12-22", time: "10:00" }): Promise<string[]> => {
    const app = boot(more, timeChange, [first, second], {}, body);
    await app.check();
    return app.cards().map((card) => card.headline);
  };
  it("AC-19: 结论只说了关联的那件时，别的待办写「这件事的时间改了」；说到了它的新日期就用结论", async () => {
    const more = [{ todo: 1, date: "2026-12-29", time: "14:00" }];
    expect(await titles("资格赛改到12月22日10:00[s1]", more)).toEqual(["资格赛改到12月22日10:00", "这件事的时间改了"]);
    expect(await titles("资格赛改到12月22日，决赛改到29日[s1]", more)).toEqual(["资格赛改到12月22日，决赛改到29日", "资格赛改到12月22日，决赛改到29日"]);
    expect(await titles("决赛改到12月29日14:00[s1]", more, null)).toEqual(["决赛改到12月29日14:00"]);
  });
  it("AC-19: 标题只放得下 40 字，新日期写在后面看不到的，也不用那句", async () => {
    const long = `资格赛改到12月22日10:00，${"地点和报到方式不变，".repeat(3)}决赛改到12月29日[s1]`;
    expect((await titles(long, [{ todo: 1, date: "2026-12-29", time: null }]))[1]).toBe("这件事的时间改了");
  });
  it("AC-19: 关联的那件照旧用结论，写没写日期都一样", async () => {
    expect(await titles("资格赛改期了[s1]", [])).toEqual(["资格赛改期了"]);
  });
});

describe("P-78 撞期", () => {
  const busy = (index: number, time: string): Todo => makeTodo({ id: `t_busy000000${String(index)}0`, title: `安排${String(index)}`, date: "2026-12-22", time, goalId: null });

  it("AC-10: 撞上一件写一件，撞上几件写几件", async () => {
    const one = boot([], { date: "2026-12-22", time: "10:00" }, [first, busy(1, "10:30")]);
    await one.check();
    expect(await one.board()).toContain("12月22日 周二 10:00，和「安排1」撞了");
    const three = boot([], { date: "2026-12-22", time: "10:00" }, [first, busy(1, "10:30"), busy(2, "10:10"), busy(3, "09:15"), busy(4, "11:00")]);
    await three.check();
    const html = await three.board();
    expect(html).toContain("12月22日 周二 10:00，和「安排2」等 3 件撞了");
    expect(html).toContain('data-note="和安排2等 3 件撞了"');
  });

  it("AC-10: 一张卡里有两个新时间时，撞上的写在那个时间后面", async () => {
    const app = boot([{ todo: 0, date: "2026-12-23", time: "14:00" }], { date: "2026-12-22", time: "10:00" }, [first, busy(1, "10:30"), busy(2, "10:10")]);
    await app.check();
    expect(text(articles(await app.board())[0] ?? "")).toContain("12月22日 周二 10:00|（和「安排2」等 2 件撞了）、|12月23日 周三 14:00|");
  });
});
