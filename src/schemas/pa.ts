import { z } from "zod";
import { dateSchema, idSchema, sourceSchema, userIdSchema } from "./report.js";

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
const clockTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "必须是 HH:MM");

const goalIdSchema = z.string().regex(/^g_[a-z0-9]{12}$/);
const todoIdSchema = z.string().regex(/^t_[a-z0-9]{12}$/);
const watchIdSchema = z.string().regex(/^w_[a-z0-9]{12}$/);
const runIdSchema = z.string().regex(/^r_[a-z0-9]{12}$/);
const materialIdSchema = z.string().regex(/^m_[a-z0-9]{12}$/);
const suggestionIdSchema = z.string().regex(/^s_[a-z0-9]{12}$/);
const noticeIdSchema = z.string().regex(/^n_[a-z0-9]{12}$/);
const messageIdSchema = z.string().regex(/^c_[a-z0-9]{12}$/);
const jobIdSchema = z.string().regex(/^j_[a-z0-9]{12}$/);
const contextEntryIdSchema = z.string().regex(/^k_[a-z0-9]{12}$/);
const undoIdSchema = z.string().regex(/^u_[a-z0-9]{12}$/);
const eventIdSchema = z.string().regex(/^e_[a-z0-9]{12}$/);
const memoryFactIdSchema = z.string().regex(/^m[1-9]\d*$/);

/** 认得哪些见 chat.ts 的 REMINDS。读到不认识的不报错、原样留着，显示和到点都按「不提醒」 */
const remindSchema = z.string().min(1).max(40);
const repeatSchema = z
  .strictObject({
    everyMinutes: z.union([z.literal(30), z.literal(60), z.literal(120)]),
    from: clockTimeSchema,
    to: clockTimeSchema,
    /** 数组是指定的星期几，1 是周一，7 是周日 */
    days: z.union([z.enum(["weekdays", "everyday", "weekends"]), z.array(z.number().int().min(1).max(7)).min(1).max(7)]),
  })
  .refine((repeat) => repeat.from < repeat.to, "from 必须早于 to");

const messageContextSchema = z.strictObject({
  kind: z.enum(["todo", "goal", "news", "material", "watch"]),
  id: textOf(1, 80),
});

const messageCardSchema = z.strictObject({
  kind: textOf(1, 20),
  status: z.enum(["pending", "confirmed", "declined"]),
  data: z.unknown(),
  resultIds: z.array(z.string()),
});

export const cardRefSchema = z.strictObject({
  reportId: idSchema,
  cardId: idSchema,
});

const goalContextEntrySchema = z.strictObject({
  id: contextEntryIdSchema,
  label: textOf(1, 6),
  text: textOf(1, 60),
  sourceMessageId: messageIdSchema.nullable(),
  updatedAt: isoSchema,
});

export const goalSchema = z
  .strictObject({
    id: goalIdSchema,
    userId: userIdSchema,
    title: textOf(1, 40),
    deadline: dateSchema.nullable(),
    status: z.enum(["active", "achieved", "abandoned"]),
    context: z.array(goalContextEntrySchema).max(20),
    endedAt: isoSchema.nullable(),
    sourceMessageId: messageIdSchema.nullable(),
    createdAt: isoSchema,
  })
  .refine((goal) => (goal.status === "active" ? goal.endedAt === null : goal.endedAt !== null), {
    error: "active 时 endedAt 必须为 null,否则必须非 null",
    path: ["endedAt"],
  });

