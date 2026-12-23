import { describe, expect, it } from "vitest";
import { PAGE_CHANGED } from "../../src/assistant/recheck/index.js";
import { latestLine } from "../../src/pa/watch-view.js";
import type { Run, Watch } from "../../src/schemas/index.js";
import { renderTodoWatchSection } from "../../src/server/pages/todos.js";
import { renderWatchesPage } from "../../src/server/pages/watches.js";
import { makeWatch } from "../helpers/chat-more-harness.js";
import { withoutLumiScript } from "../helpers/page-script.js";

const NOW = new Date(2026, 11, 12, 15, 0, 0);

function run(overrides: Partial<Run> = {}): Run {
  const createdAt = overrides.createdAt ?? new Date(2026, 11, 10, 9, 5, 0, 0).toISOString();
  return {
    id: "r_runrunrun001",
    userId: "me",
    watchId: "w_watchwatch01",
    scheduledFor: createdAt,
    status: "ok",
    outcome: "relevant",
    timeChange: null,
    body: "有更新。",
    sources: [],
    retryOf: null,
    jobId: null,
    createdAt,
    ...overrides,
  };
}

function page(watches: Watch[], runs: Run[]): string {
  return renderWatchesPage({
    watches,
    todos: [],
    goals: [],
    runs,
    userId: "me",
    now: NOW,
    csrf: "token",
  });
}

function h2Section(html: string, title: string): string {
  const start = `<h2>${title}</h2>`;
  const at = html.indexOf(start);
  if (at < 0) return "";
  const rest = html.slice(at + start.length);
  const next = rest.indexOf("<h2>");
  return next < 0 ? rest : rest.slice(0, next);
}

