/** 前后两次网页的固定样本。changed 是人先定好的答案，不是按规则倒推的。 */

export interface PagePair {
  name: string;
  lang: "zh" | "en";
  changed: boolean;
  query: string;
  before: string;
  after: string;
}

const ZH_QUERY = "城市夜骑活动的时间地点";
const EN_QUERY = "Riverside pottery workshop schedule";

function zh(main: string, extra: { read?: number; ago?: string; related?: string } = {}): string {
  return `<!doctype html><html><head><title>城市夜骑活动</title><style>p{}</style></head><body>
<nav class="navbar"><a href="/">首页</a><a href="/all">全部活动</a></nav>
<main><h1>城市夜骑活动</h1><div class="meta"><span>滨江骑行社</span> <span>${extra.ago ?? "3 分钟前"}</span> <span>阅读 ${String(extra.read ?? 1024)}</span></div>
${main}<p>集合后由领队带队，请自备头盔和车灯。</p><p>新手也可以参加，全程约二十公里。</p></main>
<div class="related-list"><h3>相关推荐</h3><ul>${extra.related ?? "<li>周末露营指南</li><li>新手修车课</li>"}</ul></div>
<footer>© 2026 滨江骑行社</footer><script>var t=${String(extra.read ?? 1)}</script></body></html>`;
}

function en(main: string, extra: { views?: string; ago?: string; ad?: string; updated?: string } = {}): string {
  return `<!doctype html><html><head><title>Riverside Pottery Workshop</title></head><body>
<nav><a href="/">Home</a><a href="/classes">Classes</a></nav>
<article><h1>Riverside Pottery Workshop</h1><p class="byline">Posted ${extra.ago ?? "2 hours ago"} · ${extra.views ?? "1,204"} views</p>
${main}<p>All clay and glazes are included. Wear something you do not mind getting dirty.</p><p>Beginners are welcome and no experience is needed.</p>
<p>Last updated: ${extra.updated ?? "December 21, 2026 at 10:02"}</p></article>
<aside class="ad-slot">${extra.ad ?? "Try our kiln rental"}</aside><footer>Copyright 2026 Riverside Studio</footer></body></html>`;
}

const ZH = "<p>时间：2027年1月9日 19:30</p><p>地点：滨江公园东门</p><p>报名截止：1月7日 18:00</p><p>费用：30 元</p><p>名额：剩余 12 个</p>";
const EN = "<ul><li>Date: Saturday, January 9, 2027</li><li>Time: 7:30 PM</li><li>Venue: Studio B, 14 Mill Road</li><li>Sign-up deadline: January 7</li><li>Price: $30</li><li>8 seats available</li></ul>";
const ZH_TABLE = "<table><tr><td>上午场</td><td>1月9日</td><td>可报名</td></tr><tr><td>下午场</td><td>1月16日</td><td>已报满</td></tr></table>";
const EN_LIST = "<dl><dt>Session one</dt><dd>January 9</dd><dt>Session two</dt><dd>January 16</dd></dl>";
const swap = (text: string, from: string, to: string): string => {
  if (!text.includes(from)) throw new Error(`样本里没有「${from}」`);
  return text.replace(from, to);
};
const zhPair = (name: string, changed: boolean, before: string, after: string): PagePair => ({ name, lang: "zh", changed, query: ZH_QUERY, before, after });
const enPair = (name: string, changed: boolean, before: string, after: string): PagePair => ({ name, lang: "en", changed, query: EN_QUERY, before, after });

