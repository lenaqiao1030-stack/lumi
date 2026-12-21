// Vercel 函数入口:演示版 Lumi。构建时先把 src 编译到 dist/,这里只做转发。
import { createDemoHttpHandler } from "../dist/demo/http.js";

const handler = createDemoHttpHandler();

export default function lumiDemo(req, res) {
  return handler(req, res);
}