describe("watches records", () => {
  it("AC-9: 有 Run 的进行中追踪在行下折叠追踪记录，按时间倒序最多 10 条", () => {
    const added = makeWatch({ id: "w_added0000001", query: "岗位更新" });
    const auto = makeWatch({
      id: "w_auto000000001",
      source: "auto",
      reason: "和招聘有关",
      query: "竞品动态",
    });
    const addedRuns = Array.from({ length: 11 }, (_, index) => {
      const createdAt = new Date(2026, 11, 10, 8, index, 0, 0).toISOString();
      if (index === 10) {
        return run({
          id: "r_" + String(index).padStart(12, "a"),
          watchId: added.id,
          body: "最新一句",
          createdAt,
          sources: [{ id: "s1", url: "https://example.com/job", title: "招聘页" }],
        });
      }
      if (index === 9) {
        return run({
          id: "r_" + String(index).padStart(12, "a"),
          watchId: added.id,
          outcome: "weak",
          body: "弱的一句",
          createdAt,
        });
      }
      if (index === 8) {
        return run({
          id: "r_" + String(index).padStart(12, "a"),
          watchId: added.id,
          outcome: "no_change",
          body: "不写出来",
          createdAt,
        });
      }
      if (index === 7) {
        return run({
          id: "r_" + String(index).padStart(12, "a"),
          watchId: added.id,
          status: "failed",
          outcome: null,
          body: "失败原文",
          createdAt,
        });
      }
      return run({
        id: "r_" + String(index).padStart(12, "a"),
        watchId: added.id,
        body: index === 0 ? "不该出现" : "填充" + String(index),
        createdAt,
      });
    });
    const html = page(
      [added, auto],
      [
        ...addedRuns,
        run({
          id: "r_foreign00001",
          userId: "other",
          watchId: added.id,
          body: "别人的全文",
          createdAt: new Date(2026, 11, 10, 9, 0, 0, 0).toISOString(),
        }),
        run({
          id: "r_autorun00001",
          watchId: auto.id,
          body: "自动这条",
          createdAt: new Date(2026, 11, 10, 9, 6, 0, 0).toISOString(),
          sources: [{ id: "s2", url: "https://example.com/auto", title: "竞品页" }],
        }),
      ],
    );
    expect(html.match(/<summary>追踪记录<\/summary>/g)).toHaveLength(2);
    expect(html).not.toContain("<details open");
    const addedRow = h2Section(html, "你添加的");
    expect(addedRow.indexOf('class="menu"')).toBeGreaterThanOrEqual(0);
    expect(addedRow.indexOf("追踪记录")).toBeGreaterThan(addedRow.indexOf('class="menu"'));
    expect(addedRow.indexOf("最新一句")).toBeLessThan(addedRow.indexOf("弱的一句"));
    expect(addedRow.indexOf("弱的一句")).toBeLessThan(addedRow.indexOf("无更新"));
    expect(addedRow.indexOf("无更新")).toBeLessThan(addedRow.indexOf("没查成"));
    expect(addedRow).toContain("12月10日 08:10 · 岗位更新");
    expect(addedRow).toContain("<span>相关</span>");
    expect(addedRow).toContain("<span>弱相关</span>");
    expect(addedRow).toContain("这次没查成，晚点我再去翻翻。");
    expect(addedRow).toContain('<a href="https://example.com/job" target="_blank" rel="noopener noreferrer">招聘页</a>');
    expect(addedRow).not.toContain("不该出现");
    expect(addedRow).not.toContain("不写出来");
    expect(addedRow).not.toContain("失败原文");
    expect(addedRow).not.toContain("别人的全文");
    for (let index = 1; index <= 6; index += 1) expect(addedRow).toContain("填充" + String(index));
    const autoRow = h2Section(html, "自动添加");
    expect(autoRow).toContain("追踪记录");
    expect(autoRow).toContain("12月10日 09:06 · 竞品动态");
    expect(autoRow).toContain("自动这条");
    expect(autoRow).toContain('<a href="https://example.com/auto" target="_blank" rel="noopener noreferrer">竞品页</a>');
  });

  it("AC-10: 没有本人 Run 的追踪不输出追踪记录，已结束分组仍是一行", () => {
    const html = page(
      [
        makeWatch({ id: "w_empty0000001", query: "还没结果" }),
        makeWatch({ id: "w_foreign00001", query: "只有别人" }),
        makeWatch({
          id: "w_ended0000001",
          query: "已经结束",
          status: "ended",
          endReason: "stopped",
          endedAt: "2026-12-01T00:00:00.000Z",
          nextCheckAt: null,
        }),
      ],
      [
        run({ id: "r_otheronly001", userId: "other", watchId: "w_foreign00001", body: "别人的全文" }),
        run({ id: "r_endedrun0001", watchId: "w_ended0000001", body: "结束追踪的全文" }),
      ],
    );
    expect(html).not.toContain("追踪记录");
    expect(html).not.toContain("别人的全文");
    expect(html).not.toContain("结束追踪的全文");
    expect(html).toContain("还没结果");
    expect(html).toContain("已经结束");
    expect(html).toContain("你停止了");
    expect(html).toContain("还没查过");
  });

  it("AC-11: 来源是 http 或 https 时新窗口打开并带 rel，其他协议只显示转义后的标题", () => {
    const html = page(
      [makeWatch({ query: "来源检查" })],
      [
        run({
          sources: [
            { id: "s1", url: "https://example.com/ok", title: "安全" },
            { id: "s2", url: "javascript:alert(1)", title: "危险标题" },
            { id: "s3", url: "ftp://example.com/a", title: "文件" },
            { id: "s4", url: "http://example.com/plain", title: "明文" },
          ],
        }),
      ],
    );
    const records = html.slice(html.indexOf("追踪记录"));
    expect(records).toContain('<a href="https://example.com/ok" target="_blank" rel="noopener noreferrer">安全</a>');
    expect(records).toContain('<a href="http://example.com/plain" target="_blank" rel="noopener noreferrer">明文</a>');
    expect(records).toContain("s2 · 危险标题");
    expect(records).toContain("s3 · 文件");
    expect(records).not.toContain("javascript:");
    expect(records).not.toContain("ftp:");
  });

  it("AC-12: 正文和来源标题里的 script 被转义，页面不含脚本", () => {
    const html = page(
      [makeWatch({ query: "转义检查" })],
      [
        run({
          body: "<script>alert(1)</script>",
          sources: [{ id: "s1", url: "https://example.com/safe", title: "<script>alert(2)</script>" }],
        }),
      ],
    );
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;script&gt;alert(2)&lt;/script&gt;");
    expect(withoutLumiScript(html)).not.toContain("<script");
    expect(withoutLumiScript(html)).not.toMatch(/<script/i);
  });

  it("AC-13: 待办详情的追踪记录输出与移动函数前一致", () => {
    const created = new Date(2026, 11, 10, 9, 5, 0, 0).toISOString();
    const html = renderTodoWatchSection({
      todoId: "t_todotodo0001",
      userId: "me",
      now: NOW,
      watches: [makeWatch({ source: "with_todo", todoId: "t_todotodo0001", goalId: null, query: "OpenAI 发布会日期" })],
      runs: [
        run({
          body: "面试改到下周三上午。",
          createdAt: created,
          sources: [{ id: "s1", url: "https://example.com/news", title: "发布会页面" }],
        }),
      ],
    });
    expect(html).toContain("正在追踪");
    expect(html).toContain("<li><p>OpenAI 发布会日期</p><p>12月10日 09:05 查过：面试改到下周三上午。</p></li>");
    expect(html).toContain(
      '<details><summary>追踪记录</summary><ul><li><p>12月10日 09:05 · OpenAI 发布会日期 <span>相关</span></p><p>面试改到下周三上午。</p><p>s1 · <a href="https://example.com/news" target="_blank" rel="noopener noreferrer">发布会页面</a></p></li></ul></details>',
    );
  });

  it("AC-14: 去掉 [sN] 后正文超过 40 字时 latestLine 返回前 40 字加省略号，正好 40 字或更短时不加", () => {
    const today = new Date(2026, 11, 12, 9, 0, 0, 0).toISOString();
    const line = (body: string): string => latestLine([run({ body, createdAt: today })], NOW);
    expect(line("甲".repeat(41))).toBe("今天 09:00 查过：" + "甲".repeat(40) + "…");
    expect(line("甲".repeat(40))).toBe("今天 09:00 查过：" + "甲".repeat(40));
    expect(line("甲".repeat(40) + "[s1][s2]")).toBe("今天 09:00 查过：" + "甲".repeat(40));
    expect(line("有更新")).toBe("今天 09:00 查过：有更新");
    const html = page(
      [makeWatch({ query: "长摘要" })],
      [run({ body: "乙".repeat(41), createdAt: today })],
    );
    const summary = html.slice(html.indexOf("<p>长摘要</p>"), html.indexOf("追踪记录"));
    expect(summary).toContain("今天 09:00 查过：" + "乙".repeat(40) + "…");
    expect(summary).not.toContain("乙".repeat(41));
    expect(html).toContain("<p>" + "乙".repeat(41) + "</p>");
  });
});

