# P-63 换了浏览器、到期或关掉时,找得到回来的路

- 状态:已冻结(G3)
- 风险等级:R1
- 对应设计章节:PRD 4.2(追踪)、4.4(对话)、5.2
- 依赖的前置 spec:P-39、P-43、P-49、P-53、P-58

## 1. 背景与目标

上线后的独立复测发现三件事:恢复码存了没处填;邀请到期、停用或真实版关掉时,用过的人会掉进演示,以为自己的东西没了;搜索坏了却说「暂时没有新消息」。这一批改掉。

## 2. 范围

做:

- 恢复码:写清怎么用;邀请页和名额用完的页给「用恢复码继续」;「关于 Lumi」里能再拿一份,旧的失效。
- 到期、停用、关着:各有说明,写明内容还在,能看演示、能删数据;状态码照实。
- 搜索全失败或一个网页都没读到:记为没查成,不叫模型写结论。检查、事前资料、目标清单一样。
- 凭恢复码删除走单独的路径,只删恢复码对应的那一份,永远先确认。
- 口令认不出来的浏览器写明已经退出;浏览器里正有一份能用的,恢复页提醒会换掉。
- 改待办的卡片,日期写成月日。

不做(明确写出):

- 不改数据库的表和函数;不改演示的步骤;不改额度和记账。
- 不给真实版补目标清单(P-53 已写明不做),所以真实版的目标页不写「晚点再查」。

## 3. 接口与数据结构

```ts
type InviteState = "open" | "expired" | "disabled";
interface CloudAccess {
  invite(code: string): Promise<InviteState | null>;
  byToken(tokenHash: string): Promise<{ id: string; state: InviteState } | null>;
  byRecovery(recoveryHash: string): Promise<{ id: string; state: InviteState } | null>;
  remove(visitorId: string): Promise<void>;
}
```

- 只读查询加上已有的删除,放在新文件 `src/cloud/access.ts`,`db.ts` 不动。
- `CloudOptions.access` 可选;不传时和以前一样。
- `createClosedHandler({ access, demo })`:真实版没开时用;数据库没配置时没有这一层,直接是演示。
- 新路径:`GET /see-demo` 记一小时 cookie 后回首页看演示;`POST /recovery-code` 换新的恢复码;`POST /recover/delete` 凭恢复码删除,在认 cookie 之前处理,带 `sure=1` 才真的删。
- `POST /my-data/delete` 只删浏览器里现在这份;带着恢复码的请求一律拒绝(400)。
- 状态码:到期 410,停用 403,关着 503,已经退出 403,不认识的邀请 404。

## 4. 验收标准

- AC-1:恢复码页写明怎么用;邀请页主按钮仍是「开始使用」,旁边有「用恢复码继续」;换浏览器后内容都在。
- AC-2:名额用完时,先说已经在别的浏览器里用过了,给恢复入口,再说找发链接的人。
- AC-3:「关于 Lumi」里能再拿一份恢复码,旧的失效;跨站提交无效。
- AC-4:用过的人在到期、停用后看到原因、内容还在、两个出口,状态码照实;重开邀请链接会回到说明。
- AC-5:到期、停用后能删,确实删掉;跨站提交不删;邀请还能用时不能凭恢复码走这条路删。
- AC-6:没用过的人打开到期、停用的邀请,看到原因和「看演示」;不认识的邀请 404。
- AC-7:关着时,用过的人、邀请链接、恢复页都有说明;没用过的人照旧看演示;数据库没配置时行为不变。
- AC-8:查询分得出能用、到期、停用、撤回和没有,且只读。
- AC-9:搜索全失败或没读到网页时算没查成,不叫模型写结论;查成了、没有新消息,照旧。
- AC-10:追踪和事前资料写「没查成,晚点再查」;目标页只有本地版写,待办日期过了也不写。
- AC-11:改待办的卡片上日期写成月日。
- AC-12:浏览器里已经有另一份时(能用或已到期),凭恢复码只删恢复码那一份,先确认;现在这份和它的 cookie 不动,删完给「回到看板」。
- AC-13:口令认不出来时写明「这个浏览器已经退出」,给恢复入口和演示,不返回 200;打开邀请链接照旧能领取。
- AC-14:浏览器里正有一份能用的,恢复页写明会换掉;没有时不写。

## 5. 测试要求

- 单元测试(禁止真实模型与网络):`tests/cloud/find-your-way-back.test.ts`、`tests/assistant/nothing-found.test.ts`、`tests/server/chat-more.test.ts`、`tests/server/small-fixes.test.ts`。
- 集成测试:真实浏览器在电脑和手机尺寸各走一遍;复测脚本的发现 7、9、10 不再出现。
- 评测集指标:不适用。

## 6. 涉及文件与依赖

允许新增或修改的文件:`src/cloud/{access,ended,web,http,pages}.ts`、`src/cloud/main.ts`(只接线)、`src/assistant/harness/researcher.ts`、`src/pa/watch-view.ts`、`src/server/{copy,handler}.ts`、`src/server/pages/{about,chat,goals,todos}.ts`、对应测试。

允许新增的依赖:无。

明确禁止修改的文件:`src/cloud/{budget,quota,fast-chat,round,session,patient-fetch,db}.ts`、`src/billing/`、`supabase/`、`src/demo/`。

## 7. 非功能要求

- 只有口令对不上能用的访客时才多查一次数据库,平时打开页面不变慢。
- 日志不含邀请码、恢复码和正文。
- 没查成的那次少叫一次模型；网页一直打不开的追踪，一天最多多试一次。

## 8. 发布、回滚与线上核实判据

- 不用改环境变量和数据库;回滚只要退回上一个版本。
- 核实:关着时打开邀请链接是 503 说明页,没有邀请的人打开首页仍是演示。

## 9. 完成定义

- 所有 AC 有对应测试或浏览器检查且通过
- pnpm lint、typecheck、test 通过
- 仅触及允许的文件范围,回执完整

## 10. 开放问题

无
