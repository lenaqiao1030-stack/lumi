import { describe, expect, it } from "vitest";
import { cardSchema, dateSchema, idSchema, reportSchema, sourceSchema, taskKindSchema } from "../../src/schemas/report.js";
import {
  briefingSchema,
  briefingsFileSchema,
  clockFileSchema,
  clockStateSchema,
  eventSchema,
  eventsFileSchema,
  memoryFactSchema,
  memoryFileSchema,
  noticeSchema,
  noticesFileSchema,
  paKindSchema,
  runSchema,
  runsFileSchema,
  taskSchema,
  tasksFileSchema,
} from "../../src/schemas/index.js";

const ISO = "2026-12-10T01:02:03.000Z";
const TASK_ID = "t_abc123def456";
const RUN_ID = "r_abc123def456";
const EVENT_ID = "e_abc123def456";
const NOTICE_ID = "n_abc123def456";
const CARD = { reportId: "report_1", cardId: "card_1" };

const trackTask = {
  id: TASK_ID,
  userId: "user_1",
  kind: "track" as const,
  label: "追踪模型发布",
  query: "新模型",
  origin: { kind: "text" as const, text: "帮我盯着新模型" },
  status: "proposed" as const,
  nextCheckAt: ISO,
  checksLeft: 5,
  createdAt: ISO,
  confirmedAt: null,
  closedAt: null,
};

const run = {
  id: RUN_ID,
  userId: "user_1",
  taskId: TASK_ID,
  scheduledFor: ISO,
  status: "ok" as const,
  outcome: "progress" as const,
  body: "有新进展",
  urgent: false,
  sources: [{ id: "s1", url: "https://example.com/a", title: "标题" }],
  startedAt: ISO,
  finishedAt: ISO,
};

const delegateText = {
  id: EVENT_ID,
  userId: "user_1",
  dedupeKey: null,
  status: "pending" as const,
  createdAt: ISO,
  processedAt: null,
  type: "delegate_text" as const,
  payload: { text: "记住这件事" },
};

function eventOf(type: string, payload: unknown) {
  return { ...delegateText, type, payload };
}

