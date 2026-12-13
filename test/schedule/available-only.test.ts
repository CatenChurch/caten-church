import { describe, expect, it } from 'vitest';
import { fromDict } from '../../src/schedule/config';
import { fromYaml, toYaml } from '../../src/schedule/normalize';

const base = {
  year: 2027,
  roles: [{ name: '司琴', pool: ['琴一', '琴二'] }],
  rules: [],
};

describe('不能服事：只可以', () => {
  it('只寫可以的日期，這一年其他日子都不排', () => {
    const cfg = fromDict({ ...base, available_only: { 琴一: ['3/7', 'Q2'] } });
    const no = cfg.unavailable.get('琴一')!;
    expect(no.has('2027-03-07')).toBe(false);
    expect(no.has('2027-05-02')).toBe(false);
    expect(no.has('2027-03-14')).toBe(true);
    expect(no.has('2027-01-03')).toBe(true);
    expect(no.has('2027-12-26')).toBe(true);
    expect(cfg.unavailable.has('琴二')).toBe(false);
  });

  it('跟「不能」一起寫，兩邊不能的日子都不排', () => {
    const cfg = fromDict({
      ...base,
      available_only: { 琴一: ['Q2'] },
      unavailable: { 琴一: ['5/2'] },
    });
    const no = cfg.unavailable.get('琴一')!;
    expect(no.has('2027-05-02')).toBe(true);
    expect(no.has('2027-05-09')).toBe(false);
  });

  it('表單和 YAML 來回轉換保留「只可以」', () => {
    const yaml = `year: 2027
roles: [{name: 司琴, pool: [琴一]}]
unavailable: {琴一: [7/4]}
available_only: {琴一: [Q3]}
rules: []
`;
    const f = fromYaml(yaml);
    expect(f.unavailable).toEqual([
      { person: '琴一', when: '7/4', only: false, note: '' },
      { person: '琴一', when: 'Q3', only: true, note: '' },
    ]);
    expect(fromYaml(toYaml(f)).unavailable).toEqual(f.unavailable);
    expect(toYaml({ ...f, unavailable: [f.unavailable[0]!] })).not.toContain('available_only');
  });
});
