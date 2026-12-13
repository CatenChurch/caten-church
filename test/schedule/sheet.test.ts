import { describe, expect, it } from 'vitest';
import { check } from '../../src/schedule/pipeline';
import { type SheetCell, prepareSheet, tableOf } from '../../src/schedule/sheet';

const YAML = `year: 2027
roles:
  - name: 司會
    pool: [甲, 乙]
fixed:
  1/3: {司會: 乙}
rules: []
`;

describe('服事表的格子', () => {
  it('設定檔的 fixed 一律換成服事表上的指定格子', () => {
    const cells: SheetCell[] = [{ date: '2027-01-10', role: '司會', names: ['甲'], locked: true }];
    const p = prepareSheet(YAML, cells);
    expect([...p.cfg.fixed]).toEqual([['2027-01-10|司會', ['甲']]]);
  });

  it('檢查看到的是格子上唯一的那一份', () => {
    const cells: SheetCell[] = [{ date: '2027-01-03', role: '司會', names: ['甲'], locked: true }];
    const rep = check(prepareSheet(YAML, cells), tableOf(cells));
    expect(rep.markdown).toContain('甲');
    expect(rep.markdown).not.toMatch(/1\/3[^\n]*乙/);
  });
});
