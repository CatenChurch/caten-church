import { describe, expect, it } from 'vitest';
import { check } from '../../src/schedule/pipeline';
import { fromYaml, prepare } from './yaml-helper';
import {
  type SheetCell,
  calendarLabel,
  noServiceConflicts,
  prepareForm,
  tableOf,
} from '../../src/schedule/sheet';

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

  it('不聚會的主日不產生聚會，同一天的特別聚會照樣有；JSON 來回一致', () => {
    const form = fromYaml(`year: 2027
roles:
  - name: 司會
    pool: [甲]
events: {2/7: 改到 2/6, 2/14: 聖餐}
no_service: [2/7, 2/21]
extra_services:
  - {date: 2/21, name: 特別聚會, roles: [司會]}
rules: []
`);
    expect(form.events).toEqual([
      { date: '2027-02-07', name: '改到 2/6', noService: true },
      { date: '2027-02-14', name: '聖餐', noService: false },
      { date: '2027-02-21', name: '', noService: true },
    ]);
    const p = prepareForm(form, []);
    const dates = p.services.map((s) => `${s.date}${s.extra ? '*' : ''}`);
    expect(dates).not.toContain('2027-02-07');
    expect(dates).toContain('2027-02-14');
    expect(dates).not.toContain('2027-02-21');
    expect(dates).toContain('2027-02-21*');
    expect(p.services.length).toBe(52 - 2 + 1);
    expect(
      noServiceConflicts(form, [
        { date: '2027-02-07', role: '司會', names: ['甲'] },
        { date: '2027-02-07', role: '司琴', names: [] },
        { date: '2027-02-14', role: '司會', names: ['甲'] },
      ]),
    ).toEqual(['2/7 司會']);
  });

  it('不聚會只能標在主日', () => {
    expect(() =>
      prepareForm(
        fromYaml(`year: 2027
roles: [{name: 司會, pool: [甲]}]
no_service: [2/6]
rules: []
`),
        [],
      ),
    ).toThrow('不是主日');
  });
});
