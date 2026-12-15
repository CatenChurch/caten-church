import { eq } from 'drizzle-orm';
import { env } from 'cloudflare:test';
import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import * as schema from '../src/db/schema';
import {
  MAX_CALLS_PER_SYNC,
  calendarClientFromEnv,
  calendarStatus,
  parseTimeRange,
  syncScheduleCalendar,
} from '../src/data/schedule-calendar';
import {
  directoryEmails,
  directoryNamesForEmail,
  memberEmailHints,
  saveDirectory,
} from '../src/data/schedule-directory';
import {
  type CalendarClient,
  type CalendarEvent,
  googleCalendarClient,
  refreshAccessToken,
} from '../src/schedule-calendar/google';
import type { FormConfig } from '../src/schedule/normalize';
import { DEFAULT_SETTINGS } from '../src/settings';
import { BASE, createUser, db, signInAs } from './helpers';

// 只用假名字
const CONFIG: FormConfig = {
  year: 2027,
  groups: [],
  roles: [
    { name: '司會', count: 1, input: false, weekly: true, pool: ['王小明', '李小華'], manual: [] },
    { name: '司琴', count: 1, input: false, weekly: true, pool: ['陳大文', '林美玲'], manual: [] },
  ],
  events: [{ date: '2027-01-03', name: '新年主日', noService: false }],
  unavailable: [],
  extraServices: [
    {
      date: '2027-12-31',
      name: '年末禱告會',
      tags: [],
      roles: ['司琴'],
      needInput: [],
      time: '19:30-21:00',
    },
  ],
  rules: [],
};
const PLACE = '茄典教會, 826-47 高雄市梓官區茄苳里嘉展路 467 號';
const ALL_DAY = { sundayTime: '', location: PLACE };
const TIMED = { sundayTime: '09:50-11:30', location: '' };
const NOW = new Date('2026-12-12T04:00:00Z');
const OAUTH = { clientId: 'cid', clientSecret: 'secret' };

function fakeClient() {
  const events = new Map<string, CalendarEvent>();
  const calls: string[] = [];
  let n = 0;
  const client: CalendarClient = {
    async insert(ev) {
      const id = `ev${++n}`;
      events.set(id, ev);
      calls.push(`insert ${id}`);
      return id;
    },
    async update(id, ev) {
      calls.push(`update ${id}`);
      if (!events.has(id)) return false;
      events.set(id, ev);
      return true;
    },
    async remove(id) {
      calls.push(`remove ${id}`);
      events.delete(id);
    },
  };
  return { client, events, calls };
}

