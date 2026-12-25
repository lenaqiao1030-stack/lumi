/** 毛玻璃直接写数值:Safari 18 起,值里带 var() 时可能不生效 */
const GLASS = "-webkit-backdrop-filter: blur(26px) saturate(1.6); backdrop-filter: blur(26px) saturate(1.6);";

/** 颜色、字号、间距、圆角、动效时长只写在这里。页面只用语义类名。 */
export function themeCss(): string {
  return `
:root {
  color-scheme: light;
  --color-bg: #f2f2f8;
  --color-surface: rgba(255, 255, 255, 0.5);
  --color-surface-solid: #ffffff;
  --color-surface-2: rgba(255, 255, 255, 0.72);
  --color-text: #141a2e;
  --color-muted: #5a627a;
  --color-faint: #8a90a6;
  --color-line: rgba(20, 26, 46, 0.08);
  --color-line-strong: rgba(20, 26, 46, 0.16);
  --color-rim: rgba(255, 255, 255, 0.85);
  --color-hi: rgba(255, 255, 255, 0.9);
  --color-link: #6a5cff;
  --color-brand: #141a2e;
  --color-brand-ink: #ffffff;
  --color-brand-soft: rgba(106, 92, 255, 0.1);
  --color-ai: #6a5cff;
  --color-accent: #d9447f;
  --color-accent-soft: rgba(255, 143, 200, 0.18);
  --color-danger: #d92d4f;
  --color-danger-soft: rgba(217, 45, 79, 0.1);
  --color-ok: #18a57f;
  --color-ok-soft: rgba(143, 240, 214, 0.3);
  --color-shadow: rgba(40, 56, 110, 0.12);
  --color-scrim: rgba(246, 244, 252, 0.62);
  --aurora-1: #6c8cff;
  --aurora-2: #b07cff;
  --aurora-3: #ff8fc8;
  --aurora-4: #ffc49a;
  --aurora-5: #8ff0d6;
  --gradient-text: linear-gradient(100deg, #5b7bff, #a46bff 45%, #ff7db8 80%);
  --font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", "Segoe UI", sans-serif;
  --font-display: -apple-system, BlinkMacSystemFont, "SF Pro Display", "PingFang SC", "Noto Sans SC", sans-serif;
  --font-size: 0.9375rem;
  --font-size-small: 0.8125rem;
  --font-size-tiny: 0.75rem;
  --font-size-title: 2.5rem;
  --font-size-section: 1rem;
  --space-xs: 0.25rem;
  --space-sm: 0.5rem;
  --space-md: 1rem;
  --space-lg: 1.5rem;
  --space-xl: 2.5rem;
  --radius: 1.5rem;
  --radius-sm: 0.75rem;
  --radius-pill: 999px;
  --hairline: 1px;
  --motion: 0.22s;
  --undo-wait: 8s;
  --page-width: 46rem;
  --board-width: 78rem;
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0; background: var(--color-bg); color: var(--color-text);
  font: var(--font-size)/1.65 var(--font-sans); letter-spacing: 0.01em;
  -webkit-font-smoothing: antialiased; min-height: 100vh;
}
a { color: var(--color-link); text-decoration: none; }
a:hover { text-decoration: underline; text-underline-offset: 0.2em; }
:focus-visible { outline: 2px solid var(--color-ai); outline-offset: 2px; border-radius: var(--radius-sm); }
p { margin: 0 0 var(--space-sm); }
ul { margin: 0; padding: 0; list-style: none; }

/* aurora background */
.sky { position: fixed; inset: 0; z-index: -1; overflow: hidden; background: var(--color-bg); pointer-events: none; }
.sky i {
  position: absolute; width: 80vmax; height: 80vmax; margin: -40vmax 0 0 -40vmax; border-radius: 50%;
  opacity: 0.42; animation: drift 46s ease-in-out infinite alternate;
  background: radial-gradient(circle, var(--c) 0, color-mix(in srgb, var(--c) 40%, transparent) 30%, transparent 62%);
}
.sky i:nth-child(1) { --c: var(--aurora-1); left: 16%; top: 10%; animation-duration: 38s; }
.sky i:nth-child(2) { --c: var(--aurora-2); left: 84%; top: 20%; animation-duration: 46s; }
.sky i:nth-child(3) { --c: var(--aurora-3); left: 72%; top: 94%; animation-duration: 52s; }
.sky i:nth-child(4) { --c: var(--aurora-4); left: 24%; top: 84%; animation-duration: 44s; }
.sky i:nth-child(5) { --c: var(--aurora-5); left: 96%; top: 60%; animation-duration: 58s; }
@keyframes drift { to { transform: translate(5vw, 6vh) scale(1.08); } }

/* glass */
main > section, main > article, .board-cols > div > section, .card, [role="dialog"], .toast, nav, .lumi-chat, .lumi-sheet, .lumi-tip, .lumi-pill {
  background: var(--color-surface);
  ${GLASS}
  border: var(--hairline) solid var(--color-rim);
  box-shadow: inset 0 1px 0 var(--color-hi), 0 24px 60px var(--color-shadow);
}

/* header & nav */
body > header {
  position: sticky; top: 0; z-index: 5;
  display: flex; gap: var(--space-md); align-items: center;
  padding: 0.85rem max(var(--space-md), calc((100% - var(--board-width)) / 2));
  background: linear-gradient(var(--color-bg), transparent);
}
.brand {
  display: inline-flex; align-items: center; gap: 0.5rem; margin-right: var(--space-sm);
  color: var(--color-text); font: 500 1.3rem/1 var(--font-display); letter-spacing: -0.03em; text-decoration: none;
}
.brand::before {
  content: ""; width: 1rem; height: 1rem; border-radius: 50%;
  background: radial-gradient(circle at 38% 32%, #fff 0 14%, transparent 26%), conic-gradient(var(--aurora-1), var(--aurora-2), var(--aurora-3), var(--aurora-4), var(--aurora-5), var(--aurora-1));
  box-shadow: 0 0 14px rgba(140, 130, 255, 0.7);
}
.brand:hover { text-decoration: none; }
nav { display: flex; gap: 0.15rem; padding: 0.25rem; border-radius: var(--radius-pill); }
nav a {
  color: var(--color-muted); padding: 0.4rem 0.95rem; border-radius: var(--radius-pill);
  font-size: var(--font-size-small); text-decoration: none; white-space: nowrap;
}
nav a:hover { color: var(--color-text); text-decoration: none; }
nav a[aria-current="page"] { color: var(--color-brand-ink); background: var(--color-brand); font-weight: 500; }

/* page skeleton */
main { max-width: var(--page-width); margin: 0 auto; padding: var(--space-xl) var(--space-md) 9rem; }
h1 { font: 600 var(--font-size-title)/1.15 var(--font-display); margin: 0 0 var(--space-lg); letter-spacing: -0.02em; }
h1 em { font-style: normal; background: var(--gradient-text); -webkit-background-clip: text; background-clip: text; color: transparent; }
h2 { font: 600 var(--font-size-section)/1.4 var(--font-sans); margin: 0 0 var(--space-sm); }
h3 { font-size: var(--font-size); margin: var(--space-md) 0 var(--space-xs); }
main > form + h2 { margin-top: var(--space-xl); }
main > section, main > article, .board-cols > div > section, .card {
  border-radius: var(--radius); padding: var(--space-md) 1.35rem; margin: 0 0 var(--space-md);
}
main > section > ul > li, main > article > ul > li, .board-cols > div > section > ul > li { padding: 0.6rem 0; border-top: var(--hairline) solid var(--color-line); }
main > section > ul > li:first-child, main > article > ul > li:first-child, .board-cols > div > section > ul > li:first-child { border-top: 0; }
.muted { color: var(--color-muted); font-size: var(--font-size-small); }
.board-status { color: var(--color-muted); font-size: 1.05rem; margin: calc(-1 * var(--space-md)) 0 var(--space-lg); }
details > summary { list-style: none; cursor: pointer; }
details > summary::-webkit-details-marker { display: none; }

/* buttons */
.btn-primary, .btn-secondary, .btn-danger, .menu-item, .menu-item-danger {
  font: inherit; font-size: var(--font-size-small); line-height: 1.4; cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center; gap: var(--space-xs);
  border-radius: var(--radius-pill); padding: 0.55rem 1.15rem; min-height: 2.5rem;
  border: var(--hairline) solid var(--color-rim); background: var(--color-surface-2); color: var(--color-text);
  transition: background var(--motion), border-color var(--motion), color var(--motion), transform var(--motion);
}
.btn-primary { background: var(--color-brand); border-color: var(--color-brand); color: var(--color-brand-ink); font-weight: 500; }
.btn-primary:hover, .btn-secondary:hover { transform: translateY(-1px); }
.btn-secondary:hover, .menu-item:hover { background: var(--color-surface-solid); }
.btn-danger { color: var(--color-danger); border-color: var(--color-danger); background: transparent; }
.btn-danger:hover { background: var(--color-danger-soft); }
button:disabled { opacity: 0.5; cursor: not-allowed; }
form { display: inline; margin: 0; }
input:not([type]), input[type="text"], input[type="date"], input[type="time"], select, textarea {
  font: inherit; color: var(--color-text); background: var(--color-surface-2);
  border: var(--hairline) solid var(--color-rim); border-radius: var(--radius-sm); padding: 0.6rem 0.85rem; min-height: 2.75rem;
}
textarea { width: 100%; min-height: 6rem; resize: vertical; line-height: 1.6; }
input:focus, select:focus, textarea:focus { outline: none; border-color: var(--color-ai); box-shadow: 0 0 0 3px var(--color-brand-soft); }
label { display: block; font-size: var(--font-size-small); color: var(--color-muted); margin: var(--space-sm) 0 var(--space-xs); }

/* hint & menu */
.hint, .menu { position: relative; display: inline-block; }
.hint summary {
  width: 1.2rem; height: 1.2rem; border-radius: 50%; display: inline-grid; place-items: center;
  font-size: var(--font-size-tiny); color: var(--color-muted); border: var(--hairline) solid var(--color-line-strong);
}
h1 > .hint { margin-left: 0.6rem; vertical-align: middle; font-size: var(--font-size); letter-spacing: normal; line-height: 1.65; }
h2 > .hint { margin-left: 0.4rem; }
.hint p {
  position: absolute; z-index: 3; left: 0; top: 1.6rem; width: 16rem; margin: 0;
  padding: var(--space-sm) 0.85rem; font-size: var(--font-size-small); font-weight: 400; color: var(--color-text);
  background: var(--color-surface-solid); border: var(--hairline) solid var(--color-line); border-radius: var(--radius-sm);
  box-shadow: 0 12px 32px var(--color-shadow);
}
.menu summary {
  padding: 0 0.5rem; border-radius: var(--radius-sm); color: var(--color-faint); letter-spacing: 0.1em; text-align: right;
}
.menu summary:hover { background: var(--color-surface-2); color: var(--color-text); }
li:has(> .menu[open]), article:has(> .menu[open]), div:has(> .menu[open]) { position: relative; }
.menu[open] {
  position: absolute; right: 0; top: 0.35rem; z-index: 3; min-width: 9rem;
  display: flex; flex-direction: column; align-items: stretch; gap: 0.1rem; padding: 0.35rem;
  background: var(--color-surface-solid); border: var(--hairline) solid var(--color-line); border-radius: var(--radius-sm);
  box-shadow: 0 16px 40px var(--color-shadow);
}
.menu[open] > summary { align-self: flex-end; margin-bottom: 0.15rem; }
.menu[open] > form { display: block; }
.menu .menu-item, .menu .menu-item-danger {
  width: 100%; justify-content: flex-start; border: 0; border-radius: var(--radius-sm); padding: 0.45rem 0.75rem; min-height: 2.25rem;
  background: transparent; font-size: var(--font-size-small);
}
.menu .menu-item:hover, .menu .menu-item-danger:hover { background: var(--color-bg); text-decoration: none; transform: none; }
.menu-item-danger { color: var(--color-danger); }

/* row menu */
main section li { position: relative; }
main section li:has(> .menu) { padding-right: 2.25rem; }
main section li > .menu:not([open]) { position: absolute; right: 0; top: 0.6rem; }
.todo-row .menu { margin-left: 0; }
/* keep the date label clear of the floating row menu; it wraps when there is no room */
main section li.todo-row:has(> .menu) { padding-right: 3.25rem; }

/* number records */
li.figure { padding: 0.35rem 0; }
.figure > p:first-child { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 0.75rem; margin-bottom: 0.15rem; }
.figure > p:first-child .muted { font-size: var(--font-size-small); }
.figure > p:first-child strong { font-size: var(--font-size); font-weight: 600; font-variant-numeric: tabular-nums; }
.figure > p + p { font-size: var(--font-size-small); color: var(--color-muted); overflow-wrap: anywhere; }

/* goals */
.goals ul { display: grid; gap: var(--space-sm); }
.goals li { padding: 0 !important; border: 0 !important; }
.goal-row {
  display: flex; gap: 0.6rem; align-items: center; color: var(--color-text); text-decoration: none;
  padding: 0.8rem 1rem; border-radius: var(--radius-sm); background: var(--color-surface-2);
}
.goal-row:hover { text-decoration: none; background: var(--color-surface-solid); }
.goal-row span:first-child {
  font-size: var(--font-size-tiny); color: var(--color-ai); font-weight: 600;
  border: var(--hairline) solid currentColor; border-radius: var(--radius-pill); padding: 0 0.55rem;
}
.goal-row span:not(:nth-child(2)) { flex: none; white-space: nowrap; }
.goal-row span:nth-child(2) { font-weight: 600; min-width: 0; }
.goal-row span:last-child { margin-left: auto; color: var(--color-muted); }
.goal-stats { display: flex; gap: var(--space-xl); margin: var(--space-sm) 0 var(--space-md); }
.goal-stats p { display: flex; flex-direction: column; margin: 0; color: var(--color-muted); font-size: var(--font-size-small); }

/* todos */
.todo-head { display: flex; justify-content: space-between; align-items: center; gap: var(--space-md); margin-bottom: var(--space-xs); }
.todo-head h1 { margin: 0; }
main > p:first-child a { font-size: var(--font-size-small); color: var(--color-muted); }
main > p.muted { margin-bottom: var(--space-lg); }
li > p:last-child { margin-bottom: 0; }
a[href^="#src-"] { font-size: var(--font-size-tiny); color: var(--color-ai); margin-left: 0.15em; vertical-align: 0.15em; }
details:not(.menu):not(.hint) > summary { color: var(--color-muted); font-size: var(--font-size-small); padding: 0.3rem 0; }
details:not(.menu):not(.hint) > summary::before { content: "▸"; display: inline-block; width: 1em; transition: transform var(--motion); }
details:not(.menu):not(.hint)[open] > summary::before { transform: rotate(90deg); }
.todo-row, .reminder { display: flex; flex-wrap: wrap; gap: 0.6rem; align-items: center; }
.todo-row > a { color: var(--color-text); max-width: calc(100% - 2rem); }
.todo-row > form { display: flex; }
.todo-row form .btn-secondary {
  width: 1.3rem; height: 1.3rem; min-height: 0; padding: 0; border-radius: 50%; font-size: 0; color: transparent;
  border: 1.5px solid var(--color-line-strong); background: var(--color-surface-solid);
}
.todo-row form .btn-secondary:hover { border-color: var(--color-ai); background: var(--color-brand-soft); transform: none; }
.todo-row { transition: background 0.5s; }
.todo-row.lit { background: linear-gradient(90deg, transparent, var(--color-brand-soft)); border-radius: var(--radius-sm); }
.todo-row s { color: var(--color-faint); font-size: var(--font-size-small); }
.todo-row.lit [class^="label-"] { background: var(--color-ai); color: var(--color-brand-ink); border-color: transparent; transition: background 0.5s, color 0.5s; }
.todo-progress {
  min-width: 2.5rem; text-align: center; font-size: var(--font-size-tiny); font-weight: 600; color: var(--color-ok);
  background: var(--color-ok-soft); border-radius: var(--radius-pill); padding: 0.05rem 0.5rem;
}
.label-soon, .label-overdue, .label-plain { font-size: var(--font-size-small); border-radius: var(--radius-pill); padding: 0.1rem 0.6rem; }
.label-soon { color: var(--color-accent); background: var(--color-accent-soft); font-weight: 600; }
.label-overdue { color: var(--color-danger); background: var(--color-danger-soft); font-weight: 600; }
.label-plain { color: var(--color-muted); background: var(--color-surface-2); border: var(--hairline) solid var(--color-rim); }
.lumi-dot {
  display: inline-block; width: 0.9rem; height: 0.9rem; border-radius: 50%; vertical-align: -0.1rem;
  background: radial-gradient(circle at 38% 32%, #fff 0 14%, transparent 26%), conic-gradient(var(--aurora-1), var(--aurora-2), var(--aurora-3), var(--aurora-4), var(--aurora-5), var(--aurora-1));
  box-shadow: 0 0 10px rgba(140, 130, 255, 0.6);
}
.reminders { margin-bottom: var(--space-md); }
.reminder {
  background: var(--color-surface); ${GLASS}
  border: var(--hairline) solid var(--color-rim); color: var(--color-text); border-radius: var(--radius);
  padding: 0.6rem 0.75rem 0.6rem 1.1rem; margin-bottom: var(--space-sm);
}
.reminder p { margin: 0; flex: 1; }
.more > summary { margin-bottom: var(--space-sm); }
.suggest-count { margin: 0 0 var(--space-sm); color: var(--color-muted); font-size: var(--font-size-small); }

/* suggestions */
.suggestions { background: transparent !important; border: 0 !important; box-shadow: none !important; padding: 0 !important; -webkit-backdrop-filter: none !important; backdrop-filter: none !important; }
.suggestion {
  background: var(--color-surface); ${GLASS}
  border: var(--hairline) solid var(--color-rim); border-radius: var(--radius); padding: 1rem 1.3rem; margin-bottom: var(--space-sm);
  box-shadow: inset 0 1px 0 var(--color-hi), 0 18px 44px var(--color-shadow);
}
.suggestion p { margin: 0 0 0.35rem; }
.suggestion p:first-child { font-size: var(--font-size-tiny); color: var(--color-muted); font-weight: 600; letter-spacing: 0.04em; }
.suggestion p:nth-child(2) { font-weight: 600; }
.suggestion p:nth-child(n + 3) { font-size: var(--font-size-small); color: var(--color-muted); }
.suggestion > p:has(> a:only-child) { display: inline-block; margin: var(--space-sm) 0 0; }
.suggestion > form, .suggestion > a { display: inline-flex; margin: var(--space-sm) var(--space-sm) 0 0; }
.suggestion > a:hover { text-decoration: none; }
.suggestion > form:has(input:not([type])) { display: flex; gap: var(--space-sm); margin-right: 0; }
.suggestion input:not([type]) { flex: 1; min-width: 0; }

/* quiet cards hung under a todo or a goal */
.board-card {
  display: flex; flex-wrap: wrap; align-items: center; gap: 0.35rem 0.9rem; border-top: 0 !important;
  margin: 0 0 0.6rem !important; padding: 0.4rem 0.5rem 0.4rem 0.9rem !important; border-radius: var(--radius-sm);
  background: var(--color-brand-soft); font-size: var(--font-size-small);
}
.board-card > span { flex: 1; color: var(--color-muted); }
.board-card form { margin: 0; }
.goals .board-card { margin-top: 0.4rem !important; padding: 0.4rem 0.5rem 0.4rem 0.9rem !important; }

/* news */
.news-head { display: flex; justify-content: space-between; align-items: baseline; gap: var(--space-md); }
.news-head a { font-size: var(--font-size-small); color: var(--color-muted); }
.news-list li { padding: 0.75rem 0; border-top: var(--hairline) solid var(--color-line); }
.news-list li:first-child { border-top: 0; }
.news-list li > a { color: var(--color-text); font-weight: 600; }
.news-list li > p { margin: 0.2rem 0 0; color: var(--color-muted); font-size: var(--font-size-small); }
.news > details { margin-top: var(--space-sm); font-size: var(--font-size-small); color: var(--color-muted); }

/* drawer & dialog */
[role="dialog"] > form { margin-right: var(--space-sm); }
[role="dialog"] > a:last-child, .drawer > a:last-child {
  display: inline-flex; align-items: center; min-height: 2.5rem; padding: 0.55rem 1.15rem; border-radius: var(--radius-pill);
  border: var(--hairline) solid var(--color-rim); background: var(--color-surface-2); color: var(--color-text); font-size: var(--font-size-small);
}
[role="dialog"] > a:last-child:hover, .drawer > a:last-child:hover { background: var(--color-surface-solid); text-decoration: none; }
.drawer > a:last-child { margin-top: var(--space-lg); }
.backdrop { position: fixed; inset: 0; z-index: 7; background: var(--color-scrim); -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px); }
[role="dialog"] {
  position: fixed; z-index: 8; left: 50%; top: 50%; transform: translate(-50%, -50%);
  width: min(28rem, calc(100% - 2 * var(--space-md))); max-height: calc(100% - 4rem); overflow: auto;
  background: rgba(255, 255, 255, 0.78); color: var(--color-text);
  border-radius: var(--radius); padding: 1.4rem 1.6rem;
}
[role="dialog"] h2 { margin-bottom: var(--space-md); font-size: 1.15rem; }
[role="dialog"] > form > div { margin-bottom: var(--space-md); }
[role="dialog"] > form > div:last-of-type { margin-bottom: var(--space-lg); }
[role="dialog"] > form > div > input:not([type="radio"]) { width: 100%; }

/* the one date picker: next to its button on wide screens, in the bottom sheet on phones */
.lumi-pick { z-index: 10; left: auto; top: auto; transform: none; width: 20.5rem; max-height: calc(100% - 1.5rem); padding: 1rem 1.25rem 1.1rem; background: rgba(255, 255, 255, 0.96); box-shadow: 0 24px 64px var(--color-shadow), 0 0 0 1px var(--color-line); animation: pick-in 0.2s ease-out; }
@keyframes pick-in { from { opacity: 0; transform: translateY(0.4rem); } }
.lumi-pick > form { display: block; margin: 0; }
.lumi-pick > form > div, .lumi-pick > form > div:last-of-type { margin: 0; }
.lumi-pick button:not(.btn-primary, .btn-secondary) { font: inherit; font-size: var(--font-size-small); border: 0; padding: 0; color: var(--color-text); background: transparent; border-radius: var(--radius-pill); cursor: pointer; }
.lumi-pick button:focus-visible { outline: 2px solid var(--color-ai); outline-offset: 1px; }
.pick-h h2 { margin: 0 !important; line-height: 1.4; }
.pick-h p { margin: 0.1rem 0 0; color: var(--color-muted); font-size: var(--font-size-small); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pick-h button { display: none; }
.pick-q { display: flex; flex-wrap: wrap; gap: 0.4rem; padding: 0.8rem 0 0.7rem; }
.lumi-pick .pick-q button { min-height: 2.25rem; padding: 0 0.9rem; background: var(--color-bg); }
.lumi-pick .pick-q button[aria-pressed="true"] { background: var(--color-brand-soft); color: var(--color-ai); font-weight: 600; }
.pick-m { display: flex; align-items: center; }
.pick-m strong { flex: 1; font-size: var(--font-size); font-weight: 600; }
.lumi-pick .pick-m button { width: 2.25rem; height: 2.25rem; font-size: 1.25rem; color: var(--color-muted); }
.pick-g [role="row"] { display: grid; grid-template-columns: repeat(7, 1fr); justify-items: center; }
.pick-g span { padding: 0.25rem 0; font-size: var(--font-size-tiny); color: var(--color-muted); }
.lumi-pick .pick-g button { width: 2.25rem; height: 2.15rem; font-variant-numeric: tabular-nums; }
@media (hover: hover) { .lumi-pick button:not(.btn-primary, .btn-secondary, [aria-selected="true"], [aria-pressed="true"]):hover { background: var(--color-brand-soft); } }
.lumi-pick .pick-g button.out { color: var(--color-faint); }
.lumi-pick .pick-g button[aria-current] { color: var(--color-ai); font-weight: 700; text-decoration: underline; text-underline-offset: 0.25rem; text-decoration-thickness: 2px; }
.lumi-pick .pick-g button.old { box-shadow: inset 0 0 0 1.5px var(--color-line-strong); }
.lumi-pick .pick-g button[aria-selected="true"] { background: var(--color-ai); color: var(--color-brand-ink); font-weight: 600; }
.pick-t { display: flex; align-items: center; gap: 0.5rem; padding: 0.7rem 0 0; }
.pick-t label { flex: 1; margin: 0; }
.lumi-pick .pick-t input { width: 5.5rem !important; min-height: 2.5rem; padding: 0.4rem 0.75rem; text-align: center; background: var(--color-bg); font-variant-numeric: tabular-nums; }
.pick-t input::placeholder { color: var(--color-faint); }
.lumi-pick .pick-t input[aria-invalid="true"] { border-color: var(--color-danger); }
.lumi-pick .pick-t button { min-height: 2.5rem; padding: 0 0.5rem; color: var(--color-link); }
.pick-e { margin: 0.4rem 0 0; font-size: var(--font-size-small); color: var(--color-danger); }
.pick-e:empty { display: none; }
.pick-f { display: flex; gap: 0.5rem; padding-top: 0.9rem; }
.pick-f button { flex: 1; }
.lumi-pick .btn-secondary { background: var(--color-bg); }
.lumi-sheet.picking > :not(.lumi-pick) { display: none; }
.drawer {
  top: var(--space-sm); right: var(--space-sm); bottom: var(--space-sm); left: auto; transform: none; z-index: 8;
  width: min(30rem, calc(100% - 2 * var(--space-sm))); max-height: none; border-radius: var(--radius);
  padding: var(--space-lg) var(--space-lg) 7rem; overflow: auto;
}
.drawer h2 { font-size: 1.35rem; line-height: 1.35; }
.drawer h3 { font: 600 var(--font-size-small)/1.4 var(--font-sans); color: var(--color-muted); letter-spacing: 0.04em; margin-top: var(--space-lg); }
.drawer ul { list-style: disc; padding-left: 1.2rem; }
.drawer li { padding: 0.15rem 0; }

/* bubble (fallback entry when the script is off) */
.bubble {
  position: fixed; right: var(--space-lg); bottom: var(--space-lg); z-index: 6;
  display: flex; flex-direction: column; gap: 0.1rem; max-width: 17rem;
  padding: 0.85rem 1.2rem 0.85rem 2.9rem; border-radius: 1.4rem 1.4rem 0.4rem 1.4rem;
  background: var(--color-surface); ${GLASS}
  border: var(--hairline) solid var(--color-rim); color: var(--color-text); text-decoration: none;
  font-size: var(--font-size-small); line-height: 1.5;
  box-shadow: inset 0 1px 0 var(--color-hi), 0 16px 40px var(--color-shadow);
  transition: transform var(--motion);
}
.bubble::before {
  content: ""; position: absolute; left: 1rem; top: 1rem; width: 1.15rem; height: 1.15rem; border-radius: 50%;
  background: radial-gradient(circle at 38% 32%, #fff 0 14%, transparent 26%), conic-gradient(var(--aurora-1), var(--aurora-2), var(--aurora-3), var(--aurora-4), var(--aurora-5), var(--aurora-1));
}
.bubble:hover { transform: translateY(-2px); text-decoration: none; }

/* toast */
.toast {
  position: fixed; z-index: 9; left: 50%; bottom: var(--lumi-lift, var(--space-lg)); transform: translateX(-50%);
  display: flex; gap: var(--space-md); align-items: center; justify-content: space-between; width: max-content; max-width: calc(100% - 1.5rem);
  padding: 0.55rem 0.6rem 0.55rem 1.2rem; border-radius: var(--radius-pill);
  background: var(--color-surface-solid); color: var(--color-text); font-size: var(--font-size-small);
  animation-name: toast-out; animation-duration: var(--motion); animation-delay: var(--undo-wait);
  animation-fill-mode: forwards;
}
.toast p { margin: 0; }
.toast button { white-space: nowrap; background: var(--color-brand); color: var(--color-brand-ink); border-color: var(--color-brand); }
.undo-brief { margin-top: var(--space-sm); animation: toast-out var(--motion) var(--undo-wait) forwards; }
@keyframes toast-out { to { opacity: 0; visibility: hidden; } }

/* chat */
main > .msg-user, main > .msg-lumi { box-shadow: none; }
.msg-user {
  margin: var(--space-md) 0 var(--space-sm) auto !important; width: fit-content; max-width: 80%;
  background: rgba(20, 26, 46, 0.92) !important; color: var(--color-brand-ink); border: 0 !important;
  -webkit-backdrop-filter: none !important; backdrop-filter: none !important;
  border-radius: 1.3rem 1.3rem 0.4rem 1.3rem !important; padding: 0.6rem 1.1rem !important;
}
.chat-older { margin: var(--space-sm) 0; text-align: center; font-size: var(--font-size-small); }
.chat-older a { display: inline-flex; align-items: center; min-height: 2.75rem; padding: 0 1rem; }
.msg-user p { margin: 0; }
.msg-user > p, .msg-lumi > p:first-child { white-space: pre-wrap; }
.msg-lumi { position: relative; max-width: 88%; margin-left: 2.4rem !important; border-radius: 0.4rem 1.3rem 1.3rem 1.3rem !important; }
.msg-lumi::before {
  content: ""; position: absolute; left: -2.2rem; top: 0.4rem; width: 1.55rem; height: 1.55rem; border-radius: 50%;
  background: radial-gradient(circle at 38% 32%, #fff 0 14%, transparent 26%), conic-gradient(var(--aurora-1), var(--aurora-2), var(--aurora-3), var(--aurora-4), var(--aurora-5), var(--aurora-1));
  box-shadow: 0 0 12px rgba(140, 130, 255, 0.55);
}
.msg-lumi > p:first-child + p { border-top: var(--hairline) solid var(--color-line); padding-top: 0.75rem; margin-top: 0.75rem; }
.msg-lumi > p { margin-bottom: 0.3rem; }
.wrong { margin: 0.1rem 0 var(--space-sm) 2.4rem; max-width: 88%; color: var(--color-muted); font-size: var(--font-size-small); }
.wrong > details > summary { display: inline-flex; align-items: center; gap: 0.3rem; min-height: 2.75rem; padding: 0 0.6rem !important; margin-left: -0.6rem; cursor: pointer; list-style: none; border-radius: var(--radius-pill); }
.wrong > details > summary::before { content: none !important; }
.wrong > details > summary::-webkit-details-marker { display: none; }
.wrong > details > summary:hover, .wrong > details[open] > summary { color: var(--color-text); }
.wrong-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-sm); padding-top: 0.35rem; }
.wrong form { margin: 0; }
.wrong button { min-height: 2.75rem; padding: 0 0.75rem; font-size: var(--font-size-small); }
.wrong-row p { margin: 0; }
.wrong.told { display: flex; align-items: center; gap: 0.75rem; }
.msg-lumi > form { display: inline-block; margin: var(--space-sm) var(--space-sm) 0 0; }
body[data-page="hidden"] main > form:last-of-type:has(textarea) {
  display: flex; gap: var(--space-sm); align-items: flex-end;
  margin-top: var(--space-lg); padding: 0.4rem 0.4rem 0.4rem 1rem;
  background: var(--color-surface); ${GLASS}
  border: var(--hairline) solid var(--color-rim); border-radius: 1.6rem; box-shadow: 0 16px 40px var(--color-shadow);
}
body[data-page="hidden"] main > form:last-of-type:has(textarea) textarea { border: 0; min-height: 2.75rem; height: 2.75rem; box-shadow: none; background: transparent; }
body[data-page="hidden"] main > form:last-of-type:has(textarea) .btn-primary { flex: none; }
.ask {
  margin-bottom: var(--space-md); border-radius: var(--radius); padding: 0.8rem 1.1rem;
}
.ask form { display: flex; gap: var(--space-sm); align-items: center; margin-bottom: var(--space-xs); }
.ask form input:not([type]) { flex: 1; min-width: 0; }
.ask > a { font-size: var(--font-size-small); color: var(--color-muted); }
p:has(> span[id^="src-"]) { font-size: var(--font-size-small); color: var(--color-muted); }
p > span[id^="src-"] { display: block; padding: 0.1rem 0; }
.steps { margin: var(--space-sm) 0 0; padding: 0.15rem 0 0.15rem 0.75rem; list-style: none; border-left: 1.5px solid var(--color-line-strong); }
.steps li { position: relative; padding: 0.15rem 0 0.15rem 0.9rem; font-size: var(--font-size-small); }
.steps li::before { content: ""; position: absolute; left: -1.25rem; top: 0.55rem; width: 0.6rem; height: 0.6rem; border-radius: 50%; background: var(--color-surface-solid); border: 1.5px solid rgba(106, 92, 255, 0.35); }
.step-done { color: var(--color-muted); }
.step-done::before { background: var(--color-ai) !important; border-color: var(--color-ai) !important; }
.step-doing { color: var(--color-text); font-weight: 600; }
.step-doing::before { border-color: var(--color-ai) !important; box-shadow: 0 0 0 4px var(--color-brand-soft); animation: pulse 1.2s ease-in-out infinite; }
@keyframes pulse { 50% { box-shadow: 0 0 0 7px rgba(106, 92, 255, 0.05); } }

/* board with Lumi (the script adds these) */
.board-cols { display: grid; grid-template-columns: minmax(0, 26rem) minmax(0, 1fr); gap: 0 var(--space-xl); align-items: start; }
body[data-page="board"] main.has-cols { max-width: var(--board-width); }
.lumi-field { position: relative; height: clamp(22rem, 54vh, 38rem); margin-bottom: var(--space-md); }
.lumi-on .suggestion.in-bubble { display: none; }
.lumi-on .suggestions:not(:has(> .suggestion:not(.in-bubble))) { display: none; }

/* Lumi layer */
.lumi-gl { position: fixed; inset: 0; width: 100%; height: 100%; z-index: 4; pointer-events: none; }
.lumi-layer { position: fixed; inset: 0; z-index: 6; pointer-events: none; }
.lumi-hit { position: absolute; left: 0; top: 0; border: 0; padding: 0; background: transparent; border-radius: 50%; pointer-events: auto; cursor: pointer; -webkit-tap-highlight-color: transparent; }
.lumi-bl {
  position: absolute; left: 0; top: 0; display: grid; place-content: center; text-align: center;
  border: 0; padding: 0.7rem 0.3rem 0; background: transparent; border-radius: 50%; line-height: 1.25;
  pointer-events: auto; cursor: pointer; transform-origin: 50% 50%; -webkit-tap-highlight-color: transparent;
}
.lumi-bl i { display: block; font-style: normal; font-size: 0.6875rem; color: var(--color-muted); }
.lumi-bl b { display: block; font-size: 0.875rem; font-weight: 600; color: var(--color-text); }
.lumi-bl span { display: block; font-size: var(--font-size-tiny); color: var(--color-muted); max-width: 7.5rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lumi-bl.decide { font-family: inherit; justify-items: center; }
.lumi-bl.decide i { max-width: 6.6rem; font-size: var(--font-size-tiny); display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; text-wrap: balance; word-break: keep-all; }
.lumi-bl.decide i.cut { overflow-wrap: anywhere; }
.lumi-bl.decide b { color: var(--color-accent); font-size: var(--font-size); max-width: 6.8rem; margin-top: 0.1rem; text-wrap: balance; }
.lumi-bl.decide span { max-width: 6.8rem; font-size: var(--font-size-tiny); white-space: normal; text-wrap: balance; color: var(--color-text); }
.lumi-bl.decide span:empty { display: none; }
.lumi-ask { position: absolute; left: 0; top: 0; display: flex; flex-wrap: wrap; justify-content: center; width: max-content; max-width: 24rem; gap: 0.4rem; white-space: nowrap; }
.lumi-ask a, .lumi-ask button {
  display: inline-flex; align-items: center; min-height: 2.5rem; padding: 0 1rem; border-radius: var(--radius-pill); cursor: pointer;
  font: inherit; font-size: var(--font-size-small); text-decoration: none; border: var(--hairline) solid var(--color-rim);
  background: var(--color-surface-solid); color: var(--color-text);
}
.lumi-ask .main { background: var(--color-brand); color: var(--color-brand-ink); font-weight: 500; }
.lumi-on .bubble { opacity: 0; pointer-events: none; }
.lumi-tip {
  position: absolute; left: 0; top: 0; width: max-content; max-width: min(19rem, 72vw);
  padding: 0.75rem 1rem; border-radius: 1.1rem; font-size: var(--font-size-small); line-height: 1.55;
  pointer-events: none; opacity: 0; transition: opacity var(--motion);
}
.lumi-tip.on { opacity: 1; }
.lumi-tip p { margin: 0; min-height: 1.55em; }
.lumi-tip p:first-child { font-weight: 600; }
.lumi-tip p:empty { display: none; }
.lumi-caret { display: inline-block; width: 1.5px; height: 1em; background: currentColor; margin-left: 1px; vertical-align: -2px; animation: caret 0.9s steps(1) infinite; }
@keyframes caret { 50% { opacity: 0; } }
.lumi-pill { position: fixed; z-index: 7; right: max(var(--space-md), calc((100% - var(--board-width)) / 2)); top: 0.9rem; border-radius: var(--radius-pill); padding: 0.45rem 1rem; min-height: 2.4rem; font: inherit; font-size: var(--font-size-small); color: var(--color-text); cursor: pointer; }

.lumi-bl b em { font-style: normal; white-space: nowrap; }

/* chat panel pulled out of Lumi */
.lumi-chat { position: fixed; z-index: 8; width: min(25rem, calc(100vw - 2rem)); height: min(36rem, calc(100vh - 8rem)); border-radius: var(--radius); display: flex; flex-direction: column; overflow: clip; }
/* loading: keeps its place, not shown yet */
.lumi-chat.warm { visibility: hidden; }
.lumi-chat-h { display: flex; align-items: center; gap: 0.35rem; padding: 0.5rem 0.5rem 0.35rem 1rem; cursor: grab; touch-action: none; user-select: none; }
.lumi-chat-h strong { flex: 1; font-weight: 600; display: flex; align-items: center; gap: 0.5rem; }
.lumi-chat-h button { border: 0; background: transparent; min-height: 2.5rem; min-width: 2.5rem; border-radius: var(--radius-sm); color: var(--color-muted); font: inherit; font-size: var(--font-size-small); cursor: pointer; }
.lumi-chat-h button:hover { background: var(--color-surface-2); color: var(--color-text); }
.lumi-chat iframe { flex: 1; width: 100%; border: 0; background: transparent; opacity: 0; }
.lumi-chat iframe.in { opacity: 1; transition: opacity 0.2s; }
.lumi-chat.focus { left: 50% !important; top: 54% !important; transform: translate(-50%, -50%); width: min(47rem, calc(100vw - 2rem)); height: min(78vh, 46rem); background: rgba(255, 255, 255, 0.6); }
.lumi-veil { position: fixed; inset: 0; z-index: 7; background: radial-gradient(80% 70% at 50% 40%, rgba(255, 255, 255, 0.5), rgba(232, 226, 255, 0.8)); -webkit-backdrop-filter: blur(18px); backdrop-filter: blur(18px); opacity: 0; pointer-events: none; transition: opacity 0.5s; }
.lumi-veil.on { opacity: 1; pointer-events: auto; }
.lumi-focus .lumi-gl, .lumi-focus .lumi-layer { z-index: 8; }
.lumi-focus .lumi-chat { z-index: 9; }

/* the chat page inside the panel */
html.embed body { background: transparent; }
html.embed .sky, html.embed body > header, html.embed .bubble, html.embed main > p:first-child, html.embed main > h1 { display: none; }
html.embed main { padding: var(--space-sm) var(--space-md) var(--space-md); max-width: none; }
html.embed body[data-page="hidden"] main > form:last-of-type:has(textarea) { position: sticky; z-index: 6; bottom: var(--space-sm); background: var(--color-surface-solid); }
html.embed body[data-page="hidden"] main:has(> form textarea)::after, html:not(.embed) main:has(> .chat-top)::after { content: ""; position: fixed; z-index: 5; left: 0; right: 0; bottom: var(--keys, 0px); height: calc(5.5rem + env(safe-area-inset-bottom)); pointer-events: none; background: linear-gradient(transparent, var(--chat-foot, var(--color-bg)) 45%); }
html.embed { --chat-foot: #faf6fc; }

/* the full chat page: the way back stays on top, the box stays at the bottom */
.chat-top { position: sticky; z-index: 6; top: var(--view-top, 0px); display: flex; margin: 0 calc(-1 * var(--space-md)); padding: calc(0.5rem + env(safe-area-inset-top)) var(--space-md) 0.5rem; }
.chat-top::before { content: ""; position: absolute; z-index: -1; top: 0; bottom: -0.75rem; left: 50%; width: 100vw; transform: translateX(-50%); pointer-events: none; background: linear-gradient(var(--color-bg) 60%, transparent); }
main > .chat-top a { display: inline-flex; align-items: center; min-height: 2.75rem; padding: 0 0.25rem; font-size: var(--font-size); color: var(--color-text); }
html:not(.embed) body:has(.chat-top) > header { display: none; }
html:not(.embed) body:has(.chat-top) { padding-bottom: 0; }
html:not(.embed) main:has(> .chat-top) { padding-top: 0; padding-bottom: calc(7rem + env(safe-area-inset-bottom)); }
html:not(.embed) main:has(> .chat-top) > form:last-of-type:has(textarea) { position: fixed; z-index: 6; left: max(var(--space-md), calc((100% - var(--page-width)) / 2 + var(--space-md))); right: max(var(--space-md), calc((100% - var(--page-width)) / 2 + var(--space-md))); bottom: calc(max(0.75rem, env(safe-area-inset-bottom)) + var(--keys, 0px)); margin: 0; background: var(--color-surface-solid); }
html:not(.embed) body:has(.chat-top) > .lumi-cloud-bar { position: static; max-width: var(--page-width); margin: -6.5rem auto 0; padding: 0 var(--space-md) calc(7rem + env(safe-area-inset-bottom)); background: none; box-shadow: none; justify-content: center; }
html:not(.embed) main:has(> .chat-top) ~ .toast { bottom: calc(6rem + env(safe-area-inset-bottom) + var(--keys, 0px)); }
button:disabled { opacity: 0.45; cursor: default; }

/* no connection: what is on the page stays, one line says so */
.lumi-lost { position: fixed; z-index: 10; left: 50%; top: calc(0.6rem + env(safe-area-inset-top) + var(--view-top, 0px)); transform: translateX(-50%); width: max-content; max-width: calc(100% - 1.5rem); margin: 0; padding: 0.45rem 1.1rem; border-radius: var(--radius-pill); background: var(--color-brand); color: var(--color-brand-ink); font-size: var(--font-size-small); }
.lumi-chat-wait { position: absolute; inset: 3.5rem 0 0; display: flex; flex-direction: column; gap: 0.8rem; justify-content: flex-end; padding: var(--space-md); pointer-events: none; }
.lumi-chat-wait p { margin: 0; text-align: center; color: var(--color-muted); font-size: var(--font-size-small); }
.lumi-chat-wait i { height: 3.2rem; border-radius: 0.4rem 1.3rem 1.3rem 1.3rem; width: 78%; background: var(--color-surface-2); }
.lumi-chat-wait i:nth-of-type(2) { width: 52%; margin-left: auto; height: 2.4rem; border-radius: 1.3rem 1.3rem 0.4rem 1.3rem; }
.lumi-chat-wait i:nth-of-type(3) { width: 100%; height: 3.6rem; border-radius: 1.6rem; }
.lumi-chat iframe.in ~ .lumi-chat-wait { display: none; }

/* sheet that opens when a bubble pops */
.lumi-sheet { position: fixed; z-index: 8; top: 4.5rem; right: max(var(--space-sm), calc((100% - var(--board-width)) / 2)); width: min(27rem, calc(100% - 2 * var(--space-sm))); max-height: calc(100% - 6rem); overflow: auto; border-radius: var(--radius); padding: 1.1rem 1.3rem 1.2rem; opacity: 0; transform: translateX(1.5rem); transition: opacity 0.35s, transform 0.45s cubic-bezier(0.2, 0.9, 0.3, 1.1); background: rgba(255, 255, 255, 0.72); }
.lumi-sheet.on { opacity: 1; transform: none; }
.lumi-sheet .suggestion { background: transparent; border: 0; box-shadow: none; padding: 0; margin: 0; -webkit-backdrop-filter: none; backdrop-filter: none; }
.lumi-sheet .suggestion p:nth-child(2) { font-size: 1.2rem; }
.lumi-sheet > button { float: right; border: 0; background: transparent; width: 2.5rem; height: 2.5rem; border-radius: var(--radius-sm); color: var(--color-muted); cursor: pointer; font: inherit; }

/* intro: once a day, skippable */
.lumi-intro { position: fixed; inset: 0; z-index: 12; color: var(--color-text); pointer-events: none; }
.lumi-intro-c { position: absolute; left: var(--space-md); right: var(--space-md); top: calc(42% + 6.5rem); text-align: center; pointer-events: auto; transition: opacity 0.6s, transform 0.8s; }
.lumi-intro.go .lumi-intro-c { opacity: 0; transform: translateY(0.6rem); pointer-events: none; }
.lumi-intro h2 { font: 300 clamp(3.5rem, 9vw, 6.5rem)/1 var(--font-display); letter-spacing: -0.05em; margin: 0; }
.lumi-intro p { margin: 0.6rem 0 0; color: var(--color-muted); font-size: 1rem; }
.lumi-intro .row { display: flex; gap: 0.6rem; justify-content: center; margin-top: 1.6rem; flex-wrap: wrap; }
.lumi-intro button { font: inherit; font-size: var(--font-size); border-radius: var(--radius-pill); min-height: 2.9rem; padding: 0 1.5rem; cursor: pointer; border: var(--hairline) solid var(--color-brand); background: var(--color-brand); color: var(--color-brand-ink); }
.lumi-intro button.ghost { background: rgba(255, 255, 255, 0.55); color: var(--color-text); border-color: var(--color-rim); }
.lumi-intro .skip { position: absolute; right: var(--space-md); top: var(--space-md); pointer-events: auto; background: transparent; border-color: transparent; color: var(--color-muted); min-height: 2.5rem; font-size: var(--font-size-small); }
body.lumi-pre > header, body.lumi-pre > main, body.lumi-pre .lumi-layer, body.lumi-pre .lumi-pill { opacity: 0; }
body > header, body > main, .lumi-layer { transition: opacity 1s ease 0.1s; }
body.lumi-pre > header, body.lumi-pre > main { transition: none; visibility: hidden; }

/* small screens */
@media (max-width: 54rem) {
  .board-cols { display: flex; flex-direction: column; align-items: stretch; }
  .board-cols > .col-l, .board-cols > .col-r { display: contents; }
  .board-cols > .col-l > * { order: 3; }
  .board-cols > .col-l > h1 { order: 0; }
  .board-cols > .col-l > .board-status { order: 1; }
  .board-cols > .col-r > .lumi-field { order: 2; }
  .board-cols > .col-r > * { order: 4; }
  .lumi-field { height: max(20rem, 46vh); }
  .lumi-ask { display: none; }
}
@media (max-width: 40rem) {
  .lumi-bl.decide i { font-size: 0.6875rem; max-width: 5.6rem; }
  .lumi-bl.decide b { font-size: 0.8125rem; max-width: 5.6rem; }
  .lumi-bl.decide span { font-size: 0.6875rem; max-width: 5.6rem; }
  body > header { gap: var(--space-xs); padding: 0.6rem var(--space-md); }
  .brand { font-size: 1.1rem; margin-right: 0; }
  nav a { padding: 0.4rem 0.65rem; }
  main { padding-top: var(--space-lg); }
  h1 { font-size: 1.9rem; }
  main > section, main > article, .board-cols > div > section, .card { padding: var(--space-md); }
  .bubble { right: var(--space-sm); bottom: var(--space-sm); max-width: 14rem; }
  .drawer { width: calc(100% - 2 * var(--space-sm)); }
  .lumi-pill { top: 0.6rem; right: var(--space-sm); padding: 0.4rem 0.75rem; }
  .lumi-chat, .lumi-chat.focus { left: 0.5rem !important; right: 0.5rem; top: auto !important; bottom: calc(max(0.5rem, env(safe-area-inset-bottom)) + var(--keys, 0px)); transform: none; width: auto; height: min(74vh, 40rem); max-height: calc(100vh - var(--keys, 0px) - 5rem); }
  .lumi-chat-h { cursor: default; }
  .lumi-sheet { top: auto; bottom: 0.5rem; right: 0.5rem; left: 0.5rem; width: auto; max-height: 80vh; transform: translateY(1.5rem); }
  .lumi-pick { left: 0.5rem; right: 0.5rem; bottom: 0.5rem; width: auto; max-height: 86vh; padding-bottom: 1.1rem; }
  .lumi-pick .pick-g button { width: 2.5rem; }
  .lumi-sheet .lumi-pick { position: static; padding: 0; max-height: none; background: none; box-shadow: none; border: 0; -webkit-backdrop-filter: none; backdrop-filter: none; }
  .lumi-sheet .pick-h { display: grid; grid-template-columns: 2.5rem 1fr; }
  .lumi-sheet .pick-h button { display: block; grid-row: 1 / 3; width: 2.5rem; height: 2.5rem; margin-left: -0.6rem; font-size: 1.5rem; }
}
@media (prefers-reduced-motion: reduce) {
  :root { --motion: 0s; }
  * { animation-duration: 0s !important; animation-delay: 0s !important; transition-duration: 0s !important; }
  .toast { animation-delay: var(--undo-wait) !important; }
  .undo-brief { animation-delay: var(--undo-wait) !important; }
}
`.trim();
}
