import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** 把演示代码打成能在浏览器里跑的一个文件。打包工具是 vitest 自带的 vite,没有新依赖 */

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const HERE = join(ROOT, "src/demo/static");

export interface Node { type: string; start: number; end: number; [key: string]: unknown }
export interface Vite {
  build(config: object): Promise<unknown>;
  minifySync(name: string, code: string): { code: string; errors: unknown[] };
  parseAst(code: string): Node;
}

/** vitest 带进来的 vite */
export async function loadVite(): Promise<Vite> {
  const from = createRequire(createRequire(import.meta.url).resolve("vitest/package.json"));
  return (await import(pathToFileURL(from.resolve("vite")).href)) as Vite;
}

/** 演示代码的打包设置;测试用同一份打出能在 Node 里跑的版本 */
export function appConfig(entry: string, format: "iife" | "es", define: Record<string, string> = {}): object {
  const shims = join(HERE, "node-shims.ts");
  const compat = join(HERE, "compat.ts");
  return {
    root: ROOT,
    configFile: false,
    envFile: false,
    publicDir: false,
    logLevel: "error",
    define: { "process.env.NODE_ENV": '"production"', ...define },
    resolve: { alias: [{ find: /^node:(?:crypto|fs|net|path|zlib)$/, replacement: shims }] },
    plugins: [{
      name: "lumi-asset-dir",
      enforce: "pre",
      transform(code: string, id: string) {
        if (!id.endsWith("/src/demo/session.ts")) return null;
        // 服务器版从磁盘读脚本和声音;浏览器版的脚本和声音是单独的文件,这里只要一个合法的地址
        if (!code.includes("import.meta.url")) throw new Error("session.ts 读静态文件的写法变了");
        return { code: code.replaceAll("import.meta.url", '"http://local.invalid/src/demo/session.js"'), map: null };
      },
    }],
    build: {
      write: false,
      target: "es2020",
      modulePreload: false,
      lib: { entry, formats: [format], name: "LumiDemo", fileName: "app" },
      rolldownOptions: {
        // 产品代码里有一处 import(),反正都打进同一个文件;别的警告都当错误
        onwarn(warning: { code?: string; message: string }) { if (warning.code !== "INEFFECTIVE_DYNAMIC_IMPORT") throw new Error(warning.message); },
        transform: { inject: { Date: [join(HERE, "shanghai-date.ts"), "ShanghaiDate"], Buffer: [compat, "Buffer"], setInterval: [compat, "setInterval"] } },
      },
    },
  };
}

export async function bundle(vite: Vite, config: object): Promise<string> {
  const result = (await vite.build(config)) as { output: { type: string; code?: string }[] }[];
  const chunks = result.flatMap((item) => item.output);
  const code = chunks[0]?.code;
  if (chunks.length !== 1 || code === undefined) throw new Error("演示代码应该只打出一个文件");
  if (/["'`]node:/.test(code)) throw new Error("演示代码里还有没换掉的 node: 模块");
  return code;
}
