const BEFORE = "只有关联待办或目标的日期、时间被改了(比如截止提前、面试改期)才填 timeChange；新日期已经过去的不填。";

/** P-78 只动了两处：写改期的那一行（换回原来的），和格式里可以不写的 moreChanges（去掉） */
export const withoutMore = (text: string): string => text
  .replace(/关联待办或目标的日期、时间被改了（[^\n]*?都没有就不写 moreChanges。/g, BEFORE)
  .replace(/,(\\*")moreChanges\1:.*?(?=\},\1required\1:\[\1outcome\1)/g, "");
