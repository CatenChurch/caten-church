import type { FormConfig } from '../../schedule/normalize';

/** 複製某年的表單設定到新年度（年份與日期前綴換成新年度，不含指定格子）。 */
export function copyFormForYear(form: FormConfig, targetYear: number): FormConfig {
  const fromPrefix = `${form.year}-`;
  const toPrefix = `${targetYear}-`;
  const shiftDate = (d: string) =>
    d.startsWith(fromPrefix) ? toPrefix + d.slice(fromPrefix.length) : d;
  return {
    year: targetYear,
    groups: form.groups.map((g) => ({ ...g, members: [...g.members] })),
    roles: form.roles.map((r) => ({ ...r, pool: [...r.pool], manual: [...r.manual] })),
    events: form.events.map((e) => ({ ...e, date: shiftDate(e.date) })),
    unavailable: form.unavailable.map((u) => ({
      ...u,
      when: u.when.replaceAll(fromPrefix, toPrefix),
    })),
    extraServices: form.extraServices.map((x) => ({
      ...x,
      date: shiftDate(x.date),
      tags: [...x.tags],
      roles: [...x.roles],
      needInput: [...x.needInput],
    })),
    rules: form.rules.map((r) => ({ ...r, params: { ...r.params } })),
  };
}

/** 建立空白年度設定的範本。 */
export function emptyFormForYear(year: number): FormConfig {
  return {
    year,
    groups: [],
    roles: [],
    events: [],
    unavailable: [],
    extraServices: [],
    rules: [],
  };
}
