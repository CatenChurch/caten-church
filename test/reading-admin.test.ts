import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { findReader, saveReader, setRead } from '../src/data/reading';
import { findPlan } from '../src/data/reading-plans';
import { readingMembers, settingChanges, settings, users } from '../src/db/schema';
import { normalizeReading, parsePlan } from '../src/reading/import';
import type { Plan } from '../src/reading/plan';
import { createUser, db, flashOf, get, post, signInAs } from './helpers';

const YEAR = 2027;

async function plan2027(): Promise<Plan> {
  const plan = await findPlan(env.DB, YEAR);
  if (!plan) throw new Error('the migration did not add the 2027 plan');
  return plan;
}

async function admin() {
  const [user] = await db()
    .insert(users)
    .values({ email: 'admin@example.com', isAdmin: true })
    .returning();
  return signInAs(user!.id);
}

const readingYear = async () =>
  (await db().select().from(settings)).find((row) => row.key === 'readingYear')?.value;

/** The plan as a table copied from Word: day, date, weekday, box, 舊約, box, 新約. */
const asTable = (plan: Plan, year = plan.year) =>
  plan.readings
    .map(([ot, nt], i) => {
      const date = new Date(Date.UTC(year, 0, i + 1));
      const day = `${year}年${date.getUTCMonth() + 1}月${date.getUTCDate()}日`;
      return [i + 1, day, '一', '□', ot, '□', nt].join('\t');
    })
    .join('\n');

describe('reading the church’s own notation', () => {
  it.each([
    ['創一 1〜二 25', 'ot', '創世記 1:1–2:25'],
    ['創十一 10〜十三 18', 'ot', '創世記 11:10–13:18'],
    ['創二一 1〜二三 20', 'ot', '創世記 21:1–23:20'],
    ['利十三 1〜59', 'ot', '利未記 13:1–59'],
    ['撒下十九 8 下〜二 十 26', 'ot', '撒母耳記下 19:8下–20:26'],
    ['王上十一 1〜43 上', 'ot', '列王紀上 11:1–43上'],
    ['王上二二 51〜王下 二 18', 'ot', '列王紀上 22:51–列王紀下 2:18'],
    ['詩七〜十篇', 'ot', '詩篇 7–10'],
    ['詩二十一〜二十五 篇', 'ot', '詩篇 21–25'],
    ['詩九十八〜一○二 篇', 'ot', '詩篇 98–102'],
    ['詩一一九 89〜176', 'ot', '詩篇 119:89–176'],
    ['詩一百一十七篇', 'ot', '詩篇 117'],
    ['俄 1〜21', 'ot', '俄巴底亞書 1–21 節'],
    ['可三 7 〜35', 'nt', '馬可福音 3:7–35'],
    ['約壹二 28〜三 10 上', 'nt', '約翰一書 2:28–3:10上'],
    ['猶 1～25', 'nt', '猶大書 1–25 節'],
    ['猶一', 'nt', '猶大書 1'],
    ['猶大書 1', 'nt', '猶大書 1'],
    ['猶大書', 'nt', '猶大書 1'],
    ['馬太福音 5:1-16', 'nt', '馬太福音 5:1–16'],
  ] as const)('%s', (text, part, expected) => {
    expect(normalizeReading(text, part)).toBe(expected);
  });

  it.each([
    ['a book of the other testament', '太一 1〜25', 'ot'],
    ['a chapter the book does not have', '創五一 1〜5', 'ot'],
    ['a second chapter on a one-chapter book', '猶 2', 'nt'],
    ['a lone verse on a one-chapter book', '猶 1 節', 'nt'],
    ['a chapter suffix on a one-chapter verse range', '猶 1〜25 章', 'nt'],
    ['a verse suffix on a multi-chapter range', '創 1–2 節', 'ot'],
    ['a half-verse marker on whole chapters', '詩七上〜十', 'ot'],
    ['a malformed Chinese numeral', '詩一百二五', 'ot'],
    ['a trailing dash on whole chapters', '詩 7–', 'ot'],
    ['an end before the start', '創三 1〜二 5', 'ot'],
    ['verses in the wrong order', '創三 9〜5', 'ot'],
    ['no end verse', '創三 1〜', 'ot'],
    ['skipping over a book', '創五十 1〜利一 5', 'ot'],
    ['text that is not a passage', '休息', 'ot'],
    ['nothing', '', 'nt'],
  ] as const)('refuses %s', (_label, text, part) => {
    expect(normalizeReading(text, part)).toBeNull();
  });

  it('leaves what the site stores as it is', async () => {
    for (const [ot, nt] of (await plan2027()).readings) {
      expect(normalizeReading(ot, 'ot')).toBe(ot);
      expect(normalizeReading(nt, 'nt')).toBe(nt);
    }
  });
});

