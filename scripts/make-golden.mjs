// 產生 tests/golden/：拿 Python 版（caten-church-agent-plugins 的 plugin）當標準答案，
// 把 tests/golden/base.json 隨機亂改（換人、清空、塞名單外的人、重複排）成 n 張表，
// 每張存下 Python 版的 check 報告和 report（排班後的報告）。tests/golden.test.ts 要求 TS 版逐字相同。
// 只有改了檢查邏輯、要重新對齊 Python 版時才需要重跑：
//   node scripts/make-golden.mjs <plugin 資料夾，例如 ../caten-church-agent-plugins/plugins/service-schedule> [張數]
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const [pluginDir, n = '15'] = process.argv.slice(2);
if (!pluginDir) {
  console.error('用法：node scripts/make-golden.mjs <plugin 資料夾> [張數]');
  process.exit(1);
}
const cfg = 'examples/範例設定.yaml';
const rows = JSON.parse(readFileSync('tests/golden/base.json', 'utf8'));
const META = ['date', 'label', 'name', 'tags'];
let seed = 12345;
const rnd = (k) => {
  seed = (seed * 1103515245 + 12345) % 2 ** 31;
  return seed % k;
};
const people = [
  ...new Set(
    rows.flatMap((r) =>
      Object.entries(r)
        .filter(([k]) => !META.includes(k))
        .flatMap(([, v]) => v),
    ),
  ),
];
people.push('名單外的人');

const py = (mode, file) =>
  execFileSync(
    'uv',
    [
      'run',
      '-q',
      '--project',
      resolve(pluginDir),
      'python',
      'scripts/py_report.py',
      mode,
      cfg,
      file,
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, PLUGIN_DIR: resolve(pluginDir), PYTHONIOENCODING: 'utf-8' },
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  ).replace(/\r\n/g, '\n');

for (let t = 0; t < +n; t++) {
  const m = structuredClone(rows);
  for (let k = 0; k < 5 + rnd(40); k++) {
    const row = m[rnd(m.length)];
    const roles = Object.keys(row).filter((x) => !META.includes(x));
    const role = roles[rnd(roles.length)];
    const op = rnd(4);
    if (op === 0) row[role] = [];
    else if (op === 1) row[role] = [people[rnd(people.length)]];
    else if (op === 2) row[role] = [...row[role], people[rnd(people.length)]];
    else {
      const other = m[rnd(m.length)];
      if (other[role]) row[role] = [...other[role]];
    }
  }
  const id = String(t).padStart(2, '0');
  const f = `tests/golden/${id}.json`;
  writeFileSync(f, JSON.stringify(m, null, 1) + '\n');
  writeFileSync(`tests/golden/${id}.check.md`, py('check', f));
  writeFileSync(`tests/golden/${id}.report.md`, py('solve', f));
  console.log(`${id} 完成`);
}
