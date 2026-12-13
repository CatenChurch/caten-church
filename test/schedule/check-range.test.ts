import { describe, expect, it } from 'vitest';
import type { Table } from '../../src/schedule/cells';
import { cellKey } from '../../src/schedule/config';
import { check, quarterRange } from '../../src/schedule/pipeline';
import { defaultCheckScope } from '../../src/schedule/range';
import { prepare } from './yaml-helper';

const YAML = `year: 2027
roles:
  - name: 司會
    pool: [甲, 乙]
  - name: 司獻
    pool: [丙, 丁]
unavailable:
  丙: ["2027-07-04"]
  丁: ["2027-07-04"]
rules:
  - id: r_quarter
    type: count
    text: 每季每人至少司獻一次
    role: 司獻
    people: [丙, 丁]
    per: quarter
    min: 1
    hard: true
  - id: r_year
    type: count
    text: 每年每人至少司會一次
    role: 司會
    people: [甲, 乙]
    per: year
    min: 1
    hard: true
  - id: r_same_week
    type: same_week_once
    text: 同週不兼任
    hard: true
  - id: r_no_consec
    type: no_consecutive
    text: 不連續兩週同崗位
    roles: [司會]
    hard: true
  - id: r_balance_person
    type: balance_person
    text: 每人各季平均
    per: quarter
    tolerance: 1
    hard: false
`;

describe('defaultCheckScope：依月份預設要檢查的季', () => {
  it('12/3/6/9 月分別對應隔年 Q1、當年 Q2、Q3、Q4', () => {
    expect(defaultCheckScope(2027, new Date('2026-12-13T12:00:00Z')).scope).toBe('q1');
    expect(defaultCheckScope(2027, new Date('2027-03-15T12:00:00Z')).scope).toBe('q2');
    expect(defaultCheckScope(2027, new Date('2027-06-15T12:00:00Z')).scope).toBe('q3');
    expect(defaultCheckScope(2027, new Date('2027-09-15T12:00:00Z')).scope).toBe('q4');
  });

  it('其他月份選最近要開始的那一季', () => {
    expect(defaultCheckScope(2027, new Date('2027-01-10T12:00:00Z')).scope).toBe('q2');
    expect(defaultCheckScope(2027, new Date('2027-02-20T12:00:00Z')).scope).toBe('q2');
    expect(defaultCheckScope(2027, new Date('2027-04-05T12:00:00Z')).scope).toBe('q3');
    expect(defaultCheckScope(2027, new Date('2027-05-20T12:00:00Z')).scope).toBe('q3');
    expect(defaultCheckScope(2027, new Date('2027-07-05T12:00:00Z')).scope).toBe('q4');
    expect(defaultCheckScope(2027, new Date('2027-08-20T12:00:00Z')).scope).toBe('q4');
    expect(defaultCheckScope(2028, new Date('2027-10-05T12:00:00Z')).scope).toBe('q1');
    expect(defaultCheckScope(2028, new Date('2027-11-20T12:00:00Z')).scope).toBe('q1');
  });

  it('歷史年度回傳全年，更未來的年度回傳第一季', () => {
    expect(defaultCheckScope(2026, new Date('2026-12-13T12:00:00Z')).scope).toBe('year');
    expect(defaultCheckScope(2028, new Date('2026-12-13T12:00:00Z')).scope).toBe('q1');
  });
});

describe('check() 範圍檢查', () => {
  const p = prepare(YAML);

  /** 只排好 Q1（交替排，完全符合 Q1 規則）；Q2–Q4 留空，但 Q3 的 7/4 刻意放 乙 司會 */
  function buildQ1OnlyTable(): Table {
    const t: Table = new Map();
    const q1 = p.services.filter((s) => s.date <= '2027-03-31');
    q1.forEach((s, i) => {
      // Q1 司會全排甲，乙改排在 Q3（測試「每年」規則看全年）
      t.set(cellKey(s.date, '司會'), [i % 2 === 0 ? '甲' : '甲']);
      t.set(cellKey(s.date, '司獻'), [i % 2 === 0 ? '丙' : '丁']);
    });
    // Q1 司會其實不應連週，改成交替排甲、乙，再另測全年規則
    q1.forEach((s, i) => {
      t.set(cellKey(s.date, '司會'), [i % 2 === 0 ? '甲' : '乙']);
    });
    return t;
  }

  it('只排 Q1 時，檢查 Q1 不會列出 Q2–Q4 缺人、警告或每季規則失敗', () => {
    const table = buildQ1OnlyTable();
    const full = check(p, table);
    const q1 = check(p, table, '', quarterRange(2027, 1));

    // 全年檢查會報 Q2–Q4 缺人與 7/4 無人可排警告
    expect(full.general.length).toBeGreaterThan(0);
    expect(full.warnings.some((w) => w.includes('7/4'))).toBe(true);
    expect(full.results.find((r) => r.rule.id === 'r_quarter')?.problems.length).toBeGreaterThan(0);

    // 只檢查 Q1：範圍外都不算
    expect(q1.general).toEqual([]);
    expect(q1.warnings).toEqual([]);
    expect(q1.results.find((r) => r.rule.id === 'r_quarter')?.problems).toEqual([]);
    expect(q1.results.find((r) => r.rule.id === 'r_balance_person')?.problems).toEqual([]);
    expect(q1.ok).toBe(true);
  });

  it('「每年」規則在選 Q1 時仍看全年', () => {
    const table = buildQ1OnlyTable();
    // 把 Q1 的 乙 全部改成 甲（故意讓 Q1 沒有 乙）
    for (const s of p.services.filter((x) => x.date <= '2027-03-31')) {
      table.set(cellKey(s.date, '司會'), ['甲']);
    }
    // 還沒在 Q3 排 乙 時，全年規則應報 乙 0 次
    const withoutYi = check(p, table, '', quarterRange(2027, 1));
    expect(withoutYi.results.find((r) => r.rule.id === 'r_year')?.problems).toEqual([
      '2027 乙 只有 0 次，至少要 1 次',
    ]);

    // 在 Q3 補上 乙，即使只檢查 Q1，全年規則也看得到 Q3 而通過
    table.set(cellKey('2027-07-11', '司會'), ['乙']);
    const withYiInQ3 = check(p, table, '', quarterRange(2027, 1));
    expect(withYiInQ3.results.find((r) => r.rule.id === 'r_year')?.problems).toEqual([]);
  });

  it('不連續規則會抓跨季交界，但忽略完全在範圍外的連週', () => {
    const table = buildQ1OnlyTable();
    const q1Svcs = p.services.filter((s) => s.date <= '2027-03-31');
    const q2Svcs = p.services.filter((s) => s.date >= '2027-04-01' && s.date <= '2027-06-30');
    const q3Svcs = p.services.filter((s) => s.date >= '2027-07-01' && s.date <= '2027-09-30');
    const lastQ1 = q1Svcs.at(-1)!;
    const firstQ2 = q2Svcs[0]!;
    // 跨季交界連週
    table.set(cellKey(lastQ1.date, '司會'), ['甲']);
    table.set(cellKey(firstQ2.date, '司會'), ['甲']);
    // 完全在 Q3 的連週
    table.set(cellKey(q3Svcs[0]!.date, '司會'), ['乙']);
    table.set(cellKey(q3Svcs[1]!.date, '司會'), ['乙']);

    const q2Report = check(p, table, '', quarterRange(2027, 2));
    const consec = q2Report.results.find((r) => r.rule.id === 'r_no_consec')?.problems ?? [];
    expect(consec).toHaveLength(1);
    expect(consec[0]).toContain('甲');
  });
});
