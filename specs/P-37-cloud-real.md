# P-37 线上真实版:邀请链接、每人一份数据、真实模型、额度保护

- 状态:已冻结(G3)
- 风险等级:R2
- 派活方式:自动
- 对应设计章节:用户 12-22 确认「真实可用的上线产品,Supabase 存数据,区分用户,发邀请链接就能体验」(本 spec 已写全所需信息)
- 依赖的前置 spec:P-36
- 推荐模型:grok-4.7

## 1. 背景与目标

线上现在只有演示版:预设回答、数据在内存里,Vercel 换实例就丢。本 spec 加一个常驻的线上服务,同一个网址:

- **没有邀请的人**:看演示站(和现在一样)
- **有邀请链接的人**:`/i/邀请码` → 说明页 → 点「开始使用」→ 自己的 Lumi,真实模型、真实搜索、真实早报

已定的规则:

- 不做注册。每个浏览器一份数据,用随机令牌的 cookie 认人;数据库只存令牌的哈希
- 每位访客单独跑一份产品代码(和本机版同一份 `runServe`),数据按访客分开存,互相看不到
- 数据先写内存,随后存进 Supabase;服务重启、休眠后读回来接着用
- 每人限说话句数(写在邀请码上),全站每天限模型用量;到了上限停止调用模型,已有内容照常能看
- 早报全站每天只真实生成一份,所有访客共用
- 30 天没打开自动删除,也可以随时自己删除
- 密钥没配齐时只开演示站,不报错

## 2. 范围

做:按 3.1 节应用 `specs/assets/P-37/change.diff`。Claude 已在云端写好:桌面和手机用浏览器走过「邀请 → 开始使用 → 说话 → 确认 → 查资料 → 看板 → 删除」;建表脚本在真实的 Supabase 项目上跑过,每个函数都验证过结果。

不做(明确写出):

- 邮箱注册、找回数据、换浏览器同步
- 访客不在线时的每天追踪(只在打开期间到点才查)
- 改产品页面、工作循环、提示词、schema
- 设置 Render、Supabase 和密钥(合并后由 Claude 和用户做)

## 3. 接口与数据结构

### 3.1 改动(原样应用,不要手写)

P-36 合并后的 main 上,在仓库根目录执行。分两步派活时:

- 先写测试的那一步只应用测试:`git apply --include='tests/*' specs/assets/P-37/change.diff`
- 实现的那一步应用其余部分:`git apply --exclude='tests/*' specs/assets/P-37/change.diff`

一次做完时直接 `git apply specs/assets/P-37/change.diff`。预期:没有输出。不要重新格式化、不要顺手优化。报冲突时停下来,写进回执的「待确认问题」。

### 3.2 补丁里有什么

- `supabase/migrations/0001_lumi_cloud.sql`:5 张表(邀请码、访客、访客数据、每天用量、共用早报),4 个函数。全部开启行级安全、不给公开角色任何权限,只有服务端密钥能用
- `src/cloud/db.ts`:数据库接口,Supabase 与内存两种实现
- `src/cloud/budget.ts`:每天用量上限,包住模型和搜索
- `src/cloud/reports.ts`:全站共用的早报
- `src/cloud/session.ts`:一位访客的 Lumi:读回数据、存改动、失败重试
- `src/cloud/http.ts`:邀请、认人、额度、删除、转给访客自己的 Lumi 或演示站
- `src/cloud/pages.ts`:说明页、提示页、左下角说明条
- `src/cloud/main.ts`:线上入口,`node dist/cloud/main.js`
- `src/cli/run.ts`、`src/cli/serve.ts`:`runServe` 允许传入共用早报;不传时行为不变

### 3.3 环境变量

`SUPABASE_URL`、`SUPABASE_SECRET_KEY`、`LUMI_LLM_API_KEY`、`LUMI_LLM_MODEL`、`LUMI_LLM_BASE_URL`、`LUMI_SEARCH_API_KEY`、`LUMI_SEARCH_BASE_URL`、`LUMI_DAILY_TOKENS`;可选 `LUMI_LLM_REASONING_EFFORT`(`low`、`high`、`max`;P-56 起 Kimi 不填按 `low`,别家不填就不传);`PORT` 由平台给。

## 4. 验收标准

- AC-1:没有邀请的人看到演示站
- AC-2:打开邀请链接只看到说明,点「开始使用」才占名额
- AC-3:邀请码不存在返回 404,名额满了返回 403,跨站提交返回 403
- AC-4:两位访客的数据互相看不到
- AC-5:服务重启后数据还在
- AC-6:句数用完后不再调用模型,页面照常能看
- AC-7:全站当天额度用完后不能再说话,也不扣这个人的句数
- AC-8:删除后数据没了、cookie 失效;只能从本站提交
- AC-9:演示时钟、快进和手动生成早报在真实版里不能用
- AC-10:数据库出错时返回 503 说明页,不进演示站,也不新建访客
- AC-11:存数据失败会重试,恢复后不丢
- AC-12:建表脚本对所有表开启行级安全,并收回公开角色的权限
- AC-13:数据库请求带密钥,条件值转义,结果按格式校验
- AC-14:停用或过期的邀请码不能用,已进来的访客也停用
- AC-15:数据库报错时错误里没有密钥和返回正文
- AC-16:用量到上限后不再调用模型和搜索,第二天恢复;重启后接着算
- AC-17:早报全站每天只生成一次,并放进每位访客的看板
- AC-18:打开就算来过,不只是说话才算

## 5. 测试要求

- 单元与集成测试:`tests/cloud/cloud-site.test.ts`、`tests/cloud/cloud-parts.test.ts`、`tests/helpers/cloud-harness.ts`(已包含在补丁里),不联网
- 授权修改的已有测试:无
- 评测集:不适用

## 6. 涉及文件与依赖

允许新增或修改的文件:

- `src/cloud/**`
- `src/cli/run.ts`
- `src/cli/serve.ts`
- `supabase/migrations/0001_lumi_cloud.sql`
- `tests/cloud/**`
- `tests/helpers/cloud-harness.ts`

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`src/pa/**`、`src/assistant/**`、`src/schemas/**`、`src/server/**`、`src/demo/**`、`public/**`、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`

## 7. 非功能要求

- 总行数约 1630 行,超过 1500 行门禁;都是原样应用的补丁,Claude 接受不拆分
- 日志不写访客说的话、令牌、邀请码和密钥

## 8. 发布、回滚与线上核实判据

合并后 Claude 在 Render 建免费的常驻服务,用户填密钥。线上核实:

- 没有邀请:演示站自动播放走完 8 步
- 有邀请:用真实模型走「说目标 → 说面试 → 确认 → 查到真实网页 → 看板」,看板有当天真实早报
- 两个浏览器互相看不到;重新部署后数据还在;删除后回到演示站

回滚:在 Render 重新部署上一个版本;Vercel 演示站不受影响。

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 仅触及允许的文件范围;回执完整

## 10. 开放问题

无
