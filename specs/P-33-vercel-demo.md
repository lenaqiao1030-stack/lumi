# P-33 演示版上线 Vercel：虚构数据 + 预设回答，谁打开都能走完 8 步

- 状态:已冻结(G3)
- 风险等级:R2
- 派活方式:自动
- 对应设计章节:PRD 7.1 演示故事线;用户 12-21 确认「线上演示版给面试官看:演示数据 + 模拟模型,免费子域名,用 Vercel」(本 spec 已写全所需信息)
- 依赖的前置 spec:P-32
- 推荐模型:grok-4.7

## 1. 背景与目标

用户要一个有域名、谁都能打开的 Lumi 网站,给面试官看。Lumi 现在是本机常驻服务:数据写在 `data/` 文件、后台工作循环和定时扫描常驻、只认 `127.0.0.1`、要真实模型密钥。Vercel 函数不常驻、不能写文件,公开网站也不能放密钥、不能让访客互相看到数据。

做法(Claude 已在云端做好并验证):

- **不改产品逻辑**。新增 `src/demo/`:每个访客一份内存数据,用「预设回答」模型和虚构网页跑真实的 `runServe` 组装(工作循环、定时、追踪、速览、清单、早报全是产品代码);模型、搜索、抓网页换成演示实现
- 访客用 cookie 区分;Vercel 实例回收或换实例时,访客从空白重新开始,页面会说明
- 公网的 Host / Origin 在进入产品代码前换成产品认识的本机地址,同源检查和 CSRF 照旧生效
- 每页左下角一条演示说明:虚构数据、预设回答、演示时钟、重新开始、8 个演示步骤(步骤里的日期按访客开始那天算)
- 产品代码只改一处:`runServe` 允许传入存储(不传时行为不变)

云端验证结果:全部 1142 个已有测试通过;本机演示服务用 Playwright 桌面 1280×820、手机 390×844 各连续走完 8 步,19 项检查全过,控制台无错误。

## 2. 范围

做:

1. 从 `specs/assets/P-33/` 原样复制 8 个文件(3.1)
2. `CliDeps` 增加可选的 `store`;`runServe` 有它就用它(3.2)
3. `package.json` 增加 `demo` 脚本(3.3)
4. 新增测试(第 5 节)

不做(明确写出):

- 改任何页面、文案、路由、工作循环、AI 底座、schema
- 真实模型版上线(登录、数据库、定时任务都不做)
- 演示数据持久化(内存即可;实例回收就重新开始)
- 设置 Vercel 项目、域名(合并后由 Claude 在浏览器里做,见第 8 节)

## 3. 接口与数据结构

### 3.1 原样复制的文件(逐字节相同)

| 来源 | 目标 | 行数 |
|---|---|---|
| `specs/assets/P-33/demo-web.ts.txt` | `src/demo/web.ts` | 225 |
| `specs/assets/P-33/demo-model.ts.txt` | `src/demo/model.ts` | 513 |
| `specs/assets/P-33/demo-session.ts.txt` | `src/demo/session.ts` | 166 |
| `specs/assets/P-33/demo-http.ts.txt` | `src/demo/http.ts` | 216 |
| `specs/assets/P-33/demo-bar.ts.txt` | `src/demo/bar.ts` | 60 |
| `specs/assets/P-33/demo-local.ts.txt` | `src/demo/local.ts` | 14 |
| `specs/assets/P-33/api-index.js.txt` | `api/index.js` | 8 |
| `specs/assets/P-33/vercel.json.txt` | `vercel.json` | 18 |

各文件职责(实现者不需要改它们,写测试时参考):

