/**
 * 二维码：只做恢复链接用得到的这一种——按字节存、纠错等级 M、版本 1 到 10（最多 213 个字节）。
 * 照 ISO/IEC 18004 写。放不下就返回 null，页面只留「复制链接」。
 */

/** 每个版本：[每块的纠错字节, 各块的数据字节] */
const BLOCKS: readonly (readonly [ecc: number, data: readonly number[]])[] = [
  [10, [16]],
  [16, [28]],
  [26, [44]],
  [18, [32, 32]],
  [24, [43, 43]],
  [16, [27, 27, 27, 27]],
  [18, [31, 31, 31, 31]],
  [22, [38, 38, 39, 39]],
  [22, [36, 36, 36, 37, 37]],
  [26, [43, 43, 43, 43, 44]],
];
const ALIGN: readonly (readonly number[])[] = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
/** 纠错等级 M 在格式信息里的两位 */
const LEVEL_M = 0;

const EXP: number[] = [];
const LOG: number[] = [];
for (let i = 0, x = 1; i < 255; i += 1) {
  EXP[i] = x;
  LOG[x] = i;
  x = x < 128 ? x * 2 : (x * 2) ^ 0x11d;
}
const times = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : (EXP[((LOG[a] ?? 0) + (LOG[b] ?? 0)) % 255] ?? 0));

function eccOf(data: readonly number[], count: number): number[] {
  let poly = [1];
  for (let i = 0; i < count; i += 1) {
    const next = [...poly, 0];
    poly.forEach((value, at) => {
      next[at + 1] = (next[at + 1] ?? 0) ^ times(value, EXP[i] ?? 0);
    });
    poly = next;
  }
  const rest = [...data, ...new Array<number>(count).fill(0)];
  for (let i = 0; i < data.length; i += 1) {
    const lead = rest[i] ?? 0;
    poly.forEach((value, at) => {
      rest[i + at] = (rest[i + at] ?? 0) ^ times(value, lead);
    });
  }
  return rest.slice(data.length);
}

/** 数据和纠错字节按规定交错排好 */
function codewords(bytes: Uint8Array, version: number): number[] {
  const [ecc, sizes] = BLOCKS[version - 1] ?? [0, []];
  const total = sizes.reduce((sum, size) => sum + size, 0);
  const bits: number[] = [];
  const put = (value: number, length: number): void => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push((value >> i) & 1);
  };
  put(0b0100, 4);
  put(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) put(byte, 8);
  put(0, Math.min(4, total * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  for (let pad = 0xec; data.length < total; pad ^= 0xec ^ 0x11) data.push(pad);

  let from = 0;
  const blocks = sizes.map((size) => data.slice(from, (from += size)));
  const checks = blocks.map((block) => eccOf(block, ecc));
  const out: number[] = [];
  for (const group of [blocks, checks]) {
    for (let i = 0; i < Math.max(...group.map((block) => block.length)); i += 1) {
      for (const block of group) if (i < block.length) out.push(block[i] ?? 0);
    }
  }
  return out;
}

const MASKS: readonly ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** 数字后面接上 BCH 校验位 */
function withCheck(value: number, poly: number, length: number): number {
  let rest = value << length;
  const top = 31 - Math.clz32(poly);
  for (let i = 31 - Math.clz32(rest | 1); i >= top; i = 31 - Math.clz32(rest | 1)) rest ^= poly << (i - top);
  return (value << length) | rest;
}

/** 扫起来费劲的程度，越小越好 */
function penalty(grid: readonly (readonly boolean[])[]): number {
  const size = grid.length;
  let score = 0;
  let dark = 0;
  const lines = [...grid.map((row) => [...row]), ...grid.map((_, x) => grid.map((row) => row[x] === true))];
  for (const line of lines) {
    const text = line.map((on) => (on ? "1" : "0")).join("");
    for (const run of text.match(/0{5,}|1{5,}/g) ?? []) score += run.length - 2;
    for (let i = 0; i + 11 <= size; i += 1) if (/^(?:10111010000|00001011101)$/.test(text.slice(i, i + 11))) score += 40;
  }
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const on = grid[y]?.[x];
      if (on === true) dark += 1;
      if (x > 0 && y > 0 && on === grid[y]?.[x - 1] && on === grid[y - 1]?.[x] && on === grid[y - 1]?.[x - 1]) score += 3;
    }
  }
  return score + Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;
}

