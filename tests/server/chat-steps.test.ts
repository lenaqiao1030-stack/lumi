import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runsFileSchema } from "../../src/schemas/index.js";
import {
  CHAT_USER,
  GOAL_A,
  bootChat,
  makeChatJob,
  makeGoal,
  makeMessage,
  seedStore,
  validGoalOutput,
  validTodoOutput,
} from "../helpers/chat-harness.js";
import { validWatchOutput } from "../helpers/chat-more-harness.js";
import { makeActiveWatch, makeFailedRun, makeRunningCheckJob } from "../helpers/watch-check-harness.js";
import { withoutLumiScript } from "../helpers/page-script.js";
import { getRequest } from "./helpers/harness.js";

const NOW = new Date(2026, 11, 12, 8, 30, 0);
const WATCH_ID = "w_stepwatch001";
const JOB_ID = "j_stepjob00001";

function watchAt(createdAt: string) {
  return makeActiveWatch({
    id: WATCH_ID,
    userId: CHAT_USER,
    createdAt,
    query: "Northwind 招聘页",
  });
}

function runningWrite(watchId: string) {
  return makeRunningCheckJob(watchId, {
    id: JOB_ID,
    userId: CHAT_USER,
    progress: { stage: "write", pagesRead: 3 },
    startedAt: NOW.toISOString(),
  });
}

function cardMessage(
  id: string,
  kind: "todo" | "goal" | "watch" | "auto_watch",
  status: "pending" | "confirmed" | "declined",
  resultIds: string[],
) {
  const data =
    kind === "goal"
      ? validGoalOutput().card
      : kind === "watch"
        ? validWatchOutput().card
        : kind === "auto_watch"
          ? { query: "竞品动态", reason: "和面试有关" }
          : validTodoOutput().card;
  return makeMessage({
    id,
    role: "lumi",
    text: "请确认",
    createdAt: NOW.toISOString(),
    card: { kind, status, data, resultIds },
  });
}

