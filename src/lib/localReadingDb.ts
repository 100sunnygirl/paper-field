// 第 8 版起入库的三类阅读记录（阅读位置、「接下来读」、解析校正）的写入通道。
//
// 这三个模块原先同步读写 localStorage，组件也按同步接口调用。入库后保持同步接口：
// 文库打开时（repo.init）把三张表读进各模块的内存表，之后读走内存、写同时进内存
// 并按顺序排队写进 SQLite。文库还没打开时（纯组件测试、浏览器预览早期）仍走旧的
// localStorage 路径，行为与第 8 版之前一致。

import { getEngine, type BatchStep } from "./engine";
import { log } from "./logger";

let open = false;
let chain: Promise<void> = Promise.resolve();

/** repo.init 读完三张表之后调用：此后写入只进数据库。 */
export function markLocalReadingOpen(value = true): void {
  open = value;
}

export function localReadingOpen(): boolean {
  return open;
}

/** 按调用顺序写入数据库（一个 batch 一个事务）；失败只记日志，内存态保持。 */
export function writeLocalReading(steps: BatchStep[]): Promise<void> {
  if (!steps.length) return chain;
  chain = chain
    .then(async () => {
      const engine = await getEngine();
      await engine.batch(steps);
    })
    .catch((err) => {
      log.error("store", "阅读记录写入数据库失败", err);
    });
  return chain;
}

/** 测试用：等排队中的写入全部落库。 */
export function flushLocalReading(): Promise<void> {
  return chain;
}
