/** @jsxImportSource hono/jsx/dom */
// 「排班」頁：選擇崗位、日期範圍與時間上限，在瀏覽器 Web Worker 求解並預覽差異後寫回服事表。
import { useRef, useState } from 'hono/jsx/dom';
import type { CellPatch } from '../../../schedule/api-types';
import type { Table } from '../../../schedule/cells';
import type { Report } from '../../../schedule/check';
import { cellKey, label } from '../../../schedule/config';
import { type LinearModel, W_UNFILLED } from '../../../schedule/model';
import {
  type DateRange,
  type Prepared,
  type SolveJob,
  assignmentToTable,
  finishSolve,
  modelFor,
  prepareSolve,
  quarterRange,
} from '../../../schedule/pipeline';
import { errorMessage, useApi } from '../api';
import { ask, tell } from '../dialog';
import { onValue } from '../dom';
import { QuarterTabs, ScheduleGrid } from './grid';
import { ReportView } from './report';

export type SolveScope = 'year' | 'q1' | 'q2' | 'q3' | 'q4' | 'custom';

const SCOPES: readonly SolveScope[] = ['year', 'q1', 'q2', 'q3', 'q4', 'custom'];
const SCOPE_NAME: Record<SolveScope, string> = {
  year: '全年',
  q1: '第一季',
  q2: '第二季',
  q3: '第三季',
  q4: '第四季',
  custom: '自訂日期',
};

export interface SolveForm {
  roles: string[];
  keep: string[];
  time: number;
  /** 排哪段時間：全年、某一季，或自訂日期 */
  scope: SolveScope;
  from: string;
  to: string;
}

export interface SolveResult {
  job: SolveJob;
  report: Report;
  message: string;
  relaxed: boolean;
  proposal: Table;
  snapshot: Table;
  changes: CellPatch[];
}

export interface RunningSolve {
  status: 'running';
  phase: string;
  seconds: number;
  best: number | null;
  bound: number | null;
  found: number;
}

export type SolveState =
  | { status: 'idle' }
  | RunningSolve
  | { status: 'done'; result: SolveResult }
  | { status: 'error'; message: string };

export interface WorkerOutcome {
  status: string;
  values: Float64Array | null;
  objective: number | null;
  stopped: boolean;
  error?: string;
}

export interface SolveProgressPatch {
  seconds?: number;
  best?: number | null;
  bound?: number | null;
  foundDelta?: number;
}

/** 求解器執行介面（透過 DI 注入，預設使用瀏覽器 Web Worker，測試時可替換）。 */
export type SolveRunner = (
  model: LinearModel,
  timeLimit: number,
  onProgress: (patch: SolveProgressPatch) => void,
  onStopHandle: (stop: (() => void) | null) => void,
) => Promise<WorkerOutcome>;

const sameNames = (a: string[] = [], b: string[] = []) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

const toggle = (list: string[], v: string) =>
  list.includes(v) ? list.filter((x) => x !== v) : [...list, v];

export function defaultSolveForm(prep: Prepared): SolveForm {
  const roles = [...prep.cfg.roles.values()].filter((r) => !r.input).map((r) => r.name);
  return { roles, keep: [], time: 60, scope: 'year', from: '', to: '' };
}

export function rangeOf(year: number, f: SolveForm): DateRange {
  if (f.scope === 'year') return {};
  if (f.scope === 'custom') return { from: f.from || undefined, to: f.to || undefined };
  return quarterRange(year, Number(f.scope.slice(1)));
}

export function rangeText(r: DateRange): string {
  if (!r.from && !r.to) return '全年';
  return `${r.from ? label(r.from) : '年初'}～${r.to ? label(r.to) : '年底'}`;
}

/** 分數裡每一格空著扣 100,000，比「盡量」的規則重很多；先講還有幾格空著，比較好懂 */
export function scoreText(s: RunningSolve): string {
  if (!s.found || s.best === null) return '還在找第一個排法…';
  const empty = Math.floor(s.best / W_UNFILLED);
  const rest = s.best % W_UNFILLED;
  const head = `已找到 ${s.found} 個越來越好的排法。`;
  if (empty > 0) return head + `目前還有 ${empty} 格沒排到人，繼續找。`;
  return (
    head +
    `每一格都排到人了；「盡量」的規則扣分 ${rest}` +
    (s.bound !== null ? `（理論上最少 ${Math.max(0, s.bound)}）` : '') +
    '，越低越好。'
  );
}

