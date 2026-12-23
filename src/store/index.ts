import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ZodError, ZodType } from "zod";

export type StoreName =
  | "goals"
  | "todos"
  | "watches"
  | "runs"
  | "pages"
  | "materials"
  | "suggestions"
  | "notices"
  | "messages"
  | "jobs"
  | "stops"
  | "events"
  | "briefings"
  | "memory"
  | "settings"
  | "clock"
  | "undo";

export class StoreCorruptError extends Error {
  readonly fileName: string;
  readonly reason: string;

  constructor(fileName: string, reason: string) {
    super(`${fileName}: ${reason}`);
    this.name = "StoreCorruptError";
    this.fileName = fileName;
    this.reason = reason;
  }
}

export interface FsLike {
  readFileSync: (path: string, encoding: "utf8") => string;
  writeFileSync: (path: string, data: string) => void;
  renameSync: (from: string, to: string) => void;
  mkdirSync: (path: string, options: { recursive: true }) => void;
}

export type TextName = "memory_md";

export interface Store {
  read<T>(name: StoreName, schema: ZodType<T>, empty: T): T;
  write<T>(name: StoreName, schema: ZodType<T>, value: T): void;
  readText?(name: TextName, empty: string): string;
  writeText?(name: TextName, text: string): void;
}

const nodeFs: FsLike = {
  readFileSync: (path, encoding) => readFileSync(path, encoding),
  writeFileSync: (path, data) => {
    writeFileSync(path, data);
  },
  renameSync: (from, to) => {
    renameSync(from, to);
  },
  mkdirSync: (path, options) => {
    mkdirSync(path, options);
  },
};

function isEnoent(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function formatZodError(error: ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.map(String).join(".");
      return path.length > 0 ? `${path}: ${issue.message}` : issue.message;
    })
    .join("; ");
}

function serialize(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function parseStored<T>(fileName: string, text: string, schema: ZodType<T>): T {
  let json: unknown;
  try {
    json = JSON.parse(text) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : "无法解析";
    throw new StoreCorruptError(fileName, `JSON 无法解析: ${message}`);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new StoreCorruptError(fileName, formatZodError(parsed.error));
  }
  return parsed.data;
}

function readUtf8(fs: FsLike, path: string): string | undefined {
  try {
    return fs.readFileSync(path, "utf8");
  } catch (error) {
    if (isEnoent(error)) return undefined;
    throw error;
  }
}

const TEXT_FILES: Record<TextName, string> = {
  memory_md: "memory.md",
};

function textPath(dataDir: string, name: TextName): string {
  return join(dataDir, TEXT_FILES[name]);
}

export function createFileStore(dataDir: string, fs: FsLike = nodeFs): Store {
  return {
    read<T>(name: StoreName, schema: ZodType<T>, empty: T): T {
      const fileName = `${name}.json`;
      const text = readUtf8(fs, join(dataDir, fileName));
      if (text === undefined) return empty;
      return parseStored(fileName, text, schema);
    },
    write<T>(name: StoreName, schema: ZodType<T>, value: T): void {
      const parsed = schema.parse(value);
      const fileName = `${name}.json`;
      const target = join(dataDir, fileName);
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(`${target}.tmp`, serialize(parsed));
      fs.renameSync(`${target}.tmp`, target);
    },
    readText(name, empty) {
      const text = readUtf8(fs, textPath(dataDir, name));
      return text === undefined ? empty : text;
    },
    writeText(name, text) {
      const target = textPath(dataDir, name);
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(`${target}.tmp`, text);
      fs.renameSync(`${target}.tmp`, target);
    },
  };
}

export function createMemoryStore(): Store {
  const files = new Map<StoreName, string>();
  const texts = new Map<TextName, string>();
  return {
    read<T>(name: StoreName, schema: ZodType<T>, empty: T): T {
      const text = files.get(name);
      if (text === undefined) return empty;
      return parseStored(`${name}.json`, text, schema);
    },
    write<T>(name: StoreName, schema: ZodType<T>, value: T): void {
      const parsed = schema.parse(value);
      files.set(name, serialize(parsed));
    },
    readText(name, empty) {
      return texts.get(name) ?? empty;
    },
    writeText(name, text) {
      texts.set(name, text);
    },
  };
}
