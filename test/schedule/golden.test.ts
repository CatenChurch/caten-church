// 跟 Python 版逐字比對：tests/golden/ 的報告是 Python 版（caten-church-agent-plugins 的 plugin）產生的標準答案，
// 由 scripts/make-golden.mjs 產生。TS 版的檢查報告要一個字都不差。
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { check, prepareSolve } from '../../src/schedule/pipeline';
import { prepare } from '../../src/schedule/yaml';
import { cellKey } from '../../src/schedule/config';
import type { Table } from '../../src/schedule/cells';
import { report } from '../../src/schedule/check';

const dir = new URL('./golden/', import.meta.url);
const p = prepare(readFileSync(new URL('../../examples/範例設定.yaml', import.meta.url), 'utf8'));
const META = ['date', 'label', 'name', 'tags'];

function tableOf(file: string): Table {
  const t: Table = new Map();
  for (const row of JSON.parse(readFileSync(new URL(file, dir), 'utf8'))) {
    for (const [k, v] of Object.entries(row)) {
      if (!META.includes(k) && (v as string[]).length) t.set(cellKey(row.date, k), v as string[]);
    }
  }
  return t;
}

const ids = readdirSync(dir)
  .filter((f) => /^\d+\.json$/.test(f))
  .map((f) => f.replace('.json', ''));

describe('跟 Python 版的報告逐字相同', () => {
  it('有標準答案', () => expect(ids.length).toBeGreaterThan(0));
  for (const id of ids) {
    it(`${id} check`, () => {
      expect(check(p, tableOf(`${id}.json`)).markdown).toBe(
        readFileSync(new URL(`${id}.check.md`, dir), 'utf8'),
      );
    });
    it(`${id} 排班後的報告`, () => {
      const t = tableOf(`${id}.json`);
      const job = prepareSolve(p, new Map());
      const a = new Map<string, string[]>();
      for (const [k, c] of job.cells) a.set(k, t.get(cellKey(c.service.date, c.role)) ?? []);
      expect(report(p.cfg, p.services, job.cells, a, job.warnings).markdown).toBe(
        readFileSync(new URL(`${id}.report.md`, dir), 'utf8'),
      );
    });
  }
});
