import { escapeHtml } from "../../page/render.js";
import { COPY } from "../copy.js";
import { themeCss } from "../theme.js";

const CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self'; frame-src 'self'; form-action 'self'";
const SKY = '<div class="sky" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>';

const LIVE_SECONDS = 4;
const THEME = themeCss();

export type Nav = "board" | "watches" | "about" | "other" | "hidden";

export type Bubble =
  | null
  | true
  | { label: string; ctx: string }
  | { kind: "goal"; ctx: string };

export interface PageInput {
  title: string;
  nav: Nav;
  body: string;
  bubble: Bubble;
  dialog?: string;
  toast?: string;
  top?: string;
  refresh?: boolean | number;
  /** 有正在查的：脚本隔几秒看一次，查完就停；没有脚本时不整页重开 */
  live?: boolean;
  /** 页面开在对话面板里:刷新交给脚本,不整页重开 */
  panel?: boolean;
  page?: string;
  /** 真实版：整页也由脚本接着刷新，不重开；没有脚本才整页重开 */
  hosted?: boolean;
}

function isGoal(bubble: Bubble): bubble is { kind: "goal"; ctx: string } {
  return typeof bubble === "object" && bubble !== null && "kind" in bubble;
}

function navHtml(nav: Nav): string {
  if (nav === "hidden") return "";
  const items = [
    { href: "/", id: "board", label: COPY.navBoard },
    { href: "/watches", id: "watches", label: COPY.navWatches },
    { href: "/about", id: "about", label: COPY.navAbout },
  ] as const;
  const links = items.map((item) => {
    const current = item.id === nav ? ' aria-current="page"' : "";
    return `<a href="${item.href}"${current}>${escapeHtml(item.label)}</a>`;
  });
  return `<nav>${links.join("")}</nav>`;
}

function bubbleHtml(bubble: Bubble): string {
  if (bubble === null) return "";
  const href = bubble === true ? "/chat" : "/chat?ctx=" + encodeURIComponent(bubble.ctx);
  const lines: [string, string] =
    bubble === true
      ? [COPY.bubbleDefault1, COPY.bubbleDefault2]
      : isGoal(bubble)
        ? [COPY.bubbleGoal, COPY.bubbleAsk]
        : [COPY.bubbleAbout(bubble.label), COPY.bubbleAsk];
  return `<a class="bubble" href="${escapeHtml(href)}"><span>${escapeHtml(lines[0])}</span><span>${escapeHtml(lines[1])}</span></a>`;
}

function refreshTag(refresh: boolean | number | undefined, panel = false, hosted = false): string {
  if (refresh === true) return '<meta http-equiv="refresh" content="15">';
  if (typeof refresh === "number" && Number.isInteger(refresh) && refresh > 0) {
    if (hosted && !panel) return `<noscript><meta http-equiv="refresh" content="${String(refresh)}"></noscript>${refreshTag(refresh, true)}`;
    return `<meta ${panel ? 'name="lumi-refresh"' : 'http-equiv="refresh"'} content="${String(refresh)}">`;
  }
  return "";
}

export function renderPage(input: PageInput): string {
  const refresh = input.live === true ? refreshTag(LIVE_SECONDS, true) : refreshTag(input.refresh, input.panel, input.hosted);
  return [
    "<!DOCTYPE html>",
    '<html lang="zh-CN">',
    "<head>",
    '<meta charset="utf-8">',
    `<meta name="viewport" content="width=device-width, initial-scale=1${input.hosted === true ? ", viewport-fit=cover" : ""}">`,
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">`,
    refresh,
    `<title>${escapeHtml(input.title)}</title>`,
    `<style>${THEME}</style>`,
    '<script src="/assets/lumi.js" defer></script>',
    "</head>",
    `<body data-page="${escapeHtml(input.page ?? input.nav)}">${SKY}`,
    `<header><a class="brand" href="/">${escapeHtml(COPY.brand)}</a>${navHtml(input.nav)}</header>`,
    "<main>",
    input.top ?? "",
    input.body,
    input.dialog ?? "",
    "</main>",
    input.toast ?? "",
    bubbleHtml(input.bubble),
    "</body>",
    "</html>",
  ]
    .filter((line) => line.length > 0)
    .join("\n");
}
