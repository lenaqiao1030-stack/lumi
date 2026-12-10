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
} as const;
