// 用 HiGHS（WebAssembly）解 model.ts 建出來的模型。瀏覽器的 Web Worker 和 Node 的比對腳本共用。
import type { LinearModel } from '../schedule/model';

// highs 套件的型別很大，這裡只描述用到的部分
type Highs = any;

export interface Progress {
  seconds: number;
  best: number | null; // 目前最好的目標值（越低越好）
  bound: number | null; // 證明過的下界
  gap: number | null;
}

export interface SolveOutcome {
  /** optimal：證明最佳；feasible：時間到或中斷時的最好解；infeasible：「一定要」的規則互相衝突；none：沒有解 */
  status: 'optimal' | 'feasible' | 'infeasible' | 'none';
  values: Float64Array | null;
  objective: number | null;
  seconds: number;
}

export function solveModel(
  highs: Highs,
  m: LinearModel,
  opts: {
    timeLimit: number;
    onImproving?: (values: Float64Array, objective: number, p: Progress) => void;
    onProgress?: (p: Progress) => void;
  },
): SolveOutcome {
  const model = highs.createModel();
  const t0 = Date.now();
  let lastBest: Float64Array | null = null;
  let lastLog = 0;
  try {
    model.passModel({
      numCols: m.numCols,
      numRows: m.rowLower.length,
      colCost: m.colCost,
      colLower: m.colLower,
      colUpper: m.colUpper,
      rowLower: m.rowLower.map((x) => (x === -Infinity ? -highs.infinity : x)),
      rowUpper: m.rowUpper.map((x) => (x === Infinity ? highs.infinity : x)),
      matrix: {
        format: 'csr',
        numRows: m.rowLower.length,
        numCols: m.numCols,
        starts: m.starts,
        indices: m.index,
        values: m.value,
      },
      integrality: m.integrality,
    });
    model.options.set({
      time_limit: opts.timeLimit,
      mip_rel_gap: 0,
      output_flag: false,
      random_seed: 1,
    });
    const cb = highs.constants.callbackType;
    const prog = (d: Record<string, number | undefined>): Progress => ({
      seconds: (Date.now() - t0) / 1000,
      best: finite(d.mip_primal_bound),
      bound: finite(d.mip_dual_bound),
      gap: finite(d.mip_gap),
    });
    const res = model.run({
      [cb.mipImprovingSolution](e: { data: Record<string, unknown> }) {
        const sol = e.data.mip_solution as Float64Array | undefined;
        if (!sol) return;
        lastBest = sol;
        opts.onImproving?.(
          sol,
          Math.round(Number(e.data.objective_function_value)),
          prog(e.data as Record<string, number>),
        );
      },
      [cb.mipLogging](e: { data: Record<string, number> }) {
        const now = Date.now();
        if (now - lastLog < 500) return;
        lastLog = now;
        opts.onProgress?.(prog(e.data));
      },
    });
    const st = res.modelStatus;
    const S = highs.constants.modelStatus;
    const seconds = (Date.now() - t0) / 1000;
    if (st === S.infeasible)
      return { status: 'infeasible', values: null, objective: null, seconds };
    let values: Float64Array | null = null;
    try {
      const sol = model.getSolution();
      values = sol.colValue ?? null;
    } catch {
      values = lastBest;
    }
    if (!values) return { status: 'none', values: null, objective: null, seconds };
    let obj = 0;
    for (let i = 0; i < m.numCols; i++) obj += (m.colCost[i] ?? 0) * (values[i] ?? 0);
    return {
      status: st === S.optimal ? 'optimal' : 'feasible',
      values,
      objective: Math.round(obj),
      seconds,
    };
  } finally {
    model.dispose();
  }
}

function finite(x: unknown): number | null {
  const n = Number(x);
  return Number.isFinite(n) && Math.abs(n) < 1e20 ? n : null;
}
