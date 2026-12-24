import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ZodError, ZodType } from "zod";
import { extrasFileSchema, type ExtrasFile } from "../schemas/index.js";
import { EXTRAS_OF, mergeExtras, splitExtras } from "./extras.js";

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
  | "undo"
  | "feedback";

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

/** 另存的那份读不懂就当没有：待办照常能看，提醒按旧版本认识的算 */
function parseExtras(text: string | undefined): ExtrasFile {
  if (text === undefined) return { version: 1, items: [] };
  try {
    const parsed = extrasFileSchema.safeParse(JSON.parse(text));
    if (parsed.success) return parsed.data;
  } catch {
    // 同上
  }
  return { version: 1, items: [] };
}

function parseStored<T>(fileName: string, text: string, schema: ZodType<T>, extras?: string): T {
  let json: unknown;
  try {
    json = JSON.parse(text) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : "无法解析";
    throw new StoreCorruptError(fileName, `JSON 无法解析: ${message}`);
  }
  const parsed = schema.safeParse(extras === undefined ? json : mergeExtras(json, parseExtras(extras)));
  if (!parsed.success) {
    throw new StoreCorruptError(fileName, formatZodError(parsed.error));
  }
  return parsed.data;
}

function freeze(value: unknown): void {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return;
  Object.freeze(value);
  for (const one of Object.values(value)) freeze(one);
}

/**
 * 内容没变就不再解析、校验：后台每秒、页面每次都要读同样的几份。
 * 读出来的是同一个对象，所以冻住，谁直接改它会当场报错。
 */
function createReader(): {
  read<T>(name: StoreName, text: string, schema: ZodType<T>, extras?: string): T;
  wrote(name: StoreName, text: string, schema: ZodType, extras?: string): void;
} {
  const parsed = new Map<StoreName, { text: string; extras: string | undefined; schema: ZodType; value: unknown }>();
  /** 自己刚按这个格式校验过再写下的，读回来不用再校验 */
  const checked = new Map<StoreName, { text: string; extras: string | undefined; schema: ZodType }>();
  const joined = (text: string, extras: string | undefined): unknown => {
    const json: unknown = JSON.parse(text);
    return extras === undefined ? json : mergeExtras(json, parseExtras(extras));
  };
  return {
    read<T>(name: StoreName, text: string, schema: ZodType<T>, extras?: string): T {
      const kept = parsed.get(name);
      if (kept !== undefined && kept.schema === schema && kept.text === text && kept.extras === extras) return kept.value as T;
      const own = checked.get(name);
      const value = own !== undefined && own.schema === schema && own.text === text && own.extras === extras ? (joined(text, extras) as T) : parseStored(`${name}.json`, text, schema, extras);
      freeze(value);
      parsed.set(name, { text, extras, schema, value });
      checked.delete(name);
      return value;
    },
    wrote(name, text, schema, extras) {
      checked.set(name, { text, extras, schema });
    },
  };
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
  const reader = createReader();
  return {
    read<T>(name: StoreName, schema: ZodType<T>, empty: T): T {
      const text = readUtf8(fs, join(dataDir, `${name}.json`));
      if (text === undefined) return empty;
      const more = EXTRAS_OF[name];
      return reader.read(name, text, schema, more === undefined ? undefined : readUtf8(fs, join(dataDir, `${more}.json`)));
    },
    write<T>(name: StoreName, schema: ZodType<T>, value: T): void {
      const parsed = schema.parse(value);
      fs.mkdirSync(dataDir, { recursive: true });
      const save = (file: string, text: string): void => {
        const target = join(dataDir, `${file}.json`);
        fs.writeFileSync(`${target}.tmp`, text);
        fs.renameSync(`${target}.tmp`, target);
      };
      const more = EXTRAS_OF[name];
      if (more === undefined) {
        const text = serialize(parsed);
        save(name, text);
        reader.wrote(name, text, schema);
        return;
      }
      const { file, extras } = splitExtras(parsed);
      const extra = serialize(extras);
      const before = readUtf8(fs, join(dataDir, `${more}.json`));
      const apart = before !== undefined || extras.items.length > 0;
      if (apart && before !== extra) save(more, extra);
      const text = serialize(file);
      save(name, text);
      reader.wrote(name, text, schema, apart ? extra : undefined);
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
  const files = new Map<string, string>();
  const texts = new Map<TextName, string>();
  return {
    read<T>(name: StoreName, schema: ZodType<T>, empty: T): T {
      const text = files.get(name);
      if (text === undefined) return empty;
      return parseStored(`${name}.json`, text, schema, files.get(EXTRAS_OF[name] ?? ""));
    },
    write<T>(name: StoreName, schema: ZodType<T>, value: T): void {
      const parsed = schema.parse(value);
      const more = EXTRAS_OF[name];
      if (more === undefined) {
        files.set(name, serialize(parsed));
        return;
      }
      const { file, extras } = splitExtras(parsed);
      if (extras.items.length > 0 || files.has(more)) files.set(more, serialize(extras));
      files.set(name, serialize(file));
    },
    readText(name, empty) {
      return texts.get(name) ?? empty;
    },
    writeText(name, text) {
      texts.set(name, text);
    },
  };
}