/** 預設的瀏覽器 Web Worker 求解器實作。 */
export const runBrowserWorker: SolveRunner = (model, timeLimit, onProgress, onStopHandle) =>
  new Promise((resolve) => {
    const w = new Worker('/schedules/assets/solver.js', { type: 'module' });
    let last: Float64Array | null = null;
    let lastObj: number | null = null;
    const t0 = performance.now();
    const tick = setInterval(() => {
      onProgress({ seconds: (performance.now() - t0) / 1000 });
    }, 500);
    const done = (r: WorkerOutcome) => {
      clearInterval(tick);
      w.terminate();
      onStopHandle(null);
      resolve(r);
    };
    onStopHandle(() =>
      done({ status: last ? 'feasible' : 'none', values: last, objective: lastObj, stopped: true }),
    );
    w.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'improving') {
        last = m.values;
        lastObj = m.objective;
        onProgress({
          foundDelta: 1,
          best: m.objective,
          bound: m.progress.bound !== null ? Math.round(m.progress.bound) : undefined,
        });
      } else if (m.type === 'progress') {
        onProgress({
          bound: m.progress.bound !== null ? Math.round(m.progress.bound) : undefined,
          best: m.progress.best !== null ? Math.round(m.progress.best) : undefined,
        });
      } else if (m.type === 'done') {
        done({ ...m.outcome, stopped: false });
      } else if (m.type === 'error') {
        done({
          status: 'none',
          values: null,
          objective: null,
          stopped: false,
          error: `求解器出錯：${m.message}`,
        });
      }
    };
    w.onerror = (e) => {
      done({
        status: 'none',
        values: null,
        objective: null,
        stopped: false,
        error: `求解器載入失敗：${e.message}`,
      });
    };
    w.postMessage({ model, timeLimit });
  });

function buildSolveResult(args: {
  year: number;
  prep: Prepared;
  job: SolveJob;
  model: LinearModel;
  snapshot: Table;
  values: Float64Array;
  message: string;
  relaxed: boolean;
}): SolveResult {
  const { year, prep, job, model, snapshot, values, message, relaxed } = args;
  const header =
    `# ${year} 服事表排班結果\n\n- 這次排的崗位：${job.solveRoles.join('、')}\n- 這次排的日期：${rangeText(job.range)}（範圍外的格子照表上保留）\n- 保留表上已填的：${job.keepRoles.join('、')}\n- 結果：${message}` +
    (relaxed ? '；**有「一定要」的規則做不到，見下方 ❌**' : '') +
    '\n';
  const { assignment, report } = finishSolve(prep, job, model, values, header);
  const proposal = assignmentToTable(prep, assignment);
  const changes: CellPatch[] = [];
  for (const [, cell] of job.cells) {
    if (cell.locked !== null) continue;
    const k = cellKey(cell.service.date, cell.role);
    const to = proposal.get(k) ?? [];
    const from = snapshot.get(k) ?? [];
    if (!sameNames(to, from))
      changes.push({ date: cell.service.date, role: cell.role, names: to, expect: from });
  }
  return { job, report, message, relaxed, proposal, snapshot, changes };
}

/** 執行兩輪求解（先嚴格遵守硬規則，無解時自動放鬆重排）。可獨立單元測試。 */
export async function executeSolve(args: {
  year: number;
  prep: Prepared;
  job: SolveJob;
  snapshot: Table;
  timeLimit: number;
  runner: SolveRunner;
  onPhase: (phase: string, seconds: number) => void;
  onProgress: (patch: SolveProgressPatch) => void;
  onStopHandle: (stop: (() => void) | null) => void;
}): Promise<SolveState> {
  const { year, prep, job, snapshot, timeLimit, runner, onPhase, onProgress, onStopHandle } = args;
  let seconds = 0;
  let why = '';

  for (const relaxed of [false, true]) {
    const phase = relaxed ? '「一定要」的規則互相衝突，改成盡量做到，重新排班中' : '排班中';
    onPhase(phase, seconds);
    const model = modelFor(prep, job, relaxed);
    const r = await runner(
      model,
      timeLimit,
      (patch) => {
        if (patch.seconds !== undefined) seconds = patch.seconds;
        onProgress(patch);
      },
      onStopHandle,
    );
    if (r.error) return { status: 'error', message: r.error };
    if (r.values) {
      const quality =
        r.status === 'optimal'
          ? '最佳解'
          : r.stopped
            ? `按停止時最好的解（${seconds.toFixed(0)} 秒）`
            : `${timeLimit} 秒內找到的可行解`;
      const result = buildSolveResult({
        year,
        prep,
        job,
        model,
        snapshot,
        values: r.values,
        message: why + quality,
        relaxed,
      });
      return { status: 'done', result };
    }
    if (r.stopped) {
      return { status: 'error', message: '還沒找到任何解就停止了，請給它多一點時間' };
    }
    why =
      r.status !== 'infeasible'
        ? `${timeLimit} 秒內找不到全部做到的排法，改成盡量做到；`
        : '「一定要」的規則互相衝突，改成盡量做到；';
  }

  return { status: 'error', message: '排不出來，請看設定和警告訊息' };
}

