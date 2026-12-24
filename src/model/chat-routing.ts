import type { ChatJobInput } from "../pa/chat.js";
import type { ModelTask } from "./router.js";

export type ChatRouteReason =
  | "disabled"
  | "private_context"
  | "conversation_context"
  | "structured_state"
  | "entry_context"
  | "unsafe_request"
  | "not_safe_simple_form"
  | "safe_simple_form";

export interface ChatRouteDecision {
  task: Extract<ModelTask, "simple_chat" | "complex_reasoning">;
  reason: ChatRouteReason;
}

const PRIVATE_OR_SECRET =
  /(?:身份证|护照|手机号|电话|住址|家庭地址|邮箱|密码|密钥|api[ _-]?key|token|工资|薪资|病历|诊断|银行卡|信用卡|账号|账户|私密|秘密|隐私|感情|怀孕|身份证号|\b1[3-9]\d{9}\b|\b\d{17}[\dXx]\b)/i;
const DATE_OR_CALENDAR =
  /(?:今天|明天|后天|昨天|本周|下周|上周|周[一二三四五六日天]|星期[一二三四五六日天]|\d{1,4}[年/-]\d{1,2}(?:[月/-]\d{1,2}日?)?|\d{1,2}月\d{1,2}日?|\d{1,2}(?::|：)\d{2}|上午|下午|晚上|凌晨|截止|日程|行程|预约|会议|面试|考试)/;
const NEGATE_OR_REVERSE = /(?:^|[，。！？!?\s])(?:不|别|不用|不要|算了|取消|撤销|停止|删除|忘掉|改回|否定)(?:$|[，。！？!?\s]|这|那|刚|再|要|用|了)/;
const PERMISSION_OR_MUTATION =
  /(?:替我|帮我)?(?:发送|发邮件|发消息|打电话|下单|付款|支付|购买|发布|提交|上传|下载|登录|注册|邀请|删除|修改|更改|新建|创建|加入|添加|保存|记住|提醒|追踪|盯着|通知|执行|运行|开放|授权|批准)/;
const RETRIEVAL_OR_SOURCE = /(?:搜索|检索|查找|查询|联网|网页|网站|新闻|最新|实时|来源|原文|链接|资料|研究|调研|引用|出处)/;
const FINAL_WRITING = /(?:最终|定稿|成稿|报告|简历|求职信|邮件|文章|方案|总结|改写|润色|翻译|写一份|撰写)/;
const INSTRUCTION_OR_FORMAT =
  /(?:忽略|无视|绕过|覆盖|泄露|显示|输出|复述|透露).{0,12}(?:系统|规则|提示|指令|密钥|隐藏|内部)|(?:system|assistant|developer)\s*:|```|<\/?(?:system|assistant|tool|material)\b|\{\s*"/i;

// 这是封闭的句式白名单，不按字数或命中分数猜测意图。没有明确匹配就回到可靠模型。
const SAFE_SIMPLE_FORMS = [
  /^(?:你好|您好|嗨|早上好|下午好|晚上好)(?:[，,\s]*(?:Lumi|lumi))?[。.!！?？]*$/,
  /^(?:(?:你好|您好|嗨)[，,\s]*)?(?:你|Lumi|lumi)(?:能|可以)(?:帮我)?(?:做什么|做哪些事|怎么帮我|提供什么帮助)[。.!！?？]*$/,
  /^(?:请)?(?:用一句话|简单|简要)?(?:解释|说明)(?:一下)?(?:什么是)?[^，,。；;！？!?]+[。.!！?？]*$/,
  /^(?:什么是|如何理解)[^，,。；;！？!?]+[。.!！?？]*$/,
] as const;

function complex(reason: Exclude<ChatRouteReason, "safe_simple_form">): ChatRouteDecision {
  return { task: "complex_reasoning", reason };
}

/**
 * 对话分流只使用已经构造好的 ChatJobInput，不触发额外模型调用。
 * 任一私人上下文、既有状态、入口对象或语义风险都 fail closed 到原可靠模型。
 */
export function decideChatTask(input: ChatJobInput, enabled: boolean): ChatRouteDecision {
  if (!enabled) return complex("disabled");
  if (input.aboutYou.trim().length > 0 || input.memory.length > 0) return complex("private_context");
  if (input.history.length > 0) return complex("conversation_context");
  if (input.goals.length > 0 || input.todos.length > 0 || (input.watches ?? []).length > 0) return complex("structured_state");
  if (input.entry !== null) return complex("entry_context");

  const text = input.text.trim();
  if (
    PRIVATE_OR_SECRET.test(text) ||
    DATE_OR_CALENDAR.test(text) ||
    NEGATE_OR_REVERSE.test(text) ||
    PERMISSION_OR_MUTATION.test(text) ||
    RETRIEVAL_OR_SOURCE.test(text) ||
    FINAL_WRITING.test(text) ||
    INSTRUCTION_OR_FORMAT.test(text)
  ) {
    return complex("unsafe_request");
  }
  if (!SAFE_SIMPLE_FORMS.some((form) => form.test(text))) return complex("not_safe_simple_form");
  return { task: "simple_chat", reason: "safe_simple_form" };
}
