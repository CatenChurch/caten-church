import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeMembers } from '../src/data/members';
import { findReader, saveReader, setBibleVersion, setRead } from '../src/data/reading';
import { findPlan, savePlan } from '../src/data/reading-plans';
import { settings } from '../src/db/schema';
import { BOOKS } from '../src/reading/books';
import {
  booksOf,
  chaptersOf,
  dateOfDay,
  dayOfPlan,
  daysInYear,
  missingChapters,
  readingOf,
  type Plan,
  type Reading,
} from '../src/reading/plan';
import {
  cheerFor,
  dayLevel,
  daysDone,
  emptyProgress,
  missedDays,
  paceOf,
  percentRead,
  streak,
  type Goal,
  type Part,
  type ReaderProgress,
} from '../src/reading/progress';
import {
  bibleUrl,
  DEFAULT_BIBLE_VERSION,
  isBibleVersion,
  resolveBibleVersion,
} from '../src/reading/versions';
import { createUser, db, flashOf, get, post, setCookieValue, signInAs } from './helpers';

const YEAR = 2027;
const DAYS = 365;
const UNREAD = '0'.repeat(DAYS);

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);
const bitsOf = (days: number[]) => {
  const read = new Set(days);
  return range(1, DAYS)
    .map((day) => (read.has(day) ? '1' : '0'))
    .join('');
};
/** Progress with both readings done on these days. */
const readDays = (...days: number[]): ReaderProgress => {
  const bits = bitsOf(days);
  return { goal: 'all', ot: bits, nt: bits };
};
const ntOnly = (goal: Goal, ...days: number[]): ReaderProgress => ({
  goal,
  ot: UNREAD,
  nt: bitsOf(days),
});
const without = (progress: ReaderProgress, part: Part, day: number): ReaderProgress => ({
  ...progress,
  [part]: `${progress[part].slice(0, day - 1)}0${progress[part].slice(day)}`,
});

/** The 2027 plan the migration puts in the database. */
async function plan2027(): Promise<Plan> {
  const plan = await findPlan(env.DB, YEAR);
  if (!plan) throw new Error('the migration did not add the 2027 plan');
  return plan;
}

const cheerCookie = (response: Response) => {
  const value = setCookieValue(response, 'reading_cheer');
  return value ? decodeURIComponent(value) : null;
};

