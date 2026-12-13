import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cellKey } from '../../src/schedule/config';
import type { Table } from '../../src/schedule/cells';
import {
  type FormConfig,
  coerceFixed,
  nextProposalId,
  validateForm,
} from '../../src/schedule/normalize';
import { check } from '../../src/schedule/pipeline';
import { fixedFromYaml, fromYaml, prepare, toYaml } from '../../src/schedule/yaml';

const exampleYaml = readFileSync(new URL('../../examples/範例設定.yaml', import.meta.url), 'utf8');
const golden = new URL('./golden/', import.meta.url);

function tableOf(file: string): Table {
  const t: Table = new Map();
  for (const row of JSON.parse(readFileSync(new URL(file, golden), 'utf8'))) {
    for (const [k, v] of Object.entries(row)) {
      if (!['date', 'label', 'name', 'tags'].includes(k) && (v as string[]).length)
        t.set(cellKey(row.date, k), v as string[]);
    }
  }
  return t;
}

describe('表單格式和 YAML 互轉', () => {
  const form = fromYaml(exampleYaml);
  const fixed = fixedFromYaml(exampleYaml);
  const again = toYaml(form, fixed);

  it('範例設定拆成表單後各區都有資料', () => {
    expect(form.year).toBe(2027);
    expect(form.groups.find((g) => g.name === '長老')?.members).toHaveLength(5);
    expect(form.roles.find((r) => r.name === '司獻')).toMatchObject({
      count: 3,
      pool: ['group:執事'],
    });
    expect(form.roles.find((r) => r.name === '領唱')?.input).toBe(true);
    expect(form.events.find((e) => e.date === '2027-03-28')?.name).toBe('復活節/聖餐');
    expect(fixed.find((c) => c.date === '2027-01-03')).toMatchObject({
      role: '領唱',
      names: ['余約拿'],
    });
    expect(form.extraServices[0]).toMatchObject({ date: '2027-12-31', needInput: ['領唱'] });
    expect(form.rules.length).toBeGreaterThan(20);
    expect(form.rules.every((r) => r.status === 'active')).toBe(true);
  });

  it('轉回 YAML 再拆一次，結果一樣', () => {
    expect(fromYaml(again)).toEqual(form);
    expect(fixedFromYaml(again)).toEqual(
      coerceFixed(
        fixed,
        2027,
        form.roles.map((r) => r.name),
      ),
    );
  });

  it('沒有指定格子時，產生的 YAML 不帶 fixed', () => {
    expect(toYaml(form)).not.toContain('fixed:');
  });

  it('轉回 YAML 後排班程式讀到的設定和聚會一樣', () => {
    const a = prepare(exampleYaml);
    const b = prepare(again);
    expect(b.services).toEqual(a.services);
    expect([...b.cfg.roles.values()]).toEqual([...a.cfg.roles.values()]);
    expect(b.cfg.rules).toEqual(a.cfg.rules);
    expect([...b.cfg.events]).toEqual([...a.cfg.events]);
    expect([...b.cfg.fixed]).toEqual([...a.cfg.fixed]);
  });

  it('轉回 YAML 後，標準答案的檢查報告一字不差', () => {
    const a = prepare(exampleYaml);
    const b = prepare(again);
    const ids = readdirSync(golden).filter((f) => /^\d+\.json$/.test(f));
    expect(ids.length).toBeGreaterThan(0);
    for (const f of ids) {
      const t = tableOf(f);
      expect(check(b, t).markdown).toBe(check(a, t).markdown);
    }
  });
});

describe('規則的狀態', () => {
  const base = fromYaml(exampleYaml);
  const withProposal = (status: 'pending' | 'disabled'): FormConfig => ({
    ...base,
    rules: [
      ...base.rules,
      {
        id: nextProposalId(base.rules),
        text: '王小明每月第一週不排司琴',
        type: 'note',
        hard: null,
        weight: null,
        status,
        params: {},
        proposedBy: 'someone@example.com',
      },
    ],
  });

  it('待處理和停用的規則留在設定檔裡，但排班不會用到', () => {
    for (const status of ['pending', 'disabled'] as const) {
      const f = withProposal(status);
      const cfg = validateForm(f);
      const text = toYaml(f);
      expect(text).toContain(`status: ${status}`);
      expect(cfg.rules).toHaveLength(prepare(exampleYaml).cfg.rules.length);
      expect(fromYaml(text).rules.at(-1)).toMatchObject({ id: '提1', status });
    }
  });

  it('停用一條會生效的規則，排班就不用它', () => {
    const f = fromYaml(exampleYaml);
    f.rules[1]!.status = 'disabled';
    const ids = validateForm(f).rules.map((r) => r.id);
    expect(ids).not.toContain(f.rules[1]!.id);
  });
});

describe('表單檢查', () => {
  it('特別聚會的時間存進設定檔，寫錯就擋下來', () => {
    const f = fromYaml(exampleYaml);
    f.extraServices = [
      {
        date: `${f.year}-12-31`,
        name: '年末禱告會',
        tags: [],
        roles: [f.roles[0]!.name],
        needInput: [],
        time: '19:30-21:00',
      },
    ];
    validateForm(f);
    const text = toYaml(f);
    expect(fromYaml(text).extraServices[0]!.time).toBe('19:30-21:00');
    expect(prepare(text).services.find((s) => s.extra)!.time).toBe('19:30-21:00');
    f.extraServices[0]!.time = '晚上';
    expect(() => validateForm(f)).toThrow('19:30-21:00');
  });

  it('擋下不存在的群組、崗位和重複的規則編號', () => {
    const f = fromYaml(exampleYaml);
    expect(() =>
      validateForm({
        ...f,
        roles: [...f.roles, { ...f.roles[1]!, name: '新崗位', pool: ['group:沒有'] }],
      }),
    ).toThrow('群組「沒有」不存在');
    const roles = f.roles.map((r) => r.name);
    expect(() =>
      coerceFixed([{ date: '2027-01-03', role: '吹號', names: ['甲'] }], 2027, roles),
    ).toThrow('崗位「吹號」不存在');
    expect(() =>
      coerceFixed(
        [
          { date: '1/3', role: '領唱', names: ['甲'] },
          { date: '2027-01-03', role: '領唱', names: ['乙'] },
        ],
        2027,
        roles,
      ),
    ).toThrow('重複');
    expect(() => validateForm({ ...f, rules: [...f.rules, f.rules[0]!] })).toThrow('重複');
  });

  it('規則寫法錯了，錯誤訊息跟排班程式一樣', () => {
    const f = fromYaml(exampleYaml);
    f.rules.push({
      id: 'x',
      text: '寫錯的',
      type: 'whenever',
      hard: null,
      weight: null,
      status: 'active',
      params: {},
      proposedBy: '',
    });
    expect(() => validateForm(f)).toThrow('不認得');
  });
});
