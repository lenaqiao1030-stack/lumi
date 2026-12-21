import { createServer } from "node:http";
import { createDemoHttpHandler } from "./http.js";

/** 本机预览演示站:pnpm demo,打开 http://127.0.0.1:3000 */
const port = Number(process.env.PORT ?? "3000");
const handler = createDemoHttpHandler();
createServer((req, res) => {
  void handler(req, res).catch(() => {
    res.statusCode = 500;
    res.end();
  });
}).listen(port, "127.0.0.1", () => {
  process.stdout.write(`Lumi 演示版:http://127.0.0.1:${String(port)}\n`);
});
