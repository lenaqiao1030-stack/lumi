import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { themeCss } from "../../src/server/theme.js";

const MOBILE_BOARD_COLS =
  "  .board-cols { display: flex; flex-direction: column; align-items: stretch; }";
const OLD_MOBILE_BOARD_COLS = "  .board-cols { display: flex; flex-direction: column; }";
const THEME_SHA256 = "18a75f91ba09e83c429625cb308329e77dd4e0c54c3e6fe973a748a68285ce2a";
const OLD_THEME_SHA256 = "4b39a2e05f1ba8ac4040267e9c07a5e74dd8414f46f7489773c98258cbbab45e";

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(join(process.cwd(), path))).digest("hex");
}

describe("P-31 手机宽度看板 Lumi 泡泡", () => {
  it("AC-1: themeCss() 含小屏 .board-cols 的 align-items: stretch", () => {
    expect(themeCss()).toContain(MOBILE_BOARD_COLS);
  });

  it("AC-2: themeCss() 不含未改回 align-items 的小屏 .board-cols 规则", () => {
    expect(themeCss()).not.toContain(OLD_MOBILE_BOARD_COLS);
  });

  it("AC-3: src/server/theme.ts 的 SHA-256 为授权哈希", () => {
    expect(sha256("src/server/theme.ts")).toBe(THEME_SHA256);
  });

  it("AC-4: visual-v6.test.ts 仅把 theme.ts 哈希改为授权值", () => {
    const source = readFileSync(join(process.cwd(), "tests/server/visual-v6.test.ts"), "utf8");
    expect(source).toContain(`"src/server/theme.ts": "${THEME_SHA256}"`);
    expect(source).not.toContain(OLD_THEME_SHA256);
  });
});
