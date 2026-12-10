import { z } from "zod";
import { escapeHtml } from "../../page/render.js";
import { COPY, dateLabel } from "../copy.js";
import { renderPage, type PageInput } from "./layout.js";
import { hint } from "./parts.js";

export const memoryViewSchema = z.object({
  aboutYou: z.object({ text: z.string() }).optional(),
  items: z.array(
    z.object({
      userId: z.string().optional(),
      text: z.string(),
      updatedAt: z.string().optional(),
      createdAt: z.string().optional(),
    }),
  ),
});

export interface ShownFact {
  text: string;
  on: Date | null;
}

export function viewMemory(
  file: z.infer<typeof memoryViewSchema>,
  userId: string,
): { aboutText: string; facts: ShownFact[] } {
  const facts = file.items.flatMap((item) => {
    if (item.text.length === 0) return [];
    if (item.userId !== undefined && item.userId !== userId) return [];
    const raw = item.updatedAt ?? item.createdAt;
    const parsed = raw === undefined ? null : new Date(raw);
    const on = parsed !== null && !Number.isNaN(parsed.getTime()) ? parsed : null;
    return [{ text: item.text, on }];
  });
  return { aboutText: file.aboutYou?.text ?? "", facts };
}

export function renderAboutPage(
  input: Pick<PageInput, "dialog" | "toast"> & {
    aboutText: string;
    facts: readonly ShownFact[];
    dailyMax: number;
  },
): string {
  const about =
    input.aboutText.trim().length === 0
      ? `<p>${escapeHtml(COPY.aboutYouEmpty)}</p>`
      : `<p>${escapeHtml(input.aboutText)}</p>`;
  const memory =
    input.facts.length === 0
      ? `<p>${escapeHtml(COPY.memoryEmpty)}</p>`
      : `<ul>${input.facts
          .map((fact) => {
            const meta =
              fact.on === null
                ? ""
                : `<span class="muted">${escapeHtml(COPY.memoryMeta(dateLabel(fact.on)))}</span>`;
            return `<li>${escapeHtml(fact.text)}${meta}</li>`;
          })
          .join("")}</ul>`;
  const principles = [
    COPY.principle1,
    COPY.principle2(input.dailyMax),
    COPY.principle3,
    COPY.principle4,
    COPY.principle5,
  ]
    .map((line) => `<li>${escapeHtml(line)}</li>`)
    .join("");
  const body = [
    `<h1>${escapeHtml(COPY.aboutTitle)}</h1>`,
    `<h2>${escapeHtml(COPY.aboutYouTitle)}</h2>`,
    hint(COPY.aboutYouHint),
    about,
    `<h2>${escapeHtml(COPY.memoryTitle)}</h2>`,
    hint(COPY.memoryHint),
    memory,
    `<h2>${escapeHtml(COPY.principlesTitle)}</h2>`,
    `<ol>${principles}</ol>`,
    `<p class="muted">${escapeHtml(COPY.version)}</p>`,
  ].join("");
  return renderPage({
    title: COPY.aboutTitle,
    nav: "about",
    body,
    bubble: true,
    dialog: input.dialog,
    toast: input.toast,
  });
}
