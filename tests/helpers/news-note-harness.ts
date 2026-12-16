import { enqueue } from "../../src/pa/inbox.js";
import { DEFAULT_RULES, type Rules } from "../../src/pa/rules.js";
import { createUndoRegistry } from "../../src/pa/undo.js";
import { createWorker, type WorkerContext } from "../../src/pa/worker.js";
import type { ChatResult } from "../../src/assistant/chat.js";
import type { ChatBuildData, ChatJobInput } from "../../src/pa/chat.js";
import type { BriefRun } from "../../src/assistant/material.js";
import {
  briefingsFileSchema,
  eventsFileSchema,
  materialsFileSchema,
  type Card,
  type Material,
  type Message,
  type Report,
  type Source,
  type Todo,
} from "../../src/schemas/index.js";
import { createHandler } from "../../src/server/handler.js";
import { createMemoryStore, type Store } from "../../src/store/index.js";
import {
  DEFAULT_PORT,
  FIXED_CSRF,
  briefingRecord,
  hostHeader,
  originHeader,
  postForm,
} from "../server/helpers/harness.js";
import {
  CHAT_USER,
  emptyEvents,
  makeMessage,
  makeTodo,
  memoryEmpty,
  seedStore,
  type ChatBoot,
} from "./chat-harness.js";
import { briefWatch } from "./brief-harness.js";
import type { ChatOutput } from "../../src/schemas/chat.js";

export const NEWS_DATE = "2026-12-16";
export const NEWS_REPORT_ID = `${NEWS_DATE}-ai`;
export const NEWS_BRIEFING_ID = "b_2026-12-16_ab12";
export const NEWS_CARD_ID = "c_interview01";
export const TODO_NOTE = "t_notenote0001";

export function newsCtx(reportId: string, cardId: string): string {
  return `news:${reportId}:${cardId}`;
}

export function newsMessageContextId(reportId: string, cardId: string): string {
  return `${reportId}:${cardId}`;
}

export function sourceRef(id: string, url: string, title: string, publisher?: string): Source {
  return publisher === undefined ? { id, url, title } : { id, url, title, publisher };
}

export function newsCard(partial: Partial<Card> & Pick<Card, "id" | "title" | "body">): Card {
  return {
    tier: "lead",
    attribution: "confirmed",
    confidence: "multi_source",
    ...partial,
  };
}

export function sampleNewsReport(input?: {
  card?: Partial<Card> & Pick<Card, "id" | "title" | "body">;
  sources?: Source[];
}): Report {
  const card = newsCard(
    input?.card ?? {
      id: NEWS_CARD_ID,
      title: "模型公司扩大招聘",
      body: "正文提到代理产品面试方向[s1]。后续句子不应进入入口。",
    },
  );
  return {
    id: NEWS_REPORT_ID,
    version: 2,
    date: NEWS_DATE,
    domain: "ai",
    status: "complete",
    summary: "摘要",
    cards: [card],
    sources: input?.sources ?? [
      sourceRef("s1", "https://news.example.com/agent", "科技媒体"),
      sourceRef("s2", "https://news.example.com/other", "另一家"),
    ],
    meta: {
      userId: CHAT_USER,
      personalized: false,
      degradations: [],
      stats: { searches: 1, fetches: 1, candidates: 1, inputTokens: 1, outputTokens: 1, durationMs: 1 },
    },
  };
}

export function noteTodo(overrides: Partial<Todo> = {}): Todo {
  return makeTodo({
    id: TODO_NOTE,
    title: "Northwind 面试",
    date: "2026-12-18",
    time: "10:00",
    goalId: null,
    ...overrides,
  });
}

export function validNoteOutput(todoId: string, text = "代理产品问答值得准备"): ChatOutput {
  return {
    reply: "这条新闻和面试准备有关，可以写进速览。",
    intent: "note",
    card: { kind: "note", todoId, text },
    autoWatch: null,
  } as unknown as ChatOutput;
}

export function briefWithSources(
  todoId: string,
  input: {
    recent?: { text: string; sourceIds: string[]; needsDecision: boolean }[];
    notes?: { text: string; sourceIds: string[] }[];
    sources?: Source[];
    id?: string;
  } = {},
): Material {
  const now = "2026-12-14T09:00:00.000Z";
  const sources = input.sources ?? [
    sourceRef("s1", "https://jobs.example/one", "来源一"),
    sourceRef("s2", "https://jobs.example/two", "来源二"),
    sourceRef("s3", "https://jobs.example/three", "来源三"),
  ];
  return {
    id: input.id ?? "m_briefexist01",
    userId: CHAT_USER,
    todoId,
    goalId: null,
    type: "brief",
    title: "速览",
    content: {
      type: "brief",
      recent:
        input.recent ??
        (input.notes !== undefined && input.notes.length > 0
          ? []
          : [{ text: "已有速览[s1]", sourceIds: ["s1"], needsDecision: false }]),
      questions: [{ text: "准备案例" }],
      ...(input.notes === undefined ? {} : { notes: input.notes }),
    },
    sources,
    updatedAt: now,
    createdAt: now,
  } as Material;
}

export function notesOnlyBrief(todoId: string, text: string, sourceIds: string[]): Material {
  const now = "2026-12-14T09:00:00.000Z";
  return {
    id: "m_notesonly001",
    userId: CHAT_USER,
    todoId,
    goalId: null,
    type: "brief",
    title: "速览",
    content: {
      type: "brief",
      recent: [],
      questions: [],
      notes: [{ text, sourceIds }],
    },
    sources: sourceIds.map((id, index) => sourceRef(id, `https://note.example/${id}`, `来源${index + 1}`)),
    updatedAt: now,
    createdAt: now,
  } as Material;
}