describe("P-53 看板写明几点看的", () => {
  it("AC-8: 写上次看的时间和结果，没查成也写；没判断过的变化能直接点开", () => {
    const today = new Date(2026, 11, 12, 9, 0, 0, 0).toISOString();
    const watch = makeWatch({ query: "报名时间" });
    const line = (overrides: Partial<Run>): string => page([watch], [run({ watchId: watch.id, createdAt: today, ...overrides })]);
    expect(line({ outcome: "no_change", body: null })).toContain("<p>今天 09:00 查过：翻了一圈，暂时没有新消息。</p>");
    expect(line({ status: "failed", outcome: null, body: null })).toContain("<p>今天 09:00 没查成，晚点我再去翻翻。</p>");
    const source = { id: "s1", url: "https://example.com/signup?a=1&b=2", title: "报名页" };
    const link = '<p>今天 09:00 查过：<a href="https://example.com/signup?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">页面有变化，点开看看</a></p>';
    const changed = { outcome: "weak" as const, body: `${PAGE_CHANGED}[s1]`, sources: [source] };
    expect(line(changed)).toContain(link);
    const todo = renderTodoWatchSection({ watches: [{ ...watch, todoId: "t_todo00000001" }], runs: [run({ watchId: watch.id, createdAt: today, ...changed })], todoId: "t_todo00000001", userId: "me", now: NOW });
    expect(todo).toContain(link);
    expect(line({ ...changed, sources: [{ ...source, url: "javascript:alert(1)" }] })).not.toContain("href=\"javascript");
  });
});
