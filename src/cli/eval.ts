import type { ModelClient } from "../agent/index.js";
import { runWriterEval } from "../eval/index.js";
import type { CliDeps } from "./run.js";

export async function runEval(input: {
  deps: CliDeps;
  model: ModelClient;
  secrets: readonly string[];
  userId: string;
  modelName: string;
}): Promise<number> {
  const { deps } = input;
  if (deps.readFile === undefined || deps.writeFile === undefined) {
    deps.stderr("配置错误: 缺少文件读写\n");
    return 2;
  }
  return runWriterEval({
    readFile: deps.readFile,
    writeFile: deps.writeFile,
    stdout: deps.stdout,
    stderr: deps.stderr,
    now: deps.now,
    model: input.model,
    signal: deps.signal,
    userId: input.userId,
    modelName: input.modelName,
    secrets: input.secrets,
  });
}
