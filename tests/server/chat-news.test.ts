import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { escapeHtml } from "../../src/page/render.js";
import { COPY } from "../../src/server/copy.js";
import { renderTodoMaterials } from "../../src/server/pages/todos.js";
import { eventsFileSchema, messagesFileSchema } from "../../src/schemas/index.js";
import { postChatForm } from "../helpers/chat-more-harness.js";
import {
  NEWS_BRIEFING_ID,
  NEWS_CARD_ID,
  NEWS_REPORT_ID,
  bootNewsChat,
  makeNoteLumiMessage,
  newsCtx,
  newsMessageContextId,
  notesOnlyBrief,
  noteTodo,
  sampleNewsReport,
  seedNoteWorkerStore,
} from "../helpers/news-note-harness.js";
import { withoutLumiScript } from "../helpers/page-script.js";
import { getRequest } from "./helpers/harness.js";

const running: { stop(): void }[] = [];

afterEach(() => {
  while (running.length > 0) running.pop()?.stop();
});

function start(boot: ReturnType<typeof bootNewsChat>) {
  boot.worker.start();
  running.push(boot.worker);
  return boot;
}

describe("server chat news", () => {
  it("AC-3: 打开新闻抽屉时气泡文案与链接正确;无 news 参数时为默认气泡", async () => {
    const report = sampleNewsReport();
    const boot = start(bootNewsChat({ reports: new Map([[NEWS_REPORT_ID, report]]) }));
    const withDrawer = await boot.handler(getRequest(`/?news=${NEWS_CARD_ID}`, {}, boot.port));
    expect(withDrawer.body).toContain("关于「模型公司扩大招聘」，");
    expect(withDrawer.body).toContain(COPY.bubbleAsk);
    expect(withDrawer.body).toContain(
      `href="/chat?ctx=${encodeURIComponent(newsCtx(NEWS_REPORT_ID, NEWS_CARD_ID))}"`,
    );
    const plain = await boot.handler(getRequest("/", {}, boot.port));
    expect(plain.body).toContain(COPY.bubbleDefault1);
    expect(plain.body).not.toContain("关于「模型公司扩大招聘」，");
  });

  it("AC-4: 合格新闻 ctx 显示上下文条;不存在或格式不对时不显示", async () => {
    const boot = start(bootNewsChat());
    const ok = await boot.handler(
      getRequest(`/chat?ctx=${encodeURIComponent(newsCtx(NEWS_REPORT_ID, NEWS_CARD_ID))}`, {}, boot.port),
    );
    expect(ok.body).toContain("关于「模型公司扩大招聘」");
    expect(ok.body).toContain('href="/chat"');
    const missingReport = await boot.handler(getRequest("/chat?ctx=news:2020-01-01-ai:c1", {}, boot.port));
    expect(missingReport.body).not.toContain("关于「");
    const missingCard = await boot.handler(
      getRequest(`/chat?ctx=${encodeURIComponent(newsCtx(NEWS_REPORT_ID, "c_missing00001"))}`, {}, boot.port),
    );
    expect(missingCard.body).not.toContain("关于「");
    const bad = await boot.handler(getRequest("/chat?ctx=news:x", {}, boot.port));
    expect(bad.body).not.toContain("关于「");
  });

  it("AC-5: POST /chat 合格新闻 ctx 时 chat_send.context 为 news 编号", async () => {
    const boot = start(bootNewsChat());
    const ctx = newsCtx(NEWS_REPORT_ID, NEWS_CARD_ID);
    const sent = await postChatForm(boot.handler, boot.port, boot.csrfToken, { text: "有没有用", ctx });
    expect(sent.status).toBe(303);
    const event = boot.store
      .read("events", eventsFileSchema, { version: 1, items: [] })
      .items.find((row) => row.type === "chat_send");
    expect(event?.payload).toEqual({
      text: "有没有用",
      context: { kind: "news", id: newsMessageContextId(NEWS_REPORT_ID, NEWS_CARD_ID) },
    });
  });

  it("AC-18: 对话页 note 卡 pending、confirmed、declined 文案与按钮", async () => {
    const boot = start(bootNewsChat());
    seedNoteWorkerStore(boot.store, { todo: noteTodo() });
    const cases = [
      {
        status: "pending" as const,
        id: "c_notepnd00001",
        expect: ["写进「Northwind 面试」的速览", "代理产品问答要准备", "来源：模型公司扩大招聘", "写进速览", "不用"],
      },
      {
        status: "confirmed" as const,
        id: "c_noteok000001",
        expect: ["已写进速览", `href="/todos/${noteTodo().id}"`, "查看 ›"],
      },
      {
        status: "declined" as const,
        id: "c_noteno000001",
        expect: ["没有写进"],
      },
    ];
    for (const row of cases) {
      boot.store.write("messages", messagesFileSchema, {
        version: 1,
        items: [
          makeNoteLumiMessage({
            id: row.id,
            todoId: noteTodo().id,
            text: "代理产品问答要准备",
            newsId: newsMessageContextId(NEWS_REPORT_ID, NEWS_CARD_ID),
            status: row.status,
            resultIds: row.status === "confirmed" ? ["m_briefexist01"] : [],
          }),
        ],
      });
      const page = await boot.handler(getRequest("/chat", {}, boot.port));
      for (const text of row.expect) {
        expect(page.body).toContain(text);
      }
    }
  });

  it("AC-19: 待办详情仅 notes 时显示资料与补充;不显示最近两周;角标可点;text 转义", () => {
    const todo = noteTodo({ id: "t_detailnote01" });
    const scriptText = "<script>alert(1)</script>";
    const material = notesOnlyBrief(todo.id, scriptText, ["s1"]);
    const html = renderTodoMaterials({
      todoId: todo.id,
      userId: todo.userId,
      materials: [material],
      now: new Date(2026, 11, 16, 9, 0, 0, 0),
    });
    expect(html).toContain("资料");
    expect(html).toContain("补充");
    expect(html).toContain(escapeHtml(scriptText));
    expect(html).not.toContain("最近两周");
    expect(html).toContain('href="https://note.example/s1"');
    expect(withoutLumiScript(html).toLowerCase()).not.toContain("<script");
  });

  it("AC-20: copy.ts 新增 P-25 文案通过 P-04 扫描;页面仍不含 script", async () => {
    const boot = start(bootNewsChat());
    const page = await boot.handler(
      getRequest(`/news/${NEWS_BRIEFING_ID}?news=${NEWS_CARD_ID}`, {}, boot.port),
    );
    expect(withoutLumiScript(page.body).toLowerCase()).not.toContain("<script");
    const source = readFileSync(join(process.cwd(), "src/server/copy.ts"), "utf8");
    const stripped = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const literals = [...stripped.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g)].map((match) => match[0].slice(1, -1));
    const added = literals.filter((text) => /写进速览|没有写进|已写进速览|补充|来源：/.test(text));
    expect(added.length).toBeGreaterThan(0);
    const banned = ["稍等", "请稍候", "加载中", "请耐心等待", "演示版"];
    for (const literal of added) {
      for (const word of banned) expect(literal).not.toContain(word);
      if (/[\u3400-\u9fff]/.test(literal)) expect(literal).not.toMatch(/[,:;?!()]/);
    }
  });
});