describe("pa schemas", () => {
  it("AC-1: 每个 schema 接受一份合法样例", () => {
    expect(taskSchema.safeParse(trackTask).success).toBe(true);
    expect(
      taskSchema.safeParse({
        ...trackTask,
        kind: "remind",
        query: "",
        checksLeft: 1,
        origin: { kind: "card", card: CARD, taskIndex: 1 },
      }).success,
    ).toBe(true);
    expect(taskSchema.safeParse({ ...trackTask, label: "字".repeat(40) }).success).toBe(true);
    expect(taskSchema.safeParse({ ...trackTask, label: "👍".repeat(40) }).success).toBe(true);
    expect(runSchema.safeParse(run).success).toBe(true);
    expect(runSchema.safeParse({ ...run, outcome: null, body: null, sources: [] }).success).toBe(true);

    const payloads: Array<[string, unknown]> = [
      ["delegate_card", { card: CARD, taskIndex: 0 }],
      ["delegate_text", { text: "跟进" }],
      ["confirm", { taskId: TASK_ID, checkDate: "2026-12-11" }],
      ["confirm", { taskId: TASK_ID }],
      ["reject", { taskId: TASK_ID }],
      ["timer_due", { taskId: TASK_ID, scheduledFor: ISO }],
      ["job_done", { job: "briefing", reportId: "report_1" }],
      ["job_done", { job: "briefing", reportId: null, error: "失败" }],
      ["job_done", { job: "followup", taskId: TASK_ID, runId: RUN_ID }],
      ["generate_briefing", {}],
      ["not_interested", { card: CARD }],
      ["memory_edit", { action: "set_profile", text: "做 AI 产品" }],
      ["memory_edit", { action: "set_profile", text: "" }],
      ["memory_edit", { action: "delete_fact", factId: "m12" }],
      ["notice_dismiss", { noticeId: NOTICE_ID }],
      ["clock", { action: "plus_day" }],
      ["clock", { action: "next_due" }],
      ["clock", { action: "reset" }],
    ];
    for (const [type, payload] of payloads) {
      expect(eventSchema.safeParse(eventOf(type, payload)).success, type).toBe(true);
    }

    const notice = {
      id: NOTICE_ID,
      userId: "user_1",
      origin: { kind: "task" as const, taskId: TASK_ID },
      route: "digest" as const,
      title: "有进展",
      body: "发布会提前了",
      createdAt: ISO,
      briefingId: null,
      dismissedAt: null,
    };
    expect(noticeSchema.safeParse(notice).success).toBe(true);
    expect(
      noticeSchema.safeParse({
        ...notice,
        origin: { kind: "run", taskId: TASK_ID, runId: RUN_ID },
        briefingId: "briefing",
        dismissedAt: ISO,
      }).success,
    ).toBe(true);

    const briefing = {
      id: "b_2026-12-10_ab12",
      userId: "user_1",
      date: "2026-12-10",
      reportId: "report_1",
      digestNoticeIds: [NOTICE_ID],
      askNoticeIds: [],
      createdAt: ISO,
    };
    expect(briefingSchema.safeParse(briefing).success).toBe(true);
    expect(briefingSchema.safeParse({ ...briefing, reportId: null }).success).toBe(true);

    const fact = {
      id: "m1",
      userId: "user_1",
      text: "在做 AI 产品",
      source: { kind: "user" as const },
      createdAt: ISO,
    };
    expect(memoryFactSchema.safeParse(fact).success).toBe(true);
    expect(memoryFactSchema.safeParse({ ...fact, id: "m10", source: { kind: "feedback", card: CARD } }).success).toBe(true);
    expect(memoryFactSchema.safeParse({ ...fact, source: { kind: "task", taskId: TASK_ID } }).success).toBe(true);
    expect(clockStateSchema.safeParse({ offsetMs: -5 }).success).toBe(true);

    expect(tasksFileSchema.safeParse({ version: 1, items: [trackTask] }).success).toBe(true);
    expect(runsFileSchema.safeParse({ version: 1, items: [run] }).success).toBe(true);
    expect(eventsFileSchema.safeParse({ version: 1, items: [delegateText] }).success).toBe(true);
    expect(noticesFileSchema.safeParse({ version: 1, items: [notice] }).success).toBe(true);
    expect(briefingsFileSchema.safeParse({ version: 1, items: [briefing] }).success).toBe(true);
    expect(memoryFileSchema.safeParse({ version: 1, nextFactNumber: 1, items: [fact] }).success).toBe(true);
    expect(clockFileSchema.safeParse({ version: 1, offsetMs: 0 }).success).toBe(true);
    expect(paKindSchema.safeParse("track").success).toBe(true);
    expect(paKindSchema.safeParse("digest").success).toBe(false);
  });

  it("AC-1: 多余字段、错误 id、过长 label、空 query、非 ISO 时间、payload 不匹配都报错", () => {
    expect(taskSchema.safeParse({ ...trackTask, extra: 1 }).success).toBe(false);
    expect(taskSchema.safeParse({ ...trackTask, id: "r_abc123def456" }).success).toBe(false);
    expect(taskSchema.safeParse({ ...trackTask, id: "T_abc123def456" }).success).toBe(false);
    expect(taskSchema.safeParse({ ...trackTask, label: "字".repeat(41) }).success).toBe(false);
    expect(taskSchema.safeParse({ ...trackTask, label: "👍".repeat(41) }).success).toBe(false);
    expect(taskSchema.safeParse({ ...trackTask, query: "" }).success).toBe(false);
    expect(taskSchema.safeParse({ ...trackTask, createdAt: "2026-12-10T01:02:03Z" }).success).toBe(false);
    expect(taskSchema.safeParse({ ...trackTask, createdAt: "not-a-date" }).success).toBe(false);
    expect(eventSchema.safeParse(eventOf("reject", { text: "记住这件事" })).success).toBe(false);
    expect(eventSchema.safeParse(eventOf("delegate_card", { text: "记住这件事" })).success).toBe(false);
    expect(eventSchema.safeParse({ ...delegateText, extra: true }).success).toBe(false);
    expect(tasksFileSchema.safeParse({ version: 1, items: [trackTask], extra: 1 }).success).toBe(false);
  });

  it("AC-2: report.ts 新增导出与原定义是同一对象", () => {
    expect(sourceSchema.shape.id).toBe(idSchema);
    expect(cardSchema.shape.id).toBe(idSchema);
    expect(reportSchema.shape.date).toBe(dateSchema);
    expect(cardSchema.shape.suggestedTasks.unwrap().element.shape.kind).toBe(taskKindSchema);
    expect(taskKindSchema.options).toEqual(["remind", "digest", "track", "research", "todo"]);
  });
});
