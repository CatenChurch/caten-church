// 服事表同步到教會的 Google 行事曆：每場有人服事的聚會一個活動，內文列出各崗位的人。
import { and, eq, gte } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { scheduleCalendarEvents, scheduleCalendarSync, scheduleYears } from '../db/schema';
import {
  type CalendarClient,
  type CalendarEvent,
  googleCalendarClient,
} from '../schedule-calendar/google';
import type { Settings } from '../settings';
import { addDays } from '../schedule/config';
import { loadPublicYear, type PublicScheduleData, taipeiTodayYmd } from './schedules';

const TZ = 'Asia/Taipei';
/** Workers 免費方案每次最多 50 個對外請求；留一些給授權，其餘下次再同步。 */
export const MAX_CALLS_PER_SYNC = 40;
/** 過去的聚會不再改：只同步一週前以後的。 */
const LOOKBACK_DAYS = 7;

export interface CalendarSettings {
  sundayTime: string;
  extraTime: string;
}

/** `09:50-11:30` → 開始、結束；寫錯就回 null（改成整天的活動）。 */
export function parseTimeRange(v: string): [string, string] | null {
  const m = /^\s*(\d{1,2}):(\d{2})\s*[-~～–]\s*(\d{1,2}):(\d{2})\s*$/.exec(v);
  if (!m) return null;
  const hhmm = (h: string, mm: string) => `${h.padStart(2, '0')}:${mm}`;
  const a = hhmm(m[1]!, m[2]!);
  const b = hhmm(m[3]!, m[4]!);
  if (Number(m[1]) > 23 || Number(m[3]) > 23 || b <= a) return null;
  return [a, b];
}

type Service = PublicScheduleData['services'][number];

export function eventFor(svc: Service, roles: string[], s: CalendarSettings): CalendarEvent | null {
  const lines = roles
    .filter((r) => svc.cells[r]?.length)
    .map((r) => `${r}：${svc.cells[r]!.join('、')}`);
  if (!lines.length) return null;
  const title = svc.extra ? svc.name || '特別聚會' : '主日服事';
  const tags = svc.tags.length ? `（${svc.tags.join('、')}）` : '';
  const range = parseTimeRange(svc.extra ? s.extraTime : s.sundayTime);
  const [start, end] = range
    ? [
        { dateTime: `${svc.date}T${range[0]}:00`, timeZone: TZ },
        { dateTime: `${svc.date}T${range[1]}:00`, timeZone: TZ },
      ]
    : [{ date: svc.date }, { date: addDays(svc.date, 1) }];
  return {
    summary: `${title}${tags}`,
    description: `${lines.join('\n')}\n\n茄典教會服事表 https://caten-church.org/schedules`,
    status: 'confirmed',
    start,
    end,
  };
}

