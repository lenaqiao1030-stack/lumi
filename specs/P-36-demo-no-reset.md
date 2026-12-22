# P-36 演示中途不被重置:静态文件不再经过函数

- 状态:已冻结(G3)
- 风险等级:R1
- 派活方式:自动
- 对应设计章节:specs/P-33-vercel-demo.md、specs/P-35-demo-autoplay.md(本 spec 已写全所需信息)
- 依赖的前置 spec:P-35
- 推荐模型:grok-4.7

## 1. 背景与目标

12-22 Claude 在线上核实 P-34 时,第一句对话整段丢了。原因:演示数据只在函数实例的内存里,请求并发时 Vercel 会开第二个实例;那个实例不认识访客的 cookie,就新开一份空白数据并换掉 cookie。线上实测:

| 请求方式 | 结果 |
| --- | --- |
| 每次同时发 3 个请求,4 轮 | 4 轮都丢了数据 |
| 一个接一个发,3 轮共 60 次 | 一次没丢 |

现在每打开一页,页面脚本、音效、网站图标都走同一个函数,本来就会并发。本 spec 让这些文件由 Vercel 直接返回,一位访客看演示时基本只剩一个接一个的页面请求。

没有彻底解决的:很多人同时看时仍可能分到不同实例。要根治得接外部存储,随「线上真实版」一起定。

## 2. 范围

做:按 3.1 节应用 `specs/assets/P-36/change.diff`。

不做(明确写出):接外部存储;改产品代码;改演示内容。

## 3. 接口与数据结构

### 3.1 改动(原样应用,不要手写)

P-35 合并后的 main 上,在仓库根目录执行:

```
git apply specs/assets/P-36/change.diff
```

预期:没有输出。不要重新格式化。报冲突时停下来,写进回执的「待确认问题」。

应用后 SHA-256 必须是:

| 文件 | SHA-256 |
| --- | --- |
| `vercel.json` | `a7cf6ad9b4afe3eaa6045191edad3803c6d22eab02c5814c4c77d3ab08e4c30a` |
| `src/demo/http.ts` | `3fba266558a51be9366c508823b712e0a42b31e6049f05773b73b79513e4ebbe` |

### 3.2 补丁里有什么

- `vercel.json`:`/assets/` 下的请求转到 `public/` 里的同名文件,排在转给函数的规则前面
- `src/demo/http.ts`:`/favicon.ico` 直接返回 404,不新开数据、不设 cookie
- 已有测试只改 `tests/demo/demo-site.test.ts` 里这两个文件的哈希(授权)

## 4. 验收标准

- AC-1:`vercel.json` 的转发规则按顺序为静态文件、函数
- AC-2:要网站图标和演示脚本时不设 cookie

## 5. 测试要求

- 单元测试:`tests/demo/demo-static.test.ts` 覆盖 AC-1、AC-2(已包含在补丁里)
- 授权修改的已有测试:`tests/demo/demo-site.test.ts`,只改两个哈希
- 评测集:不适用

## 6. 涉及文件与依赖

允许新增或修改的文件:

- `vercel.json`
- `src/demo/http.ts`
- `tests/demo/demo-static.test.ts`
- `tests/demo/demo-site.test.ts`

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`public/**`、`src/pa/**`、`src/assistant/**`、`src/schemas/**`、`src/server/**`、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`

## 7. 非功能要求

- 改动约 50 行(含测试)

## 8. 发布、回滚与线上核实判据

部署后在 https://lumi-demo-six.vercel.app :

- `/assets/lumi.js` 和 `/assets/sfx/pop.mp3` 返回 200,响应里没有 `set-cookie`
- 自动播放连续走 3 遍,都走完 8 步,中途不出现「演示已重新开始」

回滚:revert 本 PR。

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 仅触及允许的文件范围;回执完整

## 10. 开放问题

无
