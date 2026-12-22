# P-35 演示站自动播放:自己打字、点按钮,可调速,也可以我来点

- 状态:已冻结(G3)
- 风险等级:R1
- 派活方式:自动
- 对应设计章节:Lumi PRD v1 第 7.1 节(演示 8 步);specs/P-33-vercel-demo.md(本 spec 已写全所需信息)
- 依赖的前置 spec:P-34
- 推荐模型:grok-4.7

## 1. 背景与目标

现在看演示要照着说明一句一句复制、再自己去点演示时钟,面试官不会这么做。用户 12-22 要求:演示自动放出来、速度能调;至少要把字预填好,点一下就发送。

本 spec 给演示站加一个面板,在真实页面上走完 8 步:

- **自动播放**:自己打字、移动鼠标、点按钮;0.5 到 3 倍速,随时暂停
- **我来点**:字已填好,该点的按钮圈出来,人来点;也可以「替我点这一步」
- 中间的等待用演示时钟快进,屏幕上只显示日期在走,走的仍是产品自己的到点逻辑
- 两种方式随时互换,可以重来、收起

同时修一处产品问题:「怎么样了？」输入条按 P-20 应在看板顶部,P-30 换视觉后被挪到了页面最下面。

## 2. 范围

做:按 3.1 节应用 `specs/assets/P-35/change.diff`。Claude 已在云端写好,桌面自动、桌面我来点、手机自动三种方式都走完 8 步。

不做(明确写出):

- 真实模型、注册、额度保护(另写 spec)
- 改产品页面引用这个脚本;它只在演示站加载
- 改预设回答和虚构网页

## 3. 接口与数据结构

### 3.1 改动(原样应用,不要手写)

P-34 合并后的 main 上,在仓库根目录执行:

```
git apply specs/assets/P-35/change.diff
```

预期:没有输出。不要重新格式化、不要顺手优化。报冲突时停下来,写进回执的「待确认问题」。

应用后 SHA-256 必须是:

| 文件 | SHA-256 |
| --- | --- |
| `public/demo-guide.js` | `90aea48f5bde4442ffa9b87f241e29a4d7f7ffda2a8ea33da956a7d27c8ed8d4` |
| `public/lumi.js` | `7c4a10b6c8a3152a454eb63d629518087f366cd154a8d256a00e2dda5d18024e` |
| `src/demo/bar.ts` | `fd11a0d6e296bde6fdd609fc6d44bbf407729682757bcd686ffdcab3f426299d` |
| `src/demo/http.ts` | `1f719216e406bd6ad5e8875eedcab36306b21f5f2f041eb219d2613c72e7b7c1` |

### 3.2 补丁里有什么

- `public/demo-guide.js`(新):面板、步骤表和播放逻辑。进度存在 sessionStorage,换页后接着播;读不到存储时不报错
- `src/demo/http.ts`:`GET /demo-guide.js` 返回这个脚本
- `src/demo/bar.ts`:说明条后面加脚本标签,带开始日期和是否重新开始过。没有脚本时说明条照旧
- `public/lumi.js`:「怎么样了？」留在看板顶部

### 3.3 已有测试的改动(授权,都已包含在补丁里)

- `tests/server/visual-v6.test.ts`:lumi.js 哈希
- `tests/demo/demo-site.test.ts`:bar.ts、http.ts 哈希

其余已有测试不得修改。

## 4. 验收标准

- AC-1:`GET /demo-guide.js` 返回 200 和脚本原文,其他方法返回 404
- AC-2:演示站每页都带脚本标签和开始日期,原说明条仍在
- AC-3:产品自己的页面不带自动演示
- AC-4:有自动播放、我来点和 0.5 到 3 倍的速度,共 8 步
- AC-5:「怎么样了？」留在看板顶部

## 5. 测试要求

- 单元测试:`tests/demo/demo-guide.test.ts` 覆盖 AC-1 到 AC-5(已包含在补丁里)
- 授权修改的已有测试:见 3.3 节
- 评测集:不适用

## 6. 涉及文件与依赖

允许新增或修改的文件:

- `public/demo-guide.js`
- `public/lumi.js`
- `src/demo/bar.ts`
- `src/demo/http.ts`
- `tests/demo/demo-guide.test.ts`
- `tests/demo/demo-site.test.ts`
- `tests/server/visual-v6.test.ts`

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`src/pa/**`、`src/assistant/**`、`src/schemas/**`、`src/server/**`、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`

## 7. 非功能要求

- 系统开了「减少动态效果」时直接填字、不移动鼠标
- 等不到结果时停下来说明,不会一直转

## 8. 发布、回滚与线上核实判据

合并到 main 后 Vercel 自动部署。打开 https://lumi-demo-six.vercel.app :跳过开屏后出现面板,点「自动播放」,不用任何操作走完 8 步,最后显示「演示完了,接下来随便点」;拖动速度立即生效;「我来点」每步只需点圈出来的按钮。

回滚:revert 本 PR。

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 仅触及允许的文件范围;回执完整

## 10. 开放问题

无
