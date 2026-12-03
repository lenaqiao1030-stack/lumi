import { z } from "zod";
import { dateSchema, idSchema, sourceSchema, taskKindSchema, userIdSchema } from "./report.js";

function textOf(min: number, max: number) {
  return z.string().refine((value) => {
    const length = Array.from(value).length;
    return length >= min && length <= max;
  }, `字数须在 ${min} 到 ${max}`);
}

function isUtcIso(value: string): boolean {
  const parsed = new Date(value);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString() === value;
}

const isoSchema = z.string().refine(isUtcIso, "必须是 UTC ISO 时间");
const taskIdSchema = z.string().regex(/^t_[a-z0-9]{12}$/);
const runIdSchema = z.string().regex(/^r_[a-z0-9]{12}$/);
const eventIdSchema = z.string().regex(/^e_[a-z0-9]{12}$/);
const noticeIdSchema = z.string().regex(/^n_[a-z0-9]{12}$/);
const memoryFactIdSchema = z.string().regex(/^m[1-9]\d*$/);
const offsetMsSchema = z.number().int();

export const cardRefSchema = z.strictObject({
  reportId: idSchema,
  cardId: idSchema,
});

export const paKindSchema = taskKindSchema.extract(["track", "remind"]);

export const checkOutcomeSchema = z.enum(["no_change", "progress", "concluded"]);

const taskOriginSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("card"),
    card: cardRefSchema,
    taskIndex: z.number().int().min(0).max(1),
  }),
  z.strictObject({
    kind: z.literal("text"),
    text: textOf(1, 200),
  }),
]);

export const taskSchema = z
  .strictObject({
    id: taskIdSchema,
    userId: userIdSchema,
    kind: paKindSchema,
    label: textOf(1, 40),
    query: textOf(0, 80),
    origin: taskOriginSchema,
    status: z.enum(["proposed", "active", "done", "rejected", "expired"]),
    nextCheckAt: isoSchema.nullable(),
    checksLeft: z.number().int().min(0).max(5),
    createdAt: isoSchema,
    confirmedAt: isoSchema.nullable(),
    closedAt: isoSchema.nullable(),
  })
  .refine((task) => task.kind !== "track" || Array.from(task.query).length >= 1, {
    error: "track 的 query 至少 1 字",
    path: ["query"],
  });

export const runSchema = z.strictObject({
  id: runIdSchema,
  userId: userIdSchema,
  taskId: taskIdSchema,
  scheduledFor: isoSchema,
  status: z.enum(["ok", "failed"]),
  outcome: checkOutcomeSchema.nullable(),
  body: textOf(1, 80).nullable(),
  urgent: z.boolean(),
  sources: z.array(sourceSchema),
  startedAt: isoSchema,
  finishedAt: isoSchema,
  error: textOf(0, 500).optional(),
});

const eventBase = {
  id: eventIdSchema,
  userId: userIdSchema,
  dedupeKey: z.string().nullable(),
  status: z.enum(["pending", "done", "failed"]),
  createdAt: isoSchema,
  processedAt: isoSchema.nullable(),
  error: textOf(0, 500).optional(),
};

function eventOf<const TypeName extends string, Payload extends z.ZodType>(type: TypeName, payload: Payload) {
  return z.strictObject({
    ...eventBase,
    type: z.literal(type),
    payload,
  });
}

const cardPayload = z.strictObject({
  card: cardRefSchema,
  taskIndex: z.number().int().min(0).max(1),
});

const jobDonePayload = z.discriminatedUnion("job", [
  z.strictObject({
    job: z.literal("briefing"),
    reportId: idSchema.nullable(),
    error: z.string().optional(),
  }),
  z.strictObject({
    job: z.literal("followup"),
    taskId: taskIdSchema,
    runId: runIdSchema,
  }),
]);

const memoryEditPayload = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("set_profile"),
    text: textOf(0, 2000),
  }),
  z.strictObject({
    action: z.literal("delete_fact"),
    factId: memoryFactIdSchema,
  }),
]);

