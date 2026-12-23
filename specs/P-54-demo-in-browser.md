# P-54 不需要服务器的演示版:放进静态网站的子目录,由访客的浏览器跑

- 状态:已冻结(G3)
- 风险等级:R1
- 对应设计章节:specs/P-33-vercel-demo.md、specs/P-44-demo-any-instance.md、specs/P-46-demo-story.md
- 依赖的前置 spec:P-46(代码接在 P-53 后面)

## 1. 背景与目标

现在的演示要连服务器,国内很多人不开 VPN 打不开。把同一套演示打成静态文件,放进任意静态网站的任意子目录,访客用手机、在微信里点开就能看完。原来的服务器版保留,行为不变。

## 2. 范围

做:浏览器版的处理函数、时区和 `node:` 替身、页面接管、打包命令。另外修 `public/lumi.js` 着色器的最后一行:高光处预乘后的颜色大于透明度,WebKit 会画出绿黑斑;输出前把透明度补够。`src/server/theme.ts` 的毛玻璃改成直接写数值:Safari 18 起,值里带 `var()` 时可能不生效。这两处服务器版和真实版一起生效,外观不变。

不做:改别的产品代码、剧情、文案、画面;改 `public/demo-guide.js`、`src/demo/http.ts`、`src/demo/session.ts`;Service Worker;发布到哪里。

## 3. 接口与数据结构

- 只有一个 `index.html`,页面地址写在查询参数里:`?p=/todos/t_xxx`。每次打开都从存着的进度算出这一页的 HTML 写进文档,等于 P-44 的「每个请求都换一个实例」。不认识的参数忽略
- `src/demo/static/site.ts`:和 `http.ts` 同一套规矩(`/demo-restart`、`/demo-later`、口令、说明条、坏了就重新开始),进度是 `snapshot()` 的完整数据,取回时过 zod
- `tab-store.ts`:进度放 `sessionStorage`;不让用或放满了改放 `window.name`。地址里写了 `?p=` 的新标签页接着 30 分钟内的进度;只打开网站本身总是从头演
- `shanghai-date.ts`:永远按上海时间算的 `Date`,打包时换进演示代码,不动全局的 `Date`
- `node-shims.ts`、`compat.ts`:用到的 `node:` 模块、`Buffer`、`setInterval` 的等价实现;关掉 zod 的 `new Function`
- `boot.ts`:接管 `fetch`、链接、表单、`history.replaceState`、对话小窗的 `src`。页面里仍是产品自己的地址,要走的那一刻才换。整页跳转先在旧页面把下一页算好再走,中间不闪
- 页面脚本不分叉:打包时把 `location` 换成 `lumiLocation`(只有 `pathname`、`search`、`href`、`reload`、`replace`);用了别的成员、`XMLHttpRequest`、`sendBeacon`、`import()` 等没接管的写法,打包失败
- `pnpm demo:static [目录]`:产物除 `index.html` 外文件名都带内容指纹。目录里有别的文件时拒绝覆盖

## 4. 验收标准

- AC-1:同样的步骤,每一页和服务器版逐字相同(口令、一次性编号、首页标题除外)
- AC-2:整段剧情停在「查了 28 次,只问你 6 次」,没有出错的请求
- AC-3:三件要定的事、改日期、填错、撤销、说话、确认、暂不、完成、关注方向、重新开始都对
- AC-4:刷新、后退、前进、复制网址到新标签页都接着当前进度
- AC-5:访客在任何时区,日期和时间都和上海一样
- AC-6:不向自己目录以外发请求;地址检查和 `node:net` 一致;绕过接管的写法打包就失败
- AC-7:首屏压缩后不超过 250KB(声音除外);慢网加慢处理器 4 秒内看到开屏,之后每次换页不超过 0.6 秒
- AC-8:存不了、存的内容坏了时重新开始并能继续用;脚本加载失败、关了 JavaScript 时有提示
- AC-9:产物里没有绝对路径和写死的网址
- AC-10:标题和说明写好,不让搜索引擎收录
- AC-11:已有的演示测试一条不改;产品代码里没有浏览器版专用的分支
- AC-12:生成的样式里,`backdrop-filter` 的值不出现 `var(`

## 5. 测试要求

- 单元测试:`tests/demo/demo-static-site.test.ts`(AC-1 至 AC-4、AC-8)、`demo-static-shims.test.ts`(AC-1、AC-5、AC-6)、`demo-static-build.test.ts`(AC-6 至 AC-11)、`tests/server/theme-visual.test.ts`(AC-12)
- AC-1 用真正的打包设置打出的代码跑,进程时区设成洛杉矶和奥克兰
- 真浏览器(不进仓库):Chromium 1440×900、390×844 和 WebKit 390×844,走 AC-2 至 AC-8;WebKit 截图里光泡没有杂色斑

## 6. 涉及文件与依赖

- 分两批:第一批是演示代码在浏览器里跑起来(`site`、`tab-store`、替身、`scripts/demo-static-bundle.ts`);第二批是网页、接管和打包命令
- 新增:`src/demo/static/**`、`scripts/build-demo-static.ts`、`scripts/demo-static-bundle.ts`、`tests/demo/demo-static-*.test.ts`、`tests/helpers/demo-static.ts`
- 修改:`src/demo/state.ts`(只多导出 `dataStateSchema`)、`public/lumi.js`(着色器最后一行)、`src/server/theme.ts`(毛玻璃的写法)、`tests/server/visual-v6.test.ts` 和 `board-mobile-orb.test.ts`(这两个文件的指纹)、`package.json`(一条命令)、`.gitignore`、`eslint.config.js`(忽略产物目录)
- 新依赖:无。打包用 vitest 带进来的 vite,`devDependencies` 和锁文件不变

## 7. 非功能要求

- 无控制台错误;存着的进度一律当作不可信输入
- 演示代码不连外网,不带密钥

## 8. 发布、回滚与线上核实判据

把产物目录放进静态网站的子目录。手机微信里打开,不操作也能从开屏播到「查了 28 次,只问你 6 次」。回滚:删掉那个子目录,服务器版不受影响。

## 9. 完成定义

- 所有 AC 有对应测试且通过;pnpm lint、typecheck、test 通过;每批不超过 1500 行

## 10. 开放问题

无
