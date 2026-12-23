import { describe, expect, it } from "vitest";
import {
  InMemoryEvidenceStore,
  canonicalEvidenceUrl,
  compactEvidencePages,
  loadVerifiedEvidence,
  saveVerifiedEvidence,
  type EvidenceReusePolicy,
} from "../../../src/assistant/harness/evidence.js";

const NOW = new Date("2026-12-23T12:00:00.000Z");

function policy(overrides: Partial<EvidenceReusePolicy> = {}): EvidenceReusePolicy {
  return {
    scope: { userId: "user-a", targetId: "watch-1", workflowId: "trial-1" },
    mode: "reuse_if_fresh",
    maxAgeMs: 15 * 60_000,
    minimumSources: 1,
    ...overrides,
  };
}

describe("P-48 资料复用", () => {
  it("AC-1: canonical URL 去 fragment、默认端口和追踪参数，但保留业务参数", () => {
    expect(
      canonicalEvidenceUrl(
        "HTTPS://News.Example:443/jobs/?utm_source=x&id=42&fbclid=noise#section",
      ),
    ).toBe("https://news.example/jobs?id=42");
  });

  it("AC-2: 重复 URL 与重复片段只保留一次，原文链接和独有数字仍在", () => {
    const shared = "这是一段足够长、会在两个网页里完全重复的公共背景说明，不能重复送进写作上下文。";
    const pages = compactEvidencePages([
      {
        id: "s9",
        title: "第一页",
        url: "https://news.example/a?utm_source=x",
        text: `${shared}\n\n截止日期是 2026-12-30。`,
      },
      {
        id: "s10",
        title: "同页变体",
        url: "https://news.example/a/#top",
        text: "不应留下",
      },
      {
        id: "s11",
        title: "第二页",
        url: "https://other.example/b",
        text: `${shared}\n\n面试时间是 09:30。`,
      },
    ]);
    expect(pages).toHaveLength(2);
    expect(pages.map((page) => page.id)).toEqual(["s1", "s2"]);
    expect(pages[0]?.url).toBe("https://news.example/a?utm_source=x");
    expect(pages[1]?.url).toBe("https://other.example/b");
    expect(pages[0]?.text).toContain("2026-12-30");
    expect(pages[1]?.text).toContain("09:30");
    expect(pages[1]?.text).not.toContain(shared);
  });

  it("AC-3: 只复用同用户、同目标、同工作流、同查询且在有效期内的核验来源", async () => {
    const store = new InMemoryEvidenceStore();
    const saved = await saveVerifiedEvidence({
      store,
      policy: policy(),
      query: "Northwind 招聘",
      now: NOW,
      pages: [{ id: "s1", title: "来源", url: "https://jobs.example/a", text: "岗位仍开放。" }],
      verifiedSourceIds: ["s1"],
    });
    expect(saved).toBe(true);

    await expect(
      loadVerifiedEvidence({ store, policy: policy(), query: "Northwind 招聘", now: NOW }),
    ).resolves.toHaveLength(1);
    await expect(
      loadVerifiedEvidence({
        store,
        policy: policy({
          scope: { userId: "user-b", targetId: "watch-1", workflowId: "trial-1" },
        }),
        query: "Northwind 招聘",
        now: NOW,
      }),
    ).resolves.toBeNull();
    await expect(
      loadVerifiedEvidence({ store, policy: policy(), query: "另一家公司", now: NOW }),
    ).resolves.toBeNull();
  });

  it("AC-4: 过期、时间敏感强制刷新、来源不足和脏缓存都回退实时研究", async () => {
    const store = new InMemoryEvidenceStore();
    await saveVerifiedEvidence({
      store,
      policy: policy(),
      query: "最新岗位",
      now: NOW,
      pages: [{ id: "s1", title: "来源", url: "https://jobs.example/a", text: "岗位开放。" }],
      verifiedSourceIds: ["s1"],
    });
    const expired = new Date(NOW.getTime() + 15 * 60_000 + 1);
    await expect(
      loadVerifiedEvidence({ store, policy: policy(), query: "最新岗位", now: expired }),
    ).resolves.toBeNull();
    await expect(
      loadVerifiedEvidence({
        store,
        policy: policy({ maxAgeMs: 60 * 60_000 }),
        query: "最新岗位",
        now: expired,
      }),
    ).resolves.toBeNull();
    await expect(
      loadVerifiedEvidence({
        store,
        policy: policy({ mode: "refresh" }),
        query: "最新岗位",
        now: NOW,
      }),
    ).resolves.toBeNull();
    await expect(
      loadVerifiedEvidence({
        store,
        policy: policy({ minimumSources: 2 }),
        query: "最新岗位",
        now: NOW,
      }),
    ).resolves.toBeNull();

    const dirtyStore = { get: () => ({ not: "an evidence entry" }), put: () => undefined };
    await expect(
      loadVerifiedEvidence({ store: dirtyStore, policy: policy(), query: "最新岗位", now: NOW }),
    ).resolves.toBeNull();
  });

  it("AC-5: 空来源和失败结果不形成错误负缓存", async () => {
    const store = new InMemoryEvidenceStore();
    const saved = await saveVerifiedEvidence({
      store,
      policy: policy(),
      query: "今天有没有变化",
      now: NOW,
      pages: [],
      verifiedSourceIds: [],
    });
    expect(saved).toBe(false);
    await expect(
      loadVerifiedEvidence({ store, policy: policy(), query: "今天有没有变化", now: NOW }),
    ).resolves.toBeNull();
  });

  it("AC-6: 长生命周期缓存有容量上限，并按最近使用淘汰", async () => {
    const store = new InMemoryEvidenceStore(2);
    const save = (workflowId: string) => saveVerifiedEvidence({
      store,
      policy: policy({ scope: { userId: "user-a", targetId: "watch-1", workflowId } }),
      query: workflowId,
      now: NOW,
      pages: [{ id: "s1", title: "来源", url: `https://example.com/${workflowId}`, text: `${workflowId} 的公开资料。` }],
      verifiedSourceIds: ["s1"],
    });
    await save("one");
    await save("two");
    await loadVerifiedEvidence({
      store,
      policy: policy({ scope: { userId: "user-a", targetId: "watch-1", workflowId: "one" } }),
      query: "one",
      now: NOW,
    });
    await save("three");
    await expect(loadVerifiedEvidence({
      store,
      policy: policy({ scope: { userId: "user-a", targetId: "watch-1", workflowId: "two" } }),
      query: "two",
      now: NOW,
    })).resolves.toBeNull();
    await expect(loadVerifiedEvidence({
      store,
      policy: policy({ scope: { userId: "user-a", targetId: "watch-1", workflowId: "one" } }),
      query: "one",
      now: NOW,
    })).resolves.toHaveLength(1);
  });
});
