// 照 tests/test_service_schedule.py 移植（試算表讀寫那兩條除外：網站的表存在 D1，不讀 sheet.json）。
// 測試只用假名字。
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, test } from 'vitest';
import loadHighs from 'highs';
import * as C from '../../src/schedule/config';
import { loadYaml } from '../../src/schedule/yaml';
import {
  type Assignment,
  type Table,
  buildCells,
  cellsForCheck,
  sKey,
} from '../../src/schedule/cells';
import { Checker, report } from '../../src/schedule/check';
import { buildModel, decode } from '../../src/schedule/model';
import { solveModel } from '../../src/solver/highs';

let highs: any;
beforeAll(async () => {
  highs = await loadHighs();
});

function base(rules: any[], extra: Record<string, unknown> = {}) {
  return C.fromDict({
    year: 2027,
    groups: { 執事: ['甲', '乙', '丙', '丁'], 長老: ['戊', '己'] },
    roles: [
      { name: '領唱', input: true },
      { name: '司會', pool: ['group:執事'] },
      { name: '司琴', pool: ['琴一', '琴二', '琴三'] },
      { name: '打鼓', pool: ['鼓一', '鼓二', '甲'] },
    ],
    rules,
    ...extra,
  });
}

function solve(
  cfg: C.Config,
  services: C.Service[],
  cells: ReturnType<typeof buildCells>['cells'],
  timeLimit = 10,
) {
  for (const relaxed of [false, true]) {
    const m = buildModel(cfg, services, cells, relaxed);
    const r = solveModel(highs, m, { timeLimit });
    if (r.values)
      return { status: relaxed ? 'RELAXED' : 'OK', assignment: decode(m, cells, r.values) };
  }
  return { status: 'FAILED', assignment: new Map() as Assignment };
}

function run(cfg: C.Config, nWeeks = 8) {
  const services = C.buildServices(cfg).slice(0, nWeeks);
  const { cells } = buildCells(cfg, services, new Map(cfg.fixed));
  const res = solve(cfg, services, cells);
  const { results, general } = new Checker(cfg, services, cells, res.assignment).run();
  return { services, cells, res, results, general };
}

function who(res: { assignment: Assignment }, services: C.Service[], lb: string, role: string) {
  const s = services.find((x) => C.serviceLabel(x) === lb)!;
  return res.assignment.get(sKey(s.idx, role)) ?? [];
}

function checkTable(cfg: C.Config, table: Table, nWeeks = 3) {
  const services = C.buildServices(cfg).slice(0, nWeeks);
  const { cells, assignment } = cellsForCheck(cfg, services, table);
  return new Checker(cfg, services, cells, assignment).run();
}

const K = (md: string, role: string) => C.cellKey(C.parseDate(md, 2027), role);

describe('設定', () => {
  test('parse_dates', () => {
    const d = C.parseDates(['1/3', 'Q1', '2027-07-01~2027-07-03', '12月'], 2027);
    expect(d.has('2027-01-03') && d.has('2027-03-31')).toBe(true);
    expect(d.has('2027-07-02') && d.has('2027-12-31')).toBe(true);
    expect(d.has('2027-04-01')).toBe(false);
  });

  test('主日和季末', () => {
    const s = C.buildServices(base([]));
    expect(s.length).toBe(52);
    expect(s[0].date).toBe('2027-01-03');
    expect(s.every((x) => C.weekday(x.date) === 6)).toBe(true);
    const last = C.lastSundayOfQuarter(s);
    expect(new Set([...last].map((i) => C.serviceLabel(s[i])))).toEqual(
      new Set(['3/28', '6/27', '9/26', '12/26']),
    );
  });

  test('不認得的規則', () => expect(() => base([{ type: 'whatever' }])).toThrow(/不認得/));
  test('跟人有關的 when 不能用 pool', () =>
    expect(() =>
      base([{ type: 'when', if: { role: '領唱', person: '唱A' }, pool: { 司琴: ['琴一'] } }]),
    ).toThrow(/跟人有關/));
  test('balance 只能盡量', () => {
    expect(base([{ type: 'balance_role' }]).rules[0].hard).toBe(false);
    expect(() => base([{ type: 'balance_person', hard: true }])).toThrow(/盡量/);
  });
});

describe('排班', () => {
  test('when require 跟著領唱', () => {
    const cfg = base(
      [
        {
          type: 'when',
          if: { role: '領唱', person: '唱A' },
          require: [{ role: '司琴', person: '琴二' }],
        },
      ],
      { fixed: { '1/3': { 領唱: '唱A' }, '1/17': { 領唱: '唱A' }, '1/10': { 領唱: '唱B' } } },
    );
    const { services, res, results, general } = run(cfg);
    expect(res.status).toBe('OK');
    expect(who(res, services, '1/3', '司琴')).toEqual(['琴二']);
    expect(who(res, services, '1/17', '司琴')).toEqual(['琴二']);
    expect(results[0].problems).toEqual([]);
    expect(general).toEqual([]);
  });

  test('節期的 forbid 和任何崗位', () => {
    const cfg = base(
      [{ type: 'when', if: { event: '聖餐' }, forbid: [{ role: '*', person: '甲' }] }],
      { events: { '1/10': '復活節/聖餐' } },
    );
    const { services, res, results } = run(cfg);
    const s = services.find((x) => C.serviceLabel(x) === '1/10')!;
    expect(s.tags).toEqual(['復活節', '聖餐']);
    for (const [k, v] of res.assignment)
      if (k.startsWith(`${s.idx}|`)) expect(v).not.toContain('甲');
    expect(results[0].problems).toEqual([]);
  });

  test('同一週不重複，允許的組合可以', () => {
    const rules = [{ type: 'same_week_once', allow_with: [['司會', '打鼓']] }];
    expect(run(base(rules)).results[0].problems).toEqual([]);
    const cfg2 = base([
      ...rules,
      {
        type: 'when',
        require: [
          { role: '打鼓', person: '甲' },
          { role: '司會', person: '甲' },
        ],
      },
    ]);
    const r = run(cfg2, 2);
    expect(r.res.status).toBe('OK');
    expect(who(r.res, r.services, '1/3', '司會')).toEqual(['甲']);
  });

  test('互相衝突時放寬', () => {
    const cfg = base([
      { type: 'same_week_once' },
      {
        type: 'when',
        require: [
          { role: '打鼓', person: '甲' },
          { role: '司會', person: '甲' },
        ],
      },
    ]);
    const r = run(cfg, 2);
    expect(r.res.status).toBe('RELAXED');
    expect(r.results.some((x) => x.problems.length)).toBe(true);
  });

  test('count 的 max 和 min', () => {
    const cfg = base([
      { type: 'count', role: '司琴', person: '琴一', per: 'quarter', max: 1 },
      { type: 'count', role: '司會', people: ['group:執事'], per: 'quarter', min: 2 },
    ]);
    const r = run(cfg, 13);
    expect(
      r.services.filter((s) => who(r.res, r.services, C.serviceLabel(s), '司琴').includes('琴一'))
        .length,
    ).toBeLessThanOrEqual(1);
    expect(r.results.every((x) => !x.problems.length)).toBe(true);
  });

  test('節期的 pool 和 blank', () => {
    const cfg = base(
      [
        { type: 'when', if: { event: '聖餐' }, pool: { 司會: ['group:長老'] } },
        { type: 'when', if: { event: '青少年主日' }, blank: ['司會'] },
      ],
      { events: { '1/10': '聖餐', '1/17': '青少年主日' } },
    );
    const r = run(cfg);
    expect(['戊', '己']).toContain(who(r.res, r.services, '1/10', '司會')[0]);
    expect(who(r.res, r.services, '1/17', '司會')).toEqual([]);
    expect(r.results.every((x) => !x.problems.length)).toBe(true);
    expect(r.general).toEqual([]);
  });

  test('fixed 的格子不動', () => {
    const cfg = base([{ type: 'when', forbid: [{ role: '司琴', person: '琴三' }], hard: false }], {
      fixed: { '1/3': { 司琴: '琴三' } },
    });
    const r = run(cfg);
    expect(who(r.res, r.services, '1/3', '司琴')).toEqual(['琴三']);
    expect(r.general.some((g) => g.includes('被改掉'))).toBe(false);
  });

  test('不能服事', () => {
    const cfg = base([], { unavailable: { 琴一: ['Q1'], 琴二: ['1/3'] } });
    const r = run(cfg);
    expect(who(r.res, r.services, '1/3', '司琴')).toEqual(['琴三']);
    expect(
      r.services.every((s) => !who(r.res, r.services, C.serviceLabel(s), '司琴').includes('琴一')),
    ).toBe(true);
  });

  test('pair_count 和 no_consecutive', () => {
    const cfg = base([
      {
        type: 'pair_count',
        per: 'quarter',
        min: 2,
        pair: [
          { role: '司琴', person: '琴一' },
          { role: '打鼓', person: '鼓二' },
        ],
      },
      { type: 'no_consecutive', hard: false },
    ]);
    const r = run(cfg, 13);
    expect(r.res.status).toBe('OK');
    expect(r.results.every((x) => !x.problems.length)).toBe(true);
  });

  test('只牽涉鎖住格子的規則，不會讓整次排班放寬', () => {
    const cfg = base(
      [
        { id: 'c', type: 'no_consecutive' },
        { id: 'f', type: 'when', forbid: [{ role: '司琴', person: '琴三' }] },
      ],
      { fixed: { '1/3': { 司琴: '琴一' }, '1/10': { 司琴: '琴一' } } },
    );
    const r = run(cfg, 4);
    expect(r.res.status).toBe('OK');
    expect(
      r.services.every((s) => !who(r.res, r.services, C.serviceLabel(s), '司琴').includes('琴三')),
    ).toBe(true);
    expect(r.results.find((x) => x.rule.id === 'c')!.problems).toEqual([]);
  });

  test('鎖住的格子擋住 min 時，其他 hard 規則照樣做到', () => {
    const fixed = Object.fromEntries(
      ['1/3', '1/10', '1/17', '1/24'].map((d) => [d, { 司琴: '琴一' }]),
    );
    const cfg = base(
      [
        { id: 'm', type: 'count', role: '司琴', person: '琴二', per: 'year', min: 1 },
        { id: 'f', type: 'when', forbid: [{ role: '打鼓', person: '鼓二' }] },
      ],
      { fixed },
    );
    const r = run(cfg, 4);
    expect(r.res.status).toBe('OK');
    expect(r.results.find((x) => x.rule.id === 'm')!.problems.length).toBeGreaterThan(0);
  });

  test('manual：可以人手填、程式不主動排', () => {
    const cfg = C.fromDict({
      year: 2027,
      groups: { 執事: ['甲', '乙', '丙', '丁'] },
      rules: [],
      roles: [
        { name: '領唱', input: true },
        { name: '司會', pool: ['group:執事'] },
        { name: '司琴', pool: ['琴一', '琴二'], manual: ['外聘'] },
        { name: '打鼓', pool: ['鼓一', '鼓二'] },
      ],
    });
    const r = run(cfg, 4);
    expect(
      r.services.every((s) => !who(r.res, r.services, C.serviceLabel(s), '司琴').includes('外聘')),
    ).toBe(true);
    const { general } = checkTable(cfg, new Map([[K('1/3', '司琴'), ['外聘']]]), 1);
    expect(general.some((g) => g.includes('外聘'))).toBe(false);
  });

  test('檢查把指定格子當成已填（表上沒存也不算缺）', () => {
    const cfg = base([], { fixed: { '1/3': { 司會: '甲' } } });
    const { general } = checkTable(cfg, new Map(), 1);
    expect(general.some((g) => g.includes('司會 還缺'))).toBe(false);
    expect(general.some((g) => g.includes('司琴 還缺'))).toBe(true);
  });

  test('範例設定第一季沒有 ❌', () => {
    const cfg = loadYaml(
      readFileSync(new URL('../../examples/範例設定.yaml', import.meta.url), 'utf8'),
    );
    cfg.rules = cfg.rules.filter((r) => r.id !== '司會2b'); // 只排第一季，「一年至少一次司會」不適用
    const services = C.buildServices(cfg).filter((s) => C.serviceQuarter(s) === 1);
    const { cells, warnings } = buildCells(cfg, services, new Map(cfg.fixed));
    const res = solve(cfg, services, cells, 30);
    expect(res.status).toBe('OK');
    const rep = report(cfg, services, cells, res.assignment, warnings);
    expect(rep.ok, rep.markdown).toBe(true);
    const s = services.find((x) => C.serviceLabel(x) === '3/28')!;
    const rule3 = cfg.rules.find((r) => r.id === '3')!;
    expect(res.assignment.get(sKey(s.idx, '司琴'))).toEqual([rule3.require[0].person]);
  }, 60_000);
});

