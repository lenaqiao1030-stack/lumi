import { createHmac, timingSafeEqual } from "node:crypto";
import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";
import { z } from "zod";
import {
  briefingsFileSchema,
  clockFileSchema,
  eventsFileSchema,
  extrasFileSchema,
  goalsFileSchema,
  jobsFileSchema,
  materialsFileSchema,
  memoryFileSchema,
  messagesFileSchema,
  noticesFileSchema,
  reportSchema,
  runsFileSchema,
  settingsFileSchema,
  suggestionsFileSchema,
  todosFileSchema,
  undoFileSchema,
  watchesFileSchema,
} from "../schemas/index.js";
import { dateSchema } from "../schemas/report.js";

/**
 * 访客的演示进度随 cookie 走:每次响应把数据压缩后写回浏览器,换了服务实例也能接着用。
 * cookie 来自客户端,一律当作不可信输入:先对校验码,再限制解压大小,最后逐个文件过 zod。
 * 没有服务端密钥,所以校验码只防拼错、截断和张冠李戴;有意伪造的人只能影响自己这份演示数据。
 */

/** 浏览器每个 cookie 上限约 4096 字节(含名称);总量要给函数的 16 KB 请求头留余地 */
export const STATE_CHUNK = 3800;
export const STATE_CHUNKS = 3;
const MAX_TEXT = STATE_CHUNK * STATE_CHUNKS;
const MAX_JSON = 256 * 1024;
const TAG = 22;
const MAX_OFFSET_MS = 3650 * 86_400_000;
const KEEP_FORM_EVENTS = 6;

const DATA = {
  goals: goalsFileSchema,
  todos: todosFileSchema,
  todo_extras: extrasFileSchema,
  watches: watchesFileSchema,
  watch_extras: extrasFileSchema,
  runs: runsFileSchema,
  run_extras: extrasFileSchema,
  materials: materialsFileSchema,
  suggestions: suggestionsFileSchema,
  notices: noticesFileSchema,
  messages: messagesFileSchema,
  jobs: jobsFileSchema,
  events: eventsFileSchema,
  briefings: briefingsFileSchema,
  memory: memoryFileSchema,
  settings: settingsFileSchema,
  undo: undoFileSchema,
  clock: clockFileSchema.refine((clock) => Math.abs(clock.offsetMs) <= MAX_OFFSET_MS, "时钟超出范围"),
} as const;

const dataSchema = z.strictObject(DATA).partial();
type Data = z.infer<typeof dataSchema>;

/** 只在演示里有的:选了哪些关注方向、「资料变了」怎么答的、问过哪些「怎么样了?」 */
export const storySchema = z.strictObject({
  topics: z.array(z.string().max(10)).max(5),
  source: z.enum(["open", "changed", "kept"]),
  asked: z.array(z.string().max(20)).max(50),
});
export type Story = z.infer<typeof storySchema>;

export const dataStateSchema = z.strictObject({
  /** 开始演示的日期 */
  start: dateSchema,
  data: dataSchema,
  memoryMd: z.string().max(65_536).optional(),
  reports: z.array(reportSchema).max(3),
  /** 预设模型记得的:每条追踪查过几次、哪些已经改过期 */
  checks: z.array(z.tuple([z.string().max(200), z.number().int().min(0)])).max(200),
  moved: z.array(z.string().max(200)).max(200),
  story: storySchema.optional(),
});
export type DemoData = z.infer<typeof dataStateSchema>;

const stateSchema = z.strictObject({
  v: z.literal(1),
  /** 每变一次加一,用来判断 cookie 和本实例内存里哪份更新 */
  seq: z.number().int().min(1).max(1_000_000_000),
  savedAt: z.number().int(),
  /** 刚因为数据丢失重新开始,下一页要说明 */
  restarted: z.boolean(),
  demo: dataStateSchema,
});
export type DemoState = z.infer<typeof stateSchema>;

const REPORT_PATH = /^reports\/(\d{4}-\d{2}-\d{2})-ai\.json$/;