describe('the 2027 plan', () => {
  it('has a reading for every day and covers every chapter of the 66 books', async () => {
    const plan = await plan2027();
    expect(plan.readings).toHaveLength(DAYS);
    expect([...plan.bookDays.keys()].sort()).toEqual(BOOKS.map((book) => book.name).sort());
    expect(missingChapters(plan)).toEqual([]);
    const urls = plan.readings.flatMap((reading) =>
      reading.flatMap(chaptersOf).map(({ book, chapter }) => bibleUrl('cnv', book, chapter)),
    );
    expect(new Set(urls).size).toBe(1189);
  });

  it('starts and ends on the right days', async () => {
    const plan = await plan2027();
    expect(dayOfPlan(YEAR, '2026-12-31')).toBe(0);
    expect(dayOfPlan(YEAR, '2027-01-01')).toBe(1);
    expect(dayOfPlan(YEAR, '2027-12-31')).toBe(365);
    expect(dateOfDay(YEAR, 1)).toEqual({ month: 1, date: 1, weekday: '五' });
    expect(readingOf(plan, 1, 'ot')).toBe('創世記 1:1–2:25');
    expect(readingOf(plan, 365, 'nt')).toBe('啟示錄 22:1–21');
    expect(plan.months.map((month) => month.days.length)).toEqual([
      31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31,
    ]);
    expect(plan.months[11]?.days.at(-1)).toBe(365);
  });

  it.each([
    ['創世記 3:1–5:32', ['GEN.3', 'GEN.4', 'GEN.5']],
    ['馬太福音 1:1–25', ['MAT.1']],
    ['撒母耳記下 19:8下–20:26', ['2SA.19', '2SA.20']],
    ['詩篇 7–10', ['PSA.7', 'PSA.8', 'PSA.9', 'PSA.10']],
    ['詩篇 117', ['PSA.117']],
    ['詩篇 119:1–88', ['PSA.119']],
    ['猶大書 1–25 節', ['JUD.1']],
    ['列王紀上 22:51–列王紀下 2:18', ['1KI.22', '2KI.1', '2KI.2']],
  ])('links to every chapter of %s', (passage, codes) => {
    expect(chaptersOf(passage).map(({ book, chapter }) => `${book.code}.${chapter}`)).toEqual(
      codes,
    );
  });

  it.each([
    ['cunp-shangdi', '414/GEN.3.CUNP-%E4%B8%8A%E5%B8%9D'],
    ['cunp-shen', '46/GEN.3.CUNP-%E7%A5%9E'],
    ['cnv', '40/GEN.3.CNV'],
    ['csbt', '312/GEN.3.CSBT'],
    ['ccb', '1392/GEN.3.CCB'],
    ['ttvh', '3620/GEN.3.TTVH'],
  ] as const)('links to %s on bible.com', (version, path) => {
    const [first] = chaptersOf('創世記 3:1–5:32').map(({ book, chapter }) =>
      bibleUrl(version, book, chapter),
    );
    expect(first).toBe(`https://www.bible.com/bible/${path}`);
  });

  it('validates and resolves Bible versions safely', () => {
    expect(isBibleVersion('ttvh')).toBe(true);
    expect(isBibleVersion('xx')).toBe(false);
    expect(isBibleVersion('toString')).toBe(false);
    expect(isBibleVersion('__proto__')).toBe(false);
    expect(resolveBibleVersion('cnv')).toBe('cnv');
    expect(resolveBibleVersion('retired')).toBe(DEFAULT_BIBLE_VERSION);
    expect(resolveBibleVersion(undefined)).toBe(DEFAULT_BIBLE_VERSION);
  });

  it('knows both books on a day that changes books', () => {
    expect(booksOf('列王紀上 22:51–列王紀下 2:18')).toEqual(['列王紀上', '列王紀下']);
  });

  it('fails fast when a stored reading is invalid', () => {
    expect(() => chaptersOf('不存在的書 1:1–5')).toThrow(RangeError);
    expect(() => booksOf('不存在的書 1:1–5')).toThrow(RangeError);
  });
});

describe('leap years', () => {
  it('has 366 days in 2028', async () => {
    expect(daysInYear(2028)).toBe(366);
    expect(dayOfPlan(2028, '2028-12-31')).toBe(366);
    expect(dateOfDay(2028, 60)).toMatchObject({ month: 2, date: 29 });

    const user = await createUser('管理員');
    const { readings } = await plan2027();
    const extra: Reading = ['詩篇 23', '馬太福音 5:1–16'];
    await savePlan(env.DB, { year: 2028, readings: [...readings, extra], userId: user.id });
    const plan = await findPlan(env.DB, 2028);
    expect(plan?.days).toBe(366);
    expect(plan?.months[1]?.days).toHaveLength(29);
    expect(plan?.months[11]?.days.at(-1)).toBe(366);
  });
});

