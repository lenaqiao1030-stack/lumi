import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { eventsFileSchema } from "../../src/schemas/index.js";
import {
  CHAT_OPENING,
  GOAL_A,
  MSG_LUMI,
  bootChat,
  makeChatJob,
  makeGoal,
  makeMessage,
  postCardConfirm,
  postCardDecline,
  postChat,
  seedStore,
  validGoalOutput,
  validTodoOutput,
} from "../helpers/chat-harness.js";
import { withoutLumiScript } from "../helpers/page-script.js";
import { emptyEvents, getRequest, hostHeader, originHeader, postForm } from "./helpers/harness.js";

const running: { stop(): void }[] = [];

afterEach(() => {
  for (const worker of running) worker.stop();
  running.length = 0;
});

function todoCardMessage(id: string, status: "pending" | "confirmed" | "declined", todoId?: string) {
  const data = validTodoOutput().card!;
  return makeMessage({
    id,
    role: "lumi",
    text: validTodoOutput().reply,
    card: {
      kind: "todo",
      status,
      data,
      resultIds: status === "confirmed" && todoId ? [todoId] : [],
    },
  });
}

function goalCardMessage(id: string, status: "pending" | "confirmed", goalId?: string) {
  const data = validGoalOutput().card!;
  return makeMessage({
    id,
    role: "lumi",
    text: validGoalOutput().reply,
    card: {
      kind: "goal",
      status,
      data,
      resultIds: status === "confirmed" && goalId ? [goalId] : [],
    },
  });
}

