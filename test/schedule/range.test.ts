import { describe, expect, it } from 'vitest';
import { cellKey } from '../../src/schedule/config';
import type { Table } from '../../src/schedule/cells';
import { prepareSolve, quarterRange } from '../../src/schedule/pipeline';
import { prepare } from '../../src/schedule/yaml';

const YAML = `year: 2027
roles:
  - name: 司會
    pool: [甲, 乙]
  - name: 司琴
    pool: [琴一, 琴二]
rules: []
`;

describe('排班範圍：崗位 × 日期', () => {
  const p = prepare(YAML);
  const table: Table = new Map([
    [cellKey('2027-01-03', '司會'), ['甲']],
    [cellKey('2027-04-04', '司會'), ['乙']],
  ]);

  it('quarterRange 算出每一季的頭尾', () => {
    expect(quarterRange(2027, 1)).toEqual({ from: '2027-01-01', to: '2027-03-31' });
    expect(quarterRange(2027, 2)).toEqual({ from: '2027-04-01', to: '2027-06-30' });
    expect(quarterRange(2028, 1).to).toBe('2028-03-31');
    expect(quarterRange(2027, 4)).toEqual({ from: '2027-10-01', to: '2027-12-31' });
  });

  it('只排第一季：第一季的格子重排，其他季照表保留、空格不排', () => {
    const job = prepareSolve(p, table, { range: quarterRange(2027, 1) });
    const at = (date: string, role: string) =>
      [...job.cells.values()].find((c) => c.service.date === date && c.role === role);
    // 範圍內：沒勾保留，所以表上的甲也會重排
    expect(at('2027-01-03', '司會')?.locked).toBeNull();
    // 範圍外：表上有的鎖住、仍然算進規則
    expect(at('2027-04-04', '司會')?.locked).toEqual(['乙']);
    // 範圍外的空格不排
    expect(at('2027-04-11', '司會')).toBeUndefined();
    expect(
      [...job.cells.values()].every((c) => c.service.date <= '2027-03-31' || c.locked !== null),
    ).toBe(true);
  });

  it('沒給範圍就是全年', () => {
    const job = prepareSolve(p, table, {});
    expect(job.range).toEqual({});
    expect([...job.cells.values()].some((c) => c.service.date > '2027-12-01')).toBe(true);
  });
});
