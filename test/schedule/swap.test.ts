import { describe, expect, it } from 'vitest';
import { buildSwapPatch } from '../../src/app/schedule/views/swap';

describe('buildSwapPatch：工作台對調兩格', () => {
  it('產生同崗位兩格的對調 patch，並依日期先後排序', () => {
    const plan = buildSwapPatch(
      { date: '2027-01-17', role: '司會', names: ['乙'] },
      { date: '2027-01-03', role: '司會', names: ['甲'] },
    );
    expect(plan).not.toBeNull();
    expect(plan?.changes).toEqual([
      { date: '2027-01-03', role: '司會', names: ['乙'], expect: ['甲'] },
      { date: '2027-01-17', role: '司會', names: ['甲'], expect: ['乙'] },
    ]);
    expect(plan?.summary).toBe('對調 司會：1/3（甲）↔ 1/17（乙）');
    expect(plan?.confirmMessage).toContain('1/3：甲 → 乙');
    expect(plan?.confirmMessage).toContain('1/17：乙 → 甲');
    expect(plan?.flash).toBe('已對調 司會：1/3 ↔ 1/17');
  });

  it('支援一格有值、一格空白與多人對調', () => {
    const plan = buildSwapPatch(
      { date: '2027-02-07', role: '招待', names: ['甲', '乙'] },
      { date: '2027-02-14', role: '招待', names: [] },
    );
    expect(plan?.changes).toEqual([
      { date: '2027-02-07', role: '招待', names: [], expect: ['甲', '乙'] },
      { date: '2027-02-14', role: '招待', names: ['甲', '乙'], expect: [] },
    ]);
    expect(plan?.summary).toBe('對調 招待：2/7（甲、乙）↔ 2/14（空白）');
  });

  it('兩格內容相同時回傳 null', () => {
    expect(
      buildSwapPatch(
        { date: '2027-01-03', role: '司會', names: ['甲'] },
        { date: '2027-01-10', role: '司會', names: ['甲'] },
      ),
    ).toBeNull();
  });

  it('不同崗位或同一格時拋錯', () => {
    expect(() =>
      buildSwapPatch(
        { date: '2027-01-03', role: '司會', names: ['甲'] },
        { date: '2027-01-10', role: '司琴', names: ['乙'] },
      ),
    ).toThrow('只能對調同一個崗位');
    expect(() =>
      buildSwapPatch(
        { date: '2027-01-03', role: '司會', names: ['甲'] },
        { date: '2027-01-03', role: '司會', names: ['乙'] },
      ),
    ).toThrow('不能跟同一格對調');
  });
});
