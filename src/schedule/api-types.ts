// 排服事表 API 前後端共用的資料型別與執行期解析（HTTP 邊界驗證，不用 `as`）。
import type { FormConfig } from './normalize';
import type { SheetCell } from './sheet';

export type ScheduleRole = 'admin' | 'scheduler';

export interface Me {
  email: string;
  name: string;
  role: ScheduleRole;
}

export interface YearSummary {
  year: number;
}

export interface CellRow extends SheetCell {
  updated_at: string;
  updated_by: string | null;
}

export interface YearData {
  year: number;
  yaml: string;
  /** 表單格式的設定；舊資料讀不懂時是 null */
  config: FormConfig | null;
  version: number;
  updatedAt: string;
  updatedBy: string | null;
  cells: CellRow[];
}

export interface Member {
  email: string;
  name: string;
  role: string;
  invited_by: string | null;
  created_at: string;
}

export interface ChangeRow {
  id: number;
  at: string;
  who: string;
  action: string;
  summary: string;
  detail: string;
}

export interface CalendarStatus {
  enabled: boolean;
  account: string | null;
  syncedAt: string | null;
  summary: string | null;
  pending: number;
  missing: string[];
  error: string | null;
}

export interface CellPatch {
  date: string;
  role: string;
  names: string[];
  expect: string[];
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function nullableStr(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

function num(v: unknown, name: string): number {
  if (typeof v !== 'number') throw new Error(`API 回傳格式不對：缺少數字欄位 ${name}`);
  return v;
}

function strArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

function isFormConfig(v: unknown): v is FormConfig {
  if (!isObj(v)) return false;
  return (
    typeof v.year === 'number' &&
    Array.isArray(v.groups) &&
    Array.isArray(v.roles) &&
    Array.isArray(v.events) &&
    Array.isArray(v.unavailable) &&
    Array.isArray(v.extraServices) &&
    Array.isArray(v.rules)
  );
}

export function parseMe(raw: unknown): Me {
  if (!isObj(raw)) throw new Error('API 回傳格式不對：/me');
  const role: ScheduleRole = raw.role === 'admin' ? 'admin' : 'scheduler';
  return { email: str(raw.email), name: str(raw.name), role };
}

export function parseYears(raw: unknown): YearSummary[] {
  if (!Array.isArray(raw)) throw new Error('API 回傳格式不對：/years');
  return raw.filter(isObj).map((x) => ({ year: num(x.year, 'year') }));
}

function parseCellRow(raw: unknown): CellRow {
  if (!isObj(raw)) throw new Error('API 回傳格式不對：cell');
  return {
    date: str(raw.date),
    role: str(raw.role),
    names: strArray(raw.names),
    locked: Boolean(raw.locked),
    updated_at: str(raw.updated_at),
    updated_by: nullableStr(raw.updated_by),
  };
}

export function parseYearData(raw: unknown): YearData {
  if (!isObj(raw)) throw new Error('API 回傳格式不對：/years/:year');
  return {
    year: num(raw.year, 'year'),
    yaml: str(raw.yaml),
    config: isFormConfig(raw.config) ? raw.config : null,
    version: num(raw.version, 'version'),
    updatedAt: str(raw.updatedAt),
    updatedBy: nullableStr(raw.updatedBy),
    cells: Array.isArray(raw.cells) ? raw.cells.map(parseCellRow) : [],
  };
}

export function parseMembers(raw: unknown): Member[] {
  if (!Array.isArray(raw)) throw new Error('API 回傳格式不對：/members');
  return raw.filter(isObj).map((x) => ({
    email: str(x.email),
    name: str(x.name),
    role: str(x.role),
    invited_by: nullableStr(x.invited_by),
    created_at: str(x.created_at),
  }));
}

export function parseChanges(raw: unknown): ChangeRow[] {
  if (!Array.isArray(raw)) throw new Error('API 回傳格式不對：/changes');
  return raw.filter(isObj).map((x) => ({
    id: num(x.id, 'id'),
    at: str(x.at),
    who: str(x.who),
    action: str(x.action),
    summary: str(x.summary),
    detail: str(x.detail),
  }));
}

export function parseCalendarStatus(raw: unknown): CalendarStatus {
  if (!isObj(raw)) throw new Error('API 回傳格式不對：/calendar');
  return {
    enabled: Boolean(raw.enabled),
    account: nullableStr(raw.account),
    syncedAt: nullableStr(raw.syncedAt),
    summary: nullableStr(raw.summary),
    pending: typeof raw.pending === 'number' ? raw.pending : 0,
    missing: strArray(raw.missing),
    error: nullableStr(raw.error),
  };
}

export function parseRuleCreated(raw: unknown): { id: string } {
  if (!isObj(raw)) throw new Error('API 回傳格式不對：/rules');
  return { id: str(raw.id) };
}
