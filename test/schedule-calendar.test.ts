import { eq } from 'drizzle-orm';
import { env } from 'cloudflare:test';
import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import * as schema from '../src/db/schema';
import {
  MAX_CALLS_PER_SYNC,
  calendarStatus,
  parseTimeRange,
  syncScheduleCalendar,
} from '../src/data/schedule-calendar';
import {
  type CalendarClient,
  type CalendarEvent,
  googleCalendarClient,
  serviceAccountToken,
} from '../src/schedule-calendar/google';
import { BASE, createUser, db, signInAs } from './helpers';

// 只用假名字
const YAML = `year: 2027
roles:
  - name: 司會
    pool: [王小明, 李小華]
  - name: 司琴
    pool: [陳大文, 林美玲]
events:
  1/3: 新年主日
extra_services:
  - {date: 12/31, name: 年末禱告會, roles: [司琴]}
rules: []
`;
const SETTINGS = { sundayTime: '09:50-11:30', extraTime: '19:30-21:00' };
const NOW = new Date('2026-12-12T04:00:00Z');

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
    (await api('POST', '/api/schedules/years', { year: 2027, yaml: YAML }, cookie)).status,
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
    expect(parseTimeRange('上午')).toBeNull();
  });
});

describe('syncScheduleCalendar', () => {
  it('creates one event per service with people, then only touches what changed', async () => {
    const { put } = await setup();
    await put('2027-01-03', '司會', ['王小明']);
    await put('2027-01-03', '司琴', ['陳大文', '林美玲']);
    await put('2027-12-31', '司琴', ['林美玲']);
    const g = fakeClient();

    const r1 = await syncScheduleCalendar(env.DB, 2027, g.client, SETTINGS, NOW);
    expect(r1).toMatchObject({ inserted: 2, updated: 0, removed: 0, pending: 0, error: null });
    const [sunday, nye] = [...g.events.values()];
    expect(sunday).toMatchObject({
      summary: '主日服事（新年主日）',
      start: { dateTime: '2027-01-03T09:50:00', timeZone: 'Asia/Taipei' },
      end: { dateTime: '2027-01-03T11:30:00', timeZone: 'Asia/Taipei' },
    });
    expect(sunday!.description).toContain('司會：王小明\n司琴：陳大文、林美玲');
    expect(nye).toMatchObject({
      summary: '年末禱告會',
      start: { dateTime: '2027-12-31T19:30:00', timeZone: 'Asia/Taipei' },
    });

    g.calls.length = 0;
    const r2 = await syncScheduleCalendar(env.DB, 2027, g.client, SETTINGS, NOW);
    expect(r2).toMatchObject({ inserted: 0, updated: 0, removed: 0 });
    expect(g.calls).toEqual([]);

    await put('2027-01-03', '司會', ['李小華'], ['王小明']);
    await put('2027-12-31', '司琴', [], ['林美玲']);
    const r3 = await syncScheduleCalendar(env.DB, 2027, g.client, SETTINGS, NOW);
    expect(r3).toMatchObject({ inserted: 0, updated: 1, removed: 1 });
    expect([...g.events.values()].map((e) => e.description.split('\n')[0])).toEqual([
      '司會：李小華',
    ]);

    // 有人在 Google 行事曆手動刪掉活動：下次同步重新建立
    g.events.clear();
    await put('2027-01-03', '司會', ['王小明'], ['李小華']);
    const r4 = await syncScheduleCalendar(env.DB, 2027, g.client, SETTINGS, NOW);
    expect(r4).toMatchObject({ inserted: 1, updated: 0 });

    const status = await calendarStatus(env.DB, 2027, true);
    expect(status).toMatchObject({ enabled: true, summary: '新增 1、更新 0、刪除 0', error: null });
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
    const r = await syncScheduleCalendar(env.DB, 2027, g.client, SETTINGS, NOW);
    const budget = MAX_CALLS_PER_SYNC / 2;
    expect(r.inserted).toBe(budget);
    expect(r.pending).toBe(sundays.length - budget);
    // 再按幾次「立即同步」就會做完
    let total = r.inserted;
    for (let i = 0; i < 5 && total < sundays.length; i++)
      total += (await syncScheduleCalendar(env.DB, 2027, g.client, SETTINGS, NOW)).inserted;
    expect(total).toBe(sundays.length);
    expect(g.events.size).toBe(sundays.length);
    expect((await calendarStatus(env.DB, 2027, true)).pending).toBe(0);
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
    const r = await syncScheduleCalendar(env.DB, 2027, broken, SETTINGS, NOW);
    expect(r.error).toContain('403');
    expect((await calendarStatus(env.DB, 2027, true)).error).toContain('403');
  });

  it('is off until both the calendar id and the key are set', async () => {
    const { cookie } = await setup();
    const res = await exports.default.fetch(
      new Request(`${BASE}/api/schedules/years/2027/calendar`, { headers: { Cookie: cookie } }),
    );
    expect(((await res.json()) as { enabled: boolean }).enabled).toBe(false);
    const sync = await api('POST', '/api/schedules/years/2027/calendar/sync', {}, cookie);
    expect(sync.status).toBe(400);
  });
});

