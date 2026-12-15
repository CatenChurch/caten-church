import { describe, expect, it } from 'vitest';
import { check } from '../../src/schedule/pipeline';
import { fromYaml, prepare } from './yaml-helper';
import { type SheetCell, calendarLabel, prepareForm, tableOf } from '../../src/schedule/sheet';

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

  it('行事曆列：特別聚會顯示名稱，加上行事曆裡同一天的節日', () => {
    const form = fromYaml(`year: 2027
roles:
  - name: 司會
    pool: [甲]
events: {2/6: 新春, 2/14: 聖餐}
extra_services:
  - {date: 2/6, name: 新春合併主日禮拜, roles: [司會]}
rules: []
`);
    const p = prepareForm(form, []);
    const at = (d: string) =>
      p.services.filter((s) => s.date === d).map((s) => calendarLabel(s, p.cfg.events));
    expect(at('2027-02-06')).toEqual(['新春合併主日禮拜／新春']);
    expect(at('2027-02-14')).toEqual(['聖餐']);
    expect(at('2027-02-07')).toEqual(['']);
  });
});