describe('reading a pasted table', () => {
  it('takes the passages and ignores the other columns and the header', async () => {
    const plan = await plan2027();
    const table = `天\t日期\t星期\t\t舊約\t\t新約\n${asTable(plan)}\n`;
    expect(parsePlan(table, YEAR)).toEqual({ ok: true, readings: plan.readings });
    const csv = plan.readings.map((row) => row.join(',')).join('\r\n');
    expect(parsePlan(csv, YEAR)).toEqual({ ok: true, readings: plan.readings });
  });

  it('says what is wrong and where', async () => {
    const plan = await plan2027();
    const lines = asTable(plan).split('\n');
    lines[1] = '2\t2027年1月3日\t六\t□\t創九九 1〜2\t□\t太二 1〜23';
    lines[2] = '3\t2027年1月3日\t日\t□\t創六 1〜八 22';
    lines.pop();
    const result = parsePlan(lines.join('\n'), YEAR);
    expect(result).toMatchObject({ ok: false });
    expect(result.ok ? [] : result.errors).toEqual([
      '2027 年要有 365 天，貼上的是 364 列',
      '第 2 列（1/2）：日期寫的是 2027年1月3日',
      '第 2 列（1/2）：看不懂舊約「創九九 1〜2」',
      '第 3 列（1/3）：要有舊約、新約兩段經文，找到 1 段',
    ]);
  });
});

