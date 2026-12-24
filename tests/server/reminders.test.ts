import { afterEach, describe, expect, it } from "vitest";
import { COPY } from "../../src/server/copy.js";
import { noticeSchema, noticesFileSchema, todoSchema, todosFileSchema, type Todo } from "../../src/schemas/index.js";
import {
  createHarness,
  FIXED_CSRF,
  getRequest,
  originHeader,
  postForm,
} from "./helpers/harness.js";

const ISO = "2026-12-01T00:00:00.000Z";
const running: { stop(): void }[] = [];

afterEach(() => {
  for (const worker of running) worker.stop();
  running.length = 0;
});

function stamp(hour: number, day = 3): string {
  return new Date(2026, 11, day, hour, 0, 0, 0).toISOString();
}

function notice(id: string, fields: { title: string; kind: "remind" | "repeat"; hour: number; day?: number; dismissed?: boolean; userId?: string; todoId?: string }) {
  return noticeSchema.parse({
    id,
    userId: fields.userId ?? "me",
    kind: fields.kind,
    todoId: fields.todoId ?? "t_boardtodo001",
    scheduledFor: stamp(fields.hour, fields.day),
    title: fields.title,
    createdAt: stamp(fields.hour, fields.day),
    dismissedAt: fields.dismissed === true ? stamp(fields.hour, fields.day) : null,
  });
}

function repeatTodo(): Todo {
  return todoSchema.parse({
    id: "t_boardtodo001",
    userId: "me",
    title: "起来活动、喝水",
    kind: "repeat",
    date: null,
    time: null,
    remind: "none",
    repeat: { everyMinutes: 60, from: "09:00", to: "18:00", days: "weekdays" },
    repeatLog: null,
    goalId: null,
    order: 1,
    status: "open",
    doneAt: null,
    deletedAt: null,
    lastTouchedAt: ISO,
    trimAsked: false,
    sourceMessageId: null,
    createdAt: ISO,
  });
}

function nonceFor(html: string, action: string): string {
  const forms = html.split("<form ");
  const form = forms.find((item) => item.includes(`action="${action}"`));
  const nonce = form === undefined ? undefined : /name="nonce" value="([^"]+)"/.exec(form)?.[1];
  if (nonce === undefined) throw new Error(`没有找到表单 ${action}`);
  return nonce;
}