- `web.ts`:虚构网页(公司名用 Northwind、Contoso、Fabrikam、Litware 等占位名,网址都是 `.example`);`createDemoSearch`、`createDemoFetch`、`resolveDemoHost`;Fabrikam 大会日期在演示开始 3 天后才「公布」
- `model.ts`:`createDemoModel({ start })`,实现 `ModelClient`。按系统提示词认出角色:研究员(先搜索、再抓 2–4 个网页、再收尾)、对话(目标 / 待办 / 拒绝 / 追踪 / 写进速览 / 进展 / 记住 / 忘掉 / 普通回答)、追踪判断、速览、清单、AI 日报;导出 `parseDate`、`parseTime`、`readChat`;`inflight()` 返回进行中的调用数
- `session.ts`:`createDemoSession(now)`,内存文件系统 + `createFileStore("data", 内存 fs)` + 演示模型 / 搜索 / 抓取,调用 `runServe` 并截获处理函数;`settle(maxMs)` 等到没有待处理事件、没有进行中的任务、模型空闲;`close()` 停掉这位访客的服务
- `http.ts`:`createDemoHttpHandler({ now?, timeZone? })`,Node `(req, res)` 处理函数,另有 `close()`;规则见 3.4
- `bar.ts`:`renderDemoBar({ start, restarted })`、`demoSteps(start)`
- `local.ts`:本机预览,`pnpm demo` 后打开 `http://127.0.0.1:3000`
- `api/index.js`:Vercel 函数入口,转发给 `createDemoHttpHandler()`
- `vercel.json`:安装 `npx --yes pnpm@12.23.0 install --frozen-lockfile`;构建 `node_modules/.bin/tsc -p tsconfig.build.json`;所有路径改写到 `/api`;函数带上 `dist/**`、`public/**`,最长 60 秒;只有 `main` 分支自动部署

### 3.2 `runServe` 可传入存储

`src/cli/run.ts`:

```ts
import type { Store } from "../store/index.js";
// CliDeps 里,readAsset 之后加:
  /** 演示版传入内存存储;不传时用 data/ 目录 */
  store?: Store;
```

`src/cli/serve.ts`:

```ts
// 原来:const store = createFileStore("data");
const store = deps.store ?? createFileStore("data");
```

除这两处外 `src/cli/` 不改。

### 3.3 `package.json`

`scripts` 里在 `lumi` 之后加一行(其他不变,不加依赖):

```json
"demo": "tsc -p tsconfig.build.json && node dist/demo/local.js"
```

### 3.4 演示站的 HTTP 规则(`http.ts` 已实现,测试按此断言)

- 请求体超过 16 KB 返回 413
- cookie 名 `lumi_demo`,值是 32 位小写十六进制;每次响应都带 `Set-Cookie: lumi_demo=<值>; Path=/; HttpOnly; SameSite=Lax; Max-Age=1800`,`X-Forwarded-Proto` 为 `https` 时末尾再加 `; Secure`
- 没有 cookie 或 cookie 不认识:新开一份数据;cookie 格式对但不认识时,页面说明条里有「演示已重新开始」
- 传给产品处理函数前:`host` 换成 `127.0.0.1:4173`;`origin` 等于 `<协议>://<Host>` 时换成 `http://127.0.0.1:4173`,否则换成 `null`(产品代码会返回 403)
- GET 先等后台最多 4 秒再渲染;POST 处理后等后台最多 20 秒再返回
- `text/html` 响应在 `<body …>` 开始标签后插入说明条;所有响应加 `x-robots-tag: noindex`
- `POST /demo-restart`:Origin 必须等于 `<协议>://<Host>`,否则 403;成功时丢掉旧数据、发新 cookie、303 到 `/`;其他方法 405
- 每个实例最多 40 份访客数据,30 分钟没访问的先清掉;进程时区设为 `timeZone`(默认 `Asia/Shanghai`)

## 4. 验收标准

测试里的时间一律注入:`now = () => new Date(2026, 11, 21, 16, 0)`,`timeZone: "Asia/Shanghai"`(注意先设好时区再构造日期;或直接用 `Date.UTC(2026, 11, 21, 8, 0)` 表示上海 16:00)。演示步骤里的面试日是 12月28日,二面 1月4日。

**文件**

- AC-1:下表每个文件的 SHA-256 等于表中的值(测试读目标文件算哈希;测试不读 `specs/`)