describe('檢查現成的表', () => {
  test('抓得到手排的錯', () => {
    const cfg = base(
      [
        {
          type: 'when',
          if: { role: '領唱', person: '唱A' },
          require: [{ role: '司琴', person: '琴二' }],
        },
      ],
      { fixed: { '1/3': { 領唱: '唱A', 司琴: '琴一' } } },
    );
    const services = C.buildServices(cfg).slice(0, 1);
    const { cells } = buildCells(cfg, services, new Map(cfg.fixed));
    const a: Assignment = new Map([...cells].map(([k, c]) => [k, [...(c.locked ?? [])]]));
    const { results, general } = new Checker(cfg, services, cells, a).run();
    expect(results[0].problems[0]).toContain('琴二');
    expect(general.some((g) => g.includes('還缺'))).toBe(true);
  });

  test('連續兩週、不能服事、名單外', () => {
    const cfg = base([{ id: '1', type: 'no_consecutive' }], { unavailable: { 琴二: ['1/3'] } });
    const t: Table = new Map([
      [K('1/3', '司琴'), ['琴二']],
      [K('1/10', '司琴'), ['琴一']],
      [K('1/17', '司琴'), ['琴一']],
      [K('1/3', '打鼓'), ['丙']],
    ]);
    const { results, general } = checkTable(cfg, t);
    expect(results[0].problems.some((p) => p.includes('琴一') && p.includes('連續'))).toBe(true);
    expect(general.some((g) => g.includes('琴二') && g.includes('不能服事'))).toBe(true);
    expect(general.some((g) => g.includes('丙') && g.includes('不在可排名單'))).toBe(true);
  });

  test('設定檔的 fixed 優先', () => {
    const cfg = base([], { fixed: { '1/3': { 司琴: '琴三' } } });
    expect(
      checkTable(cfg, new Map([[K('1/3', '司琴'), ['琴一']]]), 1).general.some((g) =>
        g.includes('被改掉'),
      ),
    ).toBe(true);
  });

  test('動態規則讀得到 input 崗位', () => {
    const cfg = base([
      {
        type: 'when',
        if: { role: '領唱', person: '唱A' },
        require: [{ role: '司琴', person: '琴二' }],
      },
    ]);
    const { results } = checkTable(
      cfg,
      new Map([
        [K('1/3', '領唱'), ['唱A']],
        [K('1/3', '司琴'), ['琴一']],
      ]),
      1,
    );
    expect(results[0].problems.length).toBeGreaterThan(0);
  });

  test('pool 規則的違規只報一次', () => {
    const cfg = base([
      { id: 'p', type: 'when', if: { date: '1/3' }, pool: { 司會: ['group:長老'] } },
    ]);
    const { results, general } = checkTable(cfg, new Map([[K('1/3', '司會'), ['甲']]]), 1);
    expect(results[0].problems.length).toBeGreaterThan(0);
    expect(general.some((g) => g.includes('甲'))).toBe(false);
  });
});
