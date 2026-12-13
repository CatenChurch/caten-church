// 服事表送到教會的 Google 行事曆：每場有人服事的聚會一個活動，用教會帳號邀請當天服事的同工。
// 格式照之前手動發的邀請：標題「【服事】12/13 待降三／聖餐」、前一天下午 5 點提醒、不公開邀請名單。
import { and, eq, gte, isNotNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import {
  googleCalendarAuth,
  profiles,
  scheduleCalendarEvents,
  scheduleCalendarSync,
  scheduleYears,
  users,
} from '../db/schema';
import {
  type CalendarClient,
  type CalendarEvent,
  googleCalendarClient,
} from '../schedule-calendar/google';
import type { Settings } from '../settings';
import { addDays } from '../schedule/config';
import { loadPublicYear, type PublicScheduleData, taipeiTodayYmd } from './schedules';

const TZ = 'Asia/Taipei';
/** Workers 免費方案每次最多 50 個對外請求；留一些給授權，其餘下次再送。 */
export const MAX_CALLS_PER_SYNC = 40;
/** 前一天下午 5 點提醒。 */
const REMIND_AT_MINUTES = 17 * 60;

export interface CalendarSettings {
  sundayTime: string;
  /** 活動地點，例如「茄典教會, 826-47 高雄市…」；空白就不填。 */
  location: string;
}

/** `09:50-11:30` → 開始、結束；空白或寫錯就回 null（整天的活動）。 */
export function parseTimeRange(v: string): [string, string] | null {
  const m = /^\s*(\d{1,2}):(\d{2})\s*[-~～–]\s*(\d{1,2}):(\d{2})\s*$/.exec(v);
  if (!m) return null;
  const hhmm = (h: string, mm: string) => `${h.padStart(2, '0')}:${mm}`;
  const a = hhmm(m[1]!, m[2]!);
  const b = hhmm(m[3]!, m[4]!);
  if (Number(m[1]) > 23 || Number(m[3]) > 23 || b <= a) return null;
  return [a, b];
}

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

type Service = PublicScheduleData['services'][number];

/** 會員資料的姓名 → 帳號 email。同名的人分不出是誰，就不邀請。 */
export async function memberEmails(d1: D1Database): Promise<Map<string, string>> {
  const rows = await drizzle(d1)
    .select({ name: profiles.name, email: users.email })
    .from(profiles)
    .innerJoin(users, eq(users.id, profiles.userId))
    .where(and(isNotNull(profiles.name), isNotNull(users.email)));
  const map = new Map<string, string>();
  const dup = new Set<string>();
  for (const r of rows) {
    const name = r.name!.trim();
    const email = r.email!.trim().toLowerCase();
    if (!name || !email || email.endsWith('@local')) continue;
    if (map.has(name) && map.get(name) !== email) dup.add(name);
    map.set(name, email);
  }
  for (const n of dup) map.delete(n);
  return map;
}

/** 一場聚會的活動；沒有人服事就是 null。找不到 email 的名字放進 missing。 */
export function eventFor(
  svc: Service,
  roles: string[],
  s: CalendarSettings,
  emails: Map<string, string>,
  missing: Set<string> = new Set(),
): CalendarEvent | null {
  const used = roles.filter((r) => svc.cells[r]?.length);
  if (!used.length) return null;
  const lines = used.map((r) => `${r}：${svc.cells[r]!.join('、')}`);
  const attendees = new Set<string>();
  for (const r of used)
    for (const name of svc.cells[r]!) {
      const email = emails.get(name.trim());
      if (email) attendees.add(email);
      else missing.add(name.trim());
    }
  const what = [svc.extra ? svc.name || '特別聚會' : '', ...svc.tags].filter(Boolean);
  // 特別聚會每次時間不同，寫在服事表設定的「特別聚會」裡
  const range = parseTimeRange(svc.extra ? svc.time : s.sundayTime);
  const [start, end] = range
    ? [
        { dateTime: `${svc.date}T${range[0]}:00`, timeZone: TZ },
        { dateTime: `${svc.date}T${range[1]}:00`, timeZone: TZ },
      ]
    : [{ date: svc.date }, { date: addDays(svc.date, 1) }];
  // 整天的活動從當天 0 點往前算；有時間的從開始時間往前算
  const minutes = (range ? toMinutes(range[0]) : 0) + 24 * 60 - REMIND_AT_MINUTES;
  return {
    summary: `【服事】${svc.label}${what.length ? ` ${what.join('／')}` : ''}`,
    description:
      `${lines.join('\n')}\n\n若無法服事，請盡早告知並自行找人代班。\n` +
      '服事表：https://caten-church.org/schedules',
    ...(s.location.trim() ? { location: s.location.trim() } : {}),
    status: 'confirmed',
    start,
    end,
    attendees: [...attendees].sort().map((email) => ({ email })),
    guestsCanSeeOtherGuests: false,
    guestsCanInviteOthers: false,
    reminders: { useDefault: false, overrides: [{ method: 'popup', minutes }] },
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
  /** 服事表上有、但會員資料找不到 email 的名字（不會收到邀請）。 */
  missing: string[];
  error: string | null;
}

/**
 * 把一年的服事表送到行事曆，只處理今天以後的聚會。內容沒變的不呼叫 API（也就不會再寄信）；
 * 一次最多呼叫 {@link MAX_CALLS_PER_SYNC} 次，剩下的記在 pending，再按一次接著送。
 * 結果寫進 schedule_calendar_sync。
 */
export async function syncScheduleCalendar(
  d1: D1Database,
  year: number,
  client: CalendarClient,
  settings: CalendarSettings,
  now = new Date(),
): Promise<SyncResult> {
  const db = drizzle(d1);
  const missing = new Set<string>();
  const result: SyncResult = {
    inserted: 0,
    updated: 0,
    removed: 0,
    pending: 0,
    missing: [],
    error: null,
  };
  const from = taipeiTodayYmd(now);
  const writes: D1PreparedStatement[] = [];
  try {
    const years = (await db.select({ year: scheduleYears.year }).from(scheduleYears)).map(
      (r) => r.year,
    );
    const [data, emails] = await Promise.all([loadPublicYear(d1, years, year), memberEmails(d1)]);
    const wanted = new Map<string, { event: CalendarEvent; hash: string }>();
    for (const svc of data?.services ?? []) {
      if (svc.date < from) continue;
      const event = eventFor(svc, data!.roles, settings, emails, missing);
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
    result.error = (e instanceof Error ? e.message : String(e)).slice(0, 500);
  }
  result.missing = [...missing].sort();
  const summary = `新增 ${result.inserted}、更新 ${result.updated}、取消 ${result.removed}`;
  writes.push(
    d1
      .prepare(
        `INSERT INTO schedule_calendar_sync (year, synced_at, summary, pending, missing, error) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (year) DO UPDATE SET synced_at = excluded.synced_at, summary = excluded.summary, pending = excluded.pending, missing = excluded.missing, error = excluded.error`,
      )
      .bind(
        year,
        now.toISOString(),
        summary,
        result.pending,
        JSON.stringify(result.missing),
        result.error,
      ),
  );
  await d1.batch(writes);
  return result;
}

export interface CalendarStatus {
  enabled: boolean;
  /** 授權的 Google 帳號（邀請會從這個帳號寄出） */
  account: string | null;
  syncedAt: string | null;
  summary: string | null;
  pending: number;
  missing: string[];
  error: string | null;
}

export async function calendarStatus(
  d1: D1Database,
  year: number,
  account: string | null,
): Promise<CalendarStatus> {
  const [row] = await drizzle(d1)
    .select()
    .from(scheduleCalendarSync)
    .where(eq(scheduleCalendarSync.year, year))
    .limit(1);
  let missing: string[] = [];
  try {
    const parsed: unknown = row?.missing ? JSON.parse(row.missing) : [];
    missing = Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    missing = [];
  }
  return {
    enabled: account !== null,
    account,
    syncedAt: row?.syncedAt ?? null,
    summary: row?.summary ?? null,
    pending: row?.pending ?? 0,
    missing,
    error: row?.error ?? null,
  };
}

export async function calendarAuth(d1: D1Database) {
  const [row] = await drizzle(d1)
    .select()
    .from(googleCalendarAuth)
    .where(eq(googleCalendarAuth.id, 1))
    .limit(1);
  return row ?? null;
}

export interface CalendarEnv {
  DB: D1Database;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
}

/** 後台連結過教會的 Google 帳號才會送；沒連結就是 null。行事曆 ID 空白＝該帳號的主要行事曆。 */
export async function calendarClientFromEnv(
  env: CalendarEnv,
  settings: Settings,
): Promise<{ client: CalendarClient; account: string } | null> {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return null;
  const auth = await calendarAuth(env.DB);
  if (!auth) return null;
  const calendarId = settings.scheduleCalendarId.trim() || 'primary';
  return {
    client: googleCalendarClient(
      { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET },
      auth.refreshToken,
      calendarId,
    ),
    account: auth.email,
  };
}

export const calendarSettings = (s: Settings): CalendarSettings => ({
  sundayTime: s.scheduleCalendarSundayTime,
  location: [s.siteName, s.address].filter((v) => v.trim()).join(', '),
});