describe("提醒条与演示按钮", () => {
  it("AC-9: 看板提醒条只显示今天未关闭的提醒,先摆 3 条,其余的写明还有几条;repeat 有完成这次,remind 没有;关闭后不再显示;没有提醒时不出现提醒条", async () => {
    const empty = createHarness();
    const bare = await empty.handler(getRequest("/", {}, empty.port));
    expect(bare.body).not.toContain('class="reminders"');

    const harness = createHarness();
    harness.worker.start();
    running.push(harness.worker);
    harness.store.write("todos", todosFileSchema, { version: 1, items: [repeatTodo()] });
    harness.store.write("notices", noticesFileSchema, {
      version: 1,
      items: [
        notice("n_oldtoday0001", { title: "最早的一条", kind: "remind", hour: 8 }),
        notice("n_remind000001", { title: "面试提醒", kind: "remind", hour: 9 }),
        notice("n_repeat000001", { title: "该做「起来活动、喝水」了", kind: "repeat", hour: 10 }),
        notice("n_newest000001", { title: "最新的一条", kind: "remind", hour: 11 }),
        notice("n_dismiss00001", { title: "已经关掉", kind: "remind", hour: 12, dismissed: true }),
        notice("n_yesterday001", { title: "昨天的提醒", kind: "remind", hour: 11, day: 2 }),
        notice("n_otheruser001", { title: "别人的提醒", kind: "remind", hour: 11, userId: "other" }),
      ],
    });
    const page = await harness.handler(getRequest("/", {}, harness.port));
    expect(page.body).toContain('class="reminders"');
    expect(page.body).toContain("最新的一条");
    expect(page.body).toContain("该做「起来活动、喝水」了");
    expect(page.body).toContain("面试提醒");
    expect(page.body).toMatch(/<summary>还有 1 条<\/summary><div class="reminder">.*最早的一条/);
    expect(page.body).not.toContain("已经关掉");
    expect(page.body).not.toContain("昨天的提醒");
    expect(page.body).not.toContain("别人的提醒");
    const repeatAt = page.body.indexOf("该做「起来活动、喝水」了");
    const remindAt = page.body.indexOf("面试提醒");
    expect(page.body.slice(repeatAt, remindAt)).toContain(COPY.remindDone);
    expect(page.body.slice(remindAt, page.body.indexOf("</section>", remindAt))).not.toContain(COPY.remindDone);
    expect(page.body).toContain('aria-label="关闭提醒"');
    const detail = await harness.handler(getRequest("/todos/t_boardtodo001", {}, harness.port));
    expect(detail.body).not.toContain('class="reminders"');

    const dismiss = "/notices/n_newest000001/dismiss";
    const sent = await harness.handler(
      postForm(
        dismiss,
        { csrf: FIXED_CSRF, nonce: nonceFor(page.body, dismiss), ret: "/" },
        { origin: originHeader(harness.port) },
        harness.port,
      ),
    );
    expect(sent.status).toBe(303);
    const again = await harness.handler(getRequest("/", {}, harness.port));
    expect(again.body).not.toContain("最新的一条");
    expect(again.body).toContain("最早的一条");
  });

  it("AC-8: 看板「完成这次」让重复待办进度从 0/9 变成 1/9", async () => {
    const harness = createHarness();
    harness.worker.start();
    running.push(harness.worker);
    harness.store.write("todos", todosFileSchema, { version: 1, items: [repeatTodo()] });
    harness.store.write("notices", noticesFileSchema, {
      version: 1,
      items: [notice("n_tickboard001", { title: "该做「起来活动、喝水」了", kind: "repeat", hour: 10 })],
    });
    const page = await harness.handler(getRequest("/", {}, harness.port));
    expect(page.body).toContain(">0/9<");
    const action = "/todos/t_boardtodo001/tick";
    const sent = await harness.handler(
      postForm(
        action,
        {
          csrf: FIXED_CSRF,
          nonce: nonceFor(page.body, action),
          ret: "/",
          noticeId: "n_tickboard001",
        },
        { origin: originHeader(harness.port) },
        harness.port,
      ),
    );
    expect(sent.status).toBe(303);
    const again = await harness.handler(getRequest("/", {}, harness.port));
    expect(again.body).toContain(">1/9<");
    expect(again.body).not.toContain("该做「起来活动、喝水」了");
  });

  it("AC-13: /demo 有四个按钮;看板、追踪、关于页没有这些按钮,也没有「演示」二字", async () => {
    const harness = createHarness();
    const labels = [COPY.demoPlusDay, COPY.demoNextDue, COPY.demoReset, COPY.demoGenerate];
    const demo = await harness.handler(getRequest("/demo", {}, harness.port));
    let cursor = 0;
    for (const label of labels) {
      const at = demo.body.indexOf(label);
      expect(at).toBeGreaterThan(cursor);
      cursor = at;
    }
    expect(demo.body).toContain('action="/clock"');
    expect(demo.body).toContain('name="action" value="plus_day"');
    expect(demo.body).toContain('name="action" value="next_due"');
    expect(demo.body).toContain('name="action" value="reset"');
    for (const path of ["/", "/watches", "/about"]) {
      const page = await harness.handler(getRequest(path, {}, harness.port));
      expect(page.body).not.toContain("演示");
      for (const label of labels) expect(page.body).not.toContain(label);
    }
    const runningJob = createHarness({ briefingJob: { running: true, startedAt: "2026-12-03T00:00:00.000Z" } });
    const busy = await runningJob.handler(getRequest("/demo", {}, runningJob.port));
    expect(busy.body).toContain(COPY.demoPlusDay);
    expect(busy.body).not.toContain(COPY.demoGenerate);
  });
});