export interface SolveViewProps {
  year: number;
  quarter: number;
  prep: Prepared;
  table: Table;
  initialForm: SolveForm;
  initialSolve: SolveState;
  runSolve?: SolveRunner;
  onQuarterChange: (q: number) => void;
  onFormChange: (form: SolveForm) => void;
  onSolveChange: (solve: SolveState) => void;
  onDownload: (name: string, content: BlobPart, type: string) => void;
  onWriteDone: (writtenCount: number) => Promise<void>;
  onFailWrite: (err: unknown) => Promise<void>;
}

export function SolveView(props: SolveViewProps) {
  const api = useApi();
  const { year, prep, table } = props;
  const runner = props.runSolve ?? runBrowserWorker;
  const [quarter, setQuarter] = useState(props.quarter);
  const [form, setFormState] = useState<SolveForm>(props.initialForm);
  const [solve, setSolveState] = useState<SolveState>(props.initialSolve);
  const stopRef = useRef<(() => void) | null>(null);

  const updateForm = (patch: Partial<SolveForm>) => {
    setFormState((cur) => {
      const next = { ...cur, ...patch };
      props.onFormChange(next);
      return next;
    });
  };

  const setSolve = (next: SolveState) => {
    setSolveState(next);
    props.onSolveChange(next);
  };

  const startSolve = async () => {
    let job: SolveJob;
    try {
      const range = rangeOf(year, form);
      if (range.from && range.to && range.from > range.to)
        throw new Error('開始日期要在結束日期之前');
      job = prepareSolve(prep, table, { roles: form.roles, keep: form.keep, range });
    } catch (e) {
      await tell(errorMessage(e));
      return;
    }

    const finalState = await executeSolve({
      year,
      prep,
      job,
      snapshot: new Map(table),
      timeLimit: form.time,
      runner,
      onPhase: (phase, seconds) =>
        setSolve({ status: 'running', phase, seconds, best: null, bound: null, found: 0 }),
      onProgress: (patch) =>
        setSolveState((cur) => {
          if (cur.status !== 'running') return cur;
          return {
            ...cur,
            seconds: patch.seconds ?? cur.seconds,
            best: patch.best !== undefined ? patch.best : cur.best,
            bound: patch.bound !== undefined ? patch.bound : cur.bound,
            found: cur.found + (patch.foundDelta ?? 0),
          };
        }),
      onStopHandle: (stop) => {
        stopRef.current = stop;
      },
    });
    setSolve(finalState);
  };

  const writeBack = async (r: SolveResult) => {
    if (!r.changes.length) {
      await tell('跟表上一樣，沒有要寫的');
      return;
    }
    const hard = r.report.hardFails;
    if (
      !(await ask(
        `要把 ${r.changes.length} 格寫進 ${year} 年的服事表嗎？${hard ? `\n\n注意：還有 ${hard} 條「一定要」的規則沒做到。` : ''}`,
        { ok: '寫進服事表' },
      ))
    ) {
      return;
    }
    try {
      await api.patchCells(year, {
        changes: r.changes,
        action: 'solve',
        report: r.report.markdown,
        summary: `排班寫回 ${r.changes.length} 格（${rangeText(r.job.range)}；${r.job.solveRoles.join('、')}）：${r.message}`,
      });
      setSolve({ status: 'idle' });
      await props.onWriteDone(r.changes.length);
    } catch (e) {
      await props.onFailWrite(e);
    }
  };

  const running = solve.status === 'running';
  const roles = [...prep.cfg.roles.values()].filter((r) => !r.input);

  return (
    <div>
      <div class="panel">
        <h3>這次要排哪些崗位</h3>
        <div class="checks">
          {roles.map((r) => (
            <label key={r.name}>
              <input
                type="checkbox"
                checked={form.roles.includes(r.name)}
                disabled={running}
                onChange={() => updateForm({ roles: toggle(form.roles, r.name) })}
              />
              {r.name}
            </label>
          ))}
        </div>

        <h3>排哪段時間</h3>
        <div class="checks">
          {SCOPES.map((k) => (
            <label key={k}>
              <input
                type="radio"
                name="solve-scope"
                checked={form.scope === k}
                disabled={running}
                onChange={() => updateForm({ scope: k })}
              />
              {SCOPE_NAME[k]}
            </label>
          ))}
        </div>
        {form.scope === 'custom' ? (
          <div class="checks">
            <label>
              從{' '}
              <input
                type="date"
                value={form.from}
                min={`${year}-01-01`}
                max={`${year}-12-31`}
                disabled={running}
                onChange={onValue((from) => updateForm({ from }))}
              />
            </label>
            <label>
              到{' '}
              <input
                type="date"
                value={form.to}
                min={`${year}-01-01`}
                max={`${year}-12-31`}
                disabled={running}
                onChange={onValue((to) => updateForm({ to }))}
              />
            </label>
          </div>
        ) : null}
        <p class="muted">
          範圍外的格子不會動，而且照樣算進每季次數、不連續等規則。例如只排第一季，第二到四季維持原樣。
        </p>

        <h3>範圍內表上已經填好的要不要保留</h3>
        <p class="muted">
          勾了就不動範圍內已填的格子，只排空格；沒勾的會在範圍內重排。手填崗位（領唱等）和這次不排的崗位一定保留。
        </p>
        <div class="checks">
          {form.roles.map((r) => (
            <label key={r}>
              <input
                type="checkbox"
                checked={form.keep.includes(r)}
                disabled={running}
                onChange={() => updateForm({ keep: toggle(form.keep, r) })}
              />
              {r}
            </label>
          ))}
        </div>

        <h3>最多算多久</h3>
        <select
          disabled={running}
          value={String(form.time)}
          onChange={onValue((v) => updateForm({ time: Number(v) }))}
        >
          {[30, 60, 120, 300].map((t) => (
            <option key={t} value={t} selected={form.time === t}>
              {t} 秒
            </option>
          ))}
        </select>
        <p class="muted">
          排班在你的瀏覽器裡算，不會上傳。一整年大約一分鐘；比較舊的電腦或手機會慢一點，可以隨時按停止。
        </p>
        <button
          class="primary"
          type="button"
          disabled={running || !form.roles.length}
          onClick={() => void startSolve()}
        >
          {running ? '排班中…' : '開始排班'}
        </button>
      </div>

      {solve.status === 'running' ? (
        <div id="solve-progress" class="panel">
          <p>
            <span class="spinner" />
            {` ${solve.phase}…已經 ${solve.seconds.toFixed(0)} 秒（最多 ${form.time} 秒）`}
          </p>
          <progress max={form.time} value={Math.min(solve.seconds, form.time)} />
          <p class="muted">{scoreText(solve)}</p>
          <button type="button" disabled={!solve.found} onClick={() => stopRef.current?.()}>
            停止，用目前最好的結果
          </button>
        </div>
      ) : null}

      {solve.status === 'error' ? <p class="bad">{solve.message}</p> : null}

      {solve.status === 'done' ? (
        <SolveResultPanel
          year={year}
          quarter={quarter}
          prep={prep}
          result={solve.result}
          onQuarterChange={(q) => {
            setQuarter(q);
            props.onQuarterChange(q);
          }}
          onWriteBack={() => writeBack(solve.result)}
          onDiscard={() => setSolve({ status: 'idle' })}
          onDownload={props.onDownload}
        />
      ) : null}
    </div>
  );
}