export const todoSchema = z
  .strictObject({
    id: todoIdSchema,
    userId: userIdSchema,
    title: textOf(1, 60),
    kind: z.enum(["once", "repeat"]),
    date: dateSchema.nullable(),
    time: clockTimeSchema.nullable(),
    remind: remindSchema,
    repeat: repeatSchema.nullable(),
    repeatLog: z
      .strictObject({
        date: dateSchema,
        count: z.number().int().min(0),
      })
      .nullable(),
    goalId: goalIdSchema.nullable(),
    order: z.number().int(),
    status: z.enum(["open", "done", "deleted"]),
    doneAt: isoSchema.nullable(),
    deletedAt: isoSchema.nullable(),
    lastTouchedAt: isoSchema,
    trimAsked: z.boolean(),
    sourceMessageId: messageIdSchema.nullable(),
    createdAt: isoSchema,
  })
  .refine((todo) => todo.kind !== "once" || (todo.repeat === null && todo.repeatLog === null), {
    error: "once 的 repeat 与 repeatLog 必须为 null",
    path: ["repeat"],
  })
  .refine((todo) => todo.kind !== "once" || todo.time === null || todo.date !== null, {
    error: "有 time 时 date 必须非 null",
    path: ["date"],
  })
  .refine(
    (todo) =>
      todo.kind !== "repeat" ||
      (todo.repeat !== null && todo.date === null && todo.time === null && todo.remind === "none"),
    {
      error: "repeat 必须有重复规则,且 date、time 为 null、remind 为 none",
      path: ["repeat"],
    },
  )
  .refine((todo) => todo.status !== "done" || todo.doneAt !== null, {
    error: "done 时 doneAt 必须非 null",
    path: ["doneAt"],
  })
  .refine((todo) => todo.status !== "deleted" || todo.deletedAt !== null, {
    error: "deleted 时 deletedAt 必须非 null",
    path: ["deletedAt"],
  });

/** 盯数字的：某一天在某个网页上看到的数。口径是「上海黄金交易所 Au99.99 收盘价」这样的话 */
const numberReadingSchema = z.strictObject({
  value: z.number(),
  /** 网页上怎么写的，带千分位 */
  shown: textOf(1, 24),
  unit: textOf(0, 12),
  basis: textOf(1, 40),
  site: textOf(1, 200),
  url: z.string().min(1).max(4000),
  title: textOf(1, 200),
  /** 这个数是哪天的；网页没写就是 null */
  date: dateSchema.nullable(),
  at: isoSchema,
});
/** from 是起点，一个来源一个；told 是到了用户说的数、已经告诉过 */
const watchNumberSchema = z.strictObject({
  subject: textOf(1, 80),
  from: z.array(numberReadingSchema).min(1).max(6),
  told: z.boolean(),
});
/** base 记下起点，hit 到了，quiet 没到，moved 换了来源，none 没查到能用的数。seen 是看板上那条点掉了 */
const runNumberSchema = z.strictObject({
  state: z.enum(["base", "hit", "quiet", "moved", "none"]),
  shown: textOf(1, 40).nullable(),
  say: textOf(1, 160),
  seen: z.literal(true).optional(),
});

export const watchSchema = z
  .strictObject({
    id: watchIdSchema,
    userId: userIdSchema,
    query: textOf(1, 80),
    source: z.enum(["with_todo", "explicit", "with_goal", "auto"]),
    todoId: todoIdSchema.nullable(),
    goalId: goalIdSchema.nullable(),
    reason: textOf(1, 30).nullable(),
    until: dateSchema.nullable(),
    nextCheckAt: isoSchema.nullable(),
    /** 旧版本不认识，另存一份（store/extras.ts） */
    number: watchNumberSchema.optional(),
    status: z.enum(["active", "ended"]),
    endReason: z.enum(["todo_done", "todo_deleted", "goal_ended", "expired", "stopped", "removed"]).nullable(),
    endedAt: isoSchema.nullable(),
    createdAt: isoSchema,
  })
  .refine((watch) => watch.todoId === null || watch.goalId === null, {
    error: "todoId 与 goalId 至多一个非 null",
    path: ["goalId"],
  })
  .refine((watch) => watch.source !== "with_todo" || watch.todoId !== null, {
    error: "with_todo 时 todoId 必须非 null",
    path: ["todoId"],
  })
  .refine((watch) => watch.source !== "with_goal" || watch.goalId !== null, {
    error: "with_goal 时 goalId 必须非 null",
    path: ["goalId"],
  })
  .refine((watch) => (watch.source === "auto") === (watch.reason !== null), {
    error: "auto 时 reason 必须非 null,否则必须为 null",
    path: ["reason"],
  })
  .refine((watch) => {
    const closed = watch.endReason !== null && watch.endedAt !== null;
    const open = watch.endReason === null && watch.endedAt === null;
    return watch.status === "ended" ? closed : open;
  }, {
    error: "ended 时 endReason 与 endedAt 必须非 null,active 时两者必须为 null",
    path: ["endReason"],
  });

