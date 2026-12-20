import { describe, expect, it } from "vitest";
import type { CheckRun } from "../../src/assistant/check.js";
import { alreadyAskedTimeChange, placeDecision, visibleSuggestions } from "../../src/pa/attention.js";
import { localDate } from "../../src/pa/clock.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import {
  suggestionSchema,
  suggestionsFileSchema,
  todosFileSchema,
  watchesFileSchema,
  type Suggestion,
  type Todo,
} from "../../src/schemas/index.js";
import {
  bootWatchCheck,
  flushMicrotasks,
  linkedTodoWatch,
  makeLinkedTodo,
  runsOf,
  type WatchCheckHarness,
} from "../helpers/watch-check-harness.js";

const NOW = new Date(2026, 11, 16, 9, 0, 0, 0);
const USER = "me";
const TODO_ID = "t_todo00000001";
const DATE = "2026-12-16";
const TIME = "09:00";

function suggestionsOf(live: WatchCheckHarness): Suggestion[] {
  return live.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items;
}

function todosOf(live: WatchCheckHarness): Todo[] {
  return live.store.read("todos", todosFileSchema, { version: 1, items: [] }).items;
}

function card(
  id: string,
  fields: Partial<Suggestion> & Pick<Suggestion, "todoId" | "kind">,
): Suggestion {
  return suggestionSchema.parse({
    id,
    userId: USER,
    goalId: null,
    materialId: null,
    runId: null,
    headline: "已有建议",
    proposedDate: DATE,
    proposedTime: TIME,
    status: "shown",
    queuedFor: null,
    resolution: null,
    createdAt: NOW.toISOString(),
    shownAt: NOW.toISOString(),
    resolvedAt: null,
    ...fields,
  });
}

function relevant(date: string, time: string | null, body: string): CheckRun {
  return {
    ok: true,
    output: { outcome: "relevant", timeChange: { date, time }, body },
    sources: [{ id: "s1", title: "招生页", url: "https://example.com/a" }],
    tokens: 4,
  };
}

async function finishWatch(live: WatchCheckHarness, watchId: string): Promise<void> {
  live.push("timer_due", { kind: "watch", targetId: watchId, scheduledFor: NOW.toISOString() });
  await live.worker.runOnce();
  await flushMicrotasks();
  await live.worker.runOnce();
}

function seedLinked(live: WatchCheckHarness, todo: Todo = makeLinkedTodo()): { todo: Todo; watchId: string } {
  const watch = linkedTodoWatch(todo.id);
  live.store.write("todos", todosFileSchema, { version: 1, items: [todo] });
  live.store.write("watches", watchesFileSchema, { version: 1, items: [watch] });
  return { todo, watchId: watch.id };
}

function shownDecisionCount(items: readonly Suggestion[], userId: string, today: string): number {
  return items.filter((item) => {
    if (item.userId !== userId) return false;
    if (item.kind !== "time_change" && item.kind !== "overdue" && item.kind !== "goal_due") return false;
    if (item.status === "shown" && item.shownAt !== null) {
      const at = new Date(item.shownAt);
      return !Number.isNaN(at.getTime()) && localDate(at) === today;
    }
    return item.status === "queued" && item.queuedFor === today;
  }).length;
}

describe("alreadyAskedTimeChange", () => {
  it("AC-1: 同待办同时间的 shown/queued/resolved 算问过,expired 与不同时间或别人的卡不算", () => {
    const shown = card("s_shown0000001", { todoId: TODO_ID, kind: "time_change", status: "shown" });
    const queued = card("s_queued000001", {
      todoId: TODO_ID,
      kind: "time_change",
      status: "queued",
      queuedFor: "2026-12-17",
      shownAt: null,
    });
    const kept = card("s_kept00000001", {
      todoId: TODO_ID,
      kind: "time_change",
      status: "resolved",
      resolution: "kept",
      resolvedAt: NOW.toISOString(),
    });
    const changed = card("s_changed00001", {
      todoId: TODO_ID,
      kind: "time_change",
      status: "resolved",
      resolution: "changed",
      resolvedAt: NOW.toISOString(),
    });
    const expired = card("s_expired00001", { todoId: TODO_ID, kind: "time_change", status: "expired" });
    const otherDate = card("s_otherdate001", {
      todoId: TODO_ID,
      kind: "time_change",
      proposedDate: "2026-12-18",
    });
    const otherTime = card("s_othertime001", {
      todoId: TODO_ID,
      kind: "time_change",
      proposedTime: "15:00",
    });
    const nullTime = card("s_nulltime0001", {
      todoId: TODO_ID,
      kind: "time_change",
      proposedTime: null,
    });
    const foreign = card("s_foreign00001", { todoId: TODO_ID, kind: "time_change", userId: "other" });
    const otherTodo = card("s_othertodo001", { todoId: "t_other0000001", kind: "time_change" });
    const trim = card("s_trim00000001", { todoId: TODO_ID, kind: "trim" });

    const asked = (items: readonly Suggestion[], date: string | null = DATE, time: string | null = TIME) =>
      alreadyAskedTimeChange(items, USER, TODO_ID, date, time);

    expect(asked([shown])).toBe(true);
    expect(asked([queued])).toBe(true);
    expect(asked([kept])).toBe(true);
    expect(asked([changed])).toBe(true);
    expect(asked([expired])).toBe(false);
    expect(asked([otherDate])).toBe(false);
    expect(asked([otherTime])).toBe(false);
    expect(asked([shown], DATE, null)).toBe(false);
    expect(asked([nullTime], DATE, TIME)).toBe(false);
    expect(asked([nullTime], DATE, null)).toBe(true);
    expect(asked([foreign])).toBe(false);
    expect(asked([otherTodo])).toBe(false);
    expect(asked([trim])).toBe(false);

    const frozen = Object.freeze([shown, expired]);
    expect(asked(frozen)).toBe(true);
    expect(frozen).toEqual([shown, expired]);
  });
});

