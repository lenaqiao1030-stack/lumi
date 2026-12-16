import { describe, expect, it } from "vitest";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import {
  hasBriefMaterial,
  isScheduledBriefTodo,
  shouldCreateReadySuggestion,
  writeBriefMaterial,
} from "../../src/pa/material.js";
import { briefSource, duePoints } from "../../src/pa/timers.js";
import { defaultSettings, materialSchema } from "../../src/schemas/index.js";
import { briefMaterial, briefTodo, briefWatch } from "../helpers/brief-harness.js";
import { briefWithSources, notesOnlyBrief, noteTodo } from "../helpers/news-note-harness.js";

type BriefNotes = { text: string; sourceIds: string[] }[];

function at(year: number, month: number, day: number, hour: number, minute: number): number {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

function iso(year: number, month: number, day: number, hour: number, minute: number): string {
  return new Date(year, month - 1, day, hour, minute, 0, 0).toISOString();
}

describe("P-25 brief notes", () => {
  it("AC-1: 没有 notes 字段的旧速览读入时 notes 为 []", () => {
    const legacy = {
      ...briefMaterial("t_brief0000001"),
      content: {
        type: "brief" as const,
        recent: [{ text: "有进展", sourceIds: ["s1"], needsDecision: false }],
        questions: [{ text: "要不要改期" }],
      },
    };
    const parsed = materialSchema.safeParse(legacy);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.content.type).toBe("brief");
    if (parsed.data.content.type !== "brief") return;
    expect((parsed.data.content as { notes?: BriefNotes }).notes ?? []).toEqual([]);
  });

  it("AC-1: recent 为空且 notes 为空时不合格;recent 为空、notes 一条时合格", () => {
    const todoId = "t_brief0000001";
    const emptyBoth = materialSchema.safeParse({
      ...briefMaterial(todoId),
      content: { type: "brief", recent: [], questions: [], notes: [] },
    });
    expect(emptyBoth.success).toBe(false);

    const notesOnly = materialSchema.safeParse({
      ...notesOnlyBrief(todoId, "面试补充一句", ["s1"]),
    });
    expect(notesOnly.success).toBe(true);
  });

  it("AC-15: 只有 notes、recent 为空的速览在到点窗口内仍会产生 brief 到点", () => {
    const todo = briefTodo();
    const watch = briefWatch(todo.id);
    const material = notesOnlyBrief(todo.id, "补一句", ["s1"]);
    const points = duePoints(
      [briefSource],
      { todos: [todo], goals: [], watches: [watch], settings: defaultSettings(), materials: [material] },
      at(2026, 12, 14, 8, 0),
      at(2026, 12, 14, 10, 0),
      DEFAULT_RULES,
    );
    expect(points).toEqual([{ kind: "brief", targetId: todo.id, scheduledFor: iso(2026, 12, 14, 9, 0) }]);
    expect(hasBriefMaterial(todo, [material])).toBe(true);
    expect(isScheduledBriefTodo(todo, [watch], [material])).toBe(true);
  });

  it("AC-15: recent 不空的速览不产生到点", () => {
    const todo = briefTodo();
    const watch = briefWatch(todo.id);
    const material = briefMaterial(todo.id);
    const points = duePoints(
      [briefSource],
      { todos: [todo], goals: [], watches: [watch], settings: defaultSettings(), materials: [material] },
      at(2026, 12, 14, 8, 0),
      at(2026, 12, 14, 10, 0),
      DEFAULT_RULES,
    );
    expect(points).toEqual([]);
    expect(isScheduledBriefTodo(todo, [watch], [material])).toBe(false);
  });

  it("AC-16: recent 为空的速览第一次写好时保留 notes 并应出 ready 卡", () => {
    const todoId = noteTodo().id;
    const existing = notesOnlyBrief(todoId, "保留这句", ["s1"]);
    const written = writeBriefMaterial({
      existing,
      id: existing.id,
      userId: existing.userId,
      todoId,
      now: "2026-12-14T10:00:00.000Z",
      draft: {
        recent: [{ text: "新研究[s1]", sourceIds: ["s1"], needsDecision: false }],
        questions: [{ text: "准备问题" }],
      },
      sources: [{ id: "s1", title: "招聘页", url: "https://jobs.example/new" }],
    });
    expect(written.content.type).toBe("brief");
    if (written.content.type !== "brief" || existing.content.type !== "brief") return;
    const beforeNotes = existing.content.notes ?? [];
    const afterNotes = (written.content as { notes?: BriefNotes }).notes ?? [];
    expect(afterNotes.map((note) => note.text)).toEqual(beforeNotes.map((note) => note.text));
    afterNotes.forEach((note, index) => {
      const beforeUrls = (beforeNotes[index]?.sourceIds ?? []).map(
        (id) => existing.sources.find((item) => item.id === id)?.url,
      );
      const afterUrls = note.sourceIds.map((id) => written.sources.find((item) => item.id === id)?.url);
      expect(afterUrls).toEqual(beforeUrls);
    });
    expect(written.content.recent).toHaveLength(1);
    expect(shouldCreateReadySuggestion(existing)).toBe(true);
    expect(shouldCreateReadySuggestion(briefMaterial(todoId))).toBe(false);
  });

  it("AC-17: 重写已有 recent 的速览时保留 notes 并重排来源编号", () => {
    const todoId = "t_brief0000001";
    const existing = briefWithSources(todoId, {
      recent: [{ text: "旧研究[s2]", sourceIds: ["s2"], needsDecision: false }],
      notes: [{ text: "补充句", sourceIds: ["s3"] }],
      sources: [
        { id: "s2", url: "https://jobs.example/old-research", title: "旧研究" },
        { id: "s3", url: "https://jobs.example/old-note", title: "旧补充来源" },
      ],
    });
    const written = writeBriefMaterial({
      existing,
      id: existing.id,
      userId: existing.userId,
      todoId,
      now: "2026-12-15T10:00:00.000Z",
      draft: {
        recent: [{ text: "新一轮[s1]", sourceIds: ["s1"], needsDecision: false }],
        questions: [],
      },
      sources: [{ id: "s1", title: "新来源", url: "https://jobs.example/fresh" }],
    });
    expect(written.content.type).toBe("brief");
    if (written.content.type !== "brief") return;
    expect((written.content as { notes?: BriefNotes }).notes).toEqual([{ text: "补充句", sourceIds: ["s2"] }]);
    expect(written.sources.map((item) => item.id)).toEqual(["s1", "s2"]);
    expect(written.sources.find((item) => item.id === "s2")?.url).toBe("https://jobs.example/old-note");
    expect(shouldCreateReadySuggestion(existing)).toBe(false);
  });
});