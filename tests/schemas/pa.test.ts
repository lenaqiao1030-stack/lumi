import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { enqueue, timerDedupeKey } from "../../src/pa/index.js";
import { createWorker } from "../../src/pa/worker.js";
import {
  briefingSchema,
  briefingsFileSchema,
  clockFileSchema,
  defaultSettings,
  eventSchema,
  eventsFileSchema,
  goalSchema,
  goalsFileSchema,
  jobSchema,
  jobsFileSchema,
  materialSchema,
  materialsFileSchema,
  memoryFactSchema,
  memoryFileSchema,
  messageSchema,
  messagesFileSchema,
  noticeSchema,
  noticesFileSchema,
  runSchema,
  runsFileSchema,
  settingsFileSchema,
  suggestionSchema,
  suggestionsFileSchema,
  todoSchema,
  todosFileSchema,
  watchSchema,
  watchesFileSchema,
  type Event,
  type EventsFile,
} from "../../src/schemas/index.js";
import { createMemoryStore } from "../../src/store/index.js";

const ISO = "2026-12-10T01:02:03.000Z";
const DATE = "2026-12-10";
const USER = "user_1";
const NOW = new Date(ISO);
const G = "g_aaaaaaaaaaaa";
const T = "t_aaaaaaaaaaaa";
const W = "w_aaaaaaaaaaaa";
const R = "r_aaaaaaaaaaaa";
const M = "m_aaaaaaaaaaaa";
const S = "s_aaaaaaaaaaaa";
const N = "n_aaaaaaaaaaaa";
const C = "c_aaaaaaaaaaaa";
const J = "j_aaaaaaaaaaaa";
const K = "k_aaaaaaaaaaaa";
const U = "u_aaaaaaaaaaaa";
const SOURCE = { id: "s1", url: "https://example.com/a", title: "标题" };
const REPEAT = { everyMinutes: 30 as const, from: "09:00", to: "18:00", days: "weekdays" as const };

const goal = {
  id: G,
  userId: USER,
  title: "学会数据模型",
  deadline: DATE,
  status: "active" as const,
  context: [
    {
      id: K,
      label: "背景",
      text: "正在换数据层",
      sourceMessageId: null,
      updatedAt: ISO,
    },
  ],
  endedAt: null,
  sourceMessageId: null,
  createdAt: ISO,
};

const onceTodo = {
  id: T,
  userId: USER,
  title: "写完 schema",
  kind: "once" as const,
  date: DATE,
  time: "09:30",
  remind: "same_day_0800" as const,
  repeat: null,
  repeatLog: null,
  goalId: G,
  order: 0,
  status: "open" as const,
  doneAt: null,
  deletedAt: null,
  lastTouchedAt: ISO,
  trimAsked: false,
  sourceMessageId: null,
  createdAt: ISO,
};

const repeatTodo = {
  ...onceTodo,
  id: "t_bbbbbbbbbbbb",
  kind: "repeat" as const,
  date: null,
  time: null,
  remind: "none" as const,
  repeat: REPEAT,
  repeatLog: { date: DATE, count: 0 },
  goalId: null,
};

const watch = {
  id: W,
  userId: USER,
  query: "数据模型",
  source: "explicit" as const,
  todoId: null,
  goalId: null,
  reason: null,
  until: DATE,
  nextCheckAt: ISO,
  status: "active" as const,
  endReason: null,
  endedAt: null,
  createdAt: ISO,
};

const run = {
  id: R,
  userId: USER,
  watchId: W,
  scheduledFor: ISO,
  status: "ok" as const,
  outcome: "relevant" as const,
  timeChange: { date: DATE, time: "10:00" },
  body: "有相关更新",
  sources: [SOURCE],
  retryOf: null,
  jobId: null,
  createdAt: ISO,
};

