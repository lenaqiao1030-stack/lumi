import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFileStore, createMemoryStore, type FsLike } from "../../src/store/index.js";
import { EMPTY_MEMORY_MD } from "../helpers/memory-md-kit.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "lumi-p19-text-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

type TextCapableStore = ReturnType<typeof createMemoryStore> & {
  readText(name: "memory_md", empty: string): string;
  writeText(name: "memory_md", text: string): void;
};

function textStore(raw: ReturnType<typeof createMemoryStore>): TextCapableStore {
  return raw as TextCapableStore;
}

describe("store text", () => {
  it("AC-6: readText/writeText 原子写入 data/memory.md;内存存储一致", () => {
    const dir = tempDir();
    const fileStore = textStore(createFileStore(dir));
    const memoryStore = textStore(createMemoryStore());
    const sample = `${EMPTY_MEMORY_MD}${"- 原子写入测试(12月12日)\n"}`;

    for (const store of [fileStore, memoryStore]) {
      store.writeText("memory_md", sample);
      expect(store.readText("memory_md", EMPTY_MEMORY_MD)).toBe(sample);
    }

    const target = join(dir, "memory.md");
    expect(existsSync(target)).toBe(true);
    expect(readFileSync(target, "utf8")).toBe(sample);

    const original = readFileSync(target, "utf8");
    const order: string[] = [];
    const fs: FsLike = {
      readFileSync(path) {
        if (path === target) return original;
        if (path === `${target}.tmp`) {
          const error = new Error(`ENOENT: ${path}`) as NodeJS.ErrnoException;
          error.code = "ENOENT";
          throw error;
        }
        const error = new Error(`ENOENT: ${path}`) as NodeJS.ErrnoException;
        error.code = "ENOENT";
        throw error;
      },
      writeFileSync(path) {
        order.push(`write ${path}`);
      },
      renameSync(from, to) {
        order.push(`rename ${from} ${to}`);
        throw new Error("rename failed");
      },
      mkdirSync: () => {},
    };
    const fragile = textStore(createFileStore(dir, fs));
    expect(() => fragile.writeText("memory_md", "不应落盘\n")).toThrow(/rename failed/);
    expect(readFileSync(target, "utf8")).toBe(original);
    expect(fragile.readText("memory_md", EMPTY_MEMORY_MD)).toBe(original);
    expect(order).toEqual([`write ${target}.tmp`, `rename ${target}.tmp ${target}`]);
  });
});