export type NewsWorkerContext = WorkerContext & {
  readReport?: (reportId: string) => Report | null;
};

export interface NewsChatBoot extends ChatBoot {
  reports: Map<string, Report>;
}

export function seedNewsBriefing(store: Store, reportId: string): void {
  store.write("briefings", briefingsFileSchema, {
    version: 1,
    items: [
      briefingRecord({
        id: NEWS_BRIEFING_ID,
        date: NEWS_DATE,
        reportId,
        createdAt: "2026-12-16T00:00:00.000Z",
      }),
    ],
  });
}

export function bootNewsChat(options: {
  start?: Date;
  rules?: Rules;
  reports?: Map<string, Report>;
  runChat?: (input: ChatJobInput) => Promise<ChatResult>;
  runBrief?: (input: import("../../src/assistant/material.js").BriefJobInput) => Promise<BriefRun>;
  random?: () => number;
} = {}): NewsChatBoot {
  const reports = options.reports ?? new Map([[NEWS_REPORT_ID, sampleNewsReport()]]);
  let current = options.start ?? new Date(2026, 11, 16, 9, 0, 0, 0);
  const store = createMemoryStore();
  seedNewsBriefing(store, NEWS_REPORT_ID);
  const undo = createUndoRegistry();
  const clock = { now: () => current };
  const readReport = (reportId: string) => {
    if (!/^\d{4}-\d{2}-\d{2}-ai$/.test(reportId)) return null;
    return reports.get(reportId) ?? null;
  };
  const workerCtx: NewsWorkerContext = {
    store,
    clock,
    userId: CHAT_USER,
    random: options.random ?? (() => 0),
    rules: options.rules ?? DEFAULT_RULES,
    undo,
    runBriefingJob: async () => ({ reportId: null }),
    runChat: options.runChat,
    runBrief: options.runBrief,
    readReport,
  };
  const worker = createWorker(workerCtx);
  const handler = createHandler({
    store,
    clock,
    userId: CHAT_USER,
    port: DEFAULT_PORT,
    csrfToken: FIXED_CSRF,
    rules: options.rules ?? DEFAULT_RULES,
    worker,
    undoState: {
      isActive(id, now) {
        return undo.isActive(id, now.getTime());
      },
    },
    readReport,
    briefingJobState: () => ({ running: false, startedAt: null }),
  });
  return {
    store,
    worker,
    handler,
    clock,
    port: DEFAULT_PORT,
    csrfToken: FIXED_CSRF,
    reports,
    setNow(date: Date) {
      current = date;
    },
  };
}

export function chatBuildWithReport(
  reports: ReadonlyMap<string, Report>,
  overrides: Partial<ChatBuildData> = {},
): ChatBuildData & { readReport: (reportId: string) => Report | null } {
  const readReport = (reportId: string) => reports.get(reportId) ?? null;
  return {
    userId: CHAT_USER,
    aboutYou: memoryEmpty().aboutYou.text,
    memory: memoryEmpty().items.map((item) => ({ text: item.text, updatedAt: item.updatedAt })),
    messages: [],
    goals: [],
    todos: [noteTodo()],
    watches: [briefWatch(TODO_NOTE)],
    readReport,
    ...overrides,
  };
}

export function enqueueNewsChatSend(
  store: Store,
  text: string,
  reportId: string,
  cardId: string,
  now: Date,
  random: () => number = () => 0,
): string {
  const file = store.read("events", eventsFileSchema, emptyEvents());
  const { file: next, event } = enqueue(
    file,
    {
      userId: CHAT_USER,
      type: "chat_send",
      payload: {
        text,
        context: { kind: "news", id: newsMessageContextId(reportId, cardId) },
      },
    },
    now,
    random,
  );
  store.write("events", eventsFileSchema, next);
  return event.id;
}

export function makeNoteLumiMessage(
  overrides: Partial<Message> & {
    todoId: string;
    text: string;
    newsId: string;
    status?: "pending" | "confirmed" | "declined";
    resultIds?: string[];
  },
): Message {
  const { todoId, text, newsId, status = "pending", resultIds = [], ...rest } = overrides;
  return makeMessage({
    id: "c_notelumi0001",
    role: "lumi",
    text: "可以写进速览备用。",
    card: {
      kind: "note",
      status,
      data: { todoId, text, newsId },
      resultIds,
    },
    ...rest,
  });
}

export function postCardAction(
  handler: NewsChatBoot["handler"],
  port: number,
  csrf: string,
  messageId: string,
  action: "confirm" | "decline",
) {
  const path = action === "confirm" ? `/cards/${messageId}/confirm` : `/cards/${messageId}/decline`;
  return handler(
    postForm(path, { csrf, nonce: "note12345678" }, { host: hostHeader(port), origin: originHeader(port) }, port),
  );
}

export function seedNoteWorkerStore(
  store: Store,
  input: {
    todo?: Todo;
    materials?: Material[];
    report?: Report;
  } = {},
): void {
  const todo = input.todo ?? noteTodo();
  seedStore(store, {
    todos: [todo],
    watches: [briefWatch(todo.id)],
  });
  if (input.materials !== undefined) {
    store.write("materials", materialsFileSchema, { version: 1, items: input.materials });
  }
  if (input.report !== undefined) {
    // reports live outside store; caller passes via bootNewsChat
    void input.report;
  }
}