const briefMaterial = {
  id: M,
  userId: USER,
  todoId: T,
  goalId: null,
  type: "brief" as const,
  title: "近期情况",
  content: {
    type: "brief" as const,
    recent: [{ text: "有进展", sourceIds: ["s1"], needsDecision: false }],
    questions: [{ text: "要不要改期" }],
  },
  sources: [SOURCE],
  updatedAt: ISO,
  createdAt: ISO,
};

const suggestion = {
  id: S,
  userId: USER,
  kind: "ready" as const,
  todoId: T,
  goalId: null,
  materialId: M,
  runId: null,
  headline: "资料已备好",
  proposedDate: null,
  proposedTime: null,
  status: "shown" as const,
  queuedFor: null,
  resolution: null,
  createdAt: ISO,
  shownAt: ISO,
  resolvedAt: null,
};

const notice = {
  id: N,
  userId: USER,
  kind: "remind" as const,
  todoId: T,
  scheduledFor: ISO,
  title: "该写 schema 了",
  createdAt: ISO,
  dismissedAt: null,
};

const message = {
  id: C,
  userId: USER,
  role: "user" as const,
  text: "帮我记一下",
  context: null,
  card: null,
  jobId: null,
  createdAt: ISO,
};

const messageWithCard = {
  ...message,
  id: "c_bbbbbbbbbbbb",
  role: "lumi" as const,
  context: { kind: "todo" as const, id: T },
  card: { kind: "待办", status: "pending" as const, data: { title: "写完" }, resultIds: [T] },
};

const job = {
  id: J,
  userId: USER,
  kind: "check" as const,
  status: "running" as const,
  progress: { stage: "search" as const, pagesRead: 0 },
  messageId: null,
  targetId: W,
  attempt: 1 as const,
  startedAt: ISO,
  endedAt: null,
  tokens: 0,
};

const fact = {
  id: "m1",
  userId: USER,
  text: "在做 Lumi",
  kind: "fact" as const,
  source: { messageId: null, at: ISO },
  createdAt: ISO,
  updatedAt: ISO,
};

function emptyEvents(): EventsFile {
  return { version: 1, items: [] };
}

function omitUserId(value: { userId: string }): Record<string, unknown> {
  const { userId, ...rest } = value;
  void userId;
  return rest;
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) found.push(...sourceFiles(path));
    else if (entry.endsWith(".ts")) found.push(path);
  }
  return found;
}

