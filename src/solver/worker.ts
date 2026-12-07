// Web Worker：在背景用 HiGHS 排班，畫面不會卡住。
// 每找到更好的解就傳回主畫面；按「停止」時主畫面直接結束這個 Worker，用最後收到的解。
import loadHighs from 'highs';
import { solveModel } from './highs';
import type { LinearModel } from '../schedule/model';

const post = (msg: unknown, transfer: Transferable[] = []) =>
  (self as unknown as Worker).postMessage(msg, transfer);

self.onmessage = async (e: MessageEvent<{ model: LinearModel; timeLimit: number }>) => {
  try {
    const highs = await loadHighs({ locateFile: (f: string) => `/schedules/assets/${f}` });
    post({ type: 'started' });
    const out = solveModel(highs, e.data.model, {
      timeLimit: e.data.timeLimit,
      onImproving: (values, objective, progress) => {
        const copy = new Float64Array(values);
        post({ type: 'improving', values: copy, objective, progress }, [copy.buffer]);
      },
      onProgress: (progress) => post({ type: 'progress', progress }),
    });
    post({ type: 'done', outcome: out });
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
