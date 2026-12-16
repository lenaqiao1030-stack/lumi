/** 颜色、字号、间距、圆角、动效时长只写在这里。页面只用语义类名。 */
export function themeCss(): string {
  return `
:root {
  color-scheme: light dark;
  --color-bg: Canvas;
  --color-text: CanvasText;
  --color-muted: GrayText;
  --color-line: GrayText;
  --color-link: LinkText;
  --color-danger: GrayText;
  --font-size: 1rem;
  --font-size-small: 0.875rem;
  --font-size-title: 1.5rem;
  --space-xs: 0.25rem;
  --space-sm: 0.5rem;
  --space-md: 1rem;
  --space-lg: 2rem;
  --radius: 0.25rem;
  --hairline: 1px;
  --motion: 0.2s;
  --undo-wait: 5s;
}
body { margin: 0; background: var(--color-bg); color: var(--color-text); font: var(--font-size)/1.6 sans-serif; }
main { max-width: 40rem; margin: 0 auto; padding: var(--space-lg) var(--space-md) 6rem; }
a { color: var(--color-link); }
header { display: flex; gap: var(--space-md); align-items: center; padding: var(--space-md); border-bottom: var(--hairline) solid var(--color-line); }
.brand { color: inherit; font-weight: 700; text-decoration: none; }
nav { display: flex; gap: var(--space-md); }
nav a[aria-current="page"] { font-weight: 700; }
h1 { font-size: var(--font-size-title); }
h2 { font-size: var(--font-size); }
.muted { color: var(--color-muted); font-size: var(--font-size-small); }
.news-head { display: flex; justify-content: space-between; align-items: baseline; gap: var(--space-md); }
.btn-primary, .btn-secondary, .btn-danger, .menu-item, .menu-item-danger {
  font: inherit; border-radius: var(--radius); padding: var(--space-xs) var(--space-sm);
  border: var(--hairline) solid var(--color-line); background: var(--color-bg); color: var(--color-text);
}
.btn-primary { font-weight: 700; }
.btn-danger, .menu-item-danger { color: var(--color-danger); }
.hint, .menu { display: inline-block; }
.hint summary, .menu summary { cursor: pointer; }
.bubble {
  position: fixed; right: var(--space-md); bottom: var(--space-md); z-index: 1;
  display: flex; flex-direction: column; max-width: 16rem;
  padding: var(--space-sm); border: var(--hairline) solid var(--color-line); border-radius: var(--radius);
  background: var(--color-bg); color: var(--color-text); text-decoration: none;
}
.backdrop { position: fixed; inset: 0; background: var(--color-text); opacity: 0.3; }
[role="dialog"] {
  position: fixed; z-index: 2; left: 50%; top: 50%; transform: translate(-50%, -50%);
  background: var(--color-bg); color: var(--color-text);
  border: var(--hairline) solid var(--color-line); border-radius: var(--radius); padding: var(--space-md);
}
.drawer {
  top: 0; right: 0; bottom: 7rem; left: auto; transform: none; z-index: 1;
  width: 20rem; max-width: 100%; overflow: auto;
}
.label-soon { font-weight: 700; }
.label-overdue { color: var(--color-danger); }
.label-plain { color: var(--color-muted); }
.lumi-dot { display: inline-block; width: 0.5em; height: 0.5em; border-radius: 50%; background: var(--color-text); vertical-align: middle; }
.todo-head { display: flex; justify-content: space-between; align-items: baseline; gap: var(--space-md); }
.todo-row, .reminder { display: flex; flex-wrap: wrap; gap: var(--space-sm); align-items: center; }
.reminders { margin-bottom: var(--space-md); }
.goal-row { display: flex; gap: var(--space-sm); align-items: baseline; text-decoration: none; }
.goal-row span:last-child { margin-left: auto; }
.goal-stats { display: flex; gap: var(--space-lg); }
.goal-stats p { display: flex; flex-direction: column; margin: 0; }
.toast {
  position: fixed; z-index: 3; left: 0; right: 0; bottom: 0;
  display: flex; gap: var(--space-md); align-items: center; justify-content: space-between;
  padding: var(--space-sm) var(--space-md); background: var(--color-bg);
  border-top: var(--hairline) solid var(--color-line);
  animation-name: toast-out; animation-duration: var(--motion); animation-delay: var(--undo-wait);
  animation-fill-mode: forwards;
}
@keyframes toast-out { to { opacity: 0; visibility: hidden; } }
@media (prefers-reduced-motion: reduce) {
  :root { --motion: 0s; --undo-wait: 0s; }
  * { animation-duration: 0s !important; animation-delay: 0s !important; transition-duration: 0s !important; }
  .toast { animation: none; opacity: 0; visibility: hidden; }
}
.ask { margin-bottom: var(--space-md); }
.steps { margin: var(--space-sm) 0; padding-left: var(--space-md); }
.step-done { color: var(--color-muted); }
.step-doing { color: var(--color-text); }
`.trim();
}
