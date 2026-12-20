# P-31 手机宽度看板:Lumi 泡泡不再跑出屏幕左边

- 状态:已冻结(G3)
- 风险等级:R1
- 派活方式:自动
- 对应设计章节:specs/P-30-visual-v6.md(本 spec 已写全所需信息)
- 依赖的前置 spec:P-30
- 推荐模型:grok-4.7

## 1. 背景与目标

12-20 Claude 验收 P-30(#176)时,在手机宽度(390×844)下看到看板上的 Lumi 泡泡有一半在屏幕左边外面。原因在 P-30 冻结的 `src/server/theme.ts`:基础规则 `.board-cols` 带 `align-items: start`;到了 `@media (max-width: 54rem)`,`.board-cols` 改成竖排 flex,但没有改回 `align-items`,于是里面空的 `.lumi-field` 宽度变成 0。lumi.js 按 `.lumi-field` 的宽度来摆泡泡,所以泡泡被摆到了左边缘。

Claude 已在云端改了一行并截图确认:改完后 `.lumi-field` 宽 358px,泡泡回到屏幕里;桌面 1280 宽不受影响(这行只在小屏规则里)。全部 1132 条测试通过(含下面授权改的哈希)。

## 2. 范围

做:

- `src/server/theme.ts`:按 3.1 节改一行
- `tests/server/visual-v6.test.ts`:按 3.2 节改 theme.ts 的哈希
- 新增一个测试文件

不做(明确写出):

- 改 `public/lumi.js`、页面、处理函数、文案
- 改 `specs/assets/P-30/` 下的复制件(specs/** 禁止修改;哈希以 visual-v6.test.ts 为准)

## 3. 接口与数据结构

### 3.1 `src/server/theme.ts` 的改动(字符逐字照抄)

把 `@media (max-width: 54rem) {` 下面的这一行

```
  .board-cols { display: flex; flex-direction: column; }
```

改为

```
  .board-cols { display: flex; flex-direction: column; align-items: stretch; }
```

其余内容一个字符都不动。改完后整个文件的 SHA-256 必须是 `18a75f91ba09e83c429625cb308329e77dd4e0c54c3e6fe973a748a68285ce2a`。

### 3.2 已有测试的改动(授权)

`tests/server/visual-v6.test.ts` 的 `ASSET_HASHES` 里把

```
  "src/server/theme.ts": "4b39a2e05f1ba8ac4040267e9c07a5e74dd8414f46f7489773c98258cbbab45e",
```

改为

```
  "src/server/theme.ts": "18a75f91ba09e83c429625cb308329e77dd4e0c54c3e6fe973a748a68285ce2a",
```

这个文件里其余内容不动。

## 4. 验收标准

每条都必须可测试,编号唯一,测试名以编号开头。

- AC-1:`themeCss()` 含 `  .board-cols { display: flex; flex-direction: column; align-items: stretch; }`
- AC-2:`themeCss()` 不含 `  .board-cols { display: flex; flex-direction: column; }`
- AC-3:`src/server/theme.ts` 的 SHA-256 为 `18a75f91ba09e83c429625cb308329e77dd4e0c54c3e6fe973a748a68285ce2a`(由 visual-v6.test.ts 改过的哈希覆盖)
- AC-4:除 3.2 节授权的一行外,其余已有测试不改、全部通过

## 5. 测试要求

- 单元测试:新增 `tests/server/board-mobile-orb.test.ts`,覆盖 AC-1、AC-2
- 授权修改的已有测试:`tests/server/visual-v6.test.ts` 只改 3.2 节那一行
- 评测集:不适用

## 6. 涉及文件与依赖

允许新增或修改的文件:

- `src/server/theme.ts`(只做 3.1 节一处改动)
- 测试:`tests/server/board-mobile-orb.test.ts`、`tests/server/visual-v6.test.ts`(只改 3.2 节一行)、`tests/helpers/**`

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`public/**`、`src/server/pages/**`、`src/server/handler.ts`、`src/server/copy.ts`、`src/schemas/**`、`src/pa/**`、`src/assistant/**`、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`

## 7. 非功能要求

- 改动约 20 行(含新测试)

## 8. 发布、回滚与线上核实判据

- 云端:Claude 用演示数据在 390×844 下截看板:Lumi 泡泡整个在屏幕内,位于问候和目标卡之间;`.lumi-field` 宽度大于 0;1280×820 看板与改前一致
- 回滚:revert 本 PR

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 仅触及允许的文件范围;回执完整

## 10. 开放问题

无
