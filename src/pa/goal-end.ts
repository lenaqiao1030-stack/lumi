import { z } from "zod";

/** 对话里结束目标：「做完了」标成达成，「不做了」是结束。都先出确认卡，规则和在目标页点一样。 */

export type GoalEnd = "achieved" | "abandoned";

export const isGoalId = (id: string): boolean => id.startsWith("g_");

const DROPPED = /不(?:想|打算|准备)?再?(?:做|搞|弄|干|要|用|追|继续|坚持|考|学|减|练|跑|读|写|去)|[做考学减跑练]不[完到成动下]|坚持不[了下住]|[完达做办]不[成到了]|放弃|算了|作废|取消|没(?:必要|意义)/;
const REACHED = /达成|实现|完成|搞定|成功|拿下|[做办弄考学读写跑练减存][完好到成过]|[完成过到会]了|[考学减跑练读写]下来/;
/** 只说收尾，听不出做成没有 */
const VAGUE = /结束|先到这|到此|到这|收了|收尾|先放|暂停|停|没|未/;
const NOT_REACHED = /没有?[^，。；！？]{0,6}(?:达成|实现|完成|搞定|成功|[做办弄考学读写跑练减存][完好到成过下])|[完达做办]不[成到]了?|未(?:完成|达成|实现)/g;

/** 用户自己说清了是哪样；两样都说了是 both */
export function clearEnding(said: string): GoalEnd | "both" | null {
  const text = said.normalize("NFKC");
  const dropped = DROPPED.test(text);
  const reached = REACHED.test(text.replace(NOT_REACHED, " "));
  return dropped && reached ? "both" : dropped ? "abandoned" : reached ? "achieved" : null;
}

/** 用户说的是做成了还是不做了。模型听成做完、话里又没有不做的意思，就当达成，后面还有确认卡；只说「结束吧」是 null；picked：前一句已经说清、这句只是在挑是哪个 */
export function endingSaid(said: string, kind: "done" | "stop" | "delete", picked = false): GoalEnd | null {
  const byModel: GoalEnd = kind === "done" ? "achieved" : "abandoned";
  if (picked) return byModel;
  const how = clearEnding(said);
  if (how === "achieved" || how === "abandoned") return how;
  // 两样都说了，多半是在说两个目标，哪个是哪个听模型的。说删掉就是不要了
  return how === "both" || kind === "delete" || (kind === "done" && !VAGUE.test(said)) ? byModel : null;
}

/** 换成 said.ts 认得的说法，剩下的才是目标的名字 */
export function goalWords(said: string): string {
  return said.replace(/目标/g, "").replace(/放弃|不(?:想|打算|准备)?再?(?:做|搞|弄|继续|坚持)|结束|作废/g, "不要").replace(/达成|实现|做到|做成/g, "完成");
}

const goalEndSchema = z.object({
  how: z.enum(["achieved", "abandoned"]),
  items: z.array(z.object({ id: z.string(), title: z.string(), watches: z.array(z.string()), todos: z.array(z.string()) })).min(1),
  /** 点确认时已经不在进行中了 */
  gone: z.boolean().optional(),
});
export type GoalEndData = z.infer<typeof goalEndSchema>;

export function readGoalEndCard(data: unknown): GoalEndData | null {
  const parsed = goalEndSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}
