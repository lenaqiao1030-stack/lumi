import type { FsLike } from "../../src/store/index.js";

function enoent(path: string): Error {
  const error = new Error(`ENOENT: ${path}`) as Error & { code: string };
  error.code = "ENOENT";
  return error;
}

function normalize(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "");
}

/** 与 src/demo/session.ts 的 createMemoryFs 一致，供 AC-3 注入 file store 使用 */
export function createMemoryFs(): { fs: FsLike; files: Map<string, string> } {
  const files = new Map<string, string>();
  const fs: FsLike = {
    readFileSync(path) {
      const text = files.get(normalize(path));
      if (text === undefined) throw enoent(path);
      return text;
    },
    writeFileSync(path, data) {
      files.set(normalize(path), data);
    },
    renameSync(from, to) {
      const text = files.get(normalize(from));
      if (text === undefined) throw enoent(from);
      files.delete(normalize(from));
      files.set(normalize(to), text);
    },
    mkdirSync() {
      /* memory fs no-op */
    },
  };
  return { fs, files };
}