describe("worker time change once", () => {
  it("AC-2: 同一 timeChange 连查 3 次只留第一张 shown 卡,并写下 3 条 Run", async () => {
    const live = bootWatchCheck({
      real: NOW,
      runCheck: async () => relevant(DATE, TIME, "截止改到 12 月 16 日[s1]"),
    });
    const { todo, watchId } = seedLinked(live);
    await finishWatch(live, watchId);
    const first = suggestionsOf(live)[0];
    expect(first?.status).toBe("shown");
    await finishWatch(live, watchId);
    await finishWatch(live, watchId);
    const items = suggestionsOf(live).filter((item) => item.kind === "time_change");
    expect(items).toHaveLength(1);
    expect(items[0]?.status).toBe("shown");
    expect(items[0]?.id).toBe(first?.id);
    expect(items[0]?.createdAt).toBe(first?.createdAt);
    expect(items[0]?.todoId).toBe(todo.id);
    expect(runsOf(live.store)).toHaveLength(3);
  });

  it("AC-3: 点保持不变后再查同一 timeChange,不新增卡且看板没有这件待办的卡", async () => {
    const live = bootWatchCheck({
      real: NOW,
      runCheck: async () => relevant(DATE, TIME, "截止改到 12 月 16 日[s1]"),
    });
    const { todo, watchId } = seedLinked(live);
    await finishWatch(live, watchId);
    const first = suggestionsOf(live)[0];
    expect(first).toBeDefined();
    live.push("suggestion_act", { suggestionId: first?.id ?? "", action: "keep" });
    await live.worker.runOnce();
    expect(suggestionsOf(live)[0]).toMatchObject({ status: "resolved", resolution: "kept" });
    await finishWatch(live, watchId);
    const items = suggestionsOf(live).filter((item) => item.kind === "time_change");
    expect(items).toHaveLength(1);
    expect(items[0]?.id).toBe(first?.id);
    expect(items[0]?.status).toBe("resolved");
    const visible = visibleSuggestions(suggestionsOf(live), todosOf(live), USER, localDate(NOW));
    expect(visible.filter((item) => item.todoId === todo.id)).toEqual([]);
  });

  it("AC-4: 新时间不同则旧卡过期并出新卡,再回到旧时间可再问", async () => {
    let change = { date: "2026-12-16", time: "09:00", body: "先改到 16 日[s1]" };
    const live = bootWatchCheck({
      real: NOW,
      runCheck: async () => relevant(change.date, change.time, change.body),
    });
    const { watchId } = seedLinked(live);
    await finishWatch(live, watchId);
    const first = suggestionsOf(live)[0];
    expect(first).toMatchObject({ proposedDate: "2026-12-16", status: "shown" });
    change = { date: "2026-12-18", time: "09:00", body: "再改到 18 日[s1]" };
    await finishWatch(live, watchId);
    expect(suggestionsOf(live).find((item) => item.id === first?.id)?.status).toBe("expired");
    const second = suggestionsOf(live).find((item) => item.status === "shown");
    expect(second).toMatchObject({ proposedDate: "2026-12-18", status: "shown" });
    change = { date: "2026-12-16", time: "09:00", body: "又回到 16 日[s1]" };
    await finishWatch(live, watchId);
    expect(suggestionsOf(live).find((item) => item.id === second?.id)?.status).toBe("expired");
    const third = suggestionsOf(live).find((item) => item.status === "shown");
    expect(third).toMatchObject({ proposedDate: "2026-12-16", status: "shown" });
    expect(third?.id).not.toBe(first?.id);
    expect(suggestionsOf(live).filter((item) => item.kind === "time_change")).toHaveLength(3);
  });

  it("AC-5: 完成待办后卡过期,撤销后恢复,再查同一 timeChange 不新增卡", async () => {
    const live = bootWatchCheck({
      real: NOW,
      runCheck: async () => relevant(DATE, TIME, "截止改到 12 月 16 日[s1]"),
    });
    const { todo, watchId } = seedLinked(live);
    await finishWatch(live, watchId);
    const first = suggestionsOf(live)[0];
    expect(first?.status).toBe("shown");
    live.push("todo_done", { todoId: todo.id, undoId: "u_undo00000001" });
    await live.worker.runOnce();
    expect(suggestionsOf(live)[0]?.status).toBe("expired");
    expect(todosOf(live)[0]?.status).toBe("done");
    live.offset.set(5000);
    live.push("undo", { undoId: "u_undo00000001" });
    await live.worker.runOnce();
    expect(todosOf(live)[0]?.status).toBe("open");
    expect(suggestionsOf(live)[0]?.status).toBe("shown");
    expect(suggestionsOf(live)[0]?.id).toBe(first?.id);
    await finishWatch(live, watchId);
    const items = suggestionsOf(live).filter((item) => item.kind === "time_change");
    expect(items).toHaveLength(1);
    expect(items[0]?.id).toBe(first?.id);
    expect(items[0]?.status).toBe("shown");
    expect(items[0]?.createdAt).toBe(first?.createdAt);
  });

  it("AC-6: 问过而不出卡时,当天待确认名额仍是 1 张", async () => {
    const live = bootWatchCheck({
      real: NOW,
      runCheck: async () => relevant(DATE, TIME, "截止改到 12 月 16 日[s1]"),
    });
    const { todo, watchId } = seedLinked(live);
    await finishWatch(live, watchId);
    expect(shownDecisionCount(suggestionsOf(live), USER, localDate(NOW))).toBe(1);
    await finishWatch(live, watchId);
    expect(shownDecisionCount(suggestionsOf(live), USER, localDate(NOW))).toBe(1);
    const later = placeDecision(
      { kind: "time_change", proposedDate: "2027-06-02", proposedTime: "11:00" },
      suggestionsOf(live),
      { userId: USER, date: "2027-06-01", time: "10:00" },
      NOW,
      { decide: { dailyMax: 1, urgentHours: 48 } },
    );
    expect(later.status).toBe("queued");
    expect(DEFAULT_RULES.decide.dailyMax).toBe(10);
    expect(suggestionsOf(live).filter((item) => item.todoId === todo.id && item.kind === "time_change")).toHaveLength(1);
  });
});
