import { eq } from 'drizzle-orm';
import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import * as schema from '../src/db/schema';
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
    expect(await manageRes.text()).toContain('/schedules/assets/app.js');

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
});
