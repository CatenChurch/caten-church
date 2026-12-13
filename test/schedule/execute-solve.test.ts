// 測試排班頁純邏輯 executeSolve（透過 DI 注入假 SolveRunner，不需要瀏覽器或 Web Worker）。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { type SolveRunner, executeSolve } from '../../src/app/schedule/views/solve';
import { prepareSolve } from '../../src/schedule/pipeline';
import { prepare } from '../../src/schedule/yaml';

const sample = readFileSync(new URL('../../examples/範例設定.yaml', import.meta.url), 'utf8');

function setupJob() {
  const prep = prepare(sample);
  const table = new Map<string, string[]>();
  const job = prepareSolve(prep, table, {
    roles: ['司會'],
    range: { from: '2027-01-01', to: '2027-01-31' },
  });
  return { prep, table, job };
}

describe('executeSolve with injected SolveRunner', () => {
  it('returns done immediately on strict optimal solution', async () => {
    const { prep, table, job } = setupJob();
    const phases: string[] = [];
    let calls = 0;

    const runner: SolveRunner = async (model, _limit, onProgress, onStop) => {
      calls++;
      onStop(() => {});
      onProgress({ seconds: 1.2, foundDelta: 1, best: 0, bound: 0 });
      onStop(null);
      return {
        status: 'optimal',
        values: new Float64Array(model.numCols),
        objective: 0,
        stopped: false,
      };
    };

    const res = await executeSolve({
      year: 2027,
      prep,
      job,
      snapshot: table,
      timeLimit: 30,
      runner,
      onPhase: (p) => phases.push(p),
      onProgress: () => {},
      onStopHandle: () => {},
    });

    expect(calls).toBe(1);
    expect(phases).toEqual(['排班中']);
    expect(res.status).toBe('done');
    if (res.status === 'done') {
      expect(res.result.relaxed).toBe(false);
      expect(res.result.message).toBe('最佳解');
    }
  });

  it('falls back to relaxed solve when strict solve is infeasible', async () => {
    const { prep, table, job } = setupJob();
    const phases: string[] = [];
    let calls = 0;

    const runner: SolveRunner = async (model) => {
      calls++;
      if (calls === 1) {
        return { status: 'infeasible', values: null, objective: null, stopped: false };
      }
      return {
        status: 'feasible',
        values: new Float64Array(model.numCols),
        objective: 10,
        stopped: false,
      };
    };

    const res = await executeSolve({
      year: 2027,
      prep,
      job,
      snapshot: table,
      timeLimit: 60,
      runner,
      onPhase: (p) => phases.push(p),
      onProgress: () => {},
      onStopHandle: () => {},
    });

    expect(calls).toBe(2);
    expect(phases).toHaveLength(2);
    expect(res.status).toBe('done');
    if (res.status === 'done') {
      expect(res.result.relaxed).toBe(true);
      expect(res.result.message).toContain('互相衝突');
    }
  });

  it('returns error immediately on worker error or early stop without solution', async () => {
    const { prep, table, job } = setupJob();

    const errRes = await executeSolve({
      year: 2027,
      prep,
      job,
      snapshot: table,
      timeLimit: 30,
      runner: async () => ({
        status: 'none',
        values: null,
        objective: null,
        stopped: false,
        error: '求解器出錯：boom',
      }),
      onPhase: () => {},
      onProgress: () => {},
      onStopHandle: () => {},
    });
    expect(errRes).toEqual({ status: 'error', message: '求解器出錯：boom' });

    const stopRes = await executeSolve({
      year: 2027,
      prep,
      job,
      snapshot: table,
      timeLimit: 30,
      runner: async () => ({ status: 'none', values: null, objective: null, stopped: true }),
      onPhase: () => {},
      onProgress: () => {},
      onStopHandle: () => {},
    });
    expect(stopRes.status).toBe('error');
    if (stopRes.status === 'error') {
      expect(stopRes.message).toContain('還沒找到任何解就停止了');
    }
  });
});
