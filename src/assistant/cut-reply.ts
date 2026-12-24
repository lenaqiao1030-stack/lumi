import type { ChatOutput } from "../schemas/chat.js";

const MAX_CHARS = 260;
const REST = "（后面没写完，要接着说就告诉我。）";
const NOTHING = "这句要写的太长，没写完。换个说法，或者分几句问我。";

/**
 * 回答写到上限被截断：用已经写出来的那几句，不再花一次钱重问。
 * 卡片和要记的事多半不完整，一律不要。
 */
export function cutReply(text: string): ChatOutput {
  const raw = /"reply"\s*:\s*"((?:[^"\\]|\\[^u]|\\u[0-9a-fA-F]{4})*)/.exec(text)?.[1] ?? "";
  let said = "";
  try {
    said = String(JSON.parse(`"${raw.replace(/\s/g, " ")}"`)).trim();
  } catch {
    // 拼不回来就当什么也没写出来
  }
  said = Array.from(said).slice(0, MAX_CHARS).join("");
  // 停在最后一个说完的句子
  const whole = /^[\s\S]*[。！？!?\n]/.exec(said)?.[0].trim() ?? "";
  const reply = said.length === 0 ? NOTHING : whole.length > 0 ? `${whole}${REST}` : `${said}……${REST}`;
  return { reply, intent: "answer", card: null };
}
