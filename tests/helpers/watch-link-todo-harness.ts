import type { DraftWatch } from "../../src/schemas/chat.js";
import type { Todo, WatchesFile } from "../../src/schemas/index.js";
import { makeTodo } from "./chat-harness.js";

export const LINK_TODO_ID = "t_watchlink001";

export function emptyWatchesFile(): WatchesFile {
  return { version: 1, items: [] };
}

export function linkableTodo(overrides: Partial<Todo> = {}): Todo {
  return makeTodo({
    id: LINK_TODO_ID,
    title: "Anthropic 产品经理二面",
    date: "2026-12-23",
    time: "14:00",
    goalId: null,
    kind: "once",
    status: "open",
    ...overrides,
  });
}

export function draftWatchCard(until: string | null = null, query = "Anthropic 招聘与面试安排"): DraftWatch {
  return { kind: "watch", query, until };
}