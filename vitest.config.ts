import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // serve-check 会删掉整个 data/，和 serve-chat 并行时互相覆盖。
    fileParallelism: false,
  },
});
