import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const PROMPT_PATH = join(process.cwd(), "src/assistant/chat.ts");

const OLD_WATCH_LINE =
  "能替用户盯的外部信息，例如公司招聘页或发布会日期，写进 watchQuery 或 withGoalWatch。健康、钱、感情相关不写。";

/** P-28 的写法，P-55 起换成「说得清盯谁才填」，新文字由 P-55 的测试看着 */
const P28_WATCH_LINE =
  "能替用户盯的外部信息，例如公司招聘页或发布会日期，写进 watchQuery 或 withGoalWatch。面试、考试、交材料、拜访这类和外部机构有关、有日期的待办，watchQuery 默认要填，写清机构和事情；只有纯个人的事（喝水、读书、健身）才填 null。健康、钱、感情相关不写。";

const CONFIRM_REPLY_LINE =
  "卡片要用户点确认才生效：给出卡片时，reply 里不要说「已记下」「已加入」「已记为待办」「已记到目标」「已开始追踪」，改说确认后会怎样，例如「确认后我就记下」。";

function rolePromptLines(source: string): string[] {
  const match = /const ROLE_PROMPT = \[([\s\S]*?)\]\s*\.join\("\\n"\)/.exec(source);
  expect(match).not.toBeNull();
  return [...match![1]!.matchAll(/"([^"]*)"/g)].map((item) => item[1]!);
}

describe("assistant chat prompt confirm", () => {
  it("AC-8: ROLE_PROMPT 不含 3.3 第一行的旧文字(新文字见 P-55);最后一行等于 3.3 第二行", () => {
    const source = readFileSync(PROMPT_PATH, "utf8");
    expect(source).not.toContain(P28_WATCH_LINE);
    expect(source).not.toContain(OLD_WATCH_LINE);
    const lines = rolePromptLines(source);
    expect(lines.at(-1)).toBe(CONFIRM_REPLY_LINE);
  });
});