describe("server chat", () => {
  it("AC-19: 无消息时显示开场白与发送表单且无自动刷新", async () => {
    const { handler, port } = bootChat();
    const page = await handler(getRequest("/chat", {}, port));
    expect(page.status).toBe(200);
    expect(page.body).toContain(CHAT_OPENING);
    expect(page.body).toContain('name="text"');
    expect(page.body).toContain("发送");
    expect(page.body).not.toContain('<meta http-equiv="refresh"');
  });

  it("AC-20: running chat Job 时显示慢提示与 2 秒刷新", async () => {
    const started = new Date(2026, 11, 12, 8, 0, 0);
    const boot = bootChat({ start: started });
    seedStore(boot.store, {
      jobs: [makeChatJob({ startedAt: started.toISOString() })],
      messages: [makeMessage({ role: "user", text: "思考中" })],
    });
    const early = await boot.handler(getRequest("/chat", {}, boot.port));
    expect(early.body).not.toContain('name="text"');
    expect(early.body).toContain("Lumi 正在想…");
    expect(early.body).toContain('<meta http-equiv="refresh" content="2">');
    boot.setNow(new Date(started.getTime() + DEFAULT_RULES.assistant.slowHintSec * 1000 + 1000));
    const late = await boot.handler(getRequest("/chat", {}, boot.port));
    expect(late.body).toContain("Lumi 正在苦思冥想…");
  });

  it("AC-21: 复述卡在三种状态下的展示", async () => {
    const boot = bootChat();
    for (const [status, id, todoId] of [
      ["pending", "c_todopending1", undefined],
      ["confirmed", "c_todoconfirm1", "t_p05todo00001"],
      ["declined", "c_tododecline1", undefined],
    ] as const) {
      seedStore(boot.store, {
        messages: [todoCardMessage(id, status, todoId)],
        goals: [makeGoal({ title: "找工作" })],
      });
      const page = await boot.handler(getRequest("/chat", {}, boot.port));
      expect(page.body).toContain("你要做");
      expect(page.body).toContain("去 Northwind 面试");
      expect(page.body).toContain("交给 Lumi");
      expect(page.body).toContain("追踪：");
      if (status === "pending") {
        expect(page.body).toContain("加入待办");
        expect(page.body).toContain("暂不");
      } else if (status === "confirmed") {
        expect(page.body).toContain("已加入待办");
        expect(page.body).toContain('href="/todos/t_p05todo00001"');
        expect(page.body).toContain("查看 ›");
        expect(page.body).not.toContain("/cards/c_todoconfirm1/confirm");
        expect(page.body).not.toContain("/cards/c_todoconfirm1/decline");
      } else {
        expect(page.body).toContain("没有加入");
      }
    }
  });

  it("AC-22: 目标确认卡 pending 与 confirmed 的展示", async () => {
    const boot = bootChat();
    seedStore(boot.store, {
      messages: [goalCardMessage("c_goalpending1", "pending")],
    });
    const pending = await boot.handler(getRequest("/chat", {}, boot.port));
    expect(pending.body).toContain("拿到 AI 产品经理 offer");
    expect(pending.body).toContain("我记下的情况");
    expect(pending.body).toContain("城市：上海或远程");
    expect(pending.body).toContain("我会追踪：");
    expect(pending.body).toContain("确认");
    seedStore(boot.store, {
      messages: [goalCardMessage("c_goalconfirm1", "confirmed", GOAL_A)],
    });
    const done = await boot.handler(getRequest("/chat", {}, boot.port));
    expect(done.body).toContain(`href="/goals/${GOAL_A}"`);
    expect(done.body).toContain("查看 ›");
  });

  it("AC-23: POST /chat 校验与入队", async () => {
    const boot = bootChat();
    const ok = await postChat(boot.handler, boot.port, boot.csrfToken, "  你好  ");
    expect(ok.status).toBe(303);
    expect(ok.headers.location).toBe("/chat");
    const event = boot.store.read("events", eventsFileSchema, emptyEvents()).items.find((item) => item.type === "chat_send");
    expect(event?.payload).toEqual({ text: "你好", context: null });
    const empty = await postChat(boot.handler, boot.port, boot.csrfToken, "   ");
    expect(empty.status).toBe(400);
    const long = "字".repeat(501);
    const tooLong = await postChat(boot.handler, boot.port, boot.csrfToken, long);
    expect(tooLong.status).toBe(400);
    const badCsrf = await boot.handler(
      postForm("/chat", { text: "好", csrf: "bad", nonce: "abc123456789" }, { origin: originHeader(boot.port) }, boot.port),
    );
    expect(badCsrf.status).toBe(403);
    const badOrigin = await boot.handler(
      postForm(
        "/chat",
        { text: "好", csrf: boot.csrfToken, nonce: "abc123456789" },
        { host: hostHeader(boot.port), origin: "http://evil.test" },
        boot.port,
      ),
    );
    expect(badOrigin.status).toBe(403);
  });

  it("AC-24: 卡片确认与暂避路由", async () => {
    const boot = bootChat();
    const ok = await postCardConfirm(boot.handler, boot.port, boot.csrfToken, "c_abcabcabcabc");
    expect(ok.status).toBe(303);
    const confirmEvent = boot.store
      .read("events", eventsFileSchema, emptyEvents())
      .items.find((item) => item.type === "card_confirm");
    expect(confirmEvent?.payload).toEqual({ messageId: "c_abcabcabcabc", edits: null });
    const decline = await postCardDecline(boot.handler, boot.port, boot.csrfToken, "c_defdefdefdef");
    expect(decline.status).toBe(303);
    const declineEvent = boot.store
      .read("events", eventsFileSchema, emptyEvents())
      .items.find((item) => item.type === "card_decline");
    expect(declineEvent?.payload).toEqual({ messageId: "c_defdefdefdef" });
    const bad = await postCardConfirm(boot.handler, boot.port, boot.csrfToken, "not-an-id");
    expect(bad.status).toBe(404);
  });

  it("AC-25: 消息与卡片文字转义", async () => {
    const boot = bootChat();
    const payload = "<script>alert(1)</script>";
    seedStore(boot.store, {
      messages: [
        makeMessage({ role: "user", text: payload }),
        todoCardMessage(MSG_LUMI, "pending"),
      ],
    });
    const page = await boot.handler(getRequest("/chat", {}, boot.port));
    expect(page.body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(withoutLumiScript(page.body).toLowerCase()).not.toContain("<script");
  });

  it("AC-26: copy.ts 新增对话文案符合标点与禁用词约束", () => {
    const source = readFileSync(join(process.cwd(), "src/server/copy.ts"), "utf8");
    const stripped = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const literals = [...stripped.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g)].map((match) =>
      match[0].slice(1, -1),
    );
    const chatRelated = literals.filter((text) =>
      /(Lumi 正在|加入待办|确认|暂不|最近在忙|这句我没想明白|已记下|没有记下|交给 Lumi)/.test(text),
    );
    expect(chatRelated.length).toBeGreaterThan(0);
    const banned = ["稍等", "请稍候", "加载中", "请耐心等待"];
    for (const literal of chatRelated) {
      for (const word of banned) expect(literal).not.toContain(word);
      if (/[\u3400-\u9fff]/.test(literal)) expect(literal).not.toMatch(/[,:;?!()]/);
    }
  });
});