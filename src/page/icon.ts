import { readFileSync } from "node:fs";

/** 标签页和「添加到主屏幕」的图标：Lumi 的光点。原图在 public/ */
const read = (name: string): Uint8Array => readFileSync(new URL(`../../public/${name}`, import.meta.url));

const FILES: Record<string, { type: string; name: string }> = {
  "/icon.svg": { type: "image/svg+xml", name: "icon.svg" },
  "/apple-touch-icon.png": { type: "image/png", name: "apple-touch-icon.png" },
  // 有的浏览器不看页面，直接来要这个地址
  "/favicon.ico": { type: "image/png", name: "apple-touch-icon.png" },
};

export const ICON_LINKS = '<link rel="icon" type="image/svg+xml" href="/icon.svg"><link rel="apple-touch-icon" href="/apple-touch-icon.png">';

export function iconFile(pathname: string): { type: string; bytes: Uint8Array } | null {
  const file = Object.hasOwn(FILES, pathname) ? FILES[pathname] : undefined;
  return file === undefined ? null : { type: file.type, bytes: read(file.name) };
}
