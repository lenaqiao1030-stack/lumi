# P-38 演示换成真实内容:真实新闻、公司和岗位,断了自动从头来

- 状态:已冻结(G3)
- 风险等级:R1
- 派活方式:自动
- 对应设计章节:specs/P-33-vercel-demo.md、specs/P-35-demo-autoplay.md(本 spec 已写全所需信息)
- 依赖的前置 spec:P-37
- 推荐模型:grok-4.7

## 1. 背景与目标

用户 12-22 要求:演示不要用假公司和假新闻,用真实的 OpenAI、Anthropic 和真实早报。本 spec 把演示里的公司、新闻、岗位、网址都换成真的(Claude 12-22 逐条核对过来源,正文是中文摘要,不抄原文)。

- **只有「面试改期」是模拟的**:公司不会公开某个人的面试改期,写成真消息就是替 OpenAI 编新闻。所以来源标题、追踪结果、演示面板和说明条都写明是模拟
- 新闻写明发布日期;没有定论的写明没有定论;招聘信息以官网为准
- 模型回答仍是预设的,面板里照实写

另外:服务器重启会清空演示数据,自动播放以前察觉不到、会空转。现在发现数据没了就从头来,最多自动两次。

## 2. 范围

做:按 3.1 节应用 `specs/assets/P-38/change.diff`。Claude 已在云端写好,自动播放在桌面和手机都走完 8 步。

不做(明确写出):改产品页面、真实版、演示的 8 个步骤顺序。

## 3. 接口与数据结构

### 3.1 改动(原样应用,不要手写)

P-37 合并后的 main 上,在仓库根目录执行:

```
git apply specs/assets/P-38/change.diff
```

预期:没有输出。不要重新格式化、不要顺手优化、不要「更正」新闻内容。报冲突时停下来,写进回执的「待确认问题」。

应用后 SHA-256 必须是:

| 文件 | SHA-256 |
| --- | --- |
| `src/demo/web.ts` | `5781f823c2fbdad57d260bc6e8d2ceadc4f836f38df0790c1c7814f9d0cbee52` |
| `src/demo/model.ts` | `b39737496405fedd5f9fd9164ccc936f218aa8ffafd9b001ca2d1527133111d7` |
| `src/demo/session.ts` | `d4b35dca402d5bb7edc722a26f3cad12ae384b027ba716534e5ec0870982f25e` |
| `src/demo/bar.ts` | `6923feb6197e5c521f303871f4134a62762b23b24ffd0d96a875874eb3539bf8` |
| `public/demo-guide.js` | `72b53aade169cda77b4c32396005d788fe0d656e2c25d1a4c44ec3f92ee69f3f` |

### 3.2 已有测试的改动(授权,都已包含在补丁里)

- `tests/demo/demo-site.test.ts`、`tests/demo/demo-model.test.ts`:公司名、新闻标题、4 个文件的哈希
- `tests/cloud/**`、`tests/helpers/cloud-harness.ts`:公司名、新闻标题和演示函数的参数

其余已有测试不得修改。

## 4. 验收标准

- AC-1:演示里没有虚构公司;网页都是真实网址,只有改期通知用保留域名
- AC-2:模拟的改期在来源、步骤和说明条里都写明
- AC-3:演示的网页读取只认名单里的网站
- AC-4:早报的每条新闻都带真实来源和日期,没有定论的写明
- AC-5:自动演示发现数据没了会从头来,最多自动两次

## 5. 测试要求

- 单元测试:`tests/demo/demo-real-content.test.ts` 覆盖 AC-1 到 AC-5(已包含在补丁里),不联网
- 授权修改的已有测试:见 3.2 节
- 评测集:不适用

## 6. 涉及文件与依赖

允许新增或修改的文件:

- `src/demo/web.ts`
- `src/demo/model.ts`
- `src/demo/session.ts`
- `src/demo/bar.ts`
- `public/demo-guide.js`
- `tests/demo/demo-real-content.test.ts`
- `tests/demo/demo-site.test.ts`
- `tests/demo/demo-model.test.ts`
- `tests/cloud/cloud-parts.test.ts`
- `tests/cloud/cloud-site.test.ts`
- `tests/helpers/cloud-harness.ts`

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`src/pa/**`、`src/assistant/**`、`src/schemas/**`、`src/server/**`、`src/cloud/**`、`public/lumi.js`、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`

## 7. 非功能要求

- 改动约 580 行(含测试)

## 8. 发布、回滚与线上核实判据

线上打开演示站点「自动播放」,连续 3 遍走完 8 步;新闻抽屉里的来源链接能打开原文;改期那一步能看到「模拟」。

回滚:revert 本 PR。

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 仅触及允许的文件范围;回执完整

## 10. 开放问题

无
