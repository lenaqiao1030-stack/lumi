import { enqueue } from "../../src/pa/inbox.js";
import { DEFAULT_RULES, type Rules } from "../../src/pa/rules.js";
import { createUndoRegistry } from "../../src/pa/undo.js";
import { createWorker, type WorkerContext } from "../../src/pa/worker.js";
import type { ChatResult } from "../../src/assistant/chat.js";
import type { ChatBuildData, ChatJobInput } from "../../src/pa/chat.js";
import {
  eventsFileSchema,
  goalsFileSchema,
  jobsFileSchema,
  memoryFileSchema,
  messagesFileSchema,
  todosFileSchema,
  watchesFileSchema,
  type EventsFile,
  type Goal,
  type Job,
  type Message,
  type Todo,
  type Watch,
} from "../../src/schemas/index.js";
import { createHandler } from "../../src/server/handler.js";
import type { AppRequest } from "../../src/server/handler.js";
import { createMemoryStore, type Store } from "../../src/store/index.js";
import {
  DEFAULT_PORT,
  FIXED_CSRF,
  hostHeader,
  originHeader,
  postForm,
} from "../server/helpers/harness.js";

export const CHAT_USER = "me";
export const CHAT_STUCK = "这句我没想明白，卡住了。";
export const CHAT_OPENING = "最近在忙什么？或者这阵子最想做成的一件事。";

export const GOAL_A = "g_aaaaaaaaaaaa";
export const GOAL_B = "g_bbbbbbbbbbbb";
export const MSG_USER = "c_usermsg00001";
export const MSG_LUMI = "c_lumimsg00001";
export const JOB_CHAT = "j_chatchat0001";

const ISO = "2026-12-12T00:30:00.000Z";

export function emptyEvents(): EventsFile {
  return { version: 1, items: [] };
}

export async function flushMicrotasks(rounds = 3): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

export function makeGoal(overrides: Partial<Goal> = {}): Goal {
  return {
    id: GOAL_A,
    userId: CHAT_USER,
    title: "拿到 offer",
    deadline: "2026-12-31",
    status: "active",
    context: [],
    endedAt: null,
    sourceMessageId: null,
    createdAt: ISO,
    ...overrides,
  };
}

export function makeTodo(overrides: Partial<Todo> = {}): Todo {
  return {
    id: "t_todotodo0001",
    userId: CHAT_USER,
    title: "待办项",
    kind: "once",
    date: "2026-12-20",
    time: "10:00",
    remind: "none",
    repeat: null,
    repeatLog: null,
    goalId: GOAL_A,
    order: 0,
    status: "open",
    doneAt: null,
    deletedAt: null,
    lastTouchedAt: ISO,
    trimAsked: false,
    sourceMessageId: null,
    createdAt: ISO,
    ...overrides,
  };
}

export function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: MSG_USER,
    userId: CHAT_USER,
    role: "user",
    text: "你好",
    context: null,
    card: null,
    jobId: null,
    createdAt: ISO,
    ...overrides,
  };
}

export function makeChatJob(overrides: Partial<Job> = {}): Job {
  return {
    id: JOB_CHAT,
    userId: CHAT_USER,
    kind: "chat",
    status: "running",
    progress: { stage: "write", pagesRead: 0 },
    messageId: MSG_USER,
    targetId: null,
    attempt: 1,
    startedAt: ISO,
    endedAt: null,
    tokens: 0,
    ...overrides,
  };
}

export function memoryEmpty() {
  return memoryFileSchema.parse({
    version: 1,
    nextFactNumber: 1,
    aboutYou: { text: "在上海找工作", savedAt: ISO },
    items: [{ id: "m1", userId: CHAT_USER, text: "偏好远程", kind: "preference", source: { messageId: null, at: ISO }, createdAt: ISO, updatedAt: ISO }],
  });
}

export function chatBuildData(overrides: Partial<ChatBuildData> = {}): ChatBuildData {
  return {
    userId: CHAT_USER,
    aboutYou: memoryEmpty().aboutYou.text,
    memory: memoryEmpty().items.map((item) => ({ text: item.text, updatedAt: item.updatedAt })),
    messages: [],
    goals: [makeGoal()],
    todos: [makeTodo()],
    ...overrides,
  };
}

export interface ChatBootOptions {
  start?: Date;
  rules?: Rules;
  runChat?: (input: ChatJobInput) => Promise<ChatResult>;
  random?: () => number;
  stderr?: (text: string) => void;
}