export const PAIRS: readonly PagePair[] = [
  zhPair("改期", true, zh(ZH), zh(swap(ZH, "1月9日", "1月10日"))),
  zhPair("只改了几点", true, zh(ZH), zh(swap(ZH, "19:30", "20:00"))),
  zhPair("截止提前", true, zh(ZH), zh(swap(ZH, "1月7日 18:00", "1月5日 18:00"))),
  zhPair("换地点", true, zh(ZH), zh(swap(ZH, "滨江公园东门", "体育中心北广场"))),
  zhPair("名额满了", true, zh(ZH), zh(swap(ZH, "剩余 12 个", "已满"))),
  zhPair("涨价", true, zh(ZH), zh(swap(ZH, "30 元", "50 元"))),
  zhPair("取消，写在一句话里", true, zh(ZH), zh(`<p>很抱歉，本次夜骑因天气原因取消。</p>${ZH}`)),
  zhPair("新增一条公告，没有日期", true, zh(ZH), zh(`${ZH}<p>补充说明：雨天请自备雨衣，不提供租借。</p>`)),
  zhPair("新日期在别处已经出现过", true, zh(ZH_TABLE), zh(swap(ZH_TABLE, "<td>1月9日</td>", "<td>1月16日</td>"))),
  zhPair("两场的状态对调", true, zh(ZH_TABLE), zh(swap(swap(swap(ZH_TABLE, "可报名", "待换"), "已报满", "可报名"), "待换", "已报满"))),
  zhPair("只加了删除线", true, zh(ZH), zh(swap(ZH, "2027年1月9日 19:30", "<del>2027年1月9日 19:30</del>"))),
  zhPair("公告被撤下", true, zh(`<p>报名通道今晚开放。</p>${ZH}`), zh(ZH)),
  zhPair("只有时间戳和阅读数变了", false, zh(ZH), zh(ZH, { read: 20480, ago: "2 小时前" })),
  zhPair("推荐列表换了一批", false, zh(ZH), zh(ZH, { related: "<li>1月20日 亲子采摘</li><li>咖啡拉花入门</li>" })),
  zhPair("改版但内容没变", false, zh(ZH), zh(`<table>${[...ZH.matchAll(/<p>([^：]+)：([^<]+)<\/p>/g)].map((row) => `<tr><th>${row[1] ?? ""}</th><td>${row[2] ?? ""}</td></tr>`).join("")}</table>`)),
  enPair("rescheduled", true, en(EN), en(swap(EN, "Saturday, January 9, 2027", "Sunday, January 10, 2027"))),
  enPair("start time moved", true, en(EN), en(swap(EN, "7:30 PM", "6:00 PM"))),
  enPair("deadline brought forward", true, en(EN), en(swap(EN, "January 7", "January 4"))),
  enPair("new venue", true, en(EN), en(swap(EN, "Studio B, 14 Mill Road", "Harbor Hall, 2 Quay Street"))),
  enPair("sold out", true, en(EN), en(swap(EN, "8 seats available", "Sold out"))),
  enPair("price change", true, en(EN), en(swap(EN, "$30", "$45"))),
  enPair("postponed with no new date", true, en(EN), en(`<p>This workshop has been postponed. We will share more soon.</p>${EN}`)),
  enPair("new announcement without a date", true, en(EN), en(`${EN}<p>Please bring your own apron, as ours are out for repair.</p>`)),
  enPair("new date already appears elsewhere", true, en(EN_LIST), en(swap(EN_LIST, "<dd>January 9</dd>", "<dd>January 16</dd>"))),
  enPair("one word flips the status", true, en("<p>Registration is open.</p>"), en("<p>Registration is closed.</p>")),
  enPair("room letter changed", true, en("<p>We meet in Room A.</p>"), en("<p>We meet in Room C.</p>")),
  enPair("only the timestamp and view count moved", false, en(EN), en(EN, { views: "18.4k", ago: "1 day ago", updated: "December 22, 2026 at 08:15" })),
  enPair("a different ad", false, en(EN), en(EN, { ad: "Winter sale ends January 3 — 40% off" })),
  enPair("redesigned, same content", false, en(EN), en(EN.replace(/<ul>|<\/ul>/g, "").replace(/<li>([^<:]+): ([^<]+)<\/li>/g, '<div class="row"><span class="k">$1</span> <strong>$2</strong></div>').replace(/<li>|<\/li>/g, "<div></div>"))),
  enPair("countdown went down by one day", false, en(`${EN}<p>18 days left to sign up</p>`), en(`${EN}<p>17 days left to sign up</p>`)),
];