describe('progress rules', () => {
  it('counts the streak from yesterday while today is unfinished', () => {
    expect(streak(readDays(3, 4, 5), 6)).toBe(3);
    expect(streak(readDays(3, 4, 5, 6), 6)).toBe(4);
    expect(streak(readDays(3, 4), 6)).toBe(0);
    expect(streak(readDays(), 0)).toBe(0);
  });

  it('does not call today missed', () => {
    expect(missedDays(readDays(1, 3), 4)).toEqual([2]);
    expect(missedDays(readDays(), 0)).toEqual([]);
  });

  it('compares a reader with the church', () => {
    expect(paceOf(readDays(1, 3), 5)).toEqual({ kind: 'behind', days: 2 });
    expect(paceOf(readDays(1, 2, 3, 4), 5)).toEqual({ kind: 'on-track' });
    expect(paceOf(readDays(1, 2, 3, 4, 6), 5)).toEqual({ kind: 'on-track' });
    expect(paceOf(readDays(1, 2, 3, 4, 5, 6, 7), 5)).toEqual({ kind: 'ahead', days: 2 });
  });

  it('measures someone reading one testament by that testament', () => {
    const reader = ntOnly('nt', ...range(1, 73));
    expect(daysDone(reader)).toBe(73);
    expect(percentRead(reader)).toBe(20);
    expect(paceOf(reader, 74)).toEqual({ kind: 'on-track' });
    expect(dayLevel(reader, 1)).toBe(2);
    // The same ticks when aiming for the whole Bible
    const whole = ntOnly('all', ...range(1, 73));
    expect(daysDone(whole)).toBe(0);
    expect(percentRead(whole)).toBe(10);
    expect(dayLevel(whole, 1)).toBe(1);
  });

  it('counts every missed day once the year is over', () => {
    const almost = readDays(...range(1, 364));
    expect(missedDays(almost, 400)).toEqual([365]);
    expect(paceOf(almost, 400)).toEqual({ kind: 'behind', days: 1 });
    expect(streak(almost, 400)).toBe(364);
    expect(paceOf(readDays(...range(1, 365)), 400)).toEqual({ kind: 'on-track' });
  });

  it.each([
    ['the first day', readDays(1), 'nt', 1, 1, '你好棒！'],
    ['half the year', readDays(...range(1, 183)), 'nt', 183, 183, '你好棒！'],
    ['a finished book', readDays(...range(1, 22)), 'ot', 22, 22, '讀完創世記了'],
    ['a week in a row', readDays(1, ...range(10, 16)), 'nt', 16, 16, '連續 7 天'],
    ['catching up', readDays(...range(1, 9)), 'nt', 3, 9, '全部補上了'],
    ['the New Testament', ntOnly('nt', ...range(1, 365)), 'nt', 365, 365, '新約全部讀完了'],
    ['the whole Bible', readDays(...range(1, 365)), 'nt', 365, 365, '恭喜你讀完整本聖經'],
  ] as const)('cheers for %s', async (_label, after, part, day, now, title) => {
    const tick = { part, day, today: now };
    const cheer = cheerFor(await plan2027(), without(after, part, day), after, tick);
    expect(cheer?.title).toBe(title);
  });

  it('stays quiet on ordinary days and when a tick is taken back', async () => {
    const plan = await plan2027();
    const after = readDays(1, 2);
    const tick = { part: 'ot', day: 2, today: 5 } as const;
    expect(cheerFor(plan, without(after, 'ot', 2), after, tick)).toBeNull();
    expect(cheerFor(plan, after, without(after, 'ot', 2), tick)).toBeNull();
  });
});