/** 黑白格子，true 是黑；太长放不下返回 null */
export function qrMatrix(text: string): boolean[][] | null {
  const bytes = new TextEncoder().encode(text);
  const version = BLOCKS.findIndex(([, sizes], i) => sizes.reduce((sum, size) => sum + size, 0) >= bytes.length + (i < 9 ? 2 : 3)) + 1;
  if (version === 0) return null;
  const size = version * 4 + 17;
  const grid = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const set = (x: number, y: number, on: boolean): void => {
    const row = grid[y];
    const mark = fixed[y];
    if (row === undefined || mark === undefined || x < 0 || x >= size) return;
    row[x] = on;
    mark[x] = true;
  };

  for (let i = 0; i < size; i += 1) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]] as const) {
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const ring = Math.max(Math.abs(dx), Math.abs(dy));
        set(cx + dx, cy + dy, ring !== 2 && ring !== 4);
      }
    }
  }
  const spots = ALIGN[version - 1] ?? [];
  const end = size - 7;
  for (const cy of spots) {
    for (const cx of spots) {
      if ((cx === 6 && cy === 6) || (cx === 6 && cy === end) || (cx === end && cy === 6)) continue;
      for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }
  if (version >= 7) {
    const bits = withCheck(version, 0x1f25, 12);
    for (let i = 0; i < 18; i += 1) {
      const on = ((bits >> i) & 1) === 1;
      set(Math.floor(i / 3), size - 11 + (i % 3), on);
      set(size - 11 + (i % 3), Math.floor(i / 3), on);
    }
  }
  const drawFormat = (mask: number): void => {
    const bits = withCheck((LEVEL_M << 3) | mask, 0x537, 10) ^ 0x5412;
    const on = (i: number): boolean => ((bits >> i) & 1) === 1;
    for (let i = 0; i < 15; i += 1) {
      set(8, i < 6 ? i : i < 8 ? i + 1 : size - 15 + i, on(i));
      set(i < 8 ? size - 1 - i : i === 8 ? 7 : 14 - i, 8, on(i));
    }
    set(8, size - 8, true);
  };
  drawFormat(0);

  const words = codewords(bytes, version);
  let at = 0;
  let up = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step += 1) {
      const y = up ? size - 1 - step : step;
      for (const x of [right, right - 1]) {
        const row = grid[y];
        if (row === undefined || fixed[y]?.[x] === true) continue;
        row[x] = (((words[at >> 3] ?? 0) >> (7 - (at & 7))) & 1) === 1;
        at += 1;
      }
    }
    up = !up;
  }

  let best: { grid: boolean[][]; score: number } | null = null;
  MASKS.forEach((mask, index) => {
    drawFormat(index);
    const tried = grid.map((row, y) => row.map((on, x) => (fixed[y]?.[x] === true ? on : on !== mask(x, y))));
    const score = penalty(tried);
    if (best === null || score < best.score) best = { grid: tried, score };
  });
  return (best as { grid: boolean[][] } | null)?.grid ?? null;
}

/** 画成一张 SVG，四周留 4 格白边 */
export function qrSvg(text: string, label: string): string | null {
  const grid = qrMatrix(text);
  if (grid === null) return null;
  const size = grid.length + 8;
  const path = grid.flatMap((row, y) => row.flatMap((on, x) => (on ? [`M${String(x + 4)} ${String(y + 4)}h1v1h-1z`] : []))).join("");
  return `<svg class="qr" role="img" aria-label="${label}" viewBox="0 0 ${String(size)} ${String(size)}" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${String(size)}v${String(size)}H0z"/><path fill="#000" d="${path}"/></svg>`;
}