describe('google service account', () => {
  async function testKey() {
    const pair = (await crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify'],
    )) as CryptoKeyPair;
    const der = new Uint8Array(
      (await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer,
    );
    let bin = '';
    for (const b of der) bin += String.fromCharCode(b);
    const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(bin).replace(/(.{64})/g, '$1\n')}\n-----END PRIVATE KEY-----\n`;
    return { pair, sa: { client_email: 'sync@test.iam.gserviceaccount.com', private_key: pem } };
  }

  it('signs a JWT the token endpoint can verify', async () => {
    const { pair, sa } = await testKey();
    let assertion = '';
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      assertion = new URLSearchParams(init.body as URLSearchParams).get('assertion')!;
      return Response.json({ access_token: 'tok' });
    }) as unknown as typeof fetch;
    expect(await serviceAccountToken(sa, fakeFetch, Date.UTC(2026, 11, 12))).toBe('tok');
    const [h, p, sig] = assertion.split('.');
    const dec = (s: string) =>
      Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    const ok = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      pair.publicKey,
      dec(sig!),
      new TextEncoder().encode(`${h}.${p}`),
    );
    expect(ok).toBe(true);
    const claims = JSON.parse(new TextDecoder().decode(dec(p!)));
    expect(claims).toMatchObject({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/calendar.events',
      aud: 'https://oauth2.googleapis.com/token',
    });
  });

  it('calls the events API and treats a missing event as gone', async () => {
    const { sa } = await testKey();
    const seen: string[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      seen.push(`${init.method} ${url}`);
      if (url.includes('oauth2')) return Response.json({ access_token: 'tok' });
      if (init.method === 'POST') return Response.json({ id: 'new1' });
      if (init.method === 'PUT') return new Response('{}', { status: 404 });
      return new Response(null, { status: 410 });
    }) as unknown as typeof fetch;
    const c = googleCalendarClient(JSON.stringify(sa), 'abc@group.calendar.google.com', fakeFetch);
    const ev: CalendarEvent = {
      summary: 's',
      description: 'd',
      status: 'confirmed',
      start: { date: '2027-01-03' },
      end: { date: '2027-01-04' },
    };
    expect(await c.insert(ev)).toBe('new1');
    expect(await c.update('x', ev)).toBe(false);
    await c.remove('x');
    expect(seen.filter((s) => s.includes('oauth2'))).toHaveLength(1);
    expect(seen[1]).toBe(
      'POST https://www.googleapis.com/calendar/v3/calendars/abc%40group.calendar.google.com/events',
    );
  });

  it('reports a broken key as a sync error instead of crashing', async () => {
    const c = googleCalendarClient('not json', 'cal');
    await expect(c.insert({} as CalendarEvent)).rejects.toThrow('不是 JSON');
  });
});
