import { describe, expect, it } from "vitest";
import { invitePage, cloudBar } from "../../src/cloud/pages.js";
import { firstCheckSteps } from "../../src/pa/check-steps.js";
import { stopLine } from "../../src/pa/watch-view.js";
import { nearLabel } from "../../src/pa/when.js";
import { renderAboutPage } from "../../src/server/pages/about.js";
import { themeCss } from "../../src/server/theme.js";
import { withCloud } from "../helpers/cloud-harness.js";
import { makeActiveWatch, makeRunningCheckJob, USER } from "../helpers/watch-check-harness.js";
import { createHarness, getRequest } from "./helpers/harness.js";

const NOW = new Date(2026, 11, 22, 10, 0);
const LOCAL = "只在你的电脑上运行";
const CLOUD = "内容存在云端，别人看不到，开发者维护时可能看到；你可以随时全部删除";

describe("P-58 小问题", () => {
  it("AC-5: 真实版的「关于 Lumi」说内容存在云端，和邀请页一致；本地版和演示不变", async () => {
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      const page = (await client.get("/about")).body;
      expect(page).toContain(CLOUD);
      expect(page).not.toContain(LOCAL);
    });
    expect(invitePage()).toContain("别人看不到，开发者维护时可能看到。");
    const local = renderAboutPage({ text: "", loadLines: 100, csrf: "x" });
    expect(local).toContain(LOCAL);
    expect(local).not.toContain(CLOUD);
  });

  it("P-76 AC-8: 「关于 Lumi」和邀请页写明话会发给谁，只写在用的；本地版不写", () => {
    const about = (hosted: boolean, modelNames: string[]): string => renderAboutPage({ text: "", loadLines: 100, csrf: "x", hosted, modelNames });
    for (const [names, said] of [[["Kimi", "DeepSeek"], "你说的话会发给 Kimi 和 DeepSeek 的模型来生成回答"], [["Kimi"], "你说的话会发给 Kimi 的模型来生成回答"]] as const) {
      expect(about(true, [...names])).toContain(said);
      expect(invitePage(names)).toContain(said);
    }
    expect(about(true, ["Kimi"]) + invitePage(["Kimi"])).not.toContain("DeepSeek");
    expect(about(false, [])).not.toContain("模型来生成回答");
  });

  it("AC-6: 小问号在「记忆」「追踪」标题里面；「保存」和下一个标题之间留空", async () => {
    const harness = createHarness();
    expect((await harness.handler(getRequest("/about", {}, harness.port))).body).toMatch(/<h2>记忆<details class="hint">/);
    expect((await harness.handler(getRequest("/watches", {}, harness.port))).body).toMatch(/<h1>追踪<details class="hint">/);
    expect(themeCss()).toContain("main > form + h2 { margin-top: var(--space-xl); }");
  });

  it("AC-7: 手机上底部那一行给右下角的光泡留出位置", () => {
    const bar = cloudBar(3, { state: "available" }, "saved");
    expect(bar).toMatch(/max-width:54rem\).*position:static;max-width:none;margin:0 8\.5rem 1\.5rem 1rem/);
  });

  it("AC-8: 到期写成「1月7日 周四」，不是今年的带上年份", () => {
    expect(nearLabel("2027-01-07", null, new Date(2027, 0, 2))).toBe("1月7日 周四");
    expect(nearLabel("2027-01-07", null, NOW)).toBe("2027年1月7日 周四");
    expect(nearLabel("到时再说", null, NOW)).toBe("到时再说");
  });

  it("AC-3: 昨天因为当天额度停的，今天不再说「明天接着查」", () => {
    const stop = { userId: USER, targetId: "w_watch0000001", reason: "today" as const, at: new Date(2026, 11, 21, 9, 5).toISOString() };
    expect(stopLine([stop], stop.targetId, NOW)).toBe("之前的额度用完了，今天接着查。");
    expect(stopLine([{ ...stop, reason: "trial" }], stop.targetId, NOW)).toBe("试用额度用完了，这条先停在这里。");
    expect(stopLine([stop], "w_watch0000002", NOW)).toBeNull();
  });

  it("AC-3: 第一次被额度拦下、后来查成了，对话里写后来的结果", () => {
    const watch = makeActiveWatch({ createdAt: new Date(2026, 11, 21, 9, 0).toISOString() });
    const job = makeRunningCheckJob(watch.id, { status: "done", startedAt: new Date(2026, 11, 21, 9, 5).toISOString(), endedAt: new Date(2026, 11, 21, 9, 5).toISOString() });
    const run = {
      id: "r_later0000001", userId: USER, watchId: watch.id, scheduledFor: NOW.toISOString(), status: "ok" as const, outcome: "no_change" as const,
      timeChange: null, body: null, sources: [], retryOf: null, jobId: "j_later0000001", createdAt: new Date(2026, 11, 22, 9, 5).toISOString(),
    };
    expect(firstCheckSteps(watch, [job], [run], NOW, 10)?.steps.at(-1)?.text).toBe("今天 09:05 查过：翻了一圈，暂时没有新消息。");
  });
});