export interface ChatBoot {
  store: Store;
  worker: ReturnType<typeof createWorker>;
  handler: (req: AppRequest) => Promise<{ status: number; headers: Record<string, string>; body: string }>;
  clock: { now: () => Date };
  port: number;
  csrfToken: string;
  setNow: (date: Date) => void;
}

export function bootChat(options: ChatBootOptions = {}): ChatBoot {
  let current = options.start ?? new Date(2026, 11, 12, 8, 30, 0, 0);
  const store = createMemoryStore();
  const undo = createUndoRegistry();
  const clock = { now: () => current };
  const workerCtx: WorkerContext & { runChat?: (input: ChatJobInput) => Promise<ChatResult> } = {
    store,
    clock,
    userId: CHAT_USER,
    random: options.random ?? (() => 0),
    rules: options.rules ?? DEFAULT_RULES,
    undo,
    stderr: options.stderr,
    runBriefingJob: async () => ({ reportId: null }),
    runChat: options.runChat,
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
    readReport: () => null,
    briefingJobState: () => ({ running: false, startedAt: null }),
  });
  return {
    store,
    worker,
    handler,
    clock,
    port: DEFAULT_PORT,
    csrfToken: FIXED_CSRF,
    setNow(date: Date) {
      current = date;
    },
  };
}

export function seedStore(
  store: Store,
  input: {
    messages?: Message[];
    jobs?: Job[];
    goals?: Goal[];
    todos?: Todo[];
    watches?: Watch[];
  },
): void {
  store.write("messages", messagesFileSchema, { version: 1, items: input.messages ?? [] });
  store.write("jobs", jobsFileSchema, { version: 1, items: input.jobs ?? [] });
  store.write("goals", goalsFileSchema, { version: 1, items: input.goals ?? [] });
  store.write("todos", todosFileSchema, { version: 1, items: input.todos ?? [] });
  store.write("watches", watchesFileSchema, { version: 1, items: input.watches ?? [] });
  store.write("memory", memoryFileSchema, memoryEmpty());
}

export function enqueueChatSend(
  store: Store,
  text: string,
  now: Date,
  random: () => number = () => 0,
): string {
  const file = store.read("events", eventsFileSchema, emptyEvents());
  const { file: next, event } = enqueue(
    file,
    { userId: CHAT_USER, type: "chat_send", payload: { text, context: null } },
    now,
    random,
  );
  store.write("events", eventsFileSchema, next);
  return event.id;
}

export function enqueueEvent(
  store: Store,
  input: Parameters<typeof enqueue>[1],
  now: Date,
  random: () => number = () => 0,
): string {
  const file = store.read("events", eventsFileSchema, emptyEvents());
  const { file: next, event } = enqueue(file, input, now, random);
  store.write("events", eventsFileSchema, next);
  return event.id;
}

export function postChat(handler: ChatBoot["handler"], port: number, csrf: string, text: string) {
  return handler(
    postForm("/chat", { text, csrf, nonce: "abc123456789" }, { host: hostHeader(port), origin: originHeader(port) }, port),
  );
}

export function postCardConfirm(handler: ChatBoot["handler"], port: number, csrf: string, messageId: string) {
  return handler(
    postForm(
      `/cards/${messageId}/confirm`,
      { csrf, nonce: "def123456789" },
      { host: hostHeader(port), origin: originHeader(port) },
      port,
    ),
  );
}

export function postCardDecline(handler: ChatBoot["handler"], port: number, csrf: string, messageId: string) {
  return handler(
    postForm(
      `/cards/${messageId}/decline`,
      { csrf, nonce: "ghi123456789" },
      { host: hostHeader(port), origin: originHeader(port) },
      port,
    ),
  );
}

export function validTodoOutput() {
  return {
    reply: "我把这件事记成待办，请你确认。",
    intent: "todo" as const,
    card: {
      kind: "todo" as const,
      title: "去 Northwind 面试",
      date: "2026-12-17",
      time: "10:00",
      remind: "none" as const,
      goalId: GOAL_A,
      watchQuery: "Northwind 招聘动态",
    },
  };
}

export function validGoalOutput() {
  return {
    reply: "这是一个阶段目标，请确认。",
    intent: "goal" as const,
    card: {
      kind: "goal" as const,
      title: "拿到 AI 产品经理 offer",
      deadline: "2026-12-31",
      context: [
        { label: "城市", text: "上海或远程" },
        { label: "方向", text: "企业代理" },
      ],
      withGoalWatch: "心仪公司的招聘页",
    },
  };
}