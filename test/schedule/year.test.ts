import { describe, expect, it } from 'vitest';
import type { FormConfig } from '../../src/schedule/normalize';
import { copyFormForYear, emptyFormForYear } from '../../src/app/schedule/year';

const FORM: FormConfig = {
  year: 2027,
  groups: [{ name: '司琴組', members: ['王小明', '李小華'] }],
  roles: [
    { name: '司會', count: 1, input: false, weekly: true, pool: ['王小明', '李小華'], manual: [] },
  ],
  events: [{ date: '2027-01-03', name: '新年主日' }],
  unavailable: [{ person: '王小明', when: '2027-07-01~2027-07-15', only: false, note: '出國' }],
  extraServices: [
    {
      date: '2027-12-31',
      name: '年末禱告會',
      tags: [],
      roles: ['司會'],
      needInput: [],
      time: '19:30-21:00',
    },
  ],
  rules: [],
};

describe('copyFormForYear & emptyFormForYear', () => {
  it('shifts year and date prefixes while preserving groups, roles, and rules', () => {
    const out = copyFormForYear(FORM, 2028);
    expect(out.year).toBe(2028);
    expect(out.events[0]?.date).toBe('2028-01-03');
    expect(out.unavailable[0]?.when).toBe('2028-07-01~2028-07-15');
    expect(out.extraServices[0]?.date).toBe('2028-12-31');
    expect(out.roles).toEqual(FORM.roles);
    expect(out.groups).toEqual(FORM.groups);
  });

  it('creates an empty FormConfig template for a given year', () => {
    expect(emptyFormForYear(2028)).toEqual({
      year: 2028,
      groups: [],
      roles: [],
      events: [],
      unavailable: [],
      extraServices: [],
      rules: [],
    });
  });
});
