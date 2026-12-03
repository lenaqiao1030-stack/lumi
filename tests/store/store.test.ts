import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { clockFileSchema, tasksFileSchema } from "../../src/schemas/index.js";
import { createFileStore, createMemoryStore, StoreCorruptError, type FsLike, type Store } from "../../src/store/index.js";

const ISO = "2026-12-10T01:02:03.000Z";
const emptyClock = { version: 1 as const, offsetMs: -1 };
const clockValue = { version: 1 as const, offsetMs: 12 };
const taskValue = {
  version: 1 as const,
  items: [
    {
      id: "t_abc123def456",
      userId: "user_1",
      kind: "remind" as const,
      label: "提醒喝水",
      query: "",
      origin: { kind: "text" as const, text: "记得喝水" },
      status: "proposed" as const,
      nextCheckAt: ISO,
      checksLeft: 1,
      createdAt: ISO,
      confirmedAt: null,
      closedAt: null,
    },
  ],
};

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "lumi-p01-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function expectStoreBehavior(store: Store, readRaw?: () => string): void {
  expect(store.read("clock", clockFileSchema, emptyClock)).toEqual(emptyClock);
  expect(() => store.write("clock", clockFileSchema, { version: 1, offsetMs: 1.5 })).toThrow();
  expect(store.read("clock", clockFileSchema, emptyClock)).toEqual(emptyClock);

  store.write("clock", clockFileSchema, clockValue);
  expect(store.read("clock", clockFileSchema, emptyClock)).toEqual(clockValue);
  store.write("tasks", tasksFileSchema, taskValue);
  expect(store.read("tasks", tasksFileSchema, { version: 1, items: [] })).toEqual(taskValue);

  const before = store.read("clock", clockFileSchema, emptyClock);
  expect(() => store.write("clock", clockFileSchema, { version: 2, offsetMs: 0 })).toThrow();
  expect(store.read("clock", clockFileSchema, emptyClock)).toEqual(before);
  if (readRaw !== undefined) {
    expect(readRaw()).toBe(`${JSON.stringify(clockValue, null, 2)}\n`);
  }
}

describe("store", () => {
  it("AC-3: 内存存储与文件存储行为一致", () => {
    const dir = join(tempDir(), "nested");
    expect(existsSync(dir)).toBe(false);
    const fileStore = createFileStore(dir);
    const memoryStore = createMemoryStore();
    expectStoreBehavior(memoryStore);
    expectStoreBehavior(fileStore, () => readFileSync(join(dir, "clock.json"), "utf8"));
    expect(existsSync(join(dir, "clock.json"))).toBe(true);
    expect(memoryStore.read("tasks", tasksFileSchema, { version: 1, items: [] })).toEqual(
      fileStore.read("tasks", tasksFileSchema, { version: 1, items: [] }),
    );
  });

  it("AC-4: rename 前抛错时原文件内容不变", () => {
    const dir = tempDir();
    const target = join(dir, "clock.json");
    const original = `${JSON.stringify(clockValue, null, 2)}\n`;
    const files = new Map<string, string>([[target, original]]);
    const order: string[] = [];
    const fs: FsLike = {
      readFileSync: (path) => {
        const text = files.get(path);
        if (text === undefined) {
          const error = new Error(`ENOENT: ${path}`) as NodeJS.ErrnoException;
          error.code = "ENOENT";
          throw error;
        }
        return text;
      },
      writeFileSync: (path, data) => {
        order.push(`write ${path}`);
        files.set(path, data);
      },
      renameSync: (from, to) => {
        order.push(`rename ${from} ${to}`);
        throw new Error("rename failed");
      },
      mkdirSync: () => {},
    };
    const store = createFileStore(dir, fs);
    expect(() => store.write("clock", clockFileSchema, { version: 1, offsetMs: 99 })).toThrow(/rename failed/);
    expect(files.get(target)).toBe(original);
    expect(store.read("clock", clockFileSchema, emptyClock)).toEqual(clockValue);
    expect(order).toEqual([`write ${target}.tmp`, `rename ${target}.tmp ${target}`]);
  });

  it("AC-4: 文件内容不合法时 read 抛 StoreCorruptError,错误信息含文件名与原因", () => {
    const dir = tempDir();
    mkdirSync(dir, { recursive: true });
    const store = createFileStore(dir);
    const broken = join(dir, "tasks.json");

    writeFileSync(broken, "{");
    expect(() => store.read("tasks", tasksFileSchema, { version: 1, items: [] })).toThrow(StoreCorruptError);
    try {
      store.read("tasks", tasksFileSchema, { version: 1, items: [] });
    } catch (error) {
      expect(error).toBeInstanceOf(StoreCorruptError);
      if (error instanceof StoreCorruptError) {
        expect(error.fileName).toBe("tasks.json");
        expect(error.message).toContain("tasks.json");
        expect(error.message).toContain("JSON");
      }
    }

    writeFileSync(broken, '{"items":[]}\n');
    try {
      store.read("tasks", tasksFileSchema, { version: 1, items: [] });
      expect.fail("应该抛出 StoreCorruptError");
    } catch (error) {
      expect(error).toBeInstanceOf(StoreCorruptError);
      if (error instanceof StoreCorruptError) {
        expect(error.message).toContain("tasks.json");
        expect(error.reason).toMatch(/version/);
      }
    }
  });
});
