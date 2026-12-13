import { describe, expect, it } from 'vitest';
import { fromYaml } from '../../src/schedule/normalize';
import { check, prepare } from '../../src/schedule/pipeline';
import { type SheetCell, prepareForm, tableOf } from '../../src/schedule/sheet';

const YAML = `year: 2027
roles:
  - name: 司會
    pool: [甲, 乙]
unavailable: {乙: [Q2]}
rules: []
`;

describe('服事表的格子', () => {
  it('從表單格式和格子組出的設定，跟讀 YAML 一樣，fixed 來自鎖住的格子', () => {
    const cells: SheetCell[] = [{ date: '2027-01-10', role: '司會', names: ['甲'], locked: true }];
    const p = prepareForm(fromYaml(YAML), cells);
    const y = prepare(YAML);
    expect(p.services).toEqual(y.services);
    expect([...p.cfg.unavailable]).toEqual([...y.cfg.unavailable]);
    expect([...p.cfg.fixed]).toEqual([['2027-01-10|司會', ['甲']]]);
  });

  it('檢查看到的是格子上唯一的那一份', () => {
    const cells: SheetCell[] = [{ date: '2027-01-03', role: '司會', names: ['甲'], locked: true }];
    const rep = check(prepareForm(fromYaml(YAML), cells), tableOf(cells));
    expect(rep.markdown).toContain('甲');
  });
});
