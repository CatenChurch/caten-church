// 工作台呼叫 /api/schedules/* 的強型別介面與 Context（Composition Root 注入，零 `as`）。
import { createContext, useContext } from 'hono/jsx/dom';
import {
  type CalendarStatus,
  type CellPatch,
  type ChangeRow,
  type DirectoryEntry,
  type DirectoryResponse,
  type Me,
  type Member,
  type YearData,
  type YearSummary,
  parseCalendarStatus,
  parseChanges,
  parseDirectory,
  parseMe,
  parseMembers,
  parseRuleCreated,
  parseYearData,
  parseYears,
} from '../../schedule/api-types';
import type { FixedRow, FormConfig, Section } from '../../schedule/normalize';
import { isRecord } from './dom';
import { tell } from './dialog';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public data: Record<string, unknown>,
  ) {
    super(message);
  }
}

export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export type JsonRequester = (method: string, path: string, body?: unknown) => Promise<unknown>;

export async function requestJson(method: string, path: string, body?: unknown): Promise<unknown> {
  const res = await fetch(`/api/schedules${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const obj = isRecord(data) ? data : {};
    const msg = typeof obj.error === 'string' ? obj.error : `出錯了（${res.status}）`;
    throw new ApiError(res.status, msg, obj);
  }
  return data;
}

export interface ScheduleApi {
  getMe: () => Promise<Me>;
  listYears: () => Promise<YearSummary[]>;
  getYear: (year: number) => Promise<YearData>;
  createYear: (year: number, config: FormConfig, fixed?: FixedRow[]) => Promise<void>;
  patchCells: (
    year: number,
    payload: { changes: CellPatch[]; summary: string; action?: string; report?: string },
  ) => Promise<void>;
  saveSection: <K extends Section>(
    year: number,
    section: K,
    items: readonly FormConfig[K][number][],
    version: number,
  ) => Promise<void>;
  saveFixed: (year: number, items: FixedRow[], expect: FixedRow[]) => Promise<void>;
  proposeRule: (year: number, text: string) => Promise<{ id: string }>;
  importConfig: (
    year: number,
    config: FormConfig,
    version: number,
    summary: string,
    fixed?: FixedRow[],
  ) => Promise<void>;
  listMembers: () => Promise<Member[]>;
  inviteMember: (form: { email: string; name: string; role: string }) => Promise<void>;
  removeMember: (email: string) => Promise<void>;
  getDirectory: () => Promise<DirectoryResponse>;
  saveDirectory: (entries: DirectoryEntry[]) => Promise<void>;
  listChanges: (year: number) => Promise<ChangeRow[]>;
  getCalendar: (year: number) => Promise<CalendarStatus>;
  syncCalendar: (year: number) => Promise<CalendarStatus>;
}

export function createScheduleApi(request: JsonRequester = requestJson): ScheduleApi {
  return {
    getMe: async () => parseMe(await request('GET', '/me')),
    listYears: async () => parseYears(await request('GET', '/years')),
    getYear: async (year) => parseYearData(await request('GET', `/years/${year}`)),
    createYear: async (year, config, fixed) => {
      await request('POST', '/years', fixed?.length ? { year, config, fixed } : { year, config });
    },
    patchCells: async (year, payload) => {
      await request('PATCH', `/years/${year}/cells`, payload);
    },
    saveSection: async (year, section, items, version) => {
      await request('PUT', `/years/${year}/config/${section}`, { items, version });
    },
    saveFixed: async (year, items, expect) => {
      await request('PUT', `/years/${year}/fixed`, { items, expect });
    },
    proposeRule: async (year, text) =>
      parseRuleCreated(await request('POST', `/years/${year}/rules`, { text })),
    importConfig: async (year, config, version, summary, fixed) => {
      await request(
        'PUT',
        `/years/${year}/config`,
        fixed?.length ? { config, fixed, version, summary } : { config, version, summary },
      );
    },
    listMembers: async () => parseMembers(await request('GET', '/members')),
    inviteMember: async (form) => {
      await request('POST', '/members', form);
    },
    removeMember: async (email) => {
      await request('DELETE', `/members/${encodeURIComponent(email)}`);
    },
    getDirectory: async () => parseDirectory(await request('GET', '/directory')),
    saveDirectory: async (entries) => {
      await request('PUT', '/directory', { entries });
    },
    listChanges: async (year) => parseChanges(await request('GET', `/years/${year}/changes`)),
    getCalendar: async (year) =>
      parseCalendarStatus(await request('GET', `/years/${year}/calendar`)),
    syncCalendar: async (year) =>
      parseCalendarStatus(await request('POST', `/years/${year}/calendar/sync`)),
  };
}

export const defaultApi = createScheduleApi();
export const ApiContext = createContext<ScheduleApi>(defaultApi);
export const useApi = () => useContext(ApiContext);

/** 統一前端非同步操作的錯誤邊界（由 <App /> Composition Root 注入 409 重載＋對話框提示）。 */
export type ErrorHandler = (err: unknown) => Promise<void>;
export const ErrorHandlerContext = createContext<ErrorHandler>(async (err) => {
  await tell(errorMessage(err));
});

export function useErrorHandler(): ErrorHandler {
  return useContext(ErrorHandlerContext);
}

/** 執行非同步操作並把錯誤交給統一錯誤邊界，成功回傳結果、失敗回傳 undefined。 */
export function useRunAction() {
  const onError = useErrorHandler();
  return async <T>(fn: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await fn();
    } catch (e) {
      await onError(e);
      return undefined;
    }
  };
}
