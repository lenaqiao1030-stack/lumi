import type { AgentEvent, RunStatus } from "../agent/index.js";

const STATUS_REASONS = {
  aborted: "已取消,以下是已有结果",
  max_turns: "达到最大轮数,以下是已有结果",
  max_tool_calls: "达到工具调用上限,以下是已有结果",
  budget_exhausted: "达到 token 预算,以下是已有结果",
  timeout: "运行超时,以下是已有结果",
  error: "运行出错,以下是已有结果",
} as const satisfies Record<Exclude<RunStatus, "completed">, string>;

const WRAPPED_REASONS = {
  max_turns: "达到最大轮数,以下是根据已有材料的回答",
  max_tool_calls: "达到工具调用上限,以下是根据已有材料的回答",
} as const satisfies Record<"max_turns" | "max_tool_calls", string>;

export function statusReason(status: RunStatus, wrappedUp = false): string | undefined {
  if (wrappedUp && (status === "max_turns" || status === "max_tool_calls")) {
    return WRAPPED_REASONS[status];
  }
  if (status === "completed") return undefined;
  return STATUS_REASONS[status];
}

export function formatEventLine(event: AgentEvent): string | undefined {
  switch (event.type) {
    case "turn_started":
      return `第 ${event.turn} 轮`;
    case "tool_call_started":
      if (event.name === "web_search") return `  正在搜索:${event.inputSummary}`;
      if (event.name === "web_fetch") return `  正在读:${event.inputSummary}`;
      return undefined;
    case "tool_call_finished":
      if (!event.ok) return `  失败:${event.name}`;
      return undefined;
    case "tool_call_denied":
      return `  被拒绝:${event.name},${event.reason}`;
    case "run_finished": {
      const seconds = (event.durationMs / 1000).toFixed(1);
      return `结束:${event.status},${event.turns} 轮,${event.toolCalls} 次工具,token 输入 ${event.usage.inputTokens} / 输出 ${event.usage.outputTokens},用时 ${seconds} 秒`;
    }
    case "wrap_up_started":
      return "收尾:不再调用工具,用已有材料作答";
    case "run_started":
    case "assistant_message":
    case "waiting_confirm":
      return undefined;
    default: {
      const unreachable: never = event;
      return unreachable;
    }
  }
}