function api(method: string, path: string, body: unknown, cookie: string) {
  return exports.default.fetch(
    new Request(`${BASE}${path}`, {
      method,
      headers: { Origin: BASE, 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(body),
    }),
  );
}

async function setup() {
  const admin = await createUser('admin');
  await db().update(schema.users).set({ isAdmin: true }).where(eq(schema.users.id, admin.id));
  const cookie = await signInAs(admin.id);
  expect(
    (await api('POST', '/api/schedules/years', { year: 2027, config: CONFIG }, cookie)).status,
  ).toBe(201);
  const put = async (date: string, role: string, names: string[], expectNow: string[] = []) =>
    expect(
      (
        await api(
          'PATCH',
          '/api/schedules/years/2027/cells',
          { changes: [{ date, role, names, expect: expectNow }] },
          cookie,
        )
      ).status,
    ).toBe(200);
  return { cookie, put };
}

describe('parseTimeRange', () => {
  it('reads HH:MM-HH:MM and rejects nonsense', () => {
    expect(parseTimeRange('09:50-11:30')).toEqual(['09:50', '11:30']);
    expect(parseTimeRange(' 9:50 ～ 11:30 ')).toEqual(['09:50', '11:30']);
    expect(parseTimeRange('11:30-09:50')).toBeNull();
    expect(parseTimeRange('')).toBeNull();
  });
});

describe('schedule_directory 與 memberEmailHints', () => {
  it('memberEmailHints maps unique profile names to emails and drops duplicate names', async () => {
    await createUser('王小明');
    await createUser('李小華');
    const [other] = await db()
      .insert(schema.users)
      .values({ email: 'other@example.com' })
      .returning();
    await db().insert(schema.profiles).values({ userId: other!.id, name: '李小華' });
    const hints = await memberEmailHints(env.DB);
    expect(hints['王小明']).toBe('王小明@example.com');
    expect(hints['李小華']).toBeUndefined();
  });

  it('allows schedulers to read and save directory via API and resolves email to duty names', async () => {
    const { cookie } = await setup();
    await createUser('王小明');
    const put = await api(
      'PUT',
      '/api/schedules/directory',
      {
        entries: [
          { name: '王小明', email: 'Ming@Example.com' },
          { name: '陳大文', email: '' },
        ],
      },
      cookie,
    );
    expect(put.status).toBe(200);
    const get = await exports.default.fetch(
      new Request(`${BASE}/api/schedules/directory`, { headers: { Cookie: cookie } }),
    );
    expect(get.status).toBe(200);
    const body = (await get.json()) as {
      entries: Array<{ name: string; email: string }>;
      memberHints: Record<string, string>;
    };
    expect(body.entries).toEqual([
      { name: '王小明', email: 'ming@example.com' },
      { name: '陳大文', email: '' },
    ]);
    expect(body.memberHints['王小明']).toBe('王小明@example.com');

    const map = await directoryEmails(env.DB);
    expect(map.get('王小明')).toBe('ming@example.com');
    expect(map.has('陳大文')).toBe(false);
    expect(await directoryNamesForEmail(env.DB, 'MING@example.com')).toEqual(['王小明']);

    const bad = await api(
      'PUT',
      '/api/schedules/directory',
      { entries: [{ name: '王小明', email: 'not-an-email' }] },
      cookie,
    );
    expect(bad.status).toBe(400);
  });
});

describe('syncScheduleCalendar', () => {
  it('invites only the people listed in schedule_directory, ignoring unlinked member profiles', async () => {
    const { put } = await setup();
    // 即使官網會員有林美玲，未放進 schedule_directory 也不會盲猜寄出
    await createUser('林美玲');
    await saveDirectory(
      env.DB,
      [
        { name: '王小明', email: '王小明@example.com' },
        { name: '陳大文', email: '陳大文@example.com' },
      ],
      'admin@example.com',
    );
    await put('2027-01-03', '司會', ['王小明']);
    await put('2027-01-03', '司琴', ['陳大文', '林美玲']);
    await put('2027-12-31', '司琴', ['陳大文']);
    const g = fakeClient();

    const r = await syncScheduleCalendar(env.DB, 2027, g.client, ALL_DAY, NOW);
    expect(r).toMatchObject({ inserted: 2, pending: 0, error: null, missing: ['林美玲'] });
    const [sunday, nye] = [...g.events.values()];
    expect(sunday).toMatchObject({
      summary: '【服事】1/3 新年主日',
      location: PLACE,
      start: { date: '2027-01-03' },
      end: { date: '2027-01-04' },
      attendees: [{ email: '王小明@example.com' }, { email: '陳大文@example.com' }],
      guestsCanSeeOtherGuests: false,
      // 整天的活動：前一天 17:00＝當天 0 點往前 7 小時
      reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 420 }] },
    });
    expect(sunday!.description).toContain('司會：王小明\n司琴：陳大文、林美玲');
    expect(sunday!.description).toContain('若無法服事，請盡早告知並自行找人代班。');
    expect(nye).toMatchObject({ summary: '【服事】12/31 年末禱告會' });

    const status = await calendarStatus(env.DB, 2027, 'church@example.com');
    expect(status).toMatchObject({
      enabled: true,
      account: 'church@example.com',
      missing: ['林美玲'],
    });
  });

  it('uses the configured times and reminds at 17:00 the day before', async () => {
    const { put } = await setup();
    await put('2027-01-03', '司會', ['王小明']);
    const g = fakeClient();
    await syncScheduleCalendar(env.DB, 2027, g.client, TIMED, NOW);
    const [ev] = [...g.events.values()];
    expect(ev).toMatchObject({
      start: { dateTime: '2027-01-03T09:50:00', timeZone: 'Asia/Taipei' },
      end: { dateTime: '2027-01-03T11:30:00', timeZone: 'Asia/Taipei' },
      reminders: { overrides: [{ minutes: 9 * 60 + 50 + 7 * 60 }] },
    });
    expect(ev!.location).toBeUndefined();
  });

  it("uses each special service's own time, all day when it has none", async () => {
    const { put } = await setup();
    await put('2027-12-31', '司琴', ['陳大文']);
    const g = fakeClient();
    await syncScheduleCalendar(env.DB, 2027, g.client, TIMED, NOW);
    expect([...g.events.values()][0]).toMatchObject({
      start: { dateTime: '2027-12-31T19:30:00', timeZone: 'Asia/Taipei' },
      end: { dateTime: '2027-12-31T21:00:00', timeZone: 'Asia/Taipei' },
    });
  });

  it('only touches what changed, so nobody gets the same invitation twice', async () => {
    const { put } = await setup();
    await saveDirectory(
      env.DB,
      [{ name: '王小明', email: '王小明@example.com' }],
      'admin@example.com',
    );
    await put('2027-01-03', '司會', ['王小明']);
    await put('2027-12-31', '司琴', ['林美玲']);
    const g = fakeClient();
    await syncScheduleCalendar(env.DB, 2027, g.client, ALL_DAY, NOW);

    g.calls.length = 0;
    const again = await syncScheduleCalendar(env.DB, 2027, g.client, ALL_DAY, NOW);
    expect(again).toMatchObject({ inserted: 0, updated: 0, removed: 0 });
    expect(g.calls).toEqual([]);

    // 補上 email 也算改動：更新活動，新加入的人才收到邀請
    await saveDirectory(
      env.DB,
      [
        { name: '王小明', email: '王小明@example.com' },
        { name: '林美玲', email: '林美玲@example.com' },
      ],
      'admin@example.com',
    );
    await put('2027-01-03', '司會', ['李小華'], ['王小明']);
    const r = await syncScheduleCalendar(env.DB, 2027, g.client, ALL_DAY, NOW);
    expect(r).toMatchObject({ inserted: 0, updated: 2, removed: 0 });

    await put('2027-12-31', '司琴', [], ['林美玲']);
    expect(await syncScheduleCalendar(env.DB, 2027, g.client, ALL_DAY, NOW)).toMatchObject({
      removed: 1,
    });

    // 有人在 Google 行事曆手動刪掉活動：下次重新建立
    g.events.clear();
    await put('2027-01-03', '司會', ['王小明'], ['李小華']);
    const r4 = await syncScheduleCalendar(env.DB, 2027, g.client, ALL_DAY, NOW);
    expect(r4).toMatchObject({ inserted: 1, updated: 0 });
    expect((await calendarStatus(env.DB, 2027, 'x')).summary).toBe('新增 1、更新 0、取消 0');
  });

  it('leaves past services alone', async () => {
    const { put } = await setup();
    await put('2027-01-03', '司會', ['王小明']);
    await put('2027-02-07', '司會', ['王小明']);
    const g = fakeClient();
    const r = await syncScheduleCalendar(
      env.DB,
      2027,
      g.client,
      ALL_DAY,
      new Date('2027-01-10T04:00:00Z'),
    );
    expect(r.inserted).toBe(1);
    expect([...g.events.values()][0]!.summary).toBe('【服事】2/7');
  });

  it('stops after its API budget and leaves the rest pending', async () => {
    const { cookie } = await setup();
    const sundays: string[] = [];
    for (
      let d = new Date(Date.UTC(2027, 0, 3));
      d.getUTCFullYear() === 2027;
      d.setUTCDate(d.getUTCDate() + 7)
    )
      sundays.push(d.toISOString().slice(0, 10));
    const res = await api(
      'PATCH',
      '/api/schedules/years/2027/cells',
      { changes: sundays.map((date) => ({ date, role: '司會', names: ['王小明'], expect: [] })) },
      cookie,
    );
    expect(res.status).toBe(200);
    const g = fakeClient();
    const r = await syncScheduleCalendar(env.DB, 2027, g.client, ALL_DAY, NOW);
    const budget = MAX_CALLS_PER_SYNC / 2;
    expect(r.inserted).toBe(budget);
    expect(r.pending).toBe(sundays.length - budget);
    let total = r.inserted;
    for (let i = 0; i < 5 && total < sundays.length; i++)
      total += (await syncScheduleCalendar(env.DB, 2027, g.client, ALL_DAY, NOW)).inserted;
    expect(total).toBe(sundays.length);
    expect((await calendarStatus(env.DB, 2027, 'x')).pending).toBe(0);
  });

  it('records the error when Google refuses', async () => {
    const { put } = await setup();
    await put('2027-01-03', '司會', ['王小明']);
    const broken: CalendarClient = {
      insert: async () => {
        throw new Error('Google 行事曆新增活動失敗（403）：forbidden');
      },
      update: async () => true,
      remove: async () => {},
    };
    const r = await syncScheduleCalendar(env.DB, 2027, broken, ALL_DAY, NOW);
    expect(r.error).toContain('403');
    expect((await calendarStatus(env.DB, 2027, 'x')).error).toContain('403');
  });

  it('does not send anything when cells are saved', async () => {
    const { put } = await setup();
    await put('2027-01-03', '司會', ['王小明']);
    expect(await db().select().from(schema.scheduleCalendarSync)).toEqual([]);
  });

  it('is off until the church account is connected', async () => {
    const { cookie } = await setup();
    const res = await exports.default.fetch(
      new Request(`${BASE}/api/schedules/years/2027/calendar`, { headers: { Cookie: cookie } }),
    );
    expect(((await res.json()) as { enabled: boolean }).enabled).toBe(false);
    const sync = await api('POST', '/api/schedules/years/2027/calendar/sync', {}, cookie);
    expect(sync.status).toBe(400);

    await db()
      .insert(schema.googleCalendarAuth)
      .values({ id: 1, email: 'church@example.com', refreshToken: 'rt' });
    const cal = await calendarClientFromEnv(
      { DB: env.DB, GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 's' },
      { ...DEFAULT_SETTINGS },
    );
    expect(cal?.account).toBe('church@example.com');
  });
});

