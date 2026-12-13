// 測試前後端共用 API 型別的執行期 parser 與 DI 注入假 requester 的 ScheduleApi。
import { describe, expect, it } from 'vitest';
import { createScheduleApi } from '../../src/app/schedule/api';
import {
  parseCalendarStatus,
  parseChanges,
  parseConfigJson,
  parseMe,
  parseMembers,
  parseRuleCreated,
  parseYearData,
  parseYears,
} from '../../src/schedule/api-types';

describe('schedule API boundary parsers', () => {
  it('parses /me and defaults unknown role to scheduler', () => {
    expect(parseMe({ email: 'a@b.com', name: '王小明', role: 'admin' })).toEqual({
      email: 'a@b.com',
      name: '王小明',
      role: 'admin',
    });
    expect(parseMe({ email: 'c@d.com', role: 'other' })).toEqual({
      email: 'c@d.com',
      name: '',
      role: 'scheduler',
    });
    expect(() => parseMe(null)).toThrow();
  });

  it('parses /years and rejects non-array or non-numeric year', () => {
    expect(parseYears([{ year: 2027 }, { year: 2026 }])).toEqual([{ year: 2027 }, { year: 2026 }]);
    expect(() => parseYears('bad')).toThrow();
    expect(() => parseYears([{ year: '2027' }])).toThrow();
  });

  it('parses /years/:year and validates config JSON bundle', () => {
    const raw = {
      year: 2027,
      config: {
        year: 2027,
        groups: [],
        roles: [],
        events: [],
        unavailable: [],
        extraServices: [],
        rules: [],
      },
      version: 3,
      updatedAt: '2026-12-13T00:00:00Z',
      updatedBy: null,
      cells: [
        {
          date: '2027-01-03',
          role: '司會',
          names: ['甲', 123],
          locked: 1,
          updated_at: '2026-12-13T00:00:00Z',
          updated_by: 'admin@test',
        },
      ],
    };
    const parsed = parseYearData(raw);
    expect(parsed.year).toBe(2027);
    expect(parsed.config.year).toBe(2027);
    expect(parsed.cells[0]).toEqual({
      date: '2027-01-03',
      role: '司會',
      names: ['甲'],
      locked: true,
      updated_at: '2026-12-13T00:00:00Z',
      updated_by: 'admin@test',
    });

    expect(() => parseYearData({ ...raw, config: { invalid: true } })).toThrow();
    expect(parseConfigJson(JSON.stringify(raw.config))).toEqual({
      config: raw.config,
      fixed: [],
    });
    expect(() => parseConfigJson('{not json')).toThrow('合法的 JSON');
  });

  it('parses members, changes, calendar status, and rule creation', () => {
    expect(
      parseMembers([
        { email: 'a@b.com', name: '甲', role: 'scheduler', invited_by: null, created_at: 't' },
      ]),
    ).toHaveLength(1);
    expect(
      parseChanges([{ id: 1, at: 't', who: '甲', action: 'cells', summary: 's', detail: '' }]),
    ).toHaveLength(1);
    expect(
      parseCalendarStatus({
        enabled: true,
        account: 'church@gmail.com',
        syncedAt: null,
        summary: null,
        pending: 2,
        missing: ['無帳號'],
        error: null,
      }),
    ).toMatchObject({ enabled: true, pending: 2, missing: ['無帳號'] });
    expect(parseRuleCreated({ id: '提案1' })).toEqual({ id: '提案1' });
  });

  it('wires createScheduleApi with an injected requester (no global fetch)', async () => {
    const calls: Array<[string, string, unknown]> = [];
    const client = createScheduleApi(async (method, path, body) => {
      calls.push([method, path, body]);
      if (path === '/me') return { email: 'a@b.com', name: 'A', role: 'admin' };
      if (path === '/years/2027/rules') return { id: '提案3' };
      return { ok: true };
    });

    const me = await client.getMe();
    expect(me.role).toBe('admin');
    const created = await client.proposeRule(2027, '測試規則');
    expect(created).toEqual({ id: '提案3' });
    expect(calls).toEqual([
      ['GET', '/me', undefined],
      ['POST', '/years/2027/rules', { text: '測試規則' }],
    ]);
  });
});
