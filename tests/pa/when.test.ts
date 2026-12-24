import { describe, expect, it } from "vitest";
import { nearLabel, whenText } from "../../src/pa/when.js";

describe("P-68 日期只有一种写法", () => {
  it.each([
    ["2026-12-23", null, "今天"],
    ["2026-12-23", "10:00", "今天 10:00"],
    ["2026-12-24", "09:30", "明天 09:30"],
    ["2026-12-22", null, "12月22日 周二"],
    ["2026-12-25", null, "12月25日 周五"],
    ["2026-12-30", "10:00", "12月30日 周三 10:00"],
    ["2027-01-04", null, "2027年1月4日 周一"],
    ["2025-12-30", null, "2025年12月30日 周二"],
  ])("AC-5: %s %s 写成 %s", (date, time, said) => {
    expect(whenText(date, time, "2026-12-23")).toBe(said);
    expect(nearLabel(date, time, new Date(2026, 11, 23, 9))).toBe(said);
  });

  it("AC-5: 12月31日看明天，写「明天」不写年份", () => {
    expect(whenText("2027-01-01", null, "2026-12-31")).toBe("明天");
  });
});