describe('/reading', () => {
  beforeEach(async () => {
    // 08:00 on 5 January in Taipei
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-05T00:00:00Z') });
    await db()
      .insert(settings)
      .values({ key: 'readingYear', value: String(YEAR) });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function reader(name: string, options: { isPublic?: boolean; goal?: Goal } = {}) {
    const user = await createUser(name);
    const { isPublic = true, goal = 'all' } = options;
    await saveReader(env.DB, await plan2027(), user.id, { displayName: name, goal, isPublic });
    return { user, cookie: await signInAs(user.id) };
  }

  it('does not exist, and is not in the menu, until an admin opens a plan', async () => {
    expect(await (await get('/about')).text()).toContain('href="/reading"');
    expect(await (await get('/sitemap.xml')).text()).toContain('/reading<');
    await db().delete(settings);
    const { cookie } = await reader('王小明');
    expect((await get('/reading', cookie)).status).toBe(404);
    expect((await post('/reading/tick', { day: '1', part: 'ot', done: '1' }, cookie)).status).toBe(
      404,
    );
    expect((await post('/reading/version', { day: '1', version: 'cnv' }, cookie)).status).toBe(404);
    expect(await (await get('/about')).text()).not.toContain('href="/reading"');
    expect(await (await get('/sitemap.xml')).text()).not.toContain('/reading<');
  });

  it('shows today to visitors without anyone’s name', async () => {
    await reader('王小明');
    const html = await (await get('/reading')).text();
    expect(html).toContain('第 5 天');
    expect(html).toContain(readingOf(await plan2027(), 5, 'ot'));
    expect(html).toContain('/login?next=/reading');
    expect(html).not.toContain('王小明');
  });

  it('turns to the new day at midnight in Taipei', async () => {
    vi.setSystemTime(new Date('2027-01-05T15:59:00Z'));
    expect(await (await get('/reading')).text()).toContain('第 5 天');
    vi.setSystemTime(new Date('2027-01-05T16:00:00Z'));
    expect(await (await get('/reading')).text()).toContain('第 6 天');
  });

  it('counts down before the plan starts', async () => {
    vi.setSystemTime(new Date('2026-12-30T04:00:00Z'));
    const html = await (await get('/reading')).text();
    expect(html).toContain('還有 2 天開始');
    expect(html).toContain('第 1 天');
  });

  it('stays on the last day after the year is over, and can still be ticked', async () => {
    const { user, cookie } = await reader('王小明');
    vi.setSystemTime(new Date('2028-01-10T04:00:00Z'));
    const fresh = await signInAs(user.id);
    const html = await (await get('/reading', fresh)).text();
    expect(html).toContain('第 365 天');
    expect(html).toContain('2027 年的讀經計畫結束了');
    expect(html).toContain('還差 365 天');
    expect(html).not.toContain('今天讀完了');
    await post('/reading/tick', { day: '365', part: 'ot', done: '1' }, fresh);
    expect((await findReader(env.DB, YEAR, user.id))?.ot.endsWith('1')).toBe(true);
    expect(cookie).not.toBe(fresh);
  });

  it('lets a member join, needing a name', async () => {
    const user = await createUser('王小明');
    const cookie = await signInAs(user.id);
    expect(await (await get('/reading', cookie)).text()).toContain('value="王小明"');
    expect(flashOf(await post('/reading/join', { displayName: ' ' }, cookie))?.type).toBe('alert');
    expect(await findReader(env.DB, YEAR, user.id)).toBeUndefined();

    await post('/reading/join', { displayName: '小明', goal: 'nt', isPublic: '1' }, cookie);
    expect(await findReader(env.DB, YEAR, user.id)).toMatchObject({
      displayName: '小明',
      goal: 'nt',
      isPublic: true,
    });
  });

  it('lets a reader change name, goal and visibility without losing ticks', async () => {
    const { user, cookie } = await reader('王小明');
    const friend = await reader('陳美惠');
    await setRead(env.DB, YEAR, user.id, { part: 'nt', day: 1, done: true });

    const hide = await post('/reading/join', { displayName: '小明', goal: 'nt' }, cookie);
    expect(flashOf(hide)?.message).toBe('已儲存');
    expect(await findReader(env.DB, YEAR, user.id)).toMatchObject({
      displayName: '小明',
      goal: 'nt',
      isPublic: false,
      nt: `1${'0'.repeat(364)}`,
    });
    expect(await (await get('/reading', cookie)).text()).toContain('（你，其他人看不到）');
    expect(await (await get('/reading', friend.cookie)).text()).not.toContain('小明');

    await post('/reading/join', { displayName: '小明', goal: 'all', isPublic: '1' }, cookie);
    expect(await (await get('/reading', friend.cookie)).text()).toContain('小明');
  });

  it('shows someone reading the New Testament only that, and that they keep up', async () => {
    const { user, cookie } = await reader('王小明', { goal: 'nt' });
    for (const day of range(1, 4)) {
      await setRead(env.DB, YEAR, user.id, { part: 'nt', day, done: true });
    }
    const plan = await plan2027();
    const html = await (await get('/reading', cookie)).text();
    expect(html).toContain(readingOf(plan, 5, 'nt'));
    expect(html).not.toContain(readingOf(plan, 5, 'ot'));
    expect(html).toContain('跟上了');
    expect(html).toContain('只讀新約，讀完 4 天');
  });

  it('opens chapters in the translation each reader picked', async () => {
    const { user, cookie } = await reader('王小明');
    const friend = await reader('陳美惠');
    await setRead(env.DB, YEAR, user.id, { part: 'ot', day: 1, done: true });
    const before = await findReader(env.DB, YEAR, user.id);
    const initialHtml = await (await get('/reading', cookie)).text();
    expect(initialHtml).toContain('/bible/414/');
    expect(initialHtml).not.toContain('onchange=');
    expect(initialHtml).not.toContain('<noscript>');

    const response = await post('/reading/version', { day: '3', version: 'cnv' }, cookie);
    expect(response.headers.get('location')).toBe('/reading?day=3#day');
    expect(flashOf(response)?.message).toBe('章節連結已切換為新譯本');
    // Only the translation changes, not the ticks or when they were last updated
    expect(await findReader(env.DB, YEAR, user.id)).toEqual({ ...before, bibleVersion: 'cnv' });
    const html = await (await get('/reading', cookie)).text();
    expect(html).toContain('/bible/40/');
    expect(html).toContain('另開 YouVersion，新譯本');
    expect(html).not.toContain('/bible/414/');
    expect(await (await get('/reading', friend.cookie)).text()).toContain('/bible/414/');

    // It stays after other settings are saved, and nonsense is ignored without flashing
    await post('/reading/join', { displayName: '小明', goal: 'all', isPublic: '1' }, cookie);
    const bad = await post('/reading/version', { day: '999', version: 'xx' }, cookie);
    expect(bad.headers.get('location')).toBe('/reading?day=365#day');
    expect(flashOf(bad)).toBeNull();
    const missingDay = await post('/reading/version', { day: 'abc', version: 'toString' }, cookie);
    expect(missingDay.headers.get('location')).toBe('/reading?day=5#day');
    expect(flashOf(missingDay)).toBeNull();
    expect((await findReader(env.DB, YEAR, user.id))?.bibleVersion).toBe('cnv');

    // A retired version stored in the database falls back to the default instead of failing
    await env.DB.prepare('UPDATE reading_members SET bible_version = ?1 WHERE user_id = ?2')
      .bind('retired', user.id)
      .run();
    const fallbackHtml = await (await get('/reading', cookie)).text();
    expect(fallbackHtml).toContain('/bible/414/');
    expect(fallbackHtml).toContain('另開 YouVersion，新標點和合本（上帝版）');
  });

  it('offers the translation only to people who joined', async () => {
    const visitor = await (await get('/reading')).text();
    expect(visitor).toContain('/bible/414/');
    expect(visitor).not.toContain('id="bible-version"');
    const response = await post('/reading/version', { day: '1', version: 'cnv' });
    expect(response.headers.get('location')).toBe('/login?next=/reading');

    const stranger = await createUser('路人');
    const strangerCookie = await signInAs(stranger.id);
    expect(await (await get('/reading', strangerCookie)).text()).not.toContain(
      'id="bible-version"',
    );
    const ignored = await post('/reading/version', { day: '2', version: 'cnv' }, strangerCookie);
    expect(ignored.headers.get('location')).toBe('/reading?day=2#day');
    expect(flashOf(ignored)).toBeNull();
    expect(await findReader(env.DB, YEAR, stranger.id)).toBeUndefined();
  });

  it('carries a reader’s chosen translation into next year’s plan', async () => {
    const { user } = await reader('王小明');
    await setBibleVersion(env.DB, YEAR, user.id, 'ttvh');

    const { readings } = await plan2027();
    const extra: Reading = ['詩篇 23', '馬太福音 5:1–16'];
    await savePlan(env.DB, { year: 2028, readings: [...readings, extra], userId: user.id });
    const plan2028 = await findPlan(env.DB, 2028);
    if (!plan2028) throw new Error('2028 plan missing');
    await saveReader(env.DB, plan2028, user.id, {
      displayName: '王小明',
      goal: 'all',
      isPublic: true,
    });
    expect((await findReader(env.DB, 2028, user.id))?.bibleVersion).toBe('ttvh');
  });

  it('ticks, cheers once, and unticks', async () => {
    const { user, cookie } = await reader('王小明');
    const first = await post('/reading/tick', { day: '1', part: 'ot', done: '1' }, cookie);
    expect(first.headers.get('location')).toBe('/reading?day=1#day');
    expect(cheerCookie(first)).toBeNull();
    const second = await post('/reading/tick', { day: '1', part: 'nt', done: '1' }, cookie);
    const cheer = setCookieValue(second, 'reading_cheer');
    expect(cheerCookie(second)).toContain('你好棒！');

    const page = await get('/reading?day=1', `${cookie}; reading_cheer=${cheer}`);
    expect(await page.text()).toContain('第一天完成');
    expect(setCookieValue(page, 'reading_cheer')).toBe('');

    await post('/reading/tick', { day: '1', part: 'ot', done: '0' }, cookie);
    const row = await findReader(env.DB, YEAR, user.id);
    expect(row?.ot).toBe(UNREAD);
    expect(row?.nt).toBe(`1${'0'.repeat(364)}`);
  });

  it('lets a reader tick days ahead and shows how far ahead they are', async () => {
    const { cookie } = await reader('王小明');
    for (const day of range(1, 6)) {
      for (const part of ['ot', 'nt']) {
        await post('/reading/tick', { day: String(day), part, done: '1' }, cookie);
      }
    }
    expect(await (await get('/reading', cookie)).text()).toContain('超前 1 天');
  });

  it('refuses bad input and people who have not joined', async () => {
    const { user, cookie } = await reader('王小明');
    for (const fields of [
      { day: '0', part: 'ot' },
      { day: '366', part: 'ot' },
      { day: '1', part: 'xx' },
    ]) {
      await post('/reading/tick', { ...fields, done: '1' }, cookie);
    }
    expect(await findReader(env.DB, YEAR, user.id)).toMatchObject({ ot: UNREAD, nt: UNREAD });

    const visitor = await post('/reading/tick', { day: '1', part: 'ot', done: '1' });
    expect(visitor.headers.get('location')).toBe('/login?next=/reading');
    const stranger = await createUser('路人');
    await post('/reading/tick', { day: '1', part: 'ot', done: '1' }, await signInAs(stranger.id));
    expect(await findReader(env.DB, YEAR, stranger.id)).toBeUndefined();
  });

  it('shows other readers, except those who keep their progress private', async () => {
    const { cookie } = await reader('王小明');
    const open = await reader('陳美惠');
    await reader('林低調', { isPublic: false });
    await setRead(env.DB, YEAR, open.user.id, { part: 'ot', day: 5, done: true });
    await setRead(env.DB, YEAR, open.user.id, { part: 'nt', day: 5, done: true });
    const html = await (await get('/reading', cookie)).text();
    expect(html).toContain('這天已讀完：陳美惠');
    expect(html).not.toContain('林低調');
  });

  it('links every square of the year to its day', async () => {
    const { cookie } = await reader('王小明');
    const html = await (await get('/reading', cookie)).text();
    expect(html.match(/tabindex="-1"/g)).toHaveLength(DAYS);
    expect(html).toContain('href="/reading?day=200#day"');
  });

  it('keeps the last day and the first day in place', async () => {
    const { user } = await reader('王小明');
    await setRead(env.DB, YEAR, user.id, { part: 'ot', day: 1, done: true });
    const row = await setRead(env.DB, YEAR, user.id, { part: 'ot', day: 365, done: true });
    expect(row?.ot).toBe(`1${'0'.repeat(363)}1`);
  });

  it('keeps what either account has read and their translation when two accounts are merged', async () => {
    const kept = await reader('王小明');
    const old = await reader('王小明舊帳號');
    await setRead(env.DB, YEAR, kept.user.id, { part: 'ot', day: 1, done: true });
    await setRead(env.DB, YEAR, old.user.id, { part: 'ot', day: 2, done: true });
    await setBibleVersion(env.DB, YEAR, old.user.id, 'cnv');
    await mergeMembers(env.DB, kept.user.id, old.user.id);
    const merged = await findReader(env.DB, YEAR, kept.user.id);
    expect(merged?.ot.startsWith('110')).toBe(true);
    expect(merged?.bibleVersion).toBe('cnv');

    // If the target already picked a non-default translation, it stays
    const other = await reader('王小明另一帳號');
    await setBibleVersion(env.DB, YEAR, other.user.id, 'ttvh');
    await mergeMembers(env.DB, kept.user.id, other.user.id);
    expect((await findReader(env.DB, YEAR, kept.user.id))?.bibleVersion).toBe('cnv');

    // Moving a year only the old account joined keeps its translation too
    const plain = await createUser('陳美惠');
    await mergeMembers(env.DB, plain.id, kept.user.id);
    expect(await findReader(env.DB, YEAR, plain.id)).toMatchObject({
      displayName: '王小明',
      bibleVersion: 'cnv',
    });
  });
});

it('starts everyone with nothing read', () => {
  expect(emptyProgress(366)).toEqual({ goal: 'all', ot: '0'.repeat(366), nt: '0'.repeat(366) });
});