describe('/admin/reading', () => {
  it('is for admins only', async () => {
    const cookie = await signInAs((await createUser('王小明')).id);
    for (const path of ['', '/import', '/2027', '/2027/readers', '/2027/readers.csv']) {
      expect((await get(`/admin/reading${path}`, cookie)).status, path).toBe(404);
    }
    expect((await post('/admin/reading/2027/open', {}, cookie)).status).toBe(404);
    expect(await readingYear()).toBeUndefined();
  });

  it('opens and closes the page, and logs it', async () => {
    const cookie = await admin();
    expect((await get('/reading')).status).toBe(404);
    await post('/admin/reading/2027/open', {}, cookie);
    expect(await readingYear()).toBe('2027');
    expect((await get('/reading')).status).toBe(200);
    await post('/admin/reading/2027/close', {}, cookie);
    expect(await readingYear()).toBeUndefined();
    expect((await get('/reading')).status).toBe(404);
    expect(await db().select().from(settingChanges)).toMatchObject([
      { key: 'readingYear', oldValue: '', newValue: '2027' },
      { key: 'readingYear', oldValue: '2027', newValue: '' },
    ]);
    expect((await post('/admin/reading/2031/open', {}, cookie)).status).toBe(404);
  });

  it('imports next year’s plan without touching this year', async () => {
    const cookie = await admin();
    await post('/admin/reading/2027/open', {}, cookie);
    const plan = await plan2027();
    const table = `${asTable(plan, 2028)}\n366\t2028年12月31日\t日\t□\t詩二三篇\t□\t太五 1〜16`;
    const response = await post('/admin/reading/import', { year: '2028', text: table }, cookie);
    expect(flashOf(response)?.message).toBe('已儲存 2028 年進度表，共 366 天');
    expect((await findPlan(env.DB, 2028))?.readings.at(-1)).toEqual(['詩篇 23', '馬太福音 5:1–16']);
    expect(await readingYear()).toBe('2027');
    // Closing a year that is not the open one leaves the open one alone
    await post('/admin/reading/2028/close', {}, cookie);
    expect(await readingYear()).toBe('2027');
  });

  it('keeps the old plan and the pasted text when something is wrong', async () => {
    const cookie = await admin();
    const text = '創一 1〜二 25\t太一 1〜25';
    const response = await post('/admin/reading/import', { year: '2027', text }, cookie);
    expect(response.status).toBe(422);
    const html = await response.text();
    expect(html).toContain('貼上的是 1 列');
    expect(html).toContain('創一 1〜二 25');
    expect((await plan2027()).readings).toHaveLength(365);
    expect((await post('/admin/reading/import', { year: '116', text }, cookie)).status).toBe(422);
  });

  it('corrects one day and keeps people’s ticks', async () => {
    const cookie = await admin();
    const user = await createUser('王小明');
    const member = { displayName: '小明', goal: 'all', isPublic: true } as const;
    await saveReader(env.DB, await plan2027(), user.id, member);
    await setRead(env.DB, YEAR, user.id, { part: 'ot', day: 157, done: true });

    const before = (await plan2027()).readings;
    const path = '/admin/reading/2027/days/157';
    expect(await (await get(path, cookie)).text()).toContain('列王紀下 23:30下–25:26');
    const nt = before[156]?.[1] ?? '';
    await post(path, { ot: '王下二三 30 下〜二五 30', nt }, cookie);
    const after = (await plan2027()).readings;
    expect(after[156]).toEqual(['列王紀下 23:30下–25:30', nt]);
    expect(after.filter((_, i) => i !== 156)).toEqual(before.filter((_, i) => i !== 156));
    expect((await findReader(env.DB, YEAR, user.id))?.ot.charAt(156)).toBe('1');

    const bad = await post(path, { ot: '王下九九 1〜2', nt }, cookie);
    expect(bad.status).toBe(422);
    expect(await bad.text()).toContain('看不懂舊約');
    expect((await get('/admin/reading/2027/days/366', cookie)).status).toBe(404);
  });

  it('warns about chapters nobody is asked to read', async () => {
    const cookie = await admin();
    expect(await (await get('/admin/reading/2027', cookie)).text()).toContain('每一章都有排到');
    await post('/admin/reading/2027/days/1', { ot: '創一 1〜31', nt: '太一 1〜25' }, cookie);
    const html = await (await get('/admin/reading/2027', cookie)).text();
    expect(html).toContain('有 1 章沒有排到：創世記 2');
  });

  it('lists everyone, private readers too, and exports who finished what', async () => {
    const cookie = await admin();
    const plan = await plan2027();
    const all = '1'.repeat(365);
    const join = async (name: string, isPublic: boolean, read: { ot?: string; nt?: string }) => {
      const user = await createUser(name);
      await saveReader(env.DB, plan, user.id, { displayName: name, goal: 'all', isPublic });
      if (read.ot || read.nt) {
        await env.DB.prepare(
          'UPDATE reading_members SET ot = coalesce(?1, ot), nt = coalesce(?2, nt) WHERE user_id = ?3',
        )
          .bind(read.ot ?? null, read.nt ?? null, user.id)
          .run();
      }
    };
    await join('全本的人', true, { ot: all, nt: all });
    await join('低調的人', false, { nt: all });
    await join('=剛開始', true, {});
    expect(await db().select().from(readingMembers)).toHaveLength(3);

    const html = await (await get('/admin/reading/2027/readers', cookie)).text();
    expect(html).toContain('低調的人');
    expect(html).toContain('已讀完全本 1 位');

    const response = await get('/admin/reading/2027/readers.csv', cookie);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const lines = (await response.text()).split('\r\n');
    expect(lines[1]).toContain(
      '"全本的人","全本的人","全本的人@example.com","全本聖經","全本","365"',
    );
    expect(lines[2]).toContain('"新約","0","365","365"');
    expect(lines[2]).toContain('"不公開"');
    // Names cannot run as spreadsheet formulas
    expect(lines[3]).toContain(`"'=剛開始"`);
  });
});
