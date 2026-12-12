import { escapeHtml } from "../../page/render.js";
import { clock, COPY, demoStamp } from "../copy.js";
import { renderPage, type PageInput } from "./layout.js";
import { postForm } from "./parts.js";

export function renderDemoPage(
  input: Pick<PageInput, "dialog" | "toast" | "top"> & {
    now: Date;
    running: boolean;
    startedAt: string | null;
    csrf: string;
  },
): string {
  const started = input.startedAt === null ? null : new Date(input.startedAt);
  const when = started !== null && !Number.isNaN(started.getTime()) ? clock(started) : "";
  const clocks = (
    [
      ["plus_day", COPY.demoPlusDay],
      ["next_due", COPY.demoNextDue],
      ["reset", COPY.demoReset],
    ] as const
  )
    .map(([action, label]) =>
      postForm({
        action: "/clock",
        csrf: input.csrf,
        fields: { action, ret: "/demo" },
        buttons: [{ label, role: "secondary" }],
      }),
    )
    .join("");
  const action = input.running
    ? `<p>${escapeHtml(COPY.demoRunning(when))}</p>`
    : postForm({
        action: "/briefings/generate",
        csrf: input.csrf,
        fields: { ret: "/demo" },
        buttons: [{ label: COPY.demoGenerate, role: "primary" }],
      });
  const body = [
    `<h1>${escapeHtml(COPY.demoTitle)}</h1>`,
    `<p>${escapeHtml(demoStamp(input.now))}</p>`,
    clocks,
    action,
  ].join("");
  return renderPage({
    title: COPY.demoTitle,
    nav: "hidden",
    body,
    bubble: null,
    dialog: input.dialog,
    toast: input.toast,
    top: input.top,
    refresh: input.running,
  });
}
