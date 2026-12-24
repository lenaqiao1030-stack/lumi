let line: Promise<void> = Promise.resolve();

/** 拆一页网页、给一页做指纹都要占不少处理器：排成一队，一页做完让出一次，别的请求插得进来。几条追踪同时在查也共用这一队 */
export function nextPageTurn(): Promise<void> {
  line = line.then(() => new Promise((resolve) => setTimeout(resolve, 0)));
  return line;
}
