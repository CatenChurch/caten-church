// 規則表單的欄位表要跟排班程式讀的欄位一致：範例設定的每一條規則，表單都要照顧得到（或原樣留在「其他寫法」），
// 而且只經過表單的讀寫不會改變排班結果。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fromYaml, toYaml } from '../../src/schedule/normalize';
import { loadYaml, RULE_TYPES } from '../../src/schedule/config';
import {
  RULE_FORMS,
  changeType,
  extraParams,
  getParam,
  setParam,
} from '../../src/schedule/rule-form';

const sample = readFileSync(new URL('../../examples/範例設定.yaml', import.meta.url), 'utf8');

describe('rule forms', () => {
  it('has a form for every rule type the solver knows', () => {
    expect(Object.keys(RULE_FORMS).sort()).toEqual([...RULE_TYPES].sort());
  });

  it('covers the sample rules; what it does not cover stays as extra', () => {
    const f = fromYaml(sample);
    const extras = f.rules
      .map((r) => [r.id, Object.keys(extraParams(r.type, r.params))] as const)
      .filter(([, ks]) => ks.length);
    expect(extras).toEqual([['兒童2', ['fill']]]);
  });

  it('rewriting every field through the form keeps the config the same', () => {
    const f = fromYaml(sample);
    for (const r of f.rules) {
      let p = { ...extraParams(r.type, r.params) };
      for (const field of RULE_FORMS[r.type]!) p = setParam(p, field, getParam(r.params, field));
      r.params = p;
    }
    // 表單把 count 的舊名字 person 存成 people；排班程式兩個都認（peopleOf），所以比對前先統一
    const want = loadYaml(toYaml(fromYaml(sample)));
    for (const r of want.rules)
      if (r.type === 'count' && 'person' in r) {
        r.people = r.person;
        delete r.person;
      }
    expect(loadYaml(toYaml(f))).toEqual(want);
  });

  it('setParam drops empty values and the old field name', () => {
    const field = { key: 'people', alias: 'person' };
    expect(setParam({ person: '甲', per: 'year' }, field, ['乙'])).toEqual({
      people: ['乙'],
      per: 'year',
    });
    expect(setParam({ people: ['乙'] }, field, [])).toEqual({});
    expect(setParam({ if: { event: '聖餐' } }, { key: 'if' }, { event: undefined })).toEqual({});
  });

  it('changing the type keeps shared fields and extras only', () => {
    expect(
      changeType(
        { role: '司會', people: ['甲'], per: 'year', max: 2, fill: { x: 1 } },
        'count',
        'max_load',
      ),
    ).toEqual({ people: ['甲'], per: 'year', max: 2, fill: { x: 1 } });
    expect(changeType({ if: { event: '聖餐' }, fill: { x: 1 } }, 'when', 'note')).toEqual({
      fill: { x: 1 },
    });
  });
});
