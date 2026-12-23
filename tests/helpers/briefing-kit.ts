import type { ModelResponse } from "../../src/agent/index.js";
import type { SearchHit } from "../../src/tools/index.js";

/** 早报测试共用：假搜索结果、假网页、假的写作输出。全部虚构。 */

export const TOPICS = ["澄海模型", "白塔芯片", "青石机器人", "云杉浏览器", "长河语音", "北斗编辑器", "南屏翻译", "西岭绘图", "东湖搜索", "远山推理"] as const;

export function hit(index: number, over: Partial<SearchHit> = {}): SearchHit {
  const name = TOPICS[index % TOPICS.length] ?? "";
  return { title: `${name}第${String(index)}号发布`, url: `https://site${String(index)}.example/a`, snippet: `${name}的搜索摘要`, publishedAt: "2026-12-23", ...over };
}

export const PARAGRAPH = "这家虚构公司今天发布了新版本，说明里写了三处改动，也写了哪些地方还没有做完，价格没有变，下个月再公布更多。";

export function pageHtml(marker: string, repeat = 40): string {
  const paragraphs = Array.from({ length: repeat }, (_, index) => `<p>${marker}第${String(index)}段：${PARAGRAPH}</p>`).join("");
  return `<html><head><title>x</title><style>p{}</style></head><body><nav><a>首页菜单</a></nav><article>${paragraphs}</article><script>var a="<p>脚本</p>"</script></body></html>`;
}

export function pages(html: (url: string) => string | null = (url) => pageHtml(new URL(url).hostname)): { fetchImpl: typeof fetch; urls: string[] } {
  const urls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    urls.push(url);
    const text = html(url);
    return text === null ? new Response("", { status: 404 }) : new Response(text, { headers: { "content-type": "text/html" } });
  }) as typeof fetch;
  return { fetchImpl, urls };
}

const OPENINGS = ["先看这家公司", "另一边有团队", "同一天还有人", "开发者注意到", "学界也有动静"] as const;

/** bad 里的那几张标题超长，不合格 */
export function draft(urls: readonly string[], options: { cards: number; bad?: readonly number[]; lead?: boolean }): string {
  const cards = Array.from({ length: options.cards }, (_, index) => {
    const lead = index === 0 && options.lead !== false;
    return {
      id: `c${String(index + 1)}`,
      tier: lead ? "lead" : "brief",
      title: options.bad?.includes(index) === true ? "长".repeat(31) : `第${String(index + 1)}条新闻`,
      body: `${OPENINGS[index] ?? ""}${"事".repeat(lead ? 170 : 50)}[s${String(index + 1)}]`,
      attribution: "confirmed",
    };
  });
  const sources = cards.map((card, index) => ({ id: `s${String(index + 1)}`, url: urls[index] ?? "", title: card.title }));
  return JSON.stringify({ summary: "今天有几件事值得看", cards, sources });
}

export function answer(text: string, over: Partial<ModelResponse> = {}): ModelResponse {
  return { text, toolCalls: [], usage: { inputTokens: 6000, outputTokens: 3000 }, ...over };
}

export function materialUrls(content: string): string[] {
  return [...content.matchAll(/<untrusted_material id="m\d+" url="([^"]+)">/g)].map((match) => match[1] ?? "");
}