function readItems(files: ReadonlyMap<string, string>): Data {
  const raw: Record<string, unknown> = {};
  for (const name of Object.keys(DATA)) {
    const text = files.get(`data/${name}.json`);
    if (text !== undefined) raw[name] = JSON.parse(text) as unknown;
  }
  return dataSchema.parse(raw);
}

/** 只留页面和后台还用得到的:处理完的事件、任务记录和网页副本不带走 */
export function collectDemoData(
  files: ReadonlyMap<string, string>,
  rest: Pick<DemoData, "start" | "checks" | "moved" | "story">,
): DemoData {
  const data = readItems(files);
  if (data.events !== undefined) {
    const forms = data.events.items.filter((item) => item.dedupeKey?.startsWith("form:") === true).slice(-KEEP_FORM_EVENTS);
    const recent = new Set(forms.map((item) => item.id));
    data.events.items = data.events.items.filter((item) => item.status === "pending" || recent.has(item.id));
  }
  if (data.jobs !== undefined) {
    // 对话里的「第一次追踪」要用每条追踪最早的那次检查
    const seen = new Set<string>();
    data.jobs.items = data.jobs.items.filter((job) => {
      if (job.status === "running" || job.kind === "chat") return true;
      if (job.kind !== "check" || job.targetId === null || seen.has(job.targetId)) return false;
      seen.add(job.targetId);
      return true;
    });
  }
  const reports = [...files.keys()]
    .filter((path) => REPORT_PATH.test(path))
    .sort()
    .slice(-1)
    .map((path) => reportSchema.parse(JSON.parse(files.get(path) ?? "")));
  const memoryMd = files.get("data/memory.md");
  return { ...rest, data, ...(memoryMd === undefined ? {} : { memoryMd }), reports };
}

export function restoreFiles(demo: DemoData, files: Map<string, string>): void {
  for (const [name, value] of Object.entries(demo.data)) files.set(`data/${name}.json`, JSON.stringify(value));
  if (demo.memoryMd !== undefined) files.set("data/memory.md", demo.memoryMd);
  for (const report of demo.reports) files.set(`reports/${report.id}.json`, JSON.stringify(report));
}

function tagOf(sid: string, body: string): string {
  return createHmac("sha256", sid).update(body).digest("base64url").slice(0, TAG);
}

function pack(sid: string, state: DemoState): string {
  const json = Buffer.from(JSON.stringify(state));
  const body = brotliCompressSync(json, {
    params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_SIZE_HINT]: json.length },
  }).toString("base64url");
  return tagOf(sid, body) + body;
}

/** 从旧到新逐步省略;每一步都在上一步的基础上再省 */
function trims(demo: DemoData): DemoData[] {
  const out = [demo];
  let last = demo;
  for (const keep of [40, 20, 10, 5]) {
    const { runs, messages } = last.data;
    last = {
      ...last,
      data: {
        ...last.data,
        ...(runs === undefined ? {} : { runs: { ...runs, items: runs.items.slice(-keep) } }),
        ...(messages === undefined ? {} : { messages: { ...messages, items: messages.items.slice(-keep) } }),
      },
    };
    out.push(last);
  }
  out.push({ ...last, memoryMd: undefined, reports: [] });
  return out;
}

/** 放得进 cookie 的文本;实在放不下返回 null */
export function encodeState(sid: string, state: DemoState): string | null {
  for (const demo of trims(state.demo)) {
    const text = pack(sid, { ...state, demo });
    if (text.length <= MAX_TEXT) return text;
  }
  return null;
}

/** 任何一步不对都返回 null,由调用方重新开始 */
export function decodeState(sid: string, text: string): DemoState | null {
  if (text.length <= TAG || text.length > MAX_TEXT || !/^[\w-]+$/.test(text)) return null;
  const body = text.slice(TAG);
  if (!timingSafeEqual(Buffer.from(text.slice(0, TAG)), Buffer.from(tagOf(sid, body)))) return null;
  try {
    const json = brotliDecompressSync(Buffer.from(body, "base64url"), { maxOutputLength: MAX_JSON }).toString("utf8");
    const parsed = stateSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
