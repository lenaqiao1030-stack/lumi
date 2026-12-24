import { z } from "zod";
import { dateSchema } from "./report.js";

const clockTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const REMINDS = ["at_time", "before_10", "before_30", "hour_before", "same_day_0800", "prev_day_2000", "none"] as const;
const remindEnum = z.enum(REMINDS);
/** 用户说「提前 N」时的 N，按分钟；有没有这一档由代码看 */
const remindBeforeSchema = z.number().int().min(0).max(60 * 24 * 60);
/** 1 是周一，7 是周日。everyMinutes 为 null 是一天一次；一天几次时 time 是开始，to 是结束 */
const draftRepeatSchema = z.strictObject({
  days: z.array(z.number().int().min(1).max(7)).min(1).max(7),
  everyMinutes: z.union([z.literal(30), z.literal(60), z.literal(120)]).nullable(),
  to: clockTimeSchema.nullable(),
});

export const draftGoalSchema = z.strictObject({
  kind: z.literal("goal"),
  title: z.string().min(1).max(40),
  deadline: dateSchema.nullable(),
  context: z
    .array(
      z.strictObject({
        label: z.string().min(1).max(6),
        text: z.string().min(1).max(60),
      }),
    )
    .max(5),
  withGoalWatch: z.string().min(1).max(80).nullable(),
});

export const draftTodoSchema = z.strictObject({
  kind: z.literal("todo"),
  title: z.string().min(1).max(60),
  date: dateSchema.nullable(),
  time: clockTimeSchema.nullable(),
  /** null 是用户没提到提醒 */
  remind: remindEnum.nullable(),
  remindBefore: remindBeforeSchema.nullable().optional(),
  repeat: draftRepeatSchema.nullable().optional(),
  goalId: z.string().nullable(),
  watchQuery: z.string().min(1).max(80).nullable(),
});

export const draftWatchSchema = z.strictObject({
  kind: z.literal("watch"),
  query: z.string().min(1).max(80),
  until: dateSchema.nullable(),
});

const editChangesSchema = z
  .strictObject({
    title: z.string().min(1).max(60).optional(),
    date: dateSchema.nullable().optional(),
    time: clockTimeSchema.nullable().optional(),
    remind: remindEnum.optional(),
    remindBefore: remindBeforeSchema.optional(),
    repeat: draftRepeatSchema.optional(),
    goalId: z.string().nullable().optional(),
    deadline: dateSchema.nullable().optional(),
    query: z.string().min(1).max(80).optional(),
    until: dateSchema.nullable().optional(),
  })
  .refine((changes) => Object.keys(changes).length >= 1, { error: "至少改一项" });

export const editConfirmSchema = z.strictObject({
  kind: z.literal("edit"),
  target: z.enum(["todo", "goal", "watch"]),
  id: z.string().min(1),
  changes: editChangesSchema,
});

const progressItemSchema = z.strictObject({
  title: z.string().min(1).max(60),
  date: dateSchema.nullable(),
  time: clockTimeSchema.nullable(),
  remind: remindEnum.nullable(),
  remindBefore: remindBeforeSchema.nullable().optional(),
});

export const progressConfirmSchema = z.strictObject({
  kind: z.literal("progress"),
  goalId: z.string().min(1),
  contextAdd: z.strictObject({
    label: z.string().min(1).max(6),
    text: z.string().min(1).max(60),
  }),
  youDo: z.array(progressItemSchema).max(3),
});

export const noteCardSchema = z.strictObject({
  kind: z.literal("note"),
  todoId: z.string(),
  text: z.string().min(1).max(60),
});

export const autoWatchSchema = z.strictObject({
  query: z.string().min(1).max(80),
  reason: z.string().min(1).max(30),
  todoId: z.string().nullable(),
  goalId: z.string().nullable(),
  category: z.enum(["work", "study", "health", "money", "relationship", "other"]),
});

export const memoryWriteSchema = z.strictObject({
  text: z.string().min(1).max(60),
  replaceLine: z.number().int().min(1).nullable(),
});

export const forgetSchema = z.strictObject({
  lines: z.array(z.number().int().min(1)).max(20),
  contextIds: z.array(z.string()).max(20),
});

/** 用户说做完了、不用盯了、要删掉。ids 是对得上的编号（说的是目标时是目标编号），对上几条由代码决定做、问，还是说没找到 */
export const actSchema = z.strictObject({
  do: z.enum(["done", "stop", "delete"]),
  name: z.string().min(1).max(60),
  ids: z.array(z.string()).max(10),
});

const draftCardSchema = z.discriminatedUnion("kind", [
  draftGoalSchema,
  draftTodoSchema,
  draftWatchSchema,
  editConfirmSchema,
  progressConfirmSchema,
  noteCardSchema,
]);

export const chatOutputSchema = z
  .strictObject({
    reply: z.string().min(1).max(300),
    intent: z.enum(["goal", "todo", "watch", "edit", "progress", "note", "answer", "refuse", "remember", "forget", "done", "stop", "delete"]),
    card: draftCardSchema.nullable(),
    /** 一句话里的第二件起：再记一件，或者再改一件；一次先列前 10 件，多出来的由代码说清楚 */
    more: z.array(z.discriminatedUnion("kind", [draftTodoSchema, editConfirmSchema])).max(14).nullable().optional(),
    acts: z.array(actSchema).max(10).nullable().optional(),
    autoWatch: autoWatchSchema.nullable().optional(),
    memory: memoryWriteSchema.nullable().optional(),
    forget: forgetSchema.nullable().optional(),
  })
  .refine((output) => {
    const memory = output.memory ?? null;
    const forget = output.forget ?? null;
    if (output.intent === "done" || output.intent === "stop" || output.intent === "delete") {
      return forget === null && output.card === null && (output.acts ?? []).length > 0;
    }
    if (output.intent === "remember") return memory !== null && forget === null && output.card === null;
    if (output.intent === "forget") return forget !== null && memory === null && output.card === null;
    if (forget !== null) return false;
    if (output.intent === "goal") return output.card?.kind === "goal";
    if (output.intent === "todo") return output.card?.kind === "todo";
    if (output.intent === "watch") return output.card?.kind === "watch";
    if (output.intent === "edit") return output.card?.kind === "edit";
    if (output.intent === "progress") return output.card?.kind === "progress";
    if (output.intent === "note") return output.card?.kind === "note";
    // 直说做不到，同时递一张能做的待办卡
    if (output.intent === "refuse" && output.card?.kind === "todo") return true;
    return output.card === null;
  }, { error: "intent 与卡片不匹配" });

export type DraftGoal = z.infer<typeof draftGoalSchema>;
export type DraftTodo = z.infer<typeof draftTodoSchema>;
export type DraftWatch = z.infer<typeof draftWatchSchema>;
export type EditConfirm = z.infer<typeof editConfirmSchema>;
export type ProgressConfirm = z.infer<typeof progressConfirmSchema>;
export type DraftRepeat = z.infer<typeof draftRepeatSchema>;
export type ChatAct = z.infer<typeof actSchema>;
export type AutoWatch = z.infer<typeof autoWatchSchema>;
export type ChatOutput = z.infer<typeof chatOutputSchema>;
export type Remind = z.infer<typeof remindEnum>;