interface SolveResultPanelProps {
  year: number;
  quarter: number;
  prep: Prepared;
  result: SolveResult;
  onQuarterChange: (q: number) => void;
  onWriteBack: () => Promise<void>;
  onDiscard: () => void;
  onDownload: (name: string, content: BlobPart, type: string) => void;
}

function SolveResultPanel({
  year,
  quarter,
  prep,
  result: r,
  onQuarterChange,
  onWriteBack,
  onDiscard,
  onDownload,
}: SolveResultPanelProps) {
  const diff = new Map(
    r.changes.map((c) => [cellKey(c.date, c.role), { from: c.expect, to: c.names }]),
  );
  const merged: Table = new Map(r.snapshot);
  for (const c of r.changes) merged.set(cellKey(c.date, c.role), c.names);

  return (
    <div class="panel">
      <h2>排班結果（還沒寫進服事表）</h2>
      <p>
        {r.message}
        {r.relaxed ? <strong class="bad">；有「一定要」的規則做不到，見下方 ❌</strong> : null}
      </p>
      <p>跟表上比，有 {r.changes.length} 格不一樣（黃色）。</p>
      <div class="toolbar">
        <QuarterTabs quarter={quarter} onChange={onQuarterChange} />
        <span class="spacer" />
        <button
          class="primary"
          type="button"
          disabled={!r.changes.length}
          onClick={() => void onWriteBack()}
        >
          寫進服事表（{r.changes.length} 格）
        </button>
        <button class="ghost" type="button" onClick={onDiscard}>
          不要這個結果
        </button>
      </div>
      <ScheduleGrid prep={prep} q={quarter} table={merged} diff={diff} />
      <h3>逐條檢查</h3>
      <ReportView year={year} report={r.report} onDownload={onDownload} />
    </div>
  );
}