| 文件 | SHA-256 |
|---|---|
| `src/demo/web.ts` | `1b5c717fca55f4b302749087c84d683519d8c96b7f5ba148bf572c1ea66a4bf2` |
| `src/demo/model.ts` | `8c98eac4184635afbf1e8997a9601b20104bcd1dc6f068979b8a3ce310c727ac` |
| `src/demo/session.ts` | `36edbc6d1e081113f1ea9c62d0c88c688496125bd6d241054bec6f8b53496c0f` |
| `src/demo/http.ts` | `8ba123dc24e66ef84d63d5cc2f58189164bac743baf530ca47f3cbdba8ca8850` |
| `src/demo/bar.ts` | `6c8f33992a487a0a81fc833bf8285c5788e0d6d57e99c4fc504b1ff513f08d4e` |
| `src/demo/local.ts` | `28bf6fe6195c28591a31b1479440eb3d327605db394e81b39793d108ec0a0a3c` |
| `api/index.js` | `f0646ea1f4ac077433d931e39bdb91e638e5a9e2cff053e1f014751243dfddf3` |
| `vercel.json` | `614b937d37454fd59272ce203bae5a57b081fbca6a6c28bfc3c5c0260b6d1ab9` |

- AC-2:`package.json` 的 `scripts.demo` 等于 3.3 的字符串;`dependencies`、`devDependencies` 与改动前相同

**runServe 传入存储**

- AC-3:给 `runServe` 传 `store`(用 `createFileStore("data", 内存 fs)`,内存 fs 里预先放一条该用户的进行中待办「AC3 测试待办」)和截获处理函数的 `listen`,`GET /`(Host `127.0.0.1:4173`)的页面含「AC3 测试待办」;不传 `store` 的已有测试不改且通过

**演示站 HTTP**(测试可在 `127.0.0.1` 上用端口 0 起 `node:http` 服务包住处理函数,或直接构造请求对象;结束时调用 `close()`)

- AC-4:没有 cookie 的 `GET /` 返回 200;`set-cookie` 符合 `^lumi_demo=[a-f0-9]{32}; Path=/; HttpOnly; SameSite=Lax; Max-Age=1800$`;带 `X-Forwarded-Proto: https` 时以 `; Secure` 结尾;有 `x-robots-tag: noindex`;页面里 `<div class="lumi-demo-bar"` 出现在 `<body` 之后、`<header>` 之前,且只出现一次
- AC-5:同一 cookie 的两次请求用同一份数据,两个 cookie 互不可见:访客 A 发「在找工作，想这个月拿到 AI 产品经理的 offer。偏企业代理和模型平台，上海、杭州或远程都可以」并确认后,A 的 `GET /` 含「拿到 AI 产品经理 offer」,B 的不含
- AC-6:`POST /chat` 的 Origin 是别的站时返回 403;Origin 等于 `http://<Host>` 且 csrf 正确时返回 303
- AC-7:格式正确但不认识的 cookie:返回新 cookie(值不同),页面含「演示已重新开始」;格式不对的 cookie 也发新 cookie,页面不含这句
- AC-8:`POST /demo-restart`:同源时 303、`location: /`、新 cookie 与旧的不同,之后用旧 cookie 访问得到新数据;Origin 不同源 403;`GET /demo-restart` 405
- AC-9:请求体 20000 字节返回 413
- AC-10:`GET /assets/lumi.js` 返回的字节与 `public/lumi.js` 相同

**演示故事(经处理函数走,用 3.4 的同源 Origin 和页面里的 csrf)**

- AC-11:第 1 步发 AC-5 那句话,对话页有目标卡:「拿到 AI 产品经理 offer」、期限 `2026-12-31`、「方向：企业代理和模型平台」「城市：上海、杭州或远程」;点「确认」后页面含「已记下目标」
- AC-12:第 2 步发「12月28日上午 10 点去 Northwind 面试」,复述卡含「你要做」「交给 Lumi」「Northwind 面试安排与公司近况」「自动添加追踪」「Northwind 竞品动态」;点「加入待办」后页面含「已加入待办」和「看了 3 个网页」
- AC-13:第 3 步发「帮我给 HR 发封邮件」,回复含「做不到」,没有确认按钮;第 4 步发「Fabrikam 开发者大会定了日期就告诉我」,有「开始追踪」按钮,点后 `/watches` 含「Fabrikam 开发者大会日期」
- AC-14:接着 `POST /clock action=plus_day` 4 次、`POST /briefings/generate` 1 次后,`GET /` 含「Northwind 发布 Agent Studio 2.0」;之后 `POST /clock action=next_due` 最多 6 次内,`GET /` 出现「要你定」,建议区同时有「待确认」和「已备好」,「改日期」链接里有 `t=14:00`
- AC-15:`demoSteps("2026-12-21")` 共 8 条;第 2 条含「12月28日上午 10 点去 Northwind 面试」,第 8 条含「二面1月4日上午 10 点」

