import { z } from "zod";
import { dateSchema } from "./report.js";

const clockTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const remindEnum = z.enum(["same_day_0800", "hour_before", "prev_day_2000", "none"]);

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
  remind: remindEnum,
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
  remind: remindEnum,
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
    intent: z.enum(["goal", "todo", "watch", "edit", "progress", "note", "answer", "refuse", "remember", "forget"]),
    card: draftCardSchema.nullable(),
    autoWatch: autoWatchSchema.nullable().optional(),
    memory: memoryWriteSchema.nullable().optional(),
    forget: forgetSchema.nullable().optional(),
  })
  .refine((output) => {
    const memory = output.memory ?? null;
    const forget = output.forget ?? null;
    if (output.intent === "remember") return memory !== null && forget === null && output.card === null;
    if (output.intent === "forget") return forget !== null && memory === null && output.card === null;
    if (forget !== null) return false;
    if (output.intent === "goal") return output.card?.kind === "goal";
    if (output.intent === "todo") return output.card?.kind === "todo";
    if (output.intent === "watch") return output.card?.kind === "watch";
    if (output.intent === "edit") return output.card?.kind === "edit";
    if (output.intent === "progress") return output.card?.kind === "progress";
    if (output.intent === "note") return output.card?.kind === "note";
    return output.card === null;
  }, { error: "intent 与卡片不匹配" });

export type DraftGoal = z.infer<typeof draftGoalSchema>;
export type DraftTodo = z.infer<typeof draftTodoSchema>;
export type DraftWatch = z.infer<typeof draftWatchSchema>;
export type EditConfirm = z.infer<typeof editConfirmSchema>;
export type ProgressConfirm = z.infer<typeof progressConfirmSchema>;
export type AutoWatch = z.infer<typeof autoWatchSchema>;
export type ChatOutput = z.infer<typeof chatOutputSchema>;
export type Remind = z.infer<typeof remindEnum>;
