// 看板纯逻辑:不读环境变量,不访问网络。
// 仓库名只来自环境变量 REPO,由调用方传入。

import { readLoopPhase, type LoopState, type SpecInfo } from "./logic.ts";

export const REPO_ENV_NAME = "REPO" as const;

export type BoardStage = "queued" | "running" | "waiting_quota" | "in_review" | "ready_to_merge" | "needs_human";

export type BoardColumn = BoardStage | "done";

export type AcceptanceConfig = {
  build: string;
  start: string;
  baseUrl: string;
  readyPath: string;
  readyTimeoutSeconds: number;
  maxPages: number;
  ownerOnlyPaths: string[];
};

export type BoardConfig = {
  version: 1;
  board: { title: string; label: string };
  timeZone: string;
  digestHour: number;
  reconcileMinutes: number;
  stallMinutes: Record<BoardStage, number>;
  recentDoneDays: number;
  acceptance?: AcceptanceConfig;
};

export type BoardItem = {
  specPath: string;
  specId: string;
  title: string;
  column: BoardColumn;
  phase: "tests" | "impl" | null;
  issueNumber: number | null;
  prNumber: number | null;
  waitingFor: string[];
  lastError: string | null;
  doneAt: string | null;
};

export type BoardMemory = {
  version: 1;
  lastRunAt: string | null;
  lastDigestDate: string | null;
  stages: Record<
    string,
    {
      column: BoardColumn;
      since: string;
      alertedAt: string | null;
      kickedAt: string | null;
    }
  >;
};

export type Stall = { specPath: string; column: BoardStage; minutes: number; reason: string };

export type Kick = {
  specPath: string;
  workflow: "auto-loop-dispatch.yml" | "auto-loop-adjudicate.yml" | "auto-loop-accept.yml";
};

export type BoardLinks = {
  boardUrl?: string;
  issueUrl?: (number: number) => string;
  prUrl?: (number: number) => string;
};

export type ClassifyInput = {
  spec: SpecInfo;
  specText: string;
  loop: LoopState | null;
  issueNumber: number | null;
  issueClosedAt: string | null;
  pull: { number: number; state: "open" | "closed"; labels: readonly string[] } | null;
  implemented: boolean;
  implementedSpecIds: ReadonlySet<string>;
  config: { recentDoneDays: number };
  now: string;
};

const STAGES: readonly BoardStage[] = ["queued", "running", "waiting_quota", "in_review", "ready_to_merge", "needs_human"];

const COLUMNS: readonly BoardColumn[] = [...STAGES, "done"];

const TEXT_LIMIT = 60;

const DAY_MS = 24 * 60 * 60 * 1000;

type StageMemory = BoardMemory["stages"][string];