describe("pa schemas", () => {
  it("AC-2: 每种业务对象接受合法样例,拒绝缺少 userId 或带多余键", () => {
    const achieved = { ...goal, status: "achieved" as const, endedAt: ISO };
    const endedWatch = {
      ...watch,
      status: "ended" as const,
      endReason: "stopped" as const,
      endedAt: ISO,
    };
    const failedRun = { ...run, status: "failed" as const, outcome: null, body: null, timeChange: null };
    const listMaterial = {
      ...briefMaterial,
      id: "m_bbbbbbbbbbbb",
      todoId: null,
      goalId: G,
      type: "list" as const,
      content: {
        type: "list" as const,
        items: [{ title: "一篇报道", meta: "上午", sourceId: "s1" }],
      },
    };
    const queued = { ...suggestion, status: "queued" as const, queuedFor: DATE, shownAt: null };
    const resolved = {
      ...suggestion,
      id: "s_bbbbbbbbbbbb",
      status: "resolved" as const,
      resolution: "viewed" as const,
      resolvedAt: ISO,
    };
    const memoryFile = { version: 1 as const, nextFactNumber: 2, aboutYou: { text: "", savedAt: null }, items: [fact] };
    const settings = defaultSettings();
    const briefing = {
      id: "b_2026-12-10_ab12",
      userId: USER,
      date: DATE,
      reportId: "report_1",
      digestNoticeIds: [],
      askNoticeIds: [],
      createdAt: ISO,
    };

    const samples: Array<[string, { safeParse: (value: unknown) => { success: boolean } }, unknown]> = [
      ["goal", goalSchema, goal],
      ["achieved", goalSchema, achieved],
      ["todo", todoSchema, onceTodo],
      ["repeat", todoSchema, repeatTodo],
      ["watch", watchSchema, watch],
      ["ended", watchSchema, endedWatch],
      ["run", runSchema, run],
      ["failed-run", runSchema, failedRun],
      ["brief", materialSchema, briefMaterial],
      ["list", materialSchema, listMaterial],
      ["suggestion", suggestionSchema, suggestion],
      ["queued", suggestionSchema, queued],
      ["resolved", suggestionSchema, resolved],
      ["notice", noticeSchema, notice],
      ["message", messageSchema, message],
      ["message-card", messageSchema, messageWithCard],
      ["job", jobSchema, job],
      ["fact", memoryFactSchema, fact],
    ];
    for (const [name, schema, sample] of samples) {
      expect(schema.safeParse(sample).success, name).toBe(true);
    }
    expect(goalSchema.safeParse({ ...goal, title: "字".repeat(40) }).success).toBe(true);
    expect(goalSchema.safeParse({ ...goal, title: "👍".repeat(40) }).success).toBe(true);
    expect(goalSchema.safeParse({ ...goal, title: "字".repeat(41) }).success).toBe(false);
    expect(goalSchema.safeParse({ ...goal, title: "👍".repeat(41) }).success).toBe(false);

    const owned = samples.filter((entry) => {
      const sample = entry[2];
      return typeof sample === "object" && sample !== null && "userId" in sample;
    });
    for (const [name, schema, sample] of owned) {
      const record = sample as { userId: string };
      expect(schema.safeParse(omitUserId(record)).success, `${name} userId`).toBe(false);
      expect(schema.safeParse({ ...record, extra: 1 }).success, `${name} extra`).toBe(false);
    }

    expect(memoryFileSchema.safeParse(memoryFile).success).toBe(true);
    expect(suggestionSchema.safeParse({ ...queued, queuedFor: null }).success).toBe(false);
    expect(suggestionSchema.safeParse({ ...resolved, resolution: null }).success).toBe(false);
    expect(runSchema.safeParse({ ...failedRun, outcome: "weak" }).success).toBe(false);
    expect(settingsFileSchema.safeParse(settings).success).toBe(true);
    expect(settings.briefing).toEqual({ domain: "ai", time: "08:00", interests: "", relatedFirst: true });
    expect(settings.onboardedAt).toBeNull();
    expect(briefingSchema.safeParse(briefing).success).toBe(true);
    expect(clockFileSchema.safeParse({ version: 1, offsetMs: 0 }).success).toBe(true);
    expect(goalsFileSchema.safeParse({ version: 1, items: [goal] }).success).toBe(true);
    expect(todosFileSchema.safeParse({ version: 1, items: [onceTodo, repeatTodo] }).success).toBe(true);
    expect(watchesFileSchema.safeParse({ version: 1, items: [watch] }).success).toBe(true);
    expect(runsFileSchema.safeParse({ version: 1, items: [run] }).success).toBe(true);
    expect(materialsFileSchema.safeParse({ version: 1, items: [briefMaterial] }).success).toBe(true);
    expect(suggestionsFileSchema.safeParse({ version: 1, items: [suggestion] }).success).toBe(true);
    expect(noticesFileSchema.safeParse({ version: 1, items: [notice] }).success).toBe(true);
    expect(messagesFileSchema.safeParse({ version: 1, items: [message] }).success).toBe(true);
    expect(jobsFileSchema.safeParse({ version: 1, items: [job] }).success).toBe(true);
    expect(goalsFileSchema.safeParse({ version: 1, items: [goal], extra: 1 }).success).toBe(false);
  });

  it("AC-3: 待办违反 once、缺日期、repeat 带日期、done 缺 doneAt,或 from 不早于 to 时被拒绝", () => {
    expect(todoSchema.safeParse({ ...onceTodo, repeat: REPEAT }).success).toBe(false);
    expect(todoSchema.safeParse({ ...onceTodo, repeatLog: { date: DATE, count: 1 } }).success).toBe(false);
    expect(todoSchema.safeParse({ ...repeatTodo, remind: "hour_before" }).success).toBe(false);
    expect(todoSchema.safeParse({ ...onceTodo, date: null, time: "09:30" }).success).toBe(false);
    expect(todoSchema.safeParse({ ...repeatTodo, date: DATE }).success).toBe(false);
    expect(todoSchema.safeParse({ ...onceTodo, status: "done", doneAt: null }).success).toBe(false);
    expect(todoSchema.safeParse({ ...onceTodo, status: "deleted", deletedAt: null }).success).toBe(false);
    expect(
      todoSchema.safeParse({ ...repeatTodo, repeat: { ...REPEAT, from: "18:00", to: "09:00" } }).success,
    ).toBe(false);
    expect(
      todoSchema.safeParse({ ...repeatTodo, repeat: { ...REPEAT, from: "09:00", to: "09:00" } }).success,
    ).toBe(false);
  });

  it("AC-4: 追踪同时挂两边、with_todo 缺待办、auto 缺原因、explicit 带原因、ended 缺 endReason 时被拒绝", () => {
    expect(watchSchema.safeParse({ ...watch, todoId: T, goalId: G }).success).toBe(false);
    expect(watchSchema.safeParse({ ...watch, source: "with_todo", todoId: null }).success).toBe(false);
    expect(watchSchema.safeParse({ ...watch, source: "auto", reason: null }).success).toBe(false);
    expect(watchSchema.safeParse({ ...watch, reason: "想自己看" }).success).toBe(false);
    expect(watchSchema.safeParse({ ...watch, status: "ended", endReason: null, endedAt: ISO }).success).toBe(false);
  });

  it("AC-5: 资料的待办与目标必须恰好一个,content.type 必须一致,brief 的 recent 与 notes 不能同时为空", () => {
    expect(materialSchema.safeParse({ ...briefMaterial, todoId: null, goalId: null }).success).toBe(false);
    expect(materialSchema.safeParse({ ...briefMaterial, todoId: T, goalId: G }).success).toBe(false);
    expect(
      materialSchema.safeParse({ ...briefMaterial, type: "brief", content: { type: "list", items: [] } }).success,
    ).toBe(false);
    expect(
      materialSchema.safeParse({
        ...briefMaterial,
        content: { type: "brief", recent: [], questions: [], notes: [] },
      }).success,
    ).toBe(false);
    expect(
      materialSchema.safeParse({
        ...briefMaterial,
        content: {
          type: "brief",
          recent: [],
          questions: [],
          notes: [{ text: "补充一句", sourceIds: ["s1"] }],
        },
      }).success,
    ).toBe(true);
  });

  it("AC-6: 目标 active 不能带 endedAt,结束时必须带 endedAt,context 标签超过 6 字被拒绝", () => {
    expect(goalSchema.safeParse({ ...goal, status: "active", endedAt: ISO }).success).toBe(false);
    expect(goalSchema.safeParse({ ...goal, status: "achieved", endedAt: null }).success).toBe(false);
    const entry = goal.context[0];
    expect(entry).toBeDefined();
    expect(
      goalSchema.safeParse({
        ...goal,
        context: [{ ...entry, label: "👍".repeat(6) }],
      }).success,
    ).toBe(true);
    expect(
      goalSchema.safeParse({
        ...goal,
        context: [{ ...entry, label: "👍".repeat(7) }],
      }).success,
    ).toBe(false);
    expect(
      goalSchema.safeParse({
        ...goal,
        context: [{ ...entry, label: "一二三四五六七" }],
      }).success,
    ).toBe(false);
  });

  it("P-19: memory_edit 支持 set_markdown 全文保存", () => {
    const body = "# 关于你\n\n保存\n\n# Lumi 记下的\n\n";
    const result = enqueue(
      emptyEvents(),
      {
        userId: USER,
        type: "memory_edit",
        payload: { action: "set_markdown", text: body },
      } as unknown as Parameters<typeof enqueue>[1],
      NOW,
      () => 0,
    );
    expect(result.created).toBe(true);
    expect(eventSchema.safeParse(result.event).success).toBe(true);
    const tooLong = "x".repeat(65537);
    expect(() =>
      enqueue(
        emptyEvents(),
        {
          userId: USER,
          type: "memory_edit",
          payload: { action: "set_markdown", text: tooLong },
        } as unknown as Parameters<typeof enqueue>[1],
        NOW,
      ),
    ).toThrow(ZodError);
  });

  it("AC-7: 每种事件都能入队;空 fields 与已删除的五种事件类型被拒绝", () => {
    const accepted: Array<[Event["type"], Event["payload"]]> = [
      ["chat_send", { text: "你好", context: null }],
      ["chat_send", { text: "看看这个", context: { kind: "todo", id: T } }],
      [
        "card_confirm",
        {
          messageId: C,
          edits: { title: "改期", date: null, time: null, remind: "none", query: "关键词", until: null },
        },
      ],
      ["card_confirm", { messageId: C, edits: null }],
      ["card_decline", { messageId: C }],
      ["todo_done", { todoId: T, undoId: U }],
      ["todo_delete", { todoId: T, undoId: null }],
      ["todo_undo", { todoId: T }],
      ["repeat_tick", { todoId: T, noticeId: N }],
      ["todo_edit", { todoId: T, fields: { title: "新标题" } }],
      ["todo_reorder", { todoId: T, toIndex: 0 }],
      ["date_change", { target: { kind: "todo", id: T }, date: DATE, time: null }],
      ["date_change", { target: { kind: "goal", id: G }, date: DATE, time: "09:00" }],
      ["goal_edit", { goalId: G, fields: { title: "新目标" } }],
      ["goal_achieve", { goalId: G }],
      ["goal_abandon", { goalId: G }],
      ["suggestion_act", { suggestionId: S, action: "keep" }],
      ["watch_stop", { watchId: W, undoId: U }],
      ["watch_remove", { watchId: W, undoId: null }],
      ["notice_dismiss", { noticeId: N }],
      ["undo", { undoId: U }],
      ["memory_edit", { action: "set_about", text: "" }],
      ["memory_edit", { action: "delete_fact", factId: "m1" }],
      ["settings_save", { briefing: { time: "08:00", interests: "", relatedFirst: true } }],
      ["generate_briefing", {}],
      ["clock", { action: "plus_day" }],
      ["clock", { action: "next_due" }],
      ["clock", { action: "reset" }],
      ["timer_due", { kind: "watch", targetId: W, scheduledFor: ISO }],
      ["timer_due", { kind: "briefing", targetId: null, scheduledFor: ISO }],
      ["job_progress", { jobId: J, stage: "search", pagesRead: 0 }],
      ["job_done", { job: "briefing", reportId: "report_1" }],
      ["job_done", { job: "briefing", reportId: null, error: "失败" }],
      ["job_done", { job: "chat", jobId: J, ok: true, result: { note: "ok" }, error: null }],
      ["job_done", { job: "check", jobId: J, ok: false, result: null, error: "没找到" }],
      ["job_done", { job: "material", jobId: J, ok: true, result: {}, error: "" }],
    ];
    for (const [type, payload] of accepted) {
      const result = enqueue(emptyEvents(), { userId: USER, type, payload }, NOW, () => 0);
      expect(result.created, type).toBe(true);
      expect(eventSchema.safeParse(result.event).success, type).toBe(true);
    }

    expect(() =>
      enqueue(emptyEvents(), { userId: USER, type: "todo_edit", payload: { todoId: T, fields: {} } }, NOW),
    ).toThrow(ZodError);
    expect(() =>
      enqueue(emptyEvents(), { userId: USER, type: "goal_edit", payload: { goalId: G, fields: {} } }, NOW),
    ).toThrow(ZodError);

    const removed = ["delegate_card", "delegate_text", "confirm", "reject", "not_interested"];
    for (const type of removed) {
      expect(
        eventSchema.safeParse({
          id: "e_aaaaaaaaaaaa",
          userId: USER,
          dedupeKey: null,
          status: "pending",
          createdAt: ISO,
          processedAt: null,
          type,
          payload: {},
        }).success,
        type,
      ).toBe(false);
    }
    expect(
      eventSchema.safeParse({
        id: "e_aaaaaaaaaaaa",
        userId: USER,
        dedupeKey: null,
        status: "pending",
        createdAt: ISO,
        processedAt: null,
        type: "job_done",
        payload: { job: "followup", taskId: T, runId: R },
      }).success,
    ).toBe(false);
  });

  it("AC-8: timerDedupeKey 固定格式,同一个键连续入队只保留一条", () => {
    const scheduledFor = "2026-12-14T01:00:00.000Z";
    const key = timerDedupeKey("watch", "w_aaaaaaaaaaaa", scheduledFor);
    expect(key).toBe("timer:watch:w_aaaaaaaaaaaa:2026-12-14T01:00:00.000Z");
    expect(timerDedupeKey("briefing", null, scheduledFor)).toBe(`timer:briefing:-:${scheduledFor}`);

    const input = {
      userId: USER,
      type: "timer_due" as const,
      payload: { kind: "watch" as const, targetId: "w_aaaaaaaaaaaa", scheduledFor },
      dedupeKey: key,
    };
    const first = enqueue(emptyEvents(), input, NOW, () => 0);
    const second = enqueue(first.file, input, new Date(NOW.getTime() + 60_000), () => 0);
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.file.items).toHaveLength(1);
    expect(second.event.id).toBe(first.event.id);
    expect(second.file).toBe(first.file);
  });

  it("AC-12: 任务模块已删除,全仓库不再引用旧任务 schema", () => {
    const taskModule = ["src/pa", ["tasks", "ts"].join(".")].join("/");
    expect(statSync(taskModule, { throwIfNoEntry: false })?.isFile()).toBeFalsy();
    const banned = [["task", "Schema"].join(""), ["tasks", "FileSchema"].join(""), ["pa", "/tasks"].join("")];
    const files = [...sourceFiles("src"), ...sourceFiles("tests")];
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const name of banned) {
        expect(text, file).not.toContain(name);
      }
    }
  });

  it("AC-13: generate_briefing 与 briefing 的 job_done 仍会写入早报", async () => {
    const store = createMemoryStore();
    const job = deferred<{ reportId: string | null }>();
    const worker = createWorker({
      store,
      clock: { now: () => NOW },
      userId: USER,
      random: () => 0,
      runBriefingJob: () => job.promise,
    });
    const seeded = enqueue(emptyEvents(), { userId: USER, type: "generate_briefing", payload: {} }, NOW, () => 0);
    store.write("events", eventsFileSchema, seeded.file);
    await worker.runOnce();
    job.resolve({ reportId: "2026-12-10-ai" });
    await flushMicrotasks();
    await worker.runOnce();
    const events = store.read("events", eventsFileSchema, emptyEvents());
    expect(events.items.some((item) => item.type === "job_done" && item.status === "pending")).toBe(true);
    await worker.runOnce();
    const briefings = store.read("briefings", briefingsFileSchema, { version: 1, items: [] });
    expect(briefings.items).toHaveLength(1);
    expect(briefings.items[0]?.reportId).toBe("2026-12-10-ai");
    expect(briefings.items[0]?.digestNoticeIds).toEqual([]);
    expect(briefings.items[0]?.askNoticeIds).toEqual([]);
  });
});