describe("chat check steps", () => {
  it("AC-11: 确认后的复述卡在比对阶段显示两步，并每 2 秒刷新", async () => {
    const boot = bootChat({ start: NOW });
    const watch = watchAt(new Date(NOW.getTime() - 60_000).toISOString());
    seedStore(boot.store, {
      messages: [cardMessage("c_stepcard0001", "todo", "confirmed", ["t_todotodo0001", watch.id])],
      watches: [watch],
      jobs: [runningWrite(watch.id)],
      goals: [makeGoal()],
    });
    const page = await boot.handler(getRequest("/chat", {}, boot.port));
    const article = /<article class="msg-lumi"[^>]*>[\s\S]*?<\/article>/.exec(page.body)?.[0] ?? "";
    expect(article).toContain('<ol class="steps">');
    expect(article.indexOf("查看 ›")).toBeGreaterThan(-1);
    expect(article.indexOf("查看 ›")).toBeLessThan(article.indexOf('<ol class="steps">'));
    const items = [...article.matchAll(/<li class="(step-done|step-doing)">([^<]*)<\/li>/g)];
    expect(items).toHaveLength(2);
    expect(items[0]?.[1]).toBe("step-done");
    expect(items[0]?.[2]).toBe("看了 3 个网页");
    expect(items[1]?.[1]).toBe("step-doing");
    expect(items[1]?.[2]).toBe("Lumi 正在比对有没有新变化…");
    expect(page.body).toContain('<meta http-equiv="refresh" content="2">');
  });

  it("AC-12: 目标卡和追踪卡确认后显示步骤；待确认、不采纳、没有追踪和自动添加不显示", async () => {
    const createdAt = new Date(NOW.getTime() - 60_000).toISOString();
    const cases: {
      id: string;
      kind: "todo" | "goal" | "watch" | "auto_watch";
      status: "pending" | "confirmed" | "declined";
      resultIds: string[];
      shown: boolean;
    }[] = [
      { id: "c_goalcard0001", kind: "goal", status: "confirmed", resultIds: [GOAL_A, WATCH_ID], shown: true },
      { id: "c_watchcard001", kind: "watch", status: "confirmed", resultIds: [WATCH_ID], shown: true },
      { id: "c_pendcard0001", kind: "todo", status: "pending", resultIds: [WATCH_ID], shown: false },
      { id: "c_skipcard0001", kind: "todo", status: "declined", resultIds: [WATCH_ID], shown: false },
      { id: "c_plaincard001", kind: "todo", status: "confirmed", resultIds: ["t_todotodo0001"], shown: false },
      { id: "c_autocard0001", kind: "auto_watch", status: "confirmed", resultIds: [WATCH_ID], shown: false },
    ];
    for (const row of cases) {
      const boot = bootChat({ start: NOW });
      const watch = watchAt(createdAt);
      seedStore(boot.store, {
        messages: [cardMessage(row.id, row.kind, row.status, row.resultIds)],
        watches: [watch],
        jobs: [runningWrite(watch.id)],
        goals: [makeGoal()],
      });
      const page = await boot.handler(getRequest("/chat", {}, boot.port));
      if (row.shown) {
        expect(page.body, row.id).toContain('<ol class="steps">');
        expect(page.body, row.id).toContain("Lumi 正在比对有没有新变化…");
      } else {
        expect(page.body, row.id).not.toContain('<ol class="steps">');
      }
    }
  });

  it("AC-13: 步骤都已结束且没有进行中的对话时不刷新；有进行中的对话时仍刷新", async () => {
    const quiet = bootChat({ start: NOW });
    const watch = watchAt(new Date(NOW.getTime() - 60_000).toISOString());
    const done = makeRunningCheckJob(watch.id, {
      id: "j_donejob00001",
      userId: CHAT_USER,
      status: "done",
      progress: { stage: "done", pagesRead: 2 },
      startedAt: NOW.toISOString(),
      endedAt: NOW.toISOString(),
    });
    seedStore(quiet.store, {
      messages: [cardMessage("c_quietcard001", "todo", "confirmed", [watch.id])],
      watches: [watch],
      jobs: [done],
    });
    quiet.store.write("runs", runsFileSchema, {
      version: 1,
      items: [
        makeFailedRun(watch.id, {
          id: "r_quietrun0001",
          userId: CHAT_USER,
          status: "ok",
          outcome: "no_change",
          body: null,
          jobId: done.id,
          createdAt: NOW.toISOString(),
        }),
      ],
    });
    const settled = await quiet.handler(getRequest("/chat", {}, quiet.port));
    expect(settled.body).toContain('<ol class="steps">');
    expect(settled.body).not.toContain('<meta http-equiv="refresh"');

    const thinking = bootChat({ start: NOW });
    seedStore(thinking.store, {
      messages: [makeMessage({ role: "user", text: "思考中" })],
      jobs: [makeChatJob({ startedAt: NOW.toISOString() })],
    });
    const live = await thinking.handler(getRequest("/chat", {}, thinking.port));
    expect(live.body).toContain('<meta http-equiv="refresh" content="2">');
    expect(live.body).toContain("Lumi 正在想…");
  });

  it("AC-14: 步骤里的结果文字会转义", async () => {
    const boot = bootChat({ start: NOW });
    const watch = watchAt(new Date(NOW.getTime() - 60_000).toISOString());
    const done = makeRunningCheckJob(watch.id, {
      id: "j_donemark0001",
      userId: CHAT_USER,
      status: "done",
      progress: { stage: "done", pagesRead: 1 },
      startedAt: NOW.toISOString(),
      endedAt: NOW.toISOString(),
    });
    seedStore(boot.store, {
      messages: [cardMessage("c_escapecard01", "todo", "confirmed", [watch.id])],
      watches: [watch],
      jobs: [done],
    });
    boot.store.write("runs", runsFileSchema, {
      version: 1,
      items: [
        makeFailedRun(watch.id, {
          id: "r_escape000001",
          userId: CHAT_USER,
          status: "ok",
          outcome: "relevant",
          body: "<b>改期</b>",
          jobId: done.id,
          createdAt: NOW.toISOString(),
        }),
      ],
    });
    const page = await boot.handler(getRequest("/chat", {}, boot.port));
    expect(page.body).toContain("&lt;b&gt;改期&lt;/b&gt;");
    expect(page.body).not.toContain("<b>");
    expect(withoutLumiScript(page.body).toLowerCase()).not.toContain("<script");
  });

  it("AC-15: 新增步骤文案是全角标点且没有等待套话，页面没有脚本", () => {
    const source = readFileSync(join(process.cwd(), "src/server/copy.ts"), "utf8");
    const stripped = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const literals = [...stripped.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g)].map((match) => match[0].slice(1, -1));
    const added = [
      "Lumi 准备去查了…",
      "Lumi 正在到处翻资料…",
      "Lumi 正在到处翻资料… 已看了 ",
      " 个网页",
      "看了 ",
      "Lumi 正在比对有没有新变化…",
      "比对过了",
      "Lumi 正在一条条核对来源…",
    ];
    const banned = ["稍等", "请稍候", "加载中", "请耐心等待"];
    for (const text of added) {
      expect(literals).toContain(text);
      for (const word of banned) expect(text).not.toContain(word);
      if (/[\u3400-\u9fff]/.test(text)) expect(text).not.toMatch(/[,:;?!()]/);
    }
  });

  it("AC-15: 对话页仍然没有脚本", async () => {
    const boot = bootChat({ start: NOW });
    const page = await boot.handler(getRequest("/chat", {}, boot.port));
    expect(withoutLumiScript(page.body).toLowerCase()).not.toContain("<script");
  });
});
