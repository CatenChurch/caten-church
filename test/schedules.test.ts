import { eq } from 'drizzle-orm';
import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import * as schema from '../src/db/schema';
import { env } from 'cloudflare:test';
import { loadPublicSchedule, loadRecentSchedule } from '../src/data/schedules';
import { BASE, createUser, db, get, signInAs } from './helpers';

const SAMPLE_YAML = `year: 2027
roles:
  - name: 司會
    pool: [王小明, 李小華]
  - name: 司琴
    pool: [陳大文, 林美玲]
rules: []
`;

function apiReq(method: string, path: string, body?: unknown, cookie?: string) {
  return exports.default.fetch(
    new Request(`${BASE}${path}`, {
      method,
      redirect: 'manual',
      headers: {
        Origin: BASE,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
  );
}

async function createAdmin(name = 'admin') {
  const user = await createUser(name);
  await db().update(schema.users).set({ isAdmin: true }).where(eq(schema.users.id, user.id));
  return user;
}

describe('service schedules integration', () => {
  it('shows empty public page before any schedule year exists', async () => {
    const res = await get('/schedules');
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('尚未發布服事表資料');
  });

  it('redirects guests and blocks uninvited members from workbench and API', async () => {
    const guest = await get('/schedules/manage');
    expect(guest.status).toBe(302);
    expect(guest.headers.get('location')).toBe('/login?next=%2Fschedules%2Fmanage');

    const guestApi = await apiReq('GET', '/api/schedules/me');
    expect(guestApi.status).toBe(401);

    const member = await createUser('ordinary');
    const cookie = await signInAs(member.id);

    const memberPage = await get('/schedules/manage', cookie);
    expect(memberPage.status).toBe(403);

    const memberApi = await apiReq('GET', '/api/schedules/me', undefined, cookie);
    expect(memberApi.status).toBe(403);
  });

  it('allows site admin to create year, edit cells, manage schedule members, and keeps scheduler isolated from /admin', async () => {
    const admin = await createAdmin('pastor');
    const adminCookie = await signInAs(admin.id);

    // Site admin automatically resolves as schedule admin
    const meRes = await apiReq('GET', '/api/schedules/me', undefined, adminCookie);
    expect(meRes.status).toBe(200);
    expect(await meRes.json()).toMatchObject({ email: 'pastor@example.com', role: 'admin' });

    // Workbench shell loads for site admin
    const manageRes = await get('/schedules/manage', adminCookie);
    expect(manageRes.status).toBe(200);
    const shell = await manageRes.text();
    expect(shell).toContain('/schedules/assets/app.js');
    // 少了 DOCTYPE 會進相容模式，深色主題的表頭字會卡在淺色
    expect(shell.startsWith('<!DOCTYPE html>')).toBe(true);

    // Create year 2027
    const createRes = await apiReq(
      'POST',
      '/api/schedules/years',
      { year: 2027, yaml: SAMPLE_YAML },
      adminCookie,
    );
    expect(createRes.status).toBe(201);

    // Duplicate year returns 409
    const dupRes = await apiReq(
      'POST',
      '/api/schedules/years',
      { year: 2027, yaml: SAMPLE_YAML },
      adminCookie,
    );
    expect(dupRes.status).toBe(409);

    // Invite scheduler by email
    const schedUser = await createUser('王小明');
    const schedCookie = await signInAs(schedUser.id);
    const inviteRes = await apiReq(
      'POST',
      '/api/schedules/members',
      { email: schedUser.email, name: '王小明', role: 'scheduler' },
      adminCookie,
    );
    expect(inviteRes.status).toBe(201);

    // Scheduler can access workbench and edit cells, but cannot touch /admin or config/members
    expect((await get('/schedules/manage', schedCookie)).status).toBe(200);
    expect((await get('/admin/members', schedCookie)).status).toBe(404);
    expect((await apiReq('GET', '/api/schedules/members', undefined, schedCookie)).status).toBe(
      403,
    );
    expect(
      (
        await apiReq(
          'PUT',
          '/api/schedules/years/2027/config',
          { yaml: SAMPLE_YAML, version: 1, summary: 'try' },
          schedCookie,
        )
      ).status,
    ).toBe(403);

    // Unknown role rejected
    const badRole = await apiReq(
      'PATCH',
      '/api/schedules/years/2027/cells',
      {
        changes: [{ date: '2027-01-03', role: '不存在', names: ['王小明'], expect: [] }],
        summary: 'bad role',
      },
      schedCookie,
    );
    expect(badRole.status).toBe(400);

    // Valid cell write by scheduler
    const patchRes = await apiReq(
      'PATCH',
      '/api/schedules/years/2027/cells',
      {
        changes: [{ date: '2027-01-03', role: '司會', names: ['王小明'], expect: [] }],
        summary: '安排 1/3 司會',
      },
      schedCookie,
    );
    expect(patchRes.status).toBe(200);

    // Optimistic lock conflict when expect is stale
    const conflictRes = await apiReq(
      'PATCH',
      '/api/schedules/years/2027/cells',
      {
        changes: [{ date: '2027-01-03', role: '司會', names: ['李小華'], expect: [] }],
        summary: 'stale write',
      },
      adminCookie,
    );
    expect(conflictRes.status).toBe(409);

    // Public schedule page displays the filled cell
    const pubRes = await get('/schedules?year=2027&q=1');
    expect(pubRes.status).toBe(200);
    const pubHtml = await pubRes.text();
    expect(pubHtml).toContain('2027 年');
    expect(pubHtml).toContain('王小明');

    // Member's "我的服事" matches by profile name
    const myDuties = await get('/account/schedules', schedCookie);
    expect(myDuties.status).toBe(200);
    const dutiesHtml = await myDuties.text();
    expect(dutiesHtml).toContain('司會');
    expect(dutiesHtml).toContain('1/3');

    // Changes audit log recorded
    const changesRes = await apiReq(
      'GET',
      '/api/schedules/years/2027/changes',
      undefined,
      schedCookie,
    );
    expect(changesRes.status).toBe(200);
    const changes = (await changesRes.json()) as Array<{ summary: string }>;
    expect(changes.some((c) => c.summary === '安排 1/3 司會')).toBe(true);
  });

  it('shows an email-less admin by profile name in the changes log', async () => {
    // e.g. a site admin who signed up with LINE and has no email on file
    const admin = await createAdmin('牧師');
    await db().update(schema.users).set({ email: null }).where(eq(schema.users.id, admin.id));
    const cookie = await signInAs(admin.id);
    const created = await apiReq(
      'POST',
      '/api/schedules/years',
      { year: 2027, yaml: SAMPLE_YAML },
      cookie,
    );
    expect(created.status).toBe(201);

    const res = await apiReq('GET', '/api/schedules/years/2027/changes', undefined, cookie);
    const changes = (await res.json()) as Array<{ who: string; at: string }>;
    expect(changes[0]!.who).toBe('牧師');
    expect(Number.isNaN(Date.parse(changes[0]!.at))).toBe(false);

    const yearRes = await apiReq('GET', '/api/schedules/years/2027', undefined, cookie);
    expect(((await yearRes.json()) as { updatedBy: string }).updatedBy).toBe('牧師');
  });

  it('lets an admin add an earlier year after a later one exists', async () => {
    const admin = await createAdmin('pastor');
    const cookie = await signInAs(admin.id);
    const y2027 = await apiReq(
      'POST',
      '/api/schedules/years',
      { year: 2027, yaml: SAMPLE_YAML },
      cookie,
    );
    expect(y2027.status).toBe(201);
    const y2026 = await apiReq(
      'POST',
      '/api/schedules/years',
      { year: 2026, yaml: SAMPLE_YAML.replace('year: 2027', 'year: 2026') },
      cookie,
    );
    expect(y2026.status).toBe(201);

    const years = (await (
      await apiReq('GET', '/api/schedules/years', undefined, cookie)
    ).json()) as Array<{
      year: number;
    }>;
    expect(years.map((y) => y.year)).toEqual([2027, 2026]);

    const saved = await apiReq(
      'PATCH',
      '/api/schedules/years/2026/cells',
      {
        changes: [{ date: '2026-12-27', role: '司會', names: ['王小明'], expect: [] }],
        summary: '安排 12/27 司會',
      },
      cookie,
    );
    expect(saved.status).toBe(200);
  });

  it('shows fixed assignments from the config on the public page and in my duties', async () => {
    const admin = await createAdmin('pastor');
    const cookie = await signInAs(admin.id);
    const leader = await createUser('領唱者');
    const yaml = `${SAMPLE_YAML}fixed:\n  1/3: {司琴: 領唱者}\n`;
    const created = await apiReq('POST', '/api/schedules/years', { year: 2027, yaml }, cookie);
    expect(created.status).toBe(201);

    const pub = await (await get('/schedules?year=2027&q=1')).text();
    expect(pub).toContain('領唱者');

    const duties = await (await get('/account/schedules', await signInAs(leader.id))).text();
    expect(duties).toContain('司琴');
    expect(duties).toContain('1/3');
  });

  it('opens the year that still has Sundays to serve, and shows events and special services', async () => {
    const admin = await createAdmin('pastor');
    const cookie = await signInAs(admin.id);
    const y2027 = `${SAMPLE_YAML}events:\n  1/3: 新年主日\n`;
    expect(
      (await apiReq('POST', '/api/schedules/years', { year: 2027, yaml: y2027 }, cookie)).status,
    ).toBe(201);
    // 2026 只為了放年末禱告會
    const y2026 = `${SAMPLE_YAML.replace('year: 2027', 'year: 2026')}extra_services:\n  - {date: 12/31, name: 年末禱告會, roles: [司琴]}\n`;
    expect(
      (await apiReq('POST', '/api/schedules/years', { year: 2026, yaml: y2026 }, cookie)).status,
    ).toBe(201);
    for (const [year, date, role, name] of [
      [2027, '2027-01-03', '司會', '王小明'],
      [2026, '2026-12-31', '司琴', '陳大文'],
    ] as const) {
      const res = await apiReq(
        'PATCH',
        `/api/schedules/years/${year}/cells`,
        { changes: [{ date, role, names: [name], expect: [] }], summary: 'test' },
        cookie,
      );
      expect(res.status).toBe(200);
    }

    const dec = new Date('2026-12-12T04:00:00Z');
    const def = await loadPublicSchedule(env.DB, undefined, dec);
    expect(def?.year).toBe(2027);
    expect(def?.services.find((s) => s.date === '2027-01-03')?.tags).toEqual(['新年主日']);

    const y26 = await loadPublicSchedule(env.DB, 2026, dec);
    const nye = y26?.services.find((s) => s.date === '2026-12-31');
    expect(nye).toMatchObject({ name: '年末禱告會', extra: true, cells: { 司琴: ['陳大文'] } });

    const html = await (await get('/schedules?year=2027&q=1')).text();
    expect(html).toContain('新年主日');

    // 預設的「近期」：前一週到未來三個月，跨年，沒人排的聚會不列
    const recent = await loadRecentSchedule(env.DB, dec);
    expect(recent?.services.map((s) => s.date)).toEqual(['2026-12-31', '2027-01-03']);
    expect(recent?.services.map((s) => s.year)).toEqual([2026, 2027]);
  });

  it('edits settings section by section with forms, and keeps YAML in step', async () => {
    const admin = await createAdmin('pastor');
    const adminCookie = await signInAs(admin.id);
    const schedUser = await createUser('得瑋');
    const schedCookie = await signInAs(schedUser.id);
    await apiReq('POST', '/api/schedules/years', { year: 2027, yaml: SAMPLE_YAML }, adminCookie);
    await apiReq(
      'POST',
      '/api/schedules/members',
      { email: schedUser.email, role: 'scheduler' },
      adminCookie,
    );

    type YearJson = {
      yaml: string;
      version: number;
      config: {
        roles: Array<{ name: string; pool: string[] }>;
        unavailable: Array<{ person: string; when: string; note: string }>;
        events: Array<{ date: string; name: string }>;
        rules: Array<{ id: string; text: string; status: string; type: string }>;
      };
    };
    const load = async (cookie = adminCookie) =>
      (await (
        await apiReq('GET', '/api/schedules/years/2027', undefined, cookie)
      ).json()) as YearJson;

    // The YAML was split into tables when the year was created
    let y = await load();
    expect(y.version).toBe(1);
    expect(y.config.roles.map((r) => r.name)).toEqual(['司會', '司琴']);
    expect(y.config.roles[0]!.pool).toEqual(['王小明', '李小華']);

    // Scheduler may add 不能服事 and 行事曆; YAML is regenerated from the tables
    const unav = await apiReq(
      'PUT',
      '/api/schedules/years/2027/config/unavailable',
      {
        items: [
          { person: '王小明', when: 'Q2', note: '出國' },
          { person: '李小華', when: 'Q3', only: true, note: '' },
        ],
        version: y.version,
      },
      schedCookie,
    );
    expect(unav.status).toBe(200);
    y = await load(schedCookie);
    expect(y.version).toBe(2);
    expect(y.config.unavailable).toEqual([
      { person: '王小明', when: 'Q2', only: false, note: '出國' },
      { person: '李小華', when: 'Q3', only: true, note: '' },
    ]);
    expect(y.yaml).toContain('王小明: [Q2]');
    expect(y.yaml).toMatch(/available_only:\s*\n\s*李小華: \[Q3\]/);

    const events = await apiReq(
      'PUT',
      '/api/schedules/years/2027/config/events',
      { items: [{ date: '3/28', name: '復活節/聖餐' }], version: y.version },
      schedCookie,
    );
    expect(events.status).toBe(200);
    y = await load();
    expect(y.config.events).toEqual([{ date: '2027-03-28', name: '復活節/聖餐' }]);

    // Stale version is rejected and nothing changes
    const stale = await apiReq(
      'PUT',
      '/api/schedules/years/2027/config/events',
      { items: [], version: 1 },
      schedCookie,
    );
    expect(stale.status).toBe(409);
    expect((await load()).config.events).toHaveLength(1);

    // Bad input gets a Chinese error, not a 500
    const badWhen = await apiReq(
      'PUT',
      '/api/schedules/years/2027/config/unavailable',
      { items: [{ person: '王小明', when: '下個月' }], version: y.version },
      schedCookie,
    );
    expect(badWhen.status).toBe(400);
    expect(((await badWhen.json()) as { error: string }).error).toContain('不能服事有問題');

    // Scheduler cannot change roles or rules; admin can
    const roles = y.config.roles.map((r) =>
      r.name === '司琴' ? { ...r, pool: [...r.pool, '張以琳'] } : r,
    );
    expect(
      (
        await apiReq(
          'PUT',
          '/api/schedules/years/2027/config/roles',
          { items: roles, version: y.version },
          schedCookie,
        )
      ).status,
    ).toBe(403);
    const rolesRes = await apiReq(
      'PUT',
      '/api/schedules/years/2027/config/roles',
      { items: roles, version: y.version },
      adminCookie,
    );
    expect(rolesRes.status).toBe(200);
    y = await load();
    expect(y.config.roles[1]!.pool).toContain('張以琳');
    expect(y.yaml).toContain('張以琳');

    // Anyone invited can propose a rule in plain Chinese; it stays pending and out of scheduling
    const propose = await apiReq(
      'POST',
      '/api/schedules/years/2027/rules',
      { text: '王小明每月第一週不排司會' },
      schedCookie,
    );
    expect(propose.status).toBe(201);
    y = await load();
    expect(y.config.rules).toEqual([
      expect.objectContaining({
        id: '提1',
        status: 'pending',
        type: 'note',
        text: '王小明每月第一週不排司會',
      }),
    ]);
    expect(y.yaml).toContain('status: pending');

    // Admin writes it as a rule and turns it on
    const rules = [
      {
        ...y.config.rules[0]!,
        type: 'when',
        status: 'active',
        params: { if: { week_of_month: 1 }, forbid: [{ role: '司會', person: '王小明' }] },
      },
    ];
    const ruleRes = await apiReq(
      'PUT',
      '/api/schedules/years/2027/config/rules',
      { items: rules, version: y.version },
      adminCookie,
    );
    expect(ruleRes.status).toBe(200);
    y = await load();
    expect(y.config.rules[0]).toMatchObject({ status: 'active', type: 'when' });
    expect(y.yaml).not.toContain('status:');

    // A broken rule is refused with the solver's own message
    const broken = await apiReq(
      'PUT',
      '/api/schedules/years/2027/config/rules',
      { items: [{ ...rules[0], params: {} }], version: y.version },
      adminCookie,
    );
    expect(broken.status).toBe(400);

    // Full YAML import (advanced) replaces the tables
    const imported = await apiReq(
      'PUT',
      '/api/schedules/years/2027/config',
      { yaml: SAMPLE_YAML, version: y.version },
      adminCookie,
    );
    expect(imported.status).toBe(200);
    y = await load();
    expect(y.config.rules).toEqual([]);
    expect(y.config.unavailable).toEqual([]);

    const log = (await (
      await apiReq('GET', '/api/schedules/years/2027/changes', undefined, adminCookie)
    ).json()) as Array<{ summary: string }>;
    expect(log.map((c) => c.summary)).toEqual(
      expect.arrayContaining([
        '修改不能服事',
        '修改崗位',
        '提出規則 提1：王小明每月第一週不排司會',
      ]),
    );
  });

  it('splits a year saved before the tables existed on first read', async () => {
    const admin = await createAdmin('pastor');
    const adminCookie = await signInAs(admin.id);
    await db().insert(schema.scheduleYears).values({ year: 2026, configYaml: SAMPLE_YAML });
    const res = await apiReq('GET', '/api/schedules/years/2026', undefined, adminCookie);
    const y = (await res.json()) as { version: number; config: { roles: unknown[] } };
    expect(y.version).toBe(1);
    expect(y.config.roles).toHaveLength(2);
    // 拆進資料表後，舊的 YAML 就不再存著
    const [row] = await db()
      .select()
      .from(schema.scheduleYears)
      .where(eq(schema.scheduleYears.year, 2026));
    expect(row?.configYaml).toBe('');
    expect(row?.normalizedAt).not.toBeNull();
  });

  it('keeps the settings only in the tables: no YAML is stored when creating or saving', async () => {
    const admin = await createAdmin('pastor');
    const cookie = await signInAs(admin.id);
    await apiReq('POST', '/api/schedules/years', { year: 2027, yaml: SAMPLE_YAML }, cookie);
    const stored = async () =>
      (await db().select().from(schema.scheduleYears).where(eq(schema.scheduleYears.year, 2027)))[0]
        ?.configYaml;
    expect(await stored()).toBe('');
    const res = await apiReq(
      'PUT',
      '/api/schedules/years/2027/config/events',
      { items: [{ date: '3/28', name: '復活節' }], version: 1 },
      cookie,
    );
    expect(res.status).toBe(200);
    expect(await stored()).toBe('');
    // 公開頁照樣從資料表組出聚會和行事曆
    const pub = await loadPublicSchedule(env.DB, 2027);
    expect(pub?.services.find((s) => s.date === '2027-03-28')?.tags).toEqual(['復活節']);
  });

  it('writes no change log when a save is rejected as stale', async () => {
    const admin = await createAdmin('pastor');
    const adminCookie = await signInAs(admin.id);
    await apiReq('POST', '/api/schedules/years', { year: 2027, yaml: SAMPLE_YAML }, adminCookie);
    const changes = async () =>
      (
        (await (
          await apiReq('GET', '/api/schedules/years/2027/changes', undefined, adminCookie)
        ).json()) as unknown[]
      ).length;

    const ok = await apiReq(
      'PUT',
      '/api/schedules/years/2027/config/events',
      { items: [{ date: '3/28', name: '復活節' }], version: 1 },
      adminCookie,
    );
    expect(ok.status).toBe(200);
    const before = await changes();

    const stale = await apiReq(
      'PUT',
      '/api/schedules/years/2027/config/events',
      { items: [], version: 1, summary: '不該留下紀錄' },
      adminCookie,
    );
    expect(stale.status).toBe(409);
    expect(await changes()).toBe(before);
  });

  it('keeps the workbench open when an old year cannot be split into tables', async () => {
    const admin = await createAdmin('pastor');
    const adminCookie = await signInAs(admin.id);
    const dupYaml = `year: 2026
roles:
  - name: 司會
    pool: [王小明]
  - name: 司會
    pool: [李小華]
rules: []
`;
    await db().insert(schema.scheduleYears).values({ year: 2026, configYaml: dupYaml });
    for (let i = 0; i < 2; i++) {
      const res = await apiReq('GET', '/api/schedules/years/2026', undefined, adminCookie);
      expect(res.status).toBe(200);
      const y = (await res.json()) as { yaml: string; config: unknown };
      expect(y.config).toBeNull();
      expect(y.yaml).toBe(dupYaml);
    }
  });

  it('explains duplicates in Chinese instead of failing in the database', async () => {
    const admin = await createAdmin('pastor');
    const adminCookie = await signInAs(admin.id);
    await apiReq('POST', '/api/schedules/years', { year: 2027, yaml: SAMPLE_YAML }, adminCookie);
    const put = (section: string, items: unknown[]) =>
      apiReq(
        'PUT',
        `/api/schedules/years/2027/config/${section}`,
        { items, version: 1 },
        adminCookie,
      );
    const expectDup = async (res: Response) => {
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toContain('重複');
    };

    await expectDup(
      await put('groups', [
        { name: '敬拜團', members: ['王小明'] },
        { name: ' 敬拜團 ', members: ['李小華'] },
      ]),
    );
    await expectDup(
      await put('events', [
        { date: '3/28', name: '復活節' },
        { date: '2027-03-28', name: '聖餐' },
      ]),
    );
    await expectDup(
      await put('extraServices', [
        { date: '12/24', name: '平安夜', roles: ['司會'] },
        { date: '12/24', name: '報佳音', roles: ['司琴'] },
      ]),
    );
    await expectDup(
      await apiReq(
        'PUT',
        '/api/schedules/years/2027/fixed',
        {
          items: [
            { date: '1/3', role: '司會', names: ['王小明'] },
            { date: '1/3', role: '司會', names: ['李小華'] },
          ],
          expect: [],
        },
        adminCookie,
      ),
    );

    // Nothing was written
    const y = (await (
      await apiReq('GET', '/api/schedules/years/2027', undefined, adminCookie)
    ).json()) as { version: number };
    expect(y.version).toBe(1);
  });

  it('keeps one copy of each cell: 指定格子 are locked cells that win over an earlier solve', async () => {
    const admin = await createAdmin('pastor');
    const cookie = await signInAs(admin.id);
    await apiReq('POST', '/api/schedules/years', { year: 2027, yaml: SAMPLE_YAML }, cookie);
    const patch = (names: string[], expect: string[]) =>
      apiReq(
        'PATCH',
        '/api/schedules/years/2027/cells',
        { changes: [{ date: '2027-01-03', role: '司會', names, expect }], summary: 'test' },
        cookie,
      );
    const putFixed = (items: unknown[], expect: unknown[]) =>
      apiReq('PUT', '/api/schedules/years/2027/fixed', { items, expect }, cookie);
    const year = async () =>
      (await (await apiReq('GET', '/api/schedules/years/2027', undefined, cookie)).json()) as {
        yaml: string;
        cells: Array<{ date: string; role: string; names: string[]; locked: boolean }>;
      };

    // 先排了王小明，後來指定李小華：同一格只剩一份，是李小華
    expect((await patch(['王小明'], [])).status).toBe(200);
    const fixed = [{ date: '2027-01-03', role: '司會', names: ['李小華'] }];
    expect((await putFixed(fixed, [])).status).toBe(200);
    let y = await year();
    expect(y.cells).toEqual([
      expect.objectContaining({
        date: '2027-01-03',
        role: '司會',
        names: ['李小華'],
        locked: true,
      }),
    ]);
    expect(y.yaml).toContain('fixed:');
    const pub = await loadPublicSchedule(env.DB, 2027);
    expect(pub?.services.find((s) => s.date === '2027-01-03')?.cells).toEqual({ 司會: ['李小華'] });

    // 指定格子不能從服事表直接改
    const blocked = await patch(['王小明'], ['李小華']);
    expect(blocked.status).toBe(400);
    expect(((await blocked.json()) as { error: string }).error).toContain('指定格子');

    // 別人同時改過指定格子：409
    expect((await putFixed([], [])).status).toBe(409);

    // 刪掉指定：那一格清空
    expect((await putFixed([], fixed)).status).toBe(200);
    y = await year();
    expect(y.cells).toEqual([]);
    expect(y.yaml).not.toContain('fixed:');
  });

  it('imports fixed: from a YAML as locked cells and replaces the old ones', async () => {
    const admin = await createAdmin('pastor');
    const cookie = await signInAs(admin.id);
    const yaml = `${SAMPLE_YAML}fixed:\n  1/3: {司琴: 陳大文}\n`;
    await apiReq('POST', '/api/schedules/years', { year: 2027, yaml }, cookie);
    const imported = await apiReq(
      'PUT',
      '/api/schedules/years/2027/config',
      { yaml: `${SAMPLE_YAML}fixed:\n  1/10: {司會: 王小明}\n`, version: 1 },
      cookie,
    );
    expect(imported.status).toBe(200);
    const y = (await (
      await apiReq('GET', '/api/schedules/years/2027', undefined, cookie)
    ).json()) as {
      cells: Array<{ date: string; role: string; names: string[]; locked: boolean }>;
    };
    expect(y.cells).toEqual([
      expect.objectContaining({
        date: '2027-01-10',
        role: '司會',
        names: ['王小明'],
        locked: true,
      }),
    ]);
  });
});
