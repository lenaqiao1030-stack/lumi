import { z } from "zod";
import { dateSchema } from "./report.js";

const clockTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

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
  remind: z.enum(["same_day_0800", "hour_before", "prev_day_2000", "none"]),
  goalId: z.string().nullable(),
  watchQuery: z.string().min(1).max(80).nullable(),
});

const draftCardSchema = z.discriminatedUnion("kind", [draftGoalSchema, draftTodoSchema]);

export const chatOutputSchema = z
  .strictObject({
    reply: z.string().min(1).max(300),
    intent: z.enum(["goal", "todo", "answer", "refuse"]),
    card: draftCardSchema.nullable(),
  })
  .refine((output) => {
    if (output.intent === "goal") return output.card?.kind === "goal";
    if (output.intent === "todo") return output.card?.kind === "todo";
    return output.card === null;
  }, { error: "intent 与卡片不匹配" });

export type DraftGoal = z.infer<typeof draftGoalSchema>;
export type DraftTodo = z.infer<typeof draftTodoSchema>;
export type ChatOutput = z.infer<typeof chatOutputSchema>;
