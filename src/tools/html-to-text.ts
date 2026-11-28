const MAX_TEXT_CHARS = 20_000;

function removeElement(html: string, tag: string): string {
  const closed = new RegExp(
    `<${tag}\\b[^>]*>[\\s\\S]*?</${tag}\\s*>`,
    "gi",
  );
  const unclosed = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*$`, "gi");
  return html.replace(closed, " ").replace(unclosed, " ");
}

export function htmlToText(html: string): { text: string; truncated: boolean } {
  const stripped = removeElement(removeElement(html, "script"), "style").replace(
    /<[^>]*>/g,
    " ",
  );
  const text = stripped.replace(/[ \t]+\n/g, "\n").replace(/[ \t]{2,}/g, " ").trim();
  if (text.length <= MAX_TEXT_CHARS) return { text, truncated: false };
  return { text: text.slice(0, MAX_TEXT_CHARS), truncated: true };
}

export function limitText(text: string): { text: string; truncated: boolean } {
  if (text.length <= MAX_TEXT_CHARS) return { text, truncated: false };
  return { text: text.slice(0, MAX_TEXT_CHARS), truncated: true };
}
