/** 演示代码用到的 node: 模块在浏览器里的等价实现;打包时把 node:crypto、fs、net、path、zlib 都指到这里 */

/* ---------- node:crypto ---------- */
export function randomBytes(size: number): Uint8Array & { toString(encoding?: "hex"): string } {
  const bytes = crypto.getRandomValues(new Uint8Array(size));
  return Object.assign(bytes, { toString: () => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("") });
}

export function randomUUID(): string {
  const bytes = randomBytes(16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  return bytes.toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
}

/* ---------- node:path ---------- */
export function join(...parts: string[]): string {
  const out: string[] = [];
  const path = parts.filter((part) => part !== "").join("/");
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === ".." && out.length > 0 && out.at(-1) !== "..") out.pop();
    else if (part !== ".." || !path.startsWith("/")) out.push(part);
  }
  return `${path.startsWith("/") ? "/" : ""}${out.join("/")}` || ".";
}

export function dirname(path: string): string {
  const at = path.replace(/([^/])\/+$/, "$1").lastIndexOf("/");
  return at === -1 ? "." : path.slice(0, at) || "/";
}

/* ---------- node:fs:浏览器里没有磁盘,演示数据都在内存文件里 ---------- */
export function readFileSync(path: unknown): never {
  throw Object.assign(new Error(`ENOENT: ${String(path)}`), { code: "ENOENT" });
}
function readOnly(): never {
  throw new Error("浏览器版不能写文件");
}
export { readOnly as appendFileSync, readOnly as mkdirSync, readOnly as renameSync, readOnly as writeFileSync };

/* ---------- node:zlib、校验码和摘要:只有 cookie 那套进度、真实版的证据库和复查比对用,演示不走;走到了就报错 ---------- */
function unused(): never {
  throw new Error("浏览器版没有这个函数:演示不该走到这里");
}
export { unused as brotliCompressSync, unused as brotliDecompressSync, unused as createHash, unused as createHmac, unused as timingSafeEqual };
export const constants = {};

/* ---------- node:net:地址一律换成 128 位再比,IPv4 按 ::ffff:a.b.c.d ---------- */
export function isIPv4(text: string): boolean {
  const parts = text.split(".");
  return parts.length === 4 && parts.every((part) => /^(?:0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
}

function v4Words(text: string): number[] {
  const [a = 0, b = 0, c = 0, d = 0] = text.split(".").map(Number);
  return [a * 256 + b, c * 256 + d];
}

/** 认不出来返回 null */
function v6Words(text: string): number[] | null {
  const [, address = "", zone] = /^([^%]*)(%.*)?$/s.exec(text) ?? [];
  if (zone !== undefined && !/^%[0-9a-zA-Z.:-]+$/.test(zone)) return null;
  const halves = address.split("::");
  if (halves.length > 2) return null;
  const read = (half: string, last: boolean): number[] | null => {
    if (half === "") return [];
    const out: number[] = [];
    const parts = half.split(":");
    for (const [index, part] of parts.entries()) {
      if (last && index === parts.length - 1 && isIPv4(part)) out.push(...v4Words(part));
      else if (/^[0-9a-f]{1,4}$/i.test(part)) out.push(parseInt(part, 16));
      else return null;
    }
    return out;
  };
  const head = read(halves[0] ?? "", halves.length === 1);
  const tail = halves.length === 1 ? [] : read(halves[1] ?? "", true);
  if (head === null || tail === null) return null;
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...tail];
}

export function isIPv6(text: string): boolean {
  return v6Words(text) !== null;
}

type Family = "ipv4" | "ipv6";
function wordsOf(address: string, family: Family): number[] {
  const words = family === "ipv4" ? (isIPv4(address) ? [0, 0, 0, 0, 0, 0xffff, ...v4Words(address)] : null) : v6Words(address);
  if (words === null) throw new TypeError(`Invalid address: ${address}`);
  return words;
}

export class BlockList {
  private readonly rules: { words: number[]; bits: number }[] = [];
  addAddress(address: string, family: Family = "ipv4"): void {
    this.rules.push({ words: wordsOf(address, family), bits: 128 });
  }
  addSubnet(address: string, prefix: number, family: Family = "ipv4"): void {
    this.rules.push({ words: wordsOf(address, family), bits: family === "ipv4" ? prefix + 96 : prefix });
  }
  check(address: string, family: Family = "ipv4"): boolean {
    const words = wordsOf(address, family);
    return this.rules.some((rule) =>
      words.every((word, index) => {
        const keep = Math.max(0, Math.min(16, rule.bits - index * 16));
        return word >> (16 - keep) === (rule.words[index] ?? 0) >> (16 - keep);
      }),
    );
  }
}