export const runSchema = z
  .strictObject({
    id: runIdSchema,
    userId: userIdSchema,
    watchId: watchIdSchema,
    scheduledFor: isoSchema,
    status: z.enum(["ok", "failed"]),
    outcome: z.enum(["no_change", "weak", "relevant"]).nullable(),
    timeChange: z
      .strictObject({
        date: dateSchema,
        time: clockTimeSchema.nullable(),
      })
      .nullable(),
    body: textOf(1, 80).nullable(),
    sources: z.array(sourceSchema),
    retryOf: runIdSchema.nullable(),
    /** 旧版本不认识，另存一份（store/extras.ts） */
    number: runNumberSchema.optional(),
    jobId: jobIdSchema.nullable(),
    createdAt: isoSchema,
  })
  .refine((run) => run.status !== "failed" || run.outcome === null, {
    error: "failed 时 outcome 必须为 null",
    path: ["outcome"],
  });

const briefNoteSchema = z.strictObject({
  text: textOf(1, 60),
  sourceIds: z.array(z.string()),
});

const briefContentSchema = z
  .strictObject({
    type: z.literal("brief"),
    recent: z
      .array(
        z.strictObject({
          text: textOf(1, 60),
          sourceIds: z.array(z.string()),
          needsDecision: z.boolean(),
        }),
      )
      .max(6),
    questions: z.array(z.strictObject({ text: textOf(1, 40) })).max(5),
    // 旧数据没有这个字段。不在读入时补成 [] ,以免改写已存的速览对象。
    notes: z.array(briefNoteSchema).max(10).optional(),
  })
  .refine((content) => content.recent.length + (content.notes?.length ?? 0) >= 1, {
    error: "recent 与 notes 不能同时为空",
  });

const listContentSchema = z.strictObject({
  type: z.literal("list"),
  items: z
    .array(
      z.strictObject({
        title: textOf(1, 60),
        meta: textOf(0, 40),
        sourceId: z.string(),
      }),
    )
    .max(10),
});

export const materialSchema = z
  .strictObject({
    id: materialIdSchema,
    userId: userIdSchema,
    todoId: todoIdSchema.nullable(),
    goalId: goalIdSchema.nullable(),
    type: z.enum(["brief", "list"]),
    title: textOf(1, 40),
    content: z.discriminatedUnion("type", [briefContentSchema, listContentSchema]),
    sources: z.array(sourceSchema),
    updatedAt: isoSchema,
    createdAt: isoSchema,
  })
  .refine((material) => (material.todoId === null) !== (material.goalId === null), {
    error: "todoId 与 goalId 恰好一个非 null",
    path: ["goalId"],
  })
  .refine((material) => material.content.type === material.type, {
    error: "content.type 必须等于 type",
    path: ["content"],
  });

export const suggestionSchema = z
  .strictObject({
    id: suggestionIdSchema,
    userId: userIdSchema,
    kind: z.enum(["time_change", "overdue", "goal_due", "ready", "trim"]),
    todoId: todoIdSchema.nullable(),
    goalId: goalIdSchema.nullable(),
    materialId: materialIdSchema.nullable(),
    runId: runIdSchema.nullable(),
    headline: textOf(1, 40),
    proposedDate: dateSchema.nullable(),
    proposedTime: clockTimeSchema.nullable(),
    status: z.enum(["queued", "shown", "resolved", "expired"]),
    queuedFor: dateSchema.nullable(),
    resolution: z
      .enum(["changed", "kept", "done", "deleted", "achieved", "ended", "viewed", "retained"])
      .nullable(),
    createdAt: isoSchema,
    shownAt: isoSchema.nullable(),
    resolvedAt: isoSchema.nullable(),
  })
  .refine((suggestion) => suggestion.status !== "queued" || suggestion.queuedFor !== null, {
    error: "queued 时 queuedFor 必须非 null",
    path: ["queuedFor"],
  })
  .refine(
    (suggestion) =>
      suggestion.status !== "resolved" || (suggestion.resolution !== null && suggestion.resolvedAt !== null),
    {
      error: "resolved 时 resolution 与 resolvedAt 必须非 null",
      path: ["resolution"],
    },
  );

export const noticeSchema = z.strictObject({
  id: noticeIdSchema,
  userId: userIdSchema,
  kind: z.enum(["remind", "repeat"]),
  todoId: todoIdSchema,
  scheduledFor: isoSchema,
  title: textOf(1, 60),
  createdAt: isoSchema,
  dismissedAt: isoSchema.nullable(),
});

export const messageSchema = z.strictObject({
  id: messageIdSchema,
  userId: userIdSchema,
  role: z.enum(["user", "lumi"]),
  text: textOf(1, 500),
  context: messageContextSchema.nullable(),
  card: messageCardSchema.nullable(),
  jobId: jobIdSchema.nullable(),
  createdAt: isoSchema,
});

export const jobSchema = z.strictObject({
  id: jobIdSchema,
  userId: userIdSchema,
  kind: z.enum(["chat", "check", "material", "briefing"]),
  status: z.enum(["running", "done", "failed"]),
  progress: z.strictObject({
    stage: z.enum(["search", "write", "verify", "done", "failed"]),
    pagesRead: z.number().int().min(0),
  }),
  messageId: messageIdSchema.nullable(),
  targetId: textOf(1, 80).nullable(),
  attempt: z.union([z.literal(1), z.literal(2)]),
  startedAt: isoSchema,
  endedAt: isoSchema.nullable(),
  tokens: z.number().int().min(0),
});

/** 额度不够，这一次没有做：追踪、事前资料、目标清单各留一条，做成后去掉 */
export const stopSchema = z.strictObject({
  userId: userIdSchema,
  /** 追踪、待办或目标的编号 */
  targetId: textOf(1, 80),
  reason: z.enum(["trial", "today"]),
  at: isoSchema,
});

export const memoryFactSchema = z.strictObject({
  id: memoryFactIdSchema,
  userId: userIdSchema,
  text: textOf(1, 60),
  kind: z.enum(["fact", "preference", "correction"]),
  source: z.strictObject({
    messageId: messageIdSchema.nullable(),
    at: isoSchema,
  }),
  createdAt: isoSchema,
  updatedAt: isoSchema,
});

export const memoryFileSchema = z.strictObject({
  version: z.literal(1),
  nextFactNumber: z.number().int().min(1),
  aboutYou: z.strictObject({
    text: textOf(0, 300),
    savedAt: isoSchema.nullable(),
  }),
  items: z.array(memoryFactSchema).max(100),
});

