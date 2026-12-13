// 日期範圍與季度選擇（排班與檢查共用，純函式無 DOM 相依）。
import { type DateStr, label } from './config';

/** 一段日期（含頭尾）；沒寫的那一頭不限。 */
export interface DateRange {
  from?: DateStr;
  to?: DateStr;
}

export type DateScope = 'year' | 'q1' | 'q2' | 'q3' | 'q4' | 'custom';

export interface ScopeSelection {
  scope: DateScope;
  from: string;
  to: string;
}

export const DATE_SCOPES: readonly DateScope[] = ['year', 'q1', 'q2', 'q3', 'q4', 'custom'];

export const DATE_SCOPE_NAME: Record<DateScope, string> = {
  year: '全年',
  q1: '第一季',
  q2: '第二季',
  q3: '第三季',
  q4: '第四季',
  custom: '自訂日期',
};

export const inRange = (d: DateStr, r: DateRange): boolean =>
  (!r.from || d >= r.from) && (!r.to || d <= r.to);

/** 某一季的日期範圍，例如 2027 Q1 → 2027-01-01～2027-03-31。 */
export function quarterRange(year: number, q: number): DateRange {
  const pad = (n: number) => String(n).padStart(2, '0');
  const endMonth = q * 3;
  const lastDay = new Date(Date.UTC(year, endMonth, 0)).getUTCDate();
  return { from: `${year}-${pad(endMonth - 2)}-01`, to: `${year}-${pad(endMonth)}-${lastDay}` };
}

export function scopeRange(year: number, s: ScopeSelection): DateRange {
  if (s.scope === 'year') return {};
  if (s.scope === 'custom') return { from: s.from || undefined, to: s.to || undefined };
  return quarterRange(year, Number(s.scope.slice(1)));
}

export function rangeText(r: DateRange): string {
  if (!r.from && !r.to) return '全年';
  return `${r.from ? label(r.from) : '年初'}～${r.to ? label(r.to) : '年底'}`;
}

/**
 * 依目前月份推算「檢查」頁預設要看哪一季：
 * 12 月排隔年 Q1、3 月排 Q2、6 月排 Q3、9 月排 Q4；其他月份選最近要開始的那一季。
 * 若看的年度早於該目標年度（歷史年度）回傳全年；晚於該目標年度回傳第一季。
 */
export function defaultCheckScope(year: number, now: Date = new Date()): ScopeSelection {
  const nowYear = now.getFullYear();
  const nowMonth = now.getMonth() + 1;
  // Q1(1-3) → 今年 Q2；Q2(4-6) → 今年 Q3；Q3(7-9) → 今年 Q4；Q4(10-12) → 隔年 Q1
  const currentQ = Math.floor((nowMonth - 1) / 3) + 1;
  const targetYear = currentQ === 4 ? nowYear + 1 : nowYear;
  const targetQ = currentQ === 4 ? 1 : currentQ + 1;

  let scope: DateScope;
  if (year < targetYear) {
    scope = 'year';
  } else if (year > targetYear) {
    scope = 'q1';
  } else {
    scope = targetQ === 1 ? 'q1' : targetQ === 2 ? 'q2' : targetQ === 3 ? 'q3' : 'q4';
  }
  return { scope, from: '', to: '' };
}
