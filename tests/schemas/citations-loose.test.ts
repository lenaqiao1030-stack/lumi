import { describe, expect, it } from "vitest";
import { fitMarked, sourceIdsInBody, standardIds, standardMarkers } from "../../src/schemas/citations.js";

describe("P-70 来源编号写得不标准", () => {
  it("AC-12: 一看就知道是哪个的，改成 [sN]", () => {
    expect(["甲[1]", "甲【s1】", "甲[S1]", "甲(s1)", "甲（s1）", "甲[s1, s2]", "甲[1，2]", "甲[s1][2]", "甲[ s1 ]"].map(standardMarkers)).toEqual([
      "甲[s1]", "甲[s1]", "甲[s1]", "甲[s1]", "甲[s1]", "甲[s1][s2]", "甲[s1][s2]", "甲[s1][s2]", "甲[s1]",
    ]);
    expect(["s1", "S1", "1", "[s1]", "s1, s2"].map(standardIds)).toEqual([["s1"], ["s1"], ["s1"], ["s1"], ["s1", "s2"]]);
  });

  it("AC-12: 不是编号的不动；没写编号的不补", () => {
    for (const text of ["第十六届已办完", "名额 12 人(12)", "售价[10,000]元", "[2026]年", "（1）报名", "见 s1", "[待定]"]) {
      expect(standardMarkers(text)).toBe(text);
      expect(sourceIdsInBody(standardMarkers(text))).toEqual([]);
    }
    expect(standardIds("来源一")).toEqual(["来源一"]);
  });

  it("AC-12: 改完变长、超过字数的截正文，编号一个不少", () => {
    const body = fitMarked(standardMarkers(`${"字".repeat(74)}[1, 2]`), 80);
    expect(body).toHaveLength(80);
    expect(sourceIdsInBody(body)).toEqual(["s1", "s2"]);
  });
});
