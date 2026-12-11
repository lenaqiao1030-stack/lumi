import { describe, expect, it } from "vitest";
import { verifySources } from "../../../src/assistant/harness/sources.js";

const pages = [
  { id: "s1", title: "页一", url: "https://a.example/1", text: "a" },
  { id: "s2", title: "页二", url: "https://a.example/2", text: "b" },
] as const;

describe("harness verifySources", () => {
  it("AC-21: unknownIds、unsourced、others 无来源与 sources 顺序", () => {
    const badRef = verifySources({ facts: ["事实[s9]"], others: [] }, [...pages]);
    expect(badRef.ok).toBe(false);
    expect(badRef.unknownIds).toContain("s9");

    const unsourced = verifySources({ facts: ["无来源事实", "有来源[s1]"], others: [] }, [...pages]);
    expect(unsourced.ok).toBe(false);
    expect(unsourced.unsourced).toEqual([0]);

    const othersOk = verifySources({ facts: ["事实[s1]"], others: ["副文无来源"] }, [...pages]);
    expect(othersOk.ok).toBe(true);

    const ok = verifySources({ facts: ["事实[s2]和[s1]"], others: ["注[s1]"] }, [...pages]);
    expect(ok.ok).toBe(true);
    expect(ok.sources.map((s: { id: string }) => s.id)).toEqual(["s1", "s2"]);
    expect(ok.sources[0]?.url).toBe(pages[0].url);
    expect(ok.sources[1]?.title).toBe(pages[1].title);
  });
});