type ZonedClock = { month: number; day: number; hour: number; minute: number; date: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIntInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

function validTimeZone(timeZone: string): boolean {
  try {
    Intl.DateTimeFormat("en-US", { timeZone }).format(0);
    return true;
  } catch {
    return false;
  }
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function fail(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

export function parseBoardConfig(raw: unknown): { ok: true; config: BoardConfig } | { ok: false; error: string } {
  if (!isRecord(raw)) return fail("配置必须是对象");
  if (raw.version !== 1) return fail("version 必须为 1");
  if (!isRecord(raw.board)) return fail("缺少 board");
  if (!nonEmptyString(raw.board.title)) return fail("board.title 无效");
  if (!nonEmptyString(raw.board.label)) return fail("board.label 无效");
  if (typeof raw.timeZone !== "string" || !validTimeZone(raw.timeZone)) return fail("timeZone 不是合法的 IANA 时区");
  if (!isIntInRange(raw.digestHour, 0, 23)) return fail("digestHour 必须是 0 到 23 的整数");
  if (!isIntInRange(raw.reconcileMinutes, 10, 120)) return fail("reconcileMinutes 必须是 10 到 120 的整数");
  if (!isIntInRange(raw.recentDoneDays, 1, 30)) return fail("recentDoneDays 必须是 1 到 30 的整数");
  if (!isRecord(raw.stallMinutes)) return fail("缺少 stallMinutes");
  const stallMinutes = {} as Record<BoardStage, number>;
  for (const stage of STAGES) {
    const value = raw.stallMinutes[stage];
    if (!isIntInRange(value, 1, 10080)) return fail(`stallMinutes.${stage} 必须是 1 到 10080 的整数`);
    stallMinutes[stage] = value;
  }
  const config: BoardConfig = {
    version: 1,
    board: { title: raw.board.title, label: raw.board.label },
    timeZone: raw.timeZone,
    digestHour: raw.digestHour,
    reconcileMinutes: raw.reconcileMinutes,
    stallMinutes,
    recentDoneDays: raw.recentDoneDays,
  };
  if (!("acceptance" in raw)) return { ok: true, config };
  const acceptance = parseAcceptance(raw.acceptance);
  if (!acceptance.ok) return acceptance;
  return { ok: true, config: { ...config, acceptance: acceptance.acceptance } };
}

function isLocalBaseUrl(value: string): boolean {
  const match = /^http:\/\/(127\.0\.0\.1|localhost):(\d+)$/.exec(value);
  const portText = match?.[2];
  if (portText === undefined) return false;
  const port = Number(portText);
  return port >= 1 && port <= 65535;
}

function parseAcceptance(value: unknown): { ok: true; acceptance: AcceptanceConfig } | { ok: false; error: string } {
  if (!isRecord(value)) return fail("acceptance 必须是对象");
  if (!nonEmptyString(value.build)) return fail("acceptance.build 无效");
  if (!nonEmptyString(value.start)) return fail("acceptance.start 无效");
  if (typeof value.baseUrl !== "string" || !isLocalBaseUrl(value.baseUrl)) return fail("acceptance.baseUrl 必须是本机地址");
  if (!nonEmptyString(value.readyPath)) return fail("acceptance.readyPath 无效");
  if (!isIntInRange(value.readyTimeoutSeconds, 1, 600)) return fail("acceptance.readyTimeoutSeconds 必须是 1 到 600 的整数");
  if (!isIntInRange(value.maxPages, 1, 20)) return fail("acceptance.maxPages 必须是 1 到 20 的整数");
  if (!Array.isArray(value.ownerOnlyPaths) || value.ownerOnlyPaths.length === 0) {
    return fail("acceptance.ownerOnlyPaths 必须是非空字符串数组");
  }
  const ownerOnlyPaths: string[] = [];
  for (const item of value.ownerOnlyPaths) {
    if (!nonEmptyString(item)) return fail("acceptance.ownerOnlyPaths 必须是非空字符串数组");
    ownerOnlyPaths.push(item);
  }
  return {
    ok: true,
    acceptance: {
      build: value.build,
      start: value.start,
      baseUrl: value.baseUrl,
      readyPath: value.readyPath,
      readyTimeoutSeconds: value.readyTimeoutSeconds,
      maxPages: value.maxPages,
      ownerOnlyPaths,
    },
  };
}

function titleFrom(specText: string, specId: string): string {
  const line = specText.split(/\r?\n/).find((item) => /^#\s+\S/.test(item));
  if (line === undefined) return specId;
  const heading = line.replace(/^#+\s*/, "").trim();
  if (heading === "" || heading === specId) return specId;
  for (const prefix of [`${specId} `, `${specId}-`, `${specId}:`, `${specId}：`]) {
    if (!heading.startsWith(prefix)) continue;
    const rest = heading.slice(prefix.length).trim();
    return rest === "" ? specId : rest;
  }
  return heading;
}

function withinDays(closedAt: string | null, now: string, days: number): boolean {
  if (closedAt === null) return false;
  const closed = Date.parse(closedAt);
  const current = Date.parse(now);
  if (Number.isNaN(closed) || Number.isNaN(current)) return false;
  const age = current - closed;
  return age >= 0 && age <= days * DAY_MS;
}

function readyToMerge(pull: ClassifyInput["pull"]): boolean {
  return pull !== null && pull.state === "open" && pull.labels.includes("ready-to-merge");
}

function buildItem(input: ClassifyInput, column: BoardColumn): BoardItem {
  const loop = input.loop;
  return {
    specPath: input.spec.path,
    specId: input.spec.id,
    title: titleFrom(input.specText, input.spec.id),
    column,
    phase: column === "running" && loop !== null ? readLoopPhase(loop) : null,
    issueNumber: input.issueNumber,
    prNumber: input.pull?.number ?? loop?.prNumber ?? null,
    waitingFor: column === "queued" ? input.spec.deps.filter((dep) => !input.implementedSpecIds.has(dep)) : [],
    lastError: loop?.lastError ?? null,
    doneAt: column === "done" ? input.issueClosedAt : null,
  };
}

export function classify(input: ClassifyInput): BoardItem | null {
  const loop = input.loop;
  if (loop === null) {
    if (input.implemented || input.issueNumber !== null) return null;
    if (!input.spec.frozen || input.spec.autoDispatch !== true) return null;
    return buildItem(input, "queued");
  }
  // 跟踪 Issue 已关闭时,正文状态不再决定列:与 done 一样,只在 recentDoneDays 内出现在完成列。
  const status = input.issueClosedAt !== null && loop.status !== "done" ? "done" : loop.status;
  switch (status) {
    case "queued":
      return buildItem(input, "queued");
    case "running":
      return buildItem(input, "running");
    case "waiting_quota":
      return buildItem(input, "waiting_quota");
    case "in_review":
      return buildItem(input, readyToMerge(input.pull) ? "ready_to_merge" : "in_review");
    case "needs_human":
      return buildItem(input, "needs_human");
    case "done":
      if (!withinDays(input.issueClosedAt, input.now, input.config.recentDoneDays)) return null;
      return buildItem(input, "done");
  }
}

function emptyMemory(): BoardMemory {
  return { version: 1, lastRunAt: null, lastDigestDate: null, stages: {} };
}

function isColumn(value: unknown): value is BoardColumn {
  return typeof value === "string" && (COLUMNS as readonly string[]).includes(value);
}

function parseStage(value: unknown): StageMemory | null {
  if (!isRecord(value) || !isColumn(value.column)) return null;
  if (typeof value.since !== "string" || value.since === "") return null;
  if (value.alertedAt !== null && typeof value.alertedAt !== "string") return null;
  if (value.kickedAt !== null && typeof value.kickedAt !== "string") return null;
  return { column: value.column, since: value.since, alertedAt: value.alertedAt, kickedAt: value.kickedAt };
}

function parseMemory(value: unknown): BoardMemory | null {
  if (!isRecord(value) || value.version !== 1) return null;
  if (value.lastRunAt !== null && typeof value.lastRunAt !== "string") return null;
  if (value.lastDigestDate !== null && typeof value.lastDigestDate !== "string") return null;
  if (!isRecord(value.stages)) return null;
  const stages: BoardMemory["stages"] = {};
  for (const key of Object.keys(value.stages)) {
    const stage = parseStage(value.stages[key]);
    if (stage === null) return null;
    stages[key] = stage;
  }
  return { version: 1, lastRunAt: value.lastRunAt, lastDigestDate: value.lastDigestDate, stages };
}

export function readBoardMemory(body: string): BoardMemory {
  try {
    const lines = body.split(/\r?\n/);
    while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    const last = lines[lines.length - 1] ?? "";
    const match = /^<!-- auto-loop-board (.*) -->$/.exec(last);
    const json = match?.[1];
    if (json === undefined) return emptyMemory();
    return parseMemory(JSON.parse(json) as unknown) ?? emptyMemory();
  } catch {
    return emptyMemory();
  }
}

export function nextBoardMemory(prev: BoardMemory, items: readonly BoardItem[], now: string): BoardMemory {
  const stages: BoardMemory["stages"] = {};
  for (const item of items) {
    const old = prev.stages[item.specPath];
    if (old && old.column === item.column) {
      stages[item.specPath] = {
        column: old.column,
        since: old.since,
        alertedAt: old.alertedAt,
        kickedAt: old.kickedAt,
      };
    } else {
      stages[item.specPath] = { column: item.column, since: now, alertedAt: null, kickedAt: null };
    }
  }
  return { version: 1, lastRunAt: prev.lastRunAt, lastDigestDate: prev.lastDigestDate, stages };
}

function memoryLine(memory: BoardMemory): string {
  const json = JSON.stringify(memory).replaceAll(">", "\\u003e");
  return `<!-- auto-loop-board ${json} -->`;
}

function elapsedMinutes(since: string, now: string): number | null {
  const start = Date.parse(since);
  const end = Date.parse(now);
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  return Math.max(0, Math.floor((end - start) / 60_000));
}

export function formatStay(minutes: number): string {
  const whole = Math.max(0, Math.floor(minutes));
  const hours = Math.floor(whole / 60);
  const mins = whole % 60;
  if (hours === 0) return `${mins} 分`;
  return `${hours} 小时 ${mins} 分`;
}

function stallReason(column: BoardStage, minutes: number): string {
  const stay = formatStay(minutes);
  switch (column) {
    case "queued":
      return `派活没有接上:依赖已满足、没有进行中的任务,但 ${stay}没开工`;
    case "running":
      return `Cursor 任务 ${stay}没有结果`;
    case "waiting_quota":
      return `等额度已 ${stay}`;
    case "in_review":
      return `审查 ${stay}没有结论`;
    case "ready_to_merge":
      return `可以合并,已等 ${stay},需要验收合并`;
    case "needs_human":
      return `等你决定已 ${stay}`;
  }
}

function stayMinutes(item: BoardItem, memory: BoardMemory, now: string): number {
  const stage = memory.stages[item.specPath];
  if (!stage || stage.column !== item.column) return 0;
  return elapsedMinutes(stage.since, now) ?? 0;
}

export function findStalls(
  items: readonly BoardItem[],
  memory: BoardMemory,
  config: BoardConfig,
  now: string,
  ctx: { anyInProgress: boolean },
): Stall[] {
  const stalls: Stall[] = [];
  for (const item of items) {
    if (item.column === "done") continue;
    const stage = memory.stages[item.specPath];
    if (!stage || stage.column !== item.column) continue;
    const minutes = elapsedMinutes(stage.since, now);
    if (minutes === null || minutes <= config.stallMinutes[item.column]) continue;
    if (item.column === "queued" && (item.waitingFor.length > 0 || ctx.anyInProgress)) continue;
    stalls.push({ specPath: item.specPath, column: item.column, minutes, reason: stallReason(item.column, minutes) });
  }
  return stalls;
}

const KICK_WORKFLOW: Partial<Record<BoardStage, Kick["workflow"]>> = {
  queued: "auto-loop-dispatch.yml",
  running: "auto-loop-dispatch.yml",
  waiting_quota: "auto-loop-dispatch.yml",
  in_review: "auto-loop-adjudicate.yml",
  ready_to_merge: "auto-loop-accept.yml",
};

export function planKicks(stalls: readonly Stall[], memory: BoardMemory): Kick[] {
  const kicks: Kick[] = [];
  for (const stall of stalls) {
    const workflow = KICK_WORKFLOW[stall.column];
    if (workflow === undefined) continue;
    const stage = memory.stages[stall.specPath];
    if (stage && stage.column === stall.column && stage.kickedAt !== null) continue;
    kicks.push({ specPath: stall.specPath, workflow });
  }
  return kicks;
}

/** 标题、错误等外部文字:去掉换行,尖括号改全角,超过 60 字截断。 */
export function displayText(text: string): string {
  const flat = [...text.replace(/\r?\n/g, "").replaceAll("<", "＜").replaceAll(">", "＞")];
  if (flat.length <= TEXT_LIMIT) return flat.join("");
  return `${flat.slice(0, TEXT_LIMIT).join("")}…`;
}

function zonedClock(iso: string, timeZone: string): ZonedClock | null {
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) return null;
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      hourCycle: "h23",
    }).formatToParts(instant);
  } catch {
    return null;
  }
  const read = (type: Intl.DateTimeFormatPartTypes): number | null => {
    const value = parts.find((part) => part.type === type)?.value;
    if (value === undefined || !/^\d+$/.test(value)) return null;
    return Number(value);
  };
  const month = read("month");
  const day = read("day");
  let hour = read("hour");
  const minute = read("minute");
  const year = read("year");
  if (year === null || month === null || day === null || hour === null || minute === null) return null;
  if (hour === 24) hour = 0;
  const date = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { month, day, hour, minute, date };
}

function formatMoment(iso: string, timeZone: string): string {
  const clock = zonedClock(iso, timeZone);
  if (clock === null) return iso;
  return `${clock.month}月${clock.day}日 ${String(clock.hour).padStart(2, "0")}:${String(clock.minute).padStart(2, "0")}`;
}

export function digestDate(config: BoardConfig, now: string): string | null {
  return zonedClock(now, config.timeZone)?.date ?? null;
}

export function shouldSendDigest(memory: BoardMemory, config: BoardConfig, now: string): boolean {
  const clock = zonedClock(now, config.timeZone);
  if (clock === null) return false;
  return clock.hour >= config.digestHour && memory.lastDigestDate !== clock.date;
}

function stageName(item: BoardItem): string {
  if (item.column === "running") return item.phase === "tests" ? "写测试" : "写实现";
  switch (item.column) {
    case "queued":
      return "排队";
    case "waiting_quota":
      return "等额度";
    case "in_review":
      return "审查中";
    case "ready_to_merge":
      return "等合并";
    case "needs_human":
      return "等你决定";
    case "done":
      return "完成";
  }
}

function bold(item: BoardItem): string {
  return `**${item.specId} ${displayText(item.title)}**`;
}

function byStay(memory: BoardMemory, now: string): (left: BoardItem, right: BoardItem) => number {
  return (left, right) => {
    const delta = stayMinutes(right, memory, now) - stayMinutes(left, memory, now);
    if (delta !== 0) return delta;
    if (left.specPath < right.specPath) return -1;
    if (left.specPath > right.specPath) return 1;
    return 0;
  };
}

function progressing(items: readonly BoardItem[]): boolean {
  return items.some((item) => item.column !== "queued" && item.column !== "done");
}

function section(title: string, entries: readonly string[]): string[] {
  if (entries.length === 0) return [`## ${title}(0)`, "无", ""];
  return [`## ${title}(${entries.length})`, ...entries, ""];
}

function humanLine(item: BoardItem, memory: BoardMemory, now: string, links: BoardLinks): string {
  const line = `- ${[bold(item), formatStay(stayMinutes(item, memory, now)), ...refs(item, links)].join(" · ")}`;
  if (item.lastError !== null && item.lastError.includes("改动涉及自动化本身")) return `${line} · 评论 /验收 继续`;
  return line;
}

function refs(item: BoardItem, links: BoardLinks): string[] {
  // 正文只写编号。links 由调用方传入,本文件不拼仓库地址。
  void links;
  const parts: string[] = [];
  if (item.issueNumber !== null) parts.push(`跟踪 #${item.issueNumber}`);
  if (item.prNumber !== null) parts.push(`PR #${item.prNumber}`);
  return parts;
}

export function renderBoard(
  items: readonly BoardItem[],
  memory: BoardMemory,
  config: BoardConfig,
  now: string,
  links: BoardLinks,
): string {
  const stalls = findStalls(items, memory, config, now, { anyInProgress: progressing(items) });
  const byPath = new Map(items.map((item) => [item.specPath, item]));
  const stallLines = stalls
    .slice()
    .sort((left, right) => right.minutes - left.minutes || left.specPath.localeCompare(right.specPath))
    .flatMap((stall) => {
      const item = byPath.get(stall.specPath);
      if (item === undefined) return [];
      const bits = [bold(item), `${stageName(item)} ${formatStay(stall.minutes)}`, stall.reason, ...refs(item, links)];
      return [`- ${bits.join(" · ")}`];
    });
  const order = byStay(memory, now);
  const human = items.filter((item) => item.column === "needs_human").slice().sort(order);
  const merging = items.filter((item) => item.column === "ready_to_merge").slice().sort(order);
  const active = items
    .filter((item) => item.column === "running" || item.column === "waiting_quota" || item.column === "in_review")
    .slice()
    .sort(order);
  const queued = items.filter((item) => item.column === "queued").slice().sort((left, right) => left.specPath.localeCompare(right.specPath));
  const done = items.filter((item) => item.column === "done").slice().sort(order);
  const updated = formatMoment(now, config.timeZone);
  const lines = [
    `# ${config.board.title}`,
    "",
    `更新于 ${updated}(${config.timeZone})· 正常情况下约 ${config.reconcileMinutes} 分钟后再更新`,
    "",
    ...section("卡住", stallLines),
    ...section(
      "等你决定",
      human.map((item) => humanLine(item, memory, now, links)),
    ),
    ...section(
      "等合并",
      merging.map((item) => `- ${[bold(item), `已等 ${formatStay(stayMinutes(item, memory, now))}`, ...refs(item, links)].join(" · ")}`),
    ),
    ...section(
      "进行中",
      active.map((item) => `- ${[bold(item), stageName(item), formatStay(stayMinutes(item, memory, now)), ...refs(item, links)].join(" · ")}`),
    ),
    ...section(
      "排队",
      queued.map((item) => {
        const wait = item.waitingFor.length > 0 ? ` · 等 ${item.waitingFor.join("、")}` : "";
        return `- ${bold(item)}${wait}`;
      }),
    ),
    ...section(
      `最近 ${config.recentDoneDays} 天完成`,
      done.map((item) => {
        const bits = [bold(item)];
        if (item.doneAt !== null) bits.push(formatMoment(item.doneAt, config.timeZone));
        bits.push(...refs(item, links));
        return `- ${bits.join(" · ")}`;
      }),
    ),
    memoryLine(memory),
  ];
  return lines.join("\n");
}

function listOrNone(parts: readonly string[]): string {
  return parts.length === 0 ? "无" : parts.join("、");
}

function mergedClause(ids: readonly string[]): string {
  if (ids.length === 0) return "0 份";
  if (ids.length <= 8) return `${ids.length} 份(${ids.join("、")})`;
  return `${ids.length} 份(${ids.slice(0, 8).join("、")}等 ${ids.length} 份)`;
}

export function renderDigest(
  items: readonly BoardItem[],
  stalls: readonly Stall[],
  config: BoardConfig,
  now: string,
  boardUrl: string,
): string {
  const day = formatMoment(now, config.timeZone).split(" ")[0] ?? "";
  const cutoff = Date.parse(now) - DAY_MS;
  const merged = items
    .filter((item) => item.column === "done" && item.doneAt !== null && Date.parse(item.doneAt) >= cutoff && Date.parse(item.doneAt) <= Date.parse(now))
    .slice()
    .sort((left, right) => Date.parse(right.doneAt ?? "") - Date.parse(left.doneAt ?? ""));
  const byPath = new Map(items.map((item) => [item.specPath, item]));
  const active = items.filter((item) => item.column === "running" || item.column === "waiting_quota" || item.column === "in_review");
  const human = items.filter((item) => item.column === "needs_human");
  const queued = items.filter((item) => item.column === "queued");
  return [
    `事件:日报 ${day}`,
    `过去 24 小时合并:${mergedClause(merged.map((item) => item.specId))}`,
    `进行中:${listOrNone(active.map((item) => `${item.specId} ${stageName(item)}`))}`,
    `卡住:${listOrNone(stalls.flatMap((stall) => {
      const item = byPath.get(stall.specPath);
      return item === undefined ? [] : [`${item.specId} ${stageName(item)}`];
    }))}`,
    `等你决定:${listOrNone(human.map((item) => item.specId))}`,
    `排队:${queued.length} 份`,
    `看板:${boardUrl}`,
  ].join("\n");
}

export function renderStallNotice(item: BoardItem, stall: Stall, handled: string, boardUrl: string): string {
  return [
    "事件:卡住",
    `spec:${item.specId} ${displayText(item.title)}`,
    `阶段:${stageName(item)},已停留 ${formatStay(stall.minutes)}`,
    `原因:${stall.reason}`,
    `已自动处理:${handled}`,
    `看板:${boardUrl}`,
  ].join("\n");
}

export function handledLine(workflow: Kick["workflow"] | undefined): string {
  if (workflow === "auto-loop-dispatch.yml") return "已触发一次派活";
  if (workflow === "auto-loop-adjudicate.yml") return "已触发一次裁决";
  if (workflow === "auto-loop-accept.yml") return "已触发一次验收";
  return "无";
}
