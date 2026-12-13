import { describe, expect, it } from "vitest";
import { nextMonday, placeDecision, type DecisionDraft } from "../../src/pa/attention.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { suggestionSchema, type Suggestion, type Todo } from "../../src/schemas/index.js";

const NOW = new Date(2026, 11, 16, 9, 0, 0, 0);
const FAR: DecisionDraft = { kind: "time_change", proposedDate: "2027-06-02", proposedTime: "11:00" };

function todo(date: string | null, time: string | null): Pick<Todo, "userId" | "date" | "time"> {
  return { userId: "me", date, time };
}

function shown(id: string, kind: Suggestion["kind"], shownAt = NOW.toISOString()): Suggestion {
  return suggestionSchema.parse({
    id,
    userId: "me",
    kind,
    todoId: "t_filler000001",
    goalId: null,
    materialId: null,
    runId: null,
    headline: "已有建议",
    proposedDate: "2027-04-01",
    proposedTime: null,
    status: "shown",
    queuedFor: null,
    resolution: null,
    createdAt: shownAt,
    shownAt,
    resolvedAt: null,
  });
}

describe("attention placeDecision", () => {
  it("AC-7: placeDecision 对 dailyMax 为 2 的规则生效", () => {
    const rules = { decide: { dailyMax: 2, urgentHours: 48 } };
    const open = todo("2027-06-01", "10:00");
    expect(placeDecision(FAR, [], open, NOW, rules).status).toBe("shown");
    const one = [shown("s_000000000001", "time_change")];
    expect(placeDecision(FAR, one, open, NOW, rules).status).toBe("shown");
    const two = [shown("s_000000000001", "time_change"), shown("s_000000000002", "overdue")];
    const queued = placeDecision(FAR, two, open, NOW, rules);
    expect(queued).toMatchObject({ status: "queued", queuedFor: "2026-12-17", shownAt: null });
    const soon: DecisionDraft = { kind: "time_change", proposedDate: "2026-12-17", proposedTime: "15:00" };
    expect(placeDecision(soon, two, open, NOW, rules).status).toBe("shown");
    const trims = [shown("s_000000000001", "trim"), shown("s_000000000002", "trim")];
    expect(placeDecision(FAR, trims, open, NOW, rules).status).toBe("shown");
    expect(DEFAULT_RULES.decide.dailyMax).toBe(10);
  });

  it("AC-11: 下周一：周三取 5 天后，周一取 7 天后，周日取 1 天后", () => {
    expect(nextMonday("2026-12-16")).toBe("2026-12-21");
    expect(nextMonday("2026-12-14")).toBe("2026-12-21");
    expect(nextMonday("2026-12-13")).toBe("2026-12-14");
  });
});
