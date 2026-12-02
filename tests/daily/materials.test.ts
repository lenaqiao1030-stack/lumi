import { describe, expect, it } from "vitest";
import { prepareMaterials } from "../../src/daily/materials.js";
import type { Material } from "./helpers/fixtures.js";
import { MATERIAL_URL, MATERIAL_URL_HASH, MATERIAL_URL_SLASH } from "./helpers/fixtures.js";

describe("prepareMaterials", () => {
  it("AC-1: 按网址去重合并,保留非空 snippet、text、publishedAt", () => {
    const input: Material[] = [
      { url: MATERIAL_URL_SLASH, title: "旧标题", snippet: "摘要片段" },
      {
        url: MATERIAL_URL_HASH,
        title: "新标题",
        text: "正文内容",
        publishedAt: "2026-12-01",
      },
    ];
    const out = prepareMaterials(input);
    expect(out).toHaveLength(1);
    expect(out[0]?.snippet).toBe("摘要片段");
    expect(out[0]?.text).toBe("正文内容");
    expect(out[0]?.publishedAt).toBe("2026-12-01");
    expect(out[0]?.title.length).toBeGreaterThan(0);
  });

  it("AC-1: 有 text 的条目排在前面,其余保持相对顺序", () => {
    const input: Material[] = [
      { url: "https://example.com/1", title: "一" },
      { url: "https://example.com/2", title: "二", text: "正文二" },
      { url: "https://example.com/3", title: "三" },
      { url: "https://example.com/4", title: "四", text: "正文四" },
      { url: "https://example.com/5", title: "五", snippet: "仅有摘要" },
    ];
    const out = prepareMaterials(input);
    expect(out.map((item) => item.url)).toEqual([
      "https://example.com/2",
      "https://example.com/4",
      "https://example.com/1",
      "https://example.com/3",
      "https://example.com/5",
    ]);
  });

  it("AC-1: 最多保留 20 条", () => {
    const input: Material[] = Array.from({ length: 25 }, (_, index) => ({
      url: `https://example.com/n-${index}`,
      title: `标题${index}`,
    }));
    expect(prepareMaterials(input)).toHaveLength(20);
  });

  it("AC-1: title、snippet、text 超长时按字符截断并标记", () => {
    const input: Material[] = [
      {
        url: MATERIAL_URL,
        title: "标".repeat(201),
        snippet: "摘".repeat(501),
        text: "正".repeat(3001),
      },
    ];
    const out = prepareMaterials(input);
    expect(out[0]?.title.length).toBeLessThanOrEqual(200 + "…(已截断)".length);
    expect(out[0]?.title).toContain("…(已截断)");
    expect(out[0]?.snippet.length).toBeLessThanOrEqual(500 + "…(已截断)".length);
    expect(out[0]?.snippet).toContain("…(已截断)");
    expect(out[0]?.text.length).toBeLessThanOrEqual(3000 + "…(已截断)".length);
    expect(out[0]?.text).toContain("…(已截断)");
  });
});