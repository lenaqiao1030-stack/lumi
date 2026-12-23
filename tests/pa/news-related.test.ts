import { describe, expect, it } from "vitest";
import { relateNews, type NewsItems } from "../../src/pa/news-related.js";
import type { Card } from "../../src/schemas/index.js";
import { watchSchema, type Watch } from "../../src/schemas/pa.js";
import { makeGoal, makeTodo } from "../helpers/chat-harness.js";

function card(id: string, title: string, body = "正文没有别的名字[s1]"): Card {
  return { id, tier: "brief", title, body, attribution: "confirmed", confidence: "single_source" };
}

function watch(query: string, over: Partial<Watch> = {}): Watch {
  return watchSchema.parse({
    id: "w_news00000001", userId: "me", query, source: "explicit", todoId: null, goalId: null, reason: null, until: null, nextCheckAt: null,
    status: "active", endReason: null, endedAt: null, createdAt: "2026-12-21T00:00:00.000Z", ...over,
  });
}

function items(over: Partial<NewsItems> = {}): NewsItems {
  return { goals: [], todos: [], watches: [], userId: "me", ...over };
}

const relatedTo = (mine: string, title: string, body?: string): string[] =>
  relateNews([card("c1", title, body)], items({ todos: [makeTodo({ title: mine, goalId: null })] })).get("c1")?.words ?? [];

describe("P-51 早报里和你有关的", () => {
  it.each([
    ["比较 openai 和别家的价格", "OpenAI 调整接口价格"],
    ["整理谷歌的产品更新", "Google 推出新的搜索功能"],
    ["跟进月之暗面", "Kimi 上线新功能"],
    ["关注字节跳动的动作", "豆包新增语音模式"],
    ["试试 GPT-6", "GPT-6.1 开放使用"],
    ["读 Mem0 的源码", "论文比较 Graphiti 和 Mem0"],
    ["接上 MCP", "新版 MCP 规范发布"],
    ["联系 Thinking Machines", "Thinking Machines 发布首个产品"],
    ["看苹果发布会", "苹果推出新的智能眼镜"],
    ["读完「上下文工程指南」", "作者更新了《上下文工程指南》"],
  ])("AC-1: 提到同一个名字就算有关：%s ↔ %s", (mine, title) => {
    expect(relatedTo(mine, title)).not.toEqual([]);
  });

  it.each([
    ["做一个 AI 助手的模型选型", "AI 模型公司融资", "多家 AI 公司发布新的模型和智能体[s1]"],
    ["写 API 文档，准备 Demo", "新的 API 发布", "开发者可以用 SDK 和 API 做 Demo[s1]"],
    ["买苹果和小米粥", "苹果和小米发布新品"],
    ["给孩子买奥特曼", "奥特曼谈下一步计划"],
    ["用 Claude 写周报", "Anthropic 完成新一轮融资"],
    ["给 TechCrunch 投稿", "创业公司拿到投资", "TechCrunch 12月22日报道[s1]"],
    ["learn thinking skills", "Thinking Machines 发布首个产品"],
    ["12月24日 14:00 评审", "大会定在 12月24日 14:00"],
    ["s1 复盘", "一条普通新闻"],
  ])("AC-1: 到处都有的词不算：%s ↔ %s", (mine: string, title: string, body?: string) => {
    expect(relatedTo(mine, title, body)).toEqual([]);
  });

  it("AC-2: 一条新闻最多标一件：对上的多的优先，一样多时先目标、再待办、再追踪", () => {
    const goal = makeGoal({ title: "做好记忆功能", context: [{ id: "x_news00000001", label: "参考", text: "先看 Mem0", sourceMessageId: null, updatedAt: "2026-12-21T00:00:00.000Z" }] });
    const both = items({
      goals: [goal],
      todos: [makeTodo({ title: "比较 Mem0 和 Graphiti", goalId: null })],
      watches: [watch("Mem0 新版本")],
    });
    const related = relateNews([card("c1", "Mem0 发布新版本"), card("c2", "Graphiti 和 Mem0 谁更准")], both);
    expect(related.get("c1")).toMatchObject({ kind: "goal", title: "做好记忆功能", words: ["Mem0"] });
    expect(related.get("c2")).toMatchObject({ kind: "todo", title: "比较 Mem0 和 Graphiti" });
  });

  it("AC-2: 挂在目标下的追踪算到目标头上；自己单独的追踪标追踪", () => {
    const goal = makeGoal({ title: "做好记忆功能" });
    const news = [card("c1", "Mem0 发布新版本")];
    expect(relateNews(news, items({ goals: [goal], watches: [watch("Mem0 新版本", { source: "with_goal", goalId: goal.id })] })).get("c1")).toMatchObject({ kind: "goal", title: goal.title });
    expect(relateNews(news, items({ watches: [watch("Mem0 新版本")] })).get("c1")).toMatchObject({ kind: "watch", title: "Mem0 新版本" });
  });

  it("AC-3: 做完的、结束的和别人的都不算", () => {
    const at = "2026-12-22T00:00:00.000Z";
    const news = [card("c1", "Mem0 发布新版本")];
    expect(relateNews(news, items({
      goals: [makeGoal({ title: "用好 Mem0", status: "achieved", endedAt: at })],
      todos: [makeTodo({ title: "读 Mem0", goalId: null, status: "done", doneAt: at }), makeTodo({ title: "读 Mem0", goalId: null, userId: "other" })],
      watches: [watch("Mem0", { status: "ended", endReason: "stopped", endedAt: at })],
    })).size).toBe(0);
  });
});

describe("P-56 几个词的英文名要整个对上", () => {
  it.each([
    ["联系 Blue Harbor", "Blue Harbor Robotics 发布首个产品", ["Blue Harbor"]],
    ["联系 Blue Harbor", "前员工谈 New Blue Harbor Robotics", ["Blue Harbor"]],
    ["联系 Thinking Machines", "Thinking Machines Lab 发布首个产品", ["Thinking Machines"]],
    ["读 Mem0 的源码", "Mem0 Cloud 开放注册", ["Mem0"]],
    ["部署 vLLM", "vLLM Project 发布新版本", ["vLLM"]],
  ])("AC-7: %s ↔ %s", (mine, title, words) => {
    expect(relatedTo(mine, title)).toEqual(words);
  });

  it.each([
    ["联系 Blue Harbor", "Blue 模式上线"],
    ["联系 Blue Harbor", "Harbor 展会开幕"],
    ["联系 Blue Harbor", "Harbor Blue 系列讲座"],
    ["联系 Blue Harbor Robotics", "Blue Harbor 发布首个产品"],
  ])("AC-7: 只对上其中一部分不算：%s ↔ %s", (mine, title) => {
    expect(relatedTo(mine, title)).toEqual([]);
  });
});