**演示模型**

- AC-16:`parseDate`(今天 `2026-12-21`,周一):「下周三」→ `2026-12-30`;「周五」→ `2026-12-25`;「12月28日」→ `2026-12-28`;「1月4日」→ `2027-01-04`;「明天」→ `2026-12-22`;「随便」→ `null`。`parseTime`:「上午 10 点」→ `10:00`;「下午 3 点半」→ `15:30`;「14:00」→ `14:00`;「没有时间」→ `null`
- AC-17:演示模型对对话角色的每种回答都能通过 `chatOutputSchema`:目标、待办、拒绝、追踪、记住、忘掉、普通回答各一例(用 `buildContext` + 对话的系统提示词构造请求,或经处理函数间接验证)

**整体**

- AC-18:3.2 以外的已有测试一律不改,全部通过;pnpm lint、typecheck、test 通过;`node --check api/index.js` 通过

## 5. 测试要求

- 新增 `tests/demo/demo-site.test.ts`(AC-1、AC-2、AC-4 至 AC-15)、`tests/demo/demo-model.test.ts`(AC-16、AC-17)、`tests/cli/serve-store.test.ts`(AC-3)
- 可新增 `tests/helpers/**` 下的辅助文件
- 禁止真实模型和外网;只允许连 `127.0.0.1`
- 每个测试结束调用 `close()`,不留定时器

## 6. 涉及文件与依赖

允许新增或修改的文件:

- `src/demo/web.ts`、`src/demo/model.ts`、`src/demo/session.ts`、`src/demo/http.ts`、`src/demo/bar.ts`、`src/demo/local.ts`(新增,原样复制)
- `api/index.js`、`vercel.json`(新增,原样复制)
- `src/cli/run.ts`、`src/cli/serve.ts`(只做 3.2 的改动)
- `package.json`(只加 3.3 的一行)
- 测试:`tests/demo/demo-site.test.ts`、`tests/demo/demo-model.test.ts`、`tests/cli/serve-store.test.ts`、`tests/helpers/**`

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`src/server/**`、`src/pa/**`、`src/assistant/**`、`src/agent/**`、`src/schemas/**`、`src/store/**`、`public/**`、`pnpm-lock.yaml`、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`、任何 `.env*`

## 7. 非功能要求

- 改动行数:3.1 原样复制的 8 个文件(约 1220 行)不计入行数限制;手写改动约 5 行,测试约 400 行
- 安全:演示站不读任何密钥,不连外网(搜索、抓网页、模型都是本地假实现,`resolveDemoHost` 只认 `.example`);访客数据只在内存;同源检查和 CSRF 不放松
- 成本:Vercel 免费额度;每份访客数据约几十 KB,每实例最多 40 份
- 文案:说明条只在演示站出现,不进 `copy.ts`;产品界面仍不出现「演示」字样(演示站说明条除外)

## 8. 发布、回滚与线上核实判据

- 发布:合并后由 Claude 在用户的 Vercel 账号里导入本仓库(Framework 选 Other,其余用 `vercel.json`),部署 `main`,用免费的 `*.vercel.app` 域名
- 线上核实:Claude 在线上网址按说明条 8 步走一遍(桌面和手机宽度),每步截图;控制台无错误;新开无痕窗口确认是空白数据
- 回滚:Vercel 控制台把上一次部署设回生产;或 revert 本 PR(本机 `pnpm lumi serve` 不受影响)

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过;`node --check api/index.js` 通过
- 仅触及允许的文件范围;回执完整

## 10. 开放问题

无
