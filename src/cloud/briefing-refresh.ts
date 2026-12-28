import { beijingDate } from "../pa/clock.js";
import { relateNews } from "../pa/news-related.js";
import { briefingsFileSchema, goalsFileSchema, reportSchema, todosFileSchema, watchesFileSchema } from "../schemas/index.js";
import { renderNewsBlock } from "../server/pages/board.js";
import { renderNewsList } from "../server/pages/news-drawer.js";
import { renderNewsListPage } from "../server/pages/news.js";
import { createFileStore } from "../store/index.js";
import { dueAt, MORNING_UTC_HOUR } from "./briefing-schedule.js";
import type { CloudDb } from "./db.js";
import { sharedBriefingId, type SharedReports } from "./reports.js";
import { readOnly } from "./signals.js";

/** 只读本人的相关标签或往期目录。不打开会话，避免定时刷新恢复个人任务。 */
export async function refreshBriefing(
  path: "/" | "/news", now: Date, visitor: string,
  db: Pick<CloudDb, "loadVersionedFiles">, reports: Pick<SharedReports, "latest">,
): Promise<string | null> {
  if (now < dueAt(now, MORNING_UTC_HOUR)) return null;
  const ready = await reports.latest();
  if (!ready || ready.day !== beijingDate(now)) return null;
  const paths = path === "/" ? ["data/goals.json", "data/todos.json", "data/watches.json"] : ["data/briefings.json"];
  const { files } = await db.loadVersionedFiles(visitor, paths);
  const store = createFileStore("data", readOnly(files));
  const none = { version: 1 as const, items: [] };
  if (path === "/news") {
    const past = store.read("briefings", briefingsFileSchema, none).items
      .filter((item) => item.userId === "me")
      .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
    // 旧版已经落库的随机链接保留；新成稿即使还没存入访客历史，点进去也能打开。
    const items = past.map(({ id, date }) => ({ id, date }));
    if (!past.some((item) => item.date === ready.day && item.reportId !== null)) {
      items.unshift({ id: sharedBriefingId(ready.day), date: ready.day });
    }
    return renderNewsListPage({ items });
  }
  const report = reportSchema.parse(JSON.parse(ready.content));
  const related = relateNews(report.cards, {
    goals: store.read("goals", goalsFileSchema, none).items,
    todos: store.read("todos", todosFileSchema, none).items,
    watches: store.read("watches", watchesFileSchema, none).items,
    userId: "me",
  });
  return `<body data-page="board"><main>${renderNewsBlock(renderNewsList(report, "/", related))}</main></body>`;
}