describe('google calendar client', () => {
  it('refreshes the token once and sends updates to guests', async () => {
    const seen: string[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      seen.push(`${init.method} ${url}`);
      if (url.includes('oauth2')) {
        const body = new URLSearchParams(init.body as URLSearchParams);
        expect(body.get('refresh_token')).toBe('rt');
        return Response.json({ access_token: 'tok' });
      }
      if (init.method === 'POST') return Response.json({ id: 'new1' });
      if (init.method === 'PUT') return new Response('{}', { status: 404 });
      return new Response(null, { status: 410 });
    }) as unknown as typeof fetch;
    const c = googleCalendarClient(OAUTH, 'rt', 'primary', fakeFetch);
    const ev = { summary: 's' } as CalendarEvent;
    expect(await c.insert(ev)).toBe('new1');
    expect(await c.update('x', ev)).toBe(false);
    await c.remove('x');
    expect(seen.filter((s) => s.includes('oauth2'))).toHaveLength(1);
    expect(seen.slice(1)).toEqual([
      'POST https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=all',
      'PUT https://www.googleapis.com/calendar/v3/calendars/primary/events/x?sendUpdates=all',
      'DELETE https://www.googleapis.com/calendar/v3/calendars/primary/events/x?sendUpdates=all',
    ]);
  });

  it('tells the admin to reconnect when the authorisation was revoked', async () => {
    const fakeFetch = (async () =>
      Response.json(
        { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' },
        { status: 400 },
      )) as unknown as typeof fetch;
    await expect(refreshAccessToken(OAUTH, 'rt', fakeFetch)).rejects.toThrow('重新連結');
  });
});

describe('admin calendar page', () => {
  it('starts an offline consent flow for the church account', async () => {
    const admin = await createUser('admin');
    await db().update(schema.users).set({ isAdmin: true }).where(eq(schema.users.id, admin.id));
    const cookie = await signInAs(admin.id);
    const page = await exports.default.fetch(
      new Request(`${BASE}/admin/calendar`, { headers: { Cookie: cookie } }),
    );
    expect(page.status).toBe(200);
    const res = await exports.default.fetch(
      new Request(`${BASE}/admin/calendar/connect`, {
        headers: { Cookie: cookie },
        redirect: 'manual',
      }),
    );
    expect(res.status).toBe(302);
    const url = new URL(res.headers.get('Location')!);
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(url.searchParams.get('scope')).toContain('calendar.events');
    expect(url.searchParams.get('redirect_uri')).toBe(`${BASE}/admin/calendar/callback`);
  });
});
