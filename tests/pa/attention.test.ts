import { describe, expect, it } from "vitest";
import { askNow, nextMonday } from "../../src/pa/attention.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";

const NOW = new Date(2026, 11, 16, 9, 0, 0, 0);
describe("attention askNow", () => {
  it("AC-7: 要你定的事当场问,没有名额,也不排到第二天", () => {
    expect(askNow(NOW)).toEqual({ status: "shown", shownAt: NOW.toISOString(), queuedFor: null });
    expect(DEFAULT_RULES).not.toHaveProperty("decide");
  });

  it("AC-11: 下周一：周三取 5 天后，周一取 7 天后，周日取 1 天后", () => {
    expect(nextMonday("2026-12-16")).toBe("2026-12-21");
    expect(nextMonday("2026-12-14")).toBe("2026-12-21");
    expect(nextMonday("2026-12-13")).toBe("2026-12-14");
  });
});
