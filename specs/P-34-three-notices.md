# P-34 三种通知方式:要你定的才冒泡泡,做好的安静放在看板上

- 状态:已冻结(G3)
- 风险等级:R1
- 派活方式:自动
- 对应设计章节:Lumi PRD v1 第 5.3 节、第 6 节(注意力与信任规则);specs/P-30-visual-v6.md(本 spec 已写全所需信息)
- 依赖的前置 spec:P-33
- 推荐模型:grok-4.7

## 1. 背景与目标

现在看板上「已备好」「建议清理」「待确认」都变成泡泡,用户分不出哪个急。本 spec 让看板和「知道什么时候该安静」这条产品原则一致:

| 方式 | 什么时候用 | 看板上的样子 |
| --- | --- | --- |
| 马上提醒 | 影响你的安排,需要你决定(time_change) | 泡泡,直接写「改到 12月23日 14:00」,旁边是「改日期」「保持不变」 |
| 放进看板 | 做好了但不急(ready、trim) | 一条安静的卡片,挂在那件待办或那个目标下面 |
| 不提醒 | 没有变化,或你已经回答过 | 没有动静,只进追踪记录(已符合,不改) |

已定的规则(写 spec 时确认):

- 速览、建议清理挂在对应待办的下面;清单没有对应待办,挂在目标下面
- 待确认区块移到目标和待办上面。最多 2 个泡泡,多出来的留在「Lumi 的建议」里当卡片,不会丢
- 泡泡只在刚出现时晃一次。鼠标靠近时泡泡不再躲开,方便点按钮
- 手机上泡泡旁不显示按钮,点开泡泡后在面板里操作;没选就关掉面板,这件事变成页面里的卡片
- 没有脚本时,待确认是看板最上面的卡片,全部按钮照常可用
- 什么时候追踪、什么算变化、每天最多几件、同一个改期只问一次,都不变

## 2. 范围

做:按 3.1 节应用 `specs/assets/P-34/change.diff`。Claude 已在云端写好并实测(桌面 1280×820、手机 390×844、关掉脚本)。

不做(明确写出):

- 改追踪、判断、名额、数据结构、模型调用
- 手机推送、邮件、系统通知
- 改 `specs/assets/P-30/`、`specs/assets/P-33/` 下的旧复制件(以测试里的新哈希为准)

## 3. 接口与数据结构

### 3.1 改动(原样应用,不要手写)

在仓库根目录执行:

```
git apply specs/assets/P-34/change.diff
```

预期:没有输出。不要重新格式化、不要顺手优化。`git apply` 报冲突时停下来,写进回执的「待确认问题」。

应用后这三个文件的 SHA-256 必须是:

| 文件 | SHA-256 |
| --- | --- |
| `src/server/theme.ts` | `03364b3c00430e635c483d13a2b96fe5df31e9edbd1f22b85c5e08898a7bc4f7` |
| `public/lumi.js` | `4d7131c99ebc1da82ae30a5b41b1001ff5d95fa0f2e652c0dcb919c5ab440d6a` |
| `src/demo/bar.ts` | `341747d1921016ba96f49f3755fb1f2d3a0c8265b8d72335d027d0ace6194bba` |

### 3.2 补丁里有什么

- `src/server/pages/board.ts`:`renderSuggestionSection` 只渲染 time_change,article 带 `data-title`、`data-moved`;新增 `renderAttachedCards`,返回「待办编号或目标编号 → 卡片 HTML」;看板顺序改为 提醒 → 待确认 → 目标 → 待办 → 早报
- `src/server/pages/todos.ts`、`src/server/pages/goals.ts`、`src/server/handler.ts`:把卡片放在对应行的后面(`li.board-card`)
- `src/server/copy.ts`:「放在泡泡里」改「放在看板上」;「已备好 · 速览」「已备好 · 清单」「改到 …」
- `src/server/theme.ts`:安静卡片、泡泡按钮的样式;只隐藏已变成泡泡的卡片
- `public/lumi.js`:只把待确认变成泡泡,泡泡旁加按钮,去掉每 11 秒一次的晃动,改两句自我介绍
- `src/demo/bar.ts`:演示步骤第 6、7 步的说法跟着改

### 3.3 已有测试的改动(授权,都已包含在补丁里)

- `tests/server/visual-v6.test.ts`:theme.ts、lumi.js 两个哈希;AC-8 的「放在泡泡里」改「放在看板上」
- `tests/server/board-mobile-orb.test.ts`:theme.ts 哈希
- `tests/demo/demo-site.test.ts`:bar.ts 哈希
- `tests/server/brief.test.ts` AC-15:「已备好 · Anthropic 面试」改「已备好 · 速览」
- `tests/server/goal-list.test.ts` AC-11:「已备好 · 拿到 AI 产品经理 offer」改「已备好 · 清单」

其余已有测试不得修改。

## 4. 验收标准

- AC-1:速览和建议清理挂在各自的待办行后面,不进「Lumi 的建议」;「查看」「改日期」「删除」「保留」都在
- AC-2:目标的清单挂在目标行后面,带「查看」
- AC-3:待确认在目标和待办上面,`data-moved` 为「改到 12月23日 14:00」,没有时间时为「改到 12月23日」;带「改日期」「保持不变」
- AC-4:`public/lumi.js` 只把带 `/keep` 表单的卡片变成泡泡,没有定时晃动,刚出现时晃一次
- AC-5:样式只隐藏已变成泡泡的卡片;小屏不显示泡泡旁的按钮
- AC-6:看板状态句、自我介绍、悬停介绍、演示第 6 步的文案与新规则一致

## 5. 测试要求

- 单元测试:`tests/server/three-notices.test.ts` 覆盖 AC-1 到 AC-6(已包含在补丁里)
- 授权修改的已有测试:见 3.3 节
- 评测集:不适用

## 6. 涉及文件与依赖

允许新增或修改的文件:

- `public/lumi.js`
- `src/demo/bar.ts`
- `src/server/copy.ts`
- `src/server/handler.ts`
- `src/server/pages/board.ts`
- `src/server/pages/goals.ts`
- `src/server/pages/todos.ts`
- `src/server/theme.ts`
- `tests/server/three-notices.test.ts`
- `tests/server/visual-v6.test.ts`
- `tests/server/board-mobile-orb.test.ts`
- `tests/server/brief.test.ts`
- `tests/server/goal-list.test.ts`
- `tests/demo/demo-site.test.ts`

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`src/pa/**`、`src/assistant/**`、`src/schemas/**`、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`

## 7. 非功能要求

- 改动约 450 行(含测试)
- 页面没有脚本时仍能完成全部操作;系统开了「减少动态效果」时泡泡不晃

## 8. 发布、回滚与线上核实判据

合并到 main 后 Vercel 自动部署。在 https://lumi-demo-six.vercel.app 走演示步骤:

- 面试时间变了:一个泡泡,不点开就知道改到什么时候;「改日期」「保持不变」能直接点
- 速览写好了:面试待办下面多一条「已备好 · 速览」,没有泡泡
- 官网更新但和面试无关:看板没有变化,追踪记录里能查到
- 选过「保持不变」又查到同一个时间:什么都不出现

回滚:revert 本 PR。

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 仅触及允许的文件范围;回执完整

## 10. 开放问题

无
