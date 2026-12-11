const WEEK = ["日", "一", "二", "三", "四", "五", "六"] as const;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function dateLabel(date: Date): string {
  return String(date.getMonth() + 1) + "月" + String(date.getDate()) + "日";
}

export function dateWeekLabel(date: Date): string {
  const week = WEEK[date.getDay()] ?? "";
  return dateLabel(date) + " 周" + week;
}

export function clock(time: Date): string {
  return pad(time.getHours()) + ":" + pad(time.getMinutes());
}

export function demoStamp(date: Date): string {
  return (
    String(date.getFullYear()) +
    "-" +
    pad(date.getMonth() + 1) +
    "-" +
    pad(date.getDate()) +
    " " +
    clock(date)
  );
}

export const COPY = {
  brand: "Lumi",
  navBoard: "看板",
  navWatches: "追踪",
  navAbout: "关于 Lumi",
  bubbleDefault1: "我是 Lumi，你的私人助理。",
  bubbleDefault2: "有事随时告诉我。",
  bubbleAbout: (label: string) => "关于「" + label + "」，",
  bubbleGoal: "关于这个目标，",
  bubbleAsk: "有事随时问我。",
  backBoard: "← 看板",
  chatTitle: "和 Lumi 说话",
  chatHello: "我是 Lumi，你的私人助理。有事随时告诉我。",
  boardTitle: "看板",
  newsTitle: "AI 早报",
  newsEmpty: "今天的早报还没生成。",
  newsFailed: "新闻生成失败",
  newsArchive: "往期 →",
  subscribeSummary: "+ 新建订阅",
  subscribeBody: "开发中，敬请期待",
  watchesTitle: "追踪",
  watchesHint: "Lumi 按时检索公开信息。更新记在对应的待办或目标里，影响你安排的会出现在看板「待确认」。",
  watchesEmpty: "还没有在追踪的事。",
  aboutTitle: "关于 Lumi",
  aboutYouTitle: "关于你",
  aboutYouHint: "你自己写的、长期不变的情况。Lumi 每次做事都会先看这里。",
  aboutYouEmpty: "还没有写。",
  memoryTitle: "记忆",
  memoryHint: "Lumi 从对话里记下的你的习惯和偏好，每条都经你确认。删掉就彻底忘掉。",
  memoryEmpty: "还没有记下什么。",
  memoryMeta: (label: string) => label + " 更新 · 来自对话",
  principlesTitle: "工作原则",
  principle1: "待办只由你添加；改日期、删除都要你确认",
  principle2: (count: number) => "没有新消息不打扰你；待确认的事每天最多 " + String(count) + " 件",
  principle3: "只读公开网页，每条信息都标来源",
  principle4: "不会替你发消息、下单或做决定；看不到你的邮件和日历",
  principle5: "只在你的电脑上运行",
  version: "版本 0.1",
  demoTitle: "演示工具",
  demoGenerate: "现在生成早报",
  demoRunning: (time: string) => "早报生成中，开始于 " + time,
  forbidden: "请求被拒绝",
  notFound: "没有这个页面",
  methodNotAllowed: "方法不被允许",
  cancel: "取消",
  undo: "撤销",
  hintLabel: "说明",
  dialogTitle: "测试",
  todoTitle: "待办",
  todoEmpty: "还没有待办。",
  todoAdd: "+ 添加待办",
  todoDoneSummary: (count: number) => "今天已完成 · " + String(count),
  todoEdit: "编辑待办",
  todoEditRepeat: "编辑重复待办",
  todoSave: "保存",
  todoConfirm: "确定",
  todoDelete: "删除",
  todoMoveUp: "上移",
  todoMoveDown: "下移",
  todoEditLink: "编辑",
  todoMore: "更多",
  todoMark: "○",
  todoMarked: "✓",
  todoMarkDone: (title: string) => "标记完成「" + title + "」",
  todoMarkUndone: (title: string) => "取消完成「" + title + "」",
  todoLumi: "Lumi 在帮这件事",
  todoFieldTitle: "标题",
  todoFieldDate: "日期",
  todoFieldTime: "时间（选填）",
  todoFieldRemind: "提醒",
  todoFieldGoal: "目标",
  todoFieldInterval: "间隔",
  todoFieldFrom: "从",
  todoFieldTo: "到",
  todoFieldDays: "哪几天",
  todoNoGoal: "不关联目标",
  todoRemindSameDay: "当天",
  todoRemindHour: "提前 1 小时",
  todoRemindPrevDay: "前一天",
  todoRemindNone: "不提醒",
  todoEvery30: "每 30 分钟",
  todoEvery60: "每 1 小时",
  todoEvery120: "每 2 小时",
  todoWeekdays: "工作日",
  todoEveryday: "每天",
  todoWeekends: "周末",
  todoAchieved: "今天已达成",
  todoRepeatOff: (when: string) => "今天不提醒 · " + when + " 开始",
  todoWeekTime: (week: string, time: string) => "周" + week + " " + time,
  todoRepeatCount: (count: number) => "每天提醒 " + String(count) + " 次，做满 " + String(count) + " 次即今天已达成。",
  todoDeleteTitle: (title: string) => "删除「" + title + "」？",
  todoDateTitle: (title: string) => "改日期 · " + title,
  todoTitleEmpty: "标题不能为空",
  todoTitleLong: "标题最多 60 个字",
  todoTimeNeedsDate: "填了时间就要填日期",
  todoDateBad: "日期不对",
  todoRange: "结束时间要晚于开始时间",
  todoBadForm: "表单已失效。",
  todoDetailTitle: (title: string) => title + " · 详情",
  todoDonePrefix: "已完成",
  todoWatchesStop: (count: number) => "这件事的 " + String(count) + " 项追踪会一起停止",
  todoMaterialOne: (title: string) => title + "也会删除。",
  todoMaterials: (count: number) => String(count) + " 份资料也会删除。",
  clock0800: "08:00",
  clock2000: "20:00",
  goalContextTitle: "Lumi 了解的情况",
  goalContextHint: "Lumi 对这个目标知道的背景，只来自你说过并确认过的话。",
  goalContextEmpty: "还没有。",
  goalContextField: "Lumi 了解的情况（一行一条）",
  goalEditTitle: "编辑目标",
  goalFieldTitle: "目标",
  goalFieldDeadline: "期限（选填）",
  goalAchieve: "标记达成",
  goalEnd: "结束目标",
  goalEndTitle: "结束这个目标？",
  goalAchievedTitle: "目标达成",
  goalStatDays: "用时",
  goalStatTodos: "完成的待办",
  goalStatMaterials: "Lumi 准备的资料",
  goalNew: "设新目标",
  goalClose: "关闭",
  goalTitleEmpty: "目标不能为空",
  goalTitleLong: "目标最多 40 个字",
  goalTodoTitle: "待办",
  goalDateTitle: (title: string) => "改日期 · " + title,
  goalEndedSummary: (count: number) => "已结束的目标 · " + String(count),
  goalDoneSummary: (count: number) => "已完成 · " + String(count),
  goalDetailTitle: (title: string) => title + " · 目标",
  goalDeadline: (label: string) => label + "前",
  goalAchievedOn: (label: string) => label + " 达成",
  goalEndedOn: (label: string) => label + " 结束",
  goalLine: (line: number, reason: string) => "第 " + String(line) + " 行：" + reason,
} as const;
