import { z } from "zod";
import type { ChatOutput } from "../schemas/chat.js";

/** 对话评测集：每种说法，模型该填什么。只读用例、给一份回答打分，不调用模型。 */

export const CHAT_CASES_PATH = "evals/chat-cases.json";

const todoStateSchema = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  date: z.string().nullable(),
  time: z.string().nullable(),
  repeat: z.string().optional(),
});

const todoExpectSchema = z.strictObject({
  /** 标题里要有的字 */
  has: z.string().min(1),
  date: z.string().nullable().optional(),
  time: z.string().nullable().optional(),
  remind: z.string().nullable().optional(),
  remindBefore: z.number().int().optional(),
  repeat: z.strictObject({ days: z.array(z.number().int()), everyMinutes: z.number().nullable(), to: z.string().nullable() }).nullable().optional(),
});

const chatCaseSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  /** 说这句话的时刻，都按 2026-12-12 周六 08:30 算 */
  said: z.string().min(1),
  todos: z.array(todoStateSchema).default([]),
  watches: z.array(z.strictObject({ id: z.string().min(1), query: z.string().min(1) })).default([]),
  expect: z.strictObject({
    intent: z.string().min(1),
    /** 一件一项，多一件少一件都不算对 */
    todos: z.array(todoExpectSchema).optional(),
    acts: z.array(z.strictObject({ do: z.enum(["done", "stop", "delete"]), ids: z.array(z.string()) })).optional(),
    changes: z.record(z.string(), z.unknown()).optional(),
    replyHas: z.array(z.string().min(1)).optional(),
    replyNot: z.array(z.string().min(1)).optional(),
  }),
});

export type ChatCase = z.infer<typeof chatCaseSchema>;

export function parseChatCases(text: string): ChatCase[] {
  const cases = z.array(chatCaseSchema).min(1).parse(JSON.parse(text));
  if (new Set(cases.map((item) => item.id)).size !== cases.length) throw new Error("对话评测用例的编号有重复");
  return cases;
}

const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);

/** 不对的地方，一条一句；都对就是空的 */
export function scoreChatCase(item: ChatCase, output: ChatOutput): string[] {
  const wrong: string[] = [];
  const need = (ok: boolean, text: string): void => {
    if (!ok) wrong.push(text);
  };
  const { expect } = item;
  need(output.intent === expect.intent, `intent 应该是 ${expect.intent}，实际是 ${output.intent}`);
  const drafts = [...(output.card?.kind === "todo" ? [output.card] : []), ...(output.more ?? [])];
  if (expect.todos !== undefined) {
    need(drafts.length === expect.todos.length, `应该有 ${String(expect.todos.length)} 件待办，实际 ${String(drafts.length)} 件`);
    for (const wanted of expect.todos) {
      const found = drafts.find((draft) => draft.title.includes(wanted.has));
      if (found === undefined) {
        wrong.push(`没有「${wanted.has}」这件`);
        continue;
      }
      for (const key of ["date", "time", "remind", "remindBefore", "repeat"] as const) {
        if (wanted[key] === undefined) continue;
        need(same(found[key] ?? null, wanted[key]), `「${wanted.has}」的 ${key} 应该是 ${JSON.stringify(wanted[key])}，实际是 ${JSON.stringify(found[key] ?? null)}`);
      }
    }
  }
  const acts = (output.acts ?? []).map((act) => ({ do: act.do, ids: [...act.ids].sort() }));
  need(same(acts, (expect.acts ?? []).map((act) => ({ do: act.do, ids: [...act.ids].sort() }))), `acts 不对：${JSON.stringify(acts)}`);
  if (expect.changes !== undefined) {
    const changes: Record<string, unknown> = output.card?.kind === "edit" ? output.card.changes : {};
    for (const [key, value] of Object.entries(expect.changes)) need(same(changes[key], value), `修改里的 ${key} 不对`);
  }
  for (const text of expect.replyHas ?? []) need(output.reply.includes(text), `回复里没有「${text}」`);
  for (const text of expect.replyNot ?? []) need(!output.reply.includes(text), `回复里不该有「${text}」`);
  return wrong;
}
