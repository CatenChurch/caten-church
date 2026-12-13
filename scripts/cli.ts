// Node 版：拿來跟 Python 版比對或本機排班。
//   node dist/cli.mjs solve 設定.json --time 60 --out 結果/ [--relaxed]
//   node dist/cli.mjs check 設定.json --assignment assignment.json
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import loadHighs from 'highs';
import { prepareSolve, modelFor, finishSolve, check } from '../src/schedule/pipeline';
import { parseConfigJson } from '../src/schedule/api-types';
import { prepareForm } from '../src/schedule/sheet';
import { cellKey } from '../src/schedule/config';
import { sKey, type Table } from '../src/schedule/cells';
import { solveModel } from '../src/solver/highs';
import { report } from '../src/schedule/check';

const [cmd, cfgPath, ...rest] = process.argv.slice(2);
const arg = (k: string, d?: string) => {
  const i = rest.indexOf(k);
  return i >= 0 ? rest[i + 1] : d;
};
const { config, fixed } = parseConfigJson(readFileSync(cfgPath, 'utf8'));
const p = prepareForm(
  config,
  fixed.map((f) => ({ ...f, locked: true })),
);

if (cmd === 'solve') {
  const highs = await loadHighs();
  const job = prepareSolve(p, new Map());
  const time = Number(arg('--time', '60'));
  let header = '';
  let out: ReturnType<typeof finishSolve> | null = null;
  for (const relaxed of rest.includes('--relaxed') ? [true] : [false, true]) {
    const m = modelFor(p, job, relaxed);
    const t0 = Date.now();
    const r = solveModel(highs, m, { timeLimit: time });
    console.error(
      `relaxed=${relaxed} 變數 ${m.numCols}（x ${m.xvars.length}）限制 ${m.rowLower.length} → ${r.status} 目標 ${r.objective} ${((Date.now() - t0) / 1000).toFixed(1)} 秒`,
    );
    if (r.values) {
      out = finishSolve(p, job, m, r.values, header);
      break;
    }
    header = '（放寬）';
  }
  if (!out) {
    console.error('排不出來');
    process.exit(1);
  }
  const dir = arg('--out', 'out')!;
  mkdirSync(dir, { recursive: true });
  const rows = p.services.map((s) => ({
    date: s.date,
    label: `${+s.date.slice(5, 7)}/${+s.date.slice(8)}`,
    name: s.name,
    tags: s.tags,
    ...Object.fromEntries(s.roles.map((r) => [r, out!.assignment.get(sKey(s.idx, r)) ?? []])),
  }));
  writeFileSync(`${dir}/assignment.json`, JSON.stringify(rows, null, 1));
  writeFileSync(`${dir}/report.md`, out.report.markdown);
  console.log(out.report.markdown);
} else if (cmd === 'check' || cmd === 'report') {
  // check：跟 Python 的 check 指令一樣；report：跟 solve 排完後的報告一樣（格子照排班的方式算）
  const rows = JSON.parse(readFileSync(arg('--assignment')!, 'utf8'));
  const table: Table = new Map();
  for (const row of rows)
    for (const [k, v] of Object.entries(row)) {
      if (['date', 'label', 'name', 'tags'].includes(k)) continue;
      if ((v as string[]).length) table.set(cellKey(row.date, k), v as string[]);
    }
  if (cmd === 'check') process.stdout.write(check(p, table).markdown);
  else {
    const job = prepareSolve(p, new Map());
    const a = new Map<string, string[]>();
    for (const [k, c] of job.cells) a.set(k, table.get(cellKey(c.service.date, c.role)) ?? []);
    process.stdout.write(report(p.cfg, p.services, job.cells, a, job.warnings).markdown);
  }
}