async function sha256(text: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export interface SyncResult {
  inserted: number;
  updated: number;
  removed: number;
  pending: number;
  error: string | null;
}

/**
 * 把一年的服事表同步到行事曆。內容沒變的聚會不呼叫 API；一次最多呼叫 {@link MAX_CALLS_PER_SYNC} 次，
 * 剩下的記在 pending，下次存檔或按「立即同步」時接著做。結果寫進 schedule_calendar_sync。
 */
export async function syncScheduleCalendar(
  d1: D1Database,
  year: number,
  client: CalendarClient,
  settings: CalendarSettings,
  now = new Date(),
): Promise<SyncResult> {
  const db = drizzle(d1);
  const result: SyncResult = { inserted: 0, updated: 0, removed: 0, pending: 0, error: null };
  const from = addDays(taipeiTodayYmd(now), -LOOKBACK_DAYS);
  const writes: D1PreparedStatement[] = [];
  try {
    const years = (await db.select({ year: scheduleYears.year }).from(scheduleYears)).map(
      (r) => r.year,
    );
    const data = await loadPublicYear(d1, years, year);
    const wanted = new Map<string, { event: CalendarEvent; hash: string }>();
    for (const svc of data?.services ?? []) {
      if (svc.date < from) continue;
      const event = eventFor(svc, data!.roles, settings);
      if (event) wanted.set(svc.date, { event, hash: await sha256(JSON.stringify(event)) });
    }
    const existing = await db
      .select()
      .from(scheduleCalendarEvents)
      .where(and(eq(scheduleCalendarEvents.year, year), gte(scheduleCalendarEvents.date, from)));
    const have = new Map(existing.map((r) => [r.date, r]));

    const todo: Array<() => Promise<void>> = [];
    for (const [date, w] of wanted) {
      const row = have.get(date);
      if (row?.hash === w.hash) continue;
      todo.push(async () => {
        let id = row?.eventId;
        if (id && (await client.update(id, w.event))) result.updated++;
        else {
          id = await client.insert(w.event);
          result.inserted++;
        }
        writes.push(
          d1
            .prepare(
              `INSERT INTO schedule_calendar_events (year, date, event_id, hash, synced_at) VALUES (?, ?, ?, ?, ?)
               ON CONFLICT (year, date) DO UPDATE SET event_id = excluded.event_id, hash = excluded.hash, synced_at = excluded.synced_at`,
            )
            .bind(year, date, id, w.hash, now.toISOString()),
        );
      });
    }
    for (const [date, row] of have) {
      if (wanted.has(date)) continue;
      todo.push(async () => {
        await client.remove(row.eventId);
        result.removed++;
        writes.push(
          d1
            .prepare('DELETE FROM schedule_calendar_events WHERE year = ? AND date = ?')
            .bind(year, date),
        );
      });
    }
    // 每筆最多呼叫兩次 API（更新失敗才新增），保守算兩次
    const budget = Math.floor(MAX_CALLS_PER_SYNC / 2);
    for (const job of todo.slice(0, budget)) await job();
    result.pending = Math.max(0, todo.length - budget);
  } catch (e) {
    result.error = (e as Error).message.slice(0, 500);
  }
  const summary = `新增 ${result.inserted}、更新 ${result.updated}、刪除 ${result.removed}`;
  writes.push(
    d1
      .prepare(
        `INSERT INTO schedule_calendar_sync (year, synced_at, summary, pending, error) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (year) DO UPDATE SET synced_at = excluded.synced_at, summary = excluded.summary, pending = excluded.pending, error = excluded.error`,
      )
      .bind(year, now.toISOString(), summary, result.pending, result.error),
  );
  await d1.batch(writes);
  return result;
}

export interface CalendarStatus {
  enabled: boolean;
  syncedAt: string | null;
  summary: string | null;
  pending: number;
  error: string | null;
}

export async function calendarStatus(
  d1: D1Database,
  year: number,
  enabled: boolean,
): Promise<CalendarStatus> {
  const [row] = await drizzle(d1)
    .select()
    .from(scheduleCalendarSync)
    .where(eq(scheduleCalendarSync.year, year))
    .limit(1);
  return {
    enabled,
    syncedAt: row?.syncedAt ?? null,
    summary: row?.summary ?? null,
    pending: row?.pending ?? 0,
    error: row?.error ?? null,
  };
}

/** 有設定行事曆 ID 和服務帳戶金鑰才同步；沒設定就是 null。 */
export function calendarClientFromEnv(
  env: { GOOGLE_SERVICE_ACCOUNT_JSON?: string },
  settings: Settings,
): CalendarClient | null {
  const id = settings.scheduleCalendarId.trim();
  if (!id || !env.GOOGLE_SERVICE_ACCOUNT_JSON) return null;
  return googleCalendarClient(env.GOOGLE_SERVICE_ACCOUNT_JSON, id);
}

export const calendarSettings = (s: Settings): CalendarSettings => ({
  sundayTime: s.scheduleCalendarSundayTime,
  extraTime: s.scheduleCalendarExtraTime,
});
