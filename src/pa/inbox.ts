import { eventSchema, type Event, type EventsFile } from "../schemas/pa.js";
import { newId } from "./ids.js";

export interface EnqueueInput {
  userId: string;
  type: Event["type"];
  payload: Event["payload"];
  dedupeKey?: string | null;
}

function clipText(text: string, max: number): string {
  return Array.from(text).slice(0, max).join("");
}

function requirePending(file: EventsFile, eventId: string): Event {
  const event = file.items.find((item) => item.id === eventId);
  if (event === undefined) {
    throw new Error(`事件不存在: ${eventId}`);
  }
  if (event.status !== "pending") {
    throw new Error(`事件 ${eventId} 不是 pending,当前为 ${event.status}`);
  }
  return event;
}

function replaceEvent(file: EventsFile, eventId: string, update: (event: Event) => Event): EventsFile {
  return {
    version: file.version,
    items: file.items.map((item) => (item.id === eventId ? update(item) : item)),
  };
}

export function enqueue(
  file: EventsFile,
  input: EnqueueInput,
  now: Date,
  random: () => number = Math.random,
): { file: EventsFile; event: Event; created: boolean } {
  const parsed = eventSchema.safeParse({
    id: newId("e", random),
    userId: input.userId,
    dedupeKey: input.dedupeKey ?? null,
    status: "pending",
    createdAt: now.toISOString(),
    processedAt: null,
    type: input.type,
    payload: input.payload,
  });
  if (!parsed.success) {
    throw parsed.error;
  }
  const event = parsed.data;
  if (event.dedupeKey !== null) {
    const existing = file.items.find(
      (item) => item.userId === event.userId && item.dedupeKey === event.dedupeKey && item.status !== "failed",
    );
    if (existing !== undefined) {
      return { file, event: existing, created: false };
    }
  }
  return {
    file: { version: file.version, items: [...file.items, event] },
    event,
    created: true,
  };
}

export function nextPending(file: EventsFile): Event | null {
  const pending = file.items.filter((item) => item.status === "pending");
  pending.sort((left, right) => {
    if (left.createdAt < right.createdAt) return -1;
    if (left.createdAt > right.createdAt) return 1;
    if (left.id < right.id) return -1;
    if (left.id > right.id) return 1;
    return 0;
  });
  return pending[0] ?? null;
}

export function markDone(file: EventsFile, eventId: string, now: Date): EventsFile {
  requirePending(file, eventId);
  return replaceEvent(file, eventId, (event) => ({
    ...event,
    status: "done",
    processedAt: now.toISOString(),
  }));
}

export function markFailed(file: EventsFile, eventId: string, now: Date, error: string): EventsFile {
  requirePending(file, eventId);
  return replaceEvent(file, eventId, (event) => ({
    ...event,
    status: "failed",
    processedAt: now.toISOString(),
    error: clipText(error, 500),
  }));
}

export function pendingCount(file: EventsFile): number {
  return file.items.filter((item) => item.status === "pending").length;
}
