import type { AgentEvent } from "./events.js";

export interface EventSink {
  emit(event: AgentEvent): void;
}

export function createJsonlSink(write: (line: string) => void): EventSink {
  return {
    emit(event) {
      const line = `${JSON.stringify(event)}\n`;
      try {
        write(line);
      } catch {
        // AC-10: write 抛异常不得中断运行。
      }
    },
  };
}
