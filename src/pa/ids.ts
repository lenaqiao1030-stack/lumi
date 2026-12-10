import type { MemoryFile } from "../schemas/pa.js";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

function suffix(length: number, random: () => number): string {
  let out = "";
  for (let index = 0; index < length; index += 1) {
    const raw = Math.floor(random() * ALPHABET.length);
    const bounded = Number.isFinite(raw) ? Math.min(ALPHABET.length - 1, Math.max(0, raw)) : 0;
    const char = ALPHABET[bounded];
    if (char === undefined) {
      throw new Error("编号字符越界");
    }
    out += char;
  }
  return out;
}

export type IdPrefix = "g" | "t" | "w" | "r" | "m" | "s" | "n" | "c" | "j" | "k" | "u" | "e";

export function newId(prefix: IdPrefix, random: () => number = Math.random): string {
  return `${prefix}_${suffix(12, random)}`;
}

export function newBriefingId(date: string, random: () => number = Math.random): string {
  return `b_${date}_${suffix(4, random)}`;
}

export function nextFactId(memoryFile: MemoryFile): { id: string; file: MemoryFile } {
  return {
    id: `m${memoryFile.nextFactNumber}`,
    file: {
      version: memoryFile.version,
      nextFactNumber: memoryFile.nextFactNumber + 1,
      aboutYou: { ...memoryFile.aboutYou },
      items: [...memoryFile.items],
    },
  };
}