export const eventSchema = z.discriminatedUnion("type", [
  eventOf("delegate_card", cardPayload),
  eventOf("delegate_text", z.strictObject({ text: textOf(1, 200) })),
  eventOf(
    "confirm",
    z.strictObject({
      taskId: taskIdSchema,
      checkDate: dateSchema.optional(),
    }),
  ),
  eventOf("reject", z.strictObject({ taskId: taskIdSchema })),
  eventOf(
    "timer_due",
    z.strictObject({
      taskId: taskIdSchema,
      scheduledFor: isoSchema,
    }),
  ),
  eventOf("job_done", jobDonePayload),
  eventOf("generate_briefing", z.strictObject({})),
  eventOf("not_interested", z.strictObject({ card: cardRefSchema })),
  eventOf("memory_edit", memoryEditPayload),
  eventOf("notice_dismiss", z.strictObject({ noticeId: noticeIdSchema })),
  eventOf(
    "clock",
    z.strictObject({
      action: z.enum(["plus_day", "next_due", "reset"]),
    }),
  ),
]);

const noticeOriginSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("run"),
    taskId: taskIdSchema,
    runId: runIdSchema,
  }),
  z.strictObject({
    kind: z.literal("task"),
    taskId: taskIdSchema,
  }),
]);

export const noticeSchema = z.strictObject({
  id: noticeIdSchema,
  userId: userIdSchema,
  origin: noticeOriginSchema,
  route: z.enum(["silent", "digest", "notify", "ask"]),
  title: textOf(1, 40),
  body: textOf(1, 200),
  createdAt: isoSchema,
  briefingId: z.string().nullable(),
  dismissedAt: isoSchema.nullable(),
});

export const briefingSchema = z.strictObject({
  id: z.string().regex(/^b_\d{4}-\d{2}-\d{2}_[a-z0-9]{4}$/),
  userId: userIdSchema,
  date: dateSchema,
  reportId: idSchema.nullable(),
  digestNoticeIds: z.array(z.string()),
  askNoticeIds: z.array(z.string()),
  createdAt: isoSchema,
});

const memorySourceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("user") }),
  z.strictObject({ kind: z.literal("feedback"), card: cardRefSchema }),
  z.strictObject({ kind: z.literal("task"), taskId: taskIdSchema }),
]);

export const memoryFactSchema = z.strictObject({
  id: memoryFactIdSchema,
  userId: userIdSchema,
  text: textOf(1, 60),
  source: memorySourceSchema,
  createdAt: isoSchema,
});

export const clockStateSchema = z.strictObject({
  offsetMs: offsetMsSchema,
});

function collectionOf<Item extends z.ZodType>(item: Item) {
  return z.strictObject({
    version: z.literal(1),
    items: z.array(item),
  });
}

export const tasksFileSchema = collectionOf(taskSchema);
export const runsFileSchema = collectionOf(runSchema);
export const eventsFileSchema = collectionOf(eventSchema);
export const noticesFileSchema = collectionOf(noticeSchema);
export const briefingsFileSchema = collectionOf(briefingSchema);

export const memoryFileSchema = z.strictObject({
  version: z.literal(1),
  nextFactNumber: z.number().int().min(1),
  items: z.array(memoryFactSchema),
});

export const clockFileSchema = z.strictObject({
  version: z.literal(1),
  offsetMs: offsetMsSchema,
});

export type CardRef = z.infer<typeof cardRefSchema>;
export type PaKind = z.infer<typeof paKindSchema>;
export type CheckOutcome = z.infer<typeof checkOutcomeSchema>;
export type Task = z.infer<typeof taskSchema>;
export type Run = z.infer<typeof runSchema>;
export type Event = z.infer<typeof eventSchema>;
export type Notice = z.infer<typeof noticeSchema>;
export type Briefing = z.infer<typeof briefingSchema>;
export type MemoryFact = z.infer<typeof memoryFactSchema>;
export type ClockState = z.infer<typeof clockStateSchema>;
export type TasksFile = z.infer<typeof tasksFileSchema>;
export type RunsFile = z.infer<typeof runsFileSchema>;
export type EventsFile = z.infer<typeof eventsFileSchema>;
export type NoticesFile = z.infer<typeof noticesFileSchema>;
export type BriefingsFile = z.infer<typeof briefingsFileSchema>;
export type MemoryFile = z.infer<typeof memoryFileSchema>;
export type ClockFile = z.infer<typeof clockFileSchema>;