export const settingsFileSchema = z.strictObject({
  version: z.literal(1),
  briefing: z.strictObject({
    domain: z.literal("ai"),
    time: clockTimeSchema,
    interests: textOf(0, 500),
    relatedFirst: z.boolean(),
  }),
  onboardedAt: isoSchema.nullable(),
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

export const clockStateSchema = z.strictObject({
  offsetMs: z.number().int(),
});

export const clockFileSchema = z.strictObject({
  version: z.literal(1),
  offsetMs: z.number().int(),
});

export function defaultSettings(): SettingsFile {
  return {
    version: 1,
    briefing: {
      domain: "ai",
      time: "08:00",
      interests: "",
      relatedFirst: true,
    },
    onboardedAt: null,
  };
}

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

const cardEditsSchema = z.strictObject({
  title: textOf(1, 60).optional(),
  date: dateSchema.nullable().optional(),
  time: clockTimeSchema.nullable().optional(),
  remind: remindSchema.optional(),
  query: textOf(1, 80).optional(),
  until: dateSchema.nullable().optional(),
});

const todoEditFieldsSchema = z
  .strictObject({
    title: textOf(1, 60).optional(),
    date: dateSchema.nullable().optional(),
    time: clockTimeSchema.nullable().optional(),
    remind: remindSchema.optional(),
    repeat: repeatSchema.nullable().optional(),
    goalId: goalIdSchema.nullable().optional(),
  })
  .refine((fields) => Object.keys(fields).length >= 1, "至少包含一个键");

const goalEditFieldsSchema = z
  .strictObject({
    title: textOf(1, 40).optional(),
    deadline: dateSchema.nullable().optional(),
    context: z
      .array(
        z.strictObject({
          label: textOf(1, 6),
          text: textOf(1, 60),
        }),
      )
      .optional(),
  })
  .refine((fields) => Object.keys(fields).length >= 1, "至少包含一个键");

const todoUndoPayload = z.strictObject({
  todoId: todoIdSchema,
  undoId: undoIdSchema.nullable(),
});

const watchUndoPayload = z.strictObject({
  watchId: watchIdSchema,
  undoId: undoIdSchema.nullable(),
});

const goalIdPayload = z.strictObject({
  goalId: goalIdSchema,
});

function jobResult(job: "chat" | "check" | "material") {
  return z.strictObject({
    job: z.literal(job),
    jobId: jobIdSchema,
    ok: z.boolean(),
    result: z.unknown(),
    error: textOf(0, 500).nullable(),
  });
}

const timerKindSchema = z.enum([
  "remind",
  "repeat",
  "watch",
  "brief",
  "list",
  "briefing",
  "trim",
  "overdue",
  "goal_due",
]);

export const eventSchema = z.discriminatedUnion("type", [
  eventOf(
    "chat_send",
    z.strictObject({
      text: textOf(1, 500),
      context: messageContextSchema.nullable(),
    }),
  ),
  eventOf(
    "card_confirm",
    z.strictObject({
      messageId: messageIdSchema,
      edits: cardEditsSchema.nullable(),
    }),
  ),
  eventOf("card_decline", z.strictObject({ messageId: messageIdSchema })),
  eventOf("todo_done", todoUndoPayload),
  eventOf("todo_delete", todoUndoPayload),
  eventOf("todo_undo", z.strictObject({ todoId: todoIdSchema })),
  eventOf(
    "repeat_tick",
    z.strictObject({
      todoId: todoIdSchema,
      noticeId: noticeIdSchema.nullable(),
    }),
  ),
  eventOf(
    "todo_edit",
    z.strictObject({
      todoId: todoIdSchema,
      fields: todoEditFieldsSchema,
    }),
  ),
  eventOf(
    "todo_reorder",
    z.strictObject({
      todoId: todoIdSchema,
      toIndex: z.number().int().min(0),
    }),
  ),
  eventOf(
    "date_change",
    z.strictObject({
      target: z.discriminatedUnion("kind", [
        z.strictObject({ kind: z.literal("todo"), id: todoIdSchema }),
        z.strictObject({ kind: z.literal("goal"), id: goalIdSchema }),
      ]),
      date: dateSchema,
      time: clockTimeSchema.nullable(),
      undoId: undoIdSchema.nullable().optional(),
    }),
  ),
  eventOf(
    "goal_edit",
    z.strictObject({
      goalId: goalIdSchema,
      fields: goalEditFieldsSchema,
    }),
  ),
  eventOf("goal_achieve", goalIdPayload),
  eventOf("goal_abandon", goalIdPayload),
  eventOf(
    "suggestion_act",
    z.strictObject({
      suggestionId: suggestionIdSchema,
      action: z.enum(["keep", "done", "delete", "achieve", "end", "view", "retain", "replay"]),
      undoId: undoIdSchema.nullable().optional(),
    }),
  ),
  eventOf("watch_stop", watchUndoPayload),
  eventOf("watch_remove", watchUndoPayload),
  eventOf("notice_dismiss", z.strictObject({ noticeId: noticeIdSchema })),
  eventOf("undo", z.strictObject({ undoId: undoIdSchema })),
  eventOf(
    "memory_edit",
    z.discriminatedUnion("action", [
      z.strictObject({ action: z.literal("set_about"), text: textOf(0, 300) }),
      z.strictObject({ action: z.literal("delete_fact"), factId: memoryFactIdSchema }),
      z.strictObject({ action: z.literal("set_markdown"), text: textOf(0, 65536) }),
    ]),
  ),
  eventOf(
    "settings_save",
    z.strictObject({
      briefing: z.strictObject({
        time: clockTimeSchema,
        interests: textOf(0, 500),
        relatedFirst: z.boolean(),
      }),
    }),
  ),
  eventOf("generate_briefing", z.strictObject({})),
  eventOf(
    "clock",
    z.strictObject({
      action: z.enum(["plus_day", "next_due", "reset"]),
    }),
  ),
  eventOf(
    "timer_due",
    z.strictObject({
      kind: timerKindSchema,
      targetId: textOf(1, 80).nullable(),
      scheduledFor: isoSchema,
    }),
  ),
  eventOf(
    "job_progress",
    z.strictObject({
      jobId: jobIdSchema,
      stage: z.enum(["search", "write", "verify"]),
      pagesRead: z.number().int().min(0),
    }),
  ),
  eventOf(
    "job_done",
    z.discriminatedUnion("job", [
      z.strictObject({
        job: z.literal("briefing"),
        reportId: idSchema.nullable(),
        error: z.string().optional(),
      }),
      jobResult("chat"),
      jobResult("check"),
      jobResult("material"),
    ]),
  ),
]);

export type TimerKind = z.infer<typeof timerKindSchema>;

export function timerDedupeKey(kind: TimerKind, targetId: string | null, scheduledFor: string): string {
  return `timer:${kind}:${targetId ?? "-"}:${scheduledFor}`;
}

function collectionOf<Item extends z.ZodType>(item: Item) {
  return z.strictObject({
    version: z.literal(1),
    items: z.array(item),
  });
}

export const goalsFileSchema = collectionOf(goalSchema);
export const todosFileSchema = collectionOf(todoSchema);
export const watchesFileSchema = collectionOf(watchSchema);
export const runsFileSchema = collectionOf(runSchema);
export const materialsFileSchema = collectionOf(materialSchema);
export const suggestionsFileSchema = collectionOf(suggestionSchema);
export const noticesFileSchema = collectionOf(noticeSchema);
export const messagesFileSchema = collectionOf(messageSchema);
export const jobsFileSchema = collectionOf(jobSchema);
export const stopsFileSchema = collectionOf(stopSchema);
export const briefingsFileSchema = collectionOf(briefingSchema);
export const eventsFileSchema = collectionOf(eventSchema);
/** 撤销快照:改动前的样子,过了有效期就清掉 */
export const undoFileSchema = collectionOf(
  z.strictObject({
    id: undoIdSchema,
    text: textOf(1, 200),
    expiresAt: z.number(),
    restore: z.array(
      z.strictObject({
        store: z.enum(["todos", "watches", "materials", "suggestions", "goals", "memory", "memory_md", "notices"]),
        id: textOf(1, 80),
        before: z.unknown(),
      }),
    ),
  }),
);

/** 旧版本读不懂的提醒、星期几、盯的数字放在这里，原文件里写旧版本认识的（store/extras.ts） */
export const extrasFileSchema = collectionOf(
  z.strictObject({
    id: textOf(1, 80),
    remind: remindSchema.optional(),
    days: z.array(z.number().int().min(1).max(7)).min(1).max(7).optional(),
    number: z.union([runNumberSchema, watchNumberSchema]).optional(),
  }),
);

export type CardRef = z.infer<typeof cardRefSchema>;
export type Goal = z.infer<typeof goalSchema>;
export type Todo = z.infer<typeof todoSchema>;
export type Watch = z.infer<typeof watchSchema>;
export type NumberReading = z.infer<typeof numberReadingSchema>;
export type WatchNumber = z.infer<typeof watchNumberSchema>;
export type Run = z.infer<typeof runSchema>;
export type Material = z.infer<typeof materialSchema>;
export type Suggestion = z.infer<typeof suggestionSchema>;
export type Notice = z.infer<typeof noticeSchema>;
export type Message = z.infer<typeof messageSchema>;
export type Job = z.infer<typeof jobSchema>;
export type Stop = z.infer<typeof stopSchema>;
export type MemoryFact = z.infer<typeof memoryFactSchema>;
export type MemoryFile = z.infer<typeof memoryFileSchema>;
export type SettingsFile = z.infer<typeof settingsFileSchema>;
export type Briefing = z.infer<typeof briefingSchema>;
export type ClockState = z.infer<typeof clockStateSchema>;
export type ClockFile = z.infer<typeof clockFileSchema>;
export type Event = z.infer<typeof eventSchema>;
export type GoalsFile = z.infer<typeof goalsFileSchema>;
export type TodosFile = z.infer<typeof todosFileSchema>;
export type WatchesFile = z.infer<typeof watchesFileSchema>;
export type RunsFile = z.infer<typeof runsFileSchema>;
export type MaterialsFile = z.infer<typeof materialsFileSchema>;
export type SuggestionsFile = z.infer<typeof suggestionsFileSchema>;
export type NoticesFile = z.infer<typeof noticesFileSchema>;
export type MessagesFile = z.infer<typeof messagesFileSchema>;
export type JobsFile = z.infer<typeof jobsFileSchema>;
export type BriefingsFile = z.infer<typeof briefingsFileSchema>;
export type EventsFile = z.infer<typeof eventsFileSchema>;
export type ExtrasFile = z.infer<typeof extrasFileSchema>;
export type UndoFile = z.infer<typeof undoFileSchema>;
