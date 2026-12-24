import type { Message, ModelClient, ToolCall } from "../../../src/agent/index.js";
import type { Case } from "./cases.js";

/** 假模型：只看发给它的字，照固定的规则抄答案，不知道正确答案是什么。新旧两种查法用同一套规则。 */

export interface Sent {
  calls: number;
  chars: number;
  bytes: number;
}

const MATERIAL = /<material trust="untrusted" id="(s\d+)" title="([^"]*)" url="[^"]*">([\s\S]*?)<\/material>/g;
const OFFICIAL = /官网|官方|实施办法|申请材料/;
const NOT_YET = /[^。\n]*还没公布/;

interface Found { id: string; value: string; official: boolean }

function read(item: Case, text: string): { found: Found[]; notYet: string | null } {
  const found: Found[] = [];
  let notYet: string | null = null;
  for (const [, id = "", title = "", body = ""] of text.matchAll(MATERIAL)) {
    const value = item.ask.exec(body)?.[1];
    if (value !== undefined) found.push({ id, value, official: OFFICIAL.test(title) });
    else if (NOT_YET.test(body)) notYet ??= id;
  }
  return { found, notYet };
}

function answer(item: Case, text: string): { answer: unknown; enough: boolean; nextQuery: string | null } {
  const { found, notYet } = read(item, text);
  const next = `${item.query} 官网`;
  const say = (outcome: string, body: string | null): unknown => ({ outcome, timeChange: null, body });
  const values = [...new Set(found.map((one) => one.value))];
  const official = found.find((one) => one.official);
  const best = official ?? (values.length === 1 ? found[0] : undefined);
  if (best !== undefined) return { answer: say("relevant", `${item.label}：${best.value}[${best.id}]`), enough: true, nextQuery: null };
  if (values.length > 1) return { answer: say("weak", `${item.label}说法不一：${found.slice(0, 2).map((one) => `${one.value}[${one.id}]`).join("，")}`), enough: false, nextQuery: next };
  if (notYet !== null) return { answer: say("weak", `${item.label}还没公布[${notYet}]`), enough: true, nextQuery: null };
  return { answer: say("no_change", null), enough: false, nextQuery: next };
}

/** 原来的查法里模型怎么走：搜一次，按顺序读两页；还看不到答案就换个说法再搜、再读，最多三次搜索 */
function step(item: Case, messages: readonly Message[]): ToolCall[] {
  const tools = messages.filter((message) => message.role === "tool");
  const searches = tools.filter((message) => message.name === "web_search");
  const asked = new Set(messages.flatMap((message) => (message.role === "assistant" ? message.toolCalls : [])).map((call) => JSON.stringify(call.input)));
  const id = `t${String(tools.length)}`;
  const last = tools.at(-1);
  if (last === undefined) return [{ id, name: "web_search", input: { query: item.query } }];
  if (last.name === "web_search") {
    const urls = (last.content.match(/https:\/\/\S+/g) ?? []).filter((url) => !asked.has(JSON.stringify({ url }))).slice(0, 2);
    if (urls.length > 0) return urls.map((url, index) => ({ id: `${id}-${String(index)}`, name: "web_fetch", input: { url } }));
  }
  const pages = tools.filter((message) => message.name === "web_fetch").map((message) => message.content);
  const values = new Set(pages.flatMap((page) => item.ask.exec(page)?.[1] ?? []));
  if (values.size === 1 || searches.length >= 3 || (values.size === 0 && pages.some((page) => NOT_YET.test(page)))) return [];
  return [{ id, name: "web_search", input: { query: `${item.query} ${searches.length === 1 ? "官网" : "公告"}` } }];
}

export function ruleModel(item: Case): { client: ModelClient; sent: Sent; requests: string[] } {
  const sent: Sent = { calls: 0, chars: 0, bytes: 0 };
  const requests: string[] = [];
  const client: ModelClient = {
    async complete(request) {
      const text = JSON.stringify({ system: request.system, messages: request.messages, tools: request.tools.map((tool) => tool.name) });
      sent.calls += 1;
      sent.chars += text.length;
      sent.bytes += Buffer.byteLength(text);
      requests.push(text);
      const usage = { inputTokens: Math.ceil(Buffer.byteLength(text) / 3.44), outputTokens: 300 };
      if (request.tools.length > 0) {
        const toolCalls = step(item, request.messages);
        return { text: toolCalls.length === 0 ? "查完了" : "", toolCalls, usage };
      }
      const user = request.messages.find((message) => message.role === "user")?.content ?? "";
      const judged = answer(item, user);
      return { text: JSON.stringify(request.system.includes("nextQuery") ? judged : judged.answer), toolCalls: [], usage };
    },
  };
  return { client, sent, requests };
}
