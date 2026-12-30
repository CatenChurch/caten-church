import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeMembers } from '../src/data/members';
import { findReader, saveReader, setRead } from '../src/data/reading';
import { BOOK_CODES } from '../src/reading/books';
import {
  bibleUrl,
  booksOf,
  cheerFor,
  dateOfDay,
  dayOfPlan,
  EMPTY_BITS,
  missedDays,
  PLAN_DAYS,
  readingOf,
  streak,
  type Part,
  type Progress,
} from '../src/reading/progress';
import { createUser, flashOf, get, post, setCookieValue, signInAs } from './helpers';

/** Progress with these days fully read. */
const readDays = (...days: number[]): Progress => {
  const bits = [...EMPTY_BITS].map((_, i) => (days.includes(i + 1) ? '1' : '0')).join('');
  return { ot: bits, nt: bits };
};
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);
const without = (progress: Progress, part: Part, day: number): Progress => ({
  ...progress,
  [part]: `${progress[part].slice(0, day - 1)}0${progress[part].slice(day)}`,
});

const cheerCookie = (response: Response) => {
  const value = setCookieValue(response, 'reading_cheer');
  return value ? decodeURIComponent(value) : null;
};

describe('the 2027 plan', () => {
  it('has a reading for every day and covers all 66 books', () => {
    expect(PLAN_DAYS).toBe(365);
    const books = new Set(
      range(1, PLAN_DAYS).flatMap((day) => [
        ...booksOf(readingOf(day, 'ot')),
        ...booksOf(readingOf(day, 'nt')),
      ]),
    );
    expect([...books].sort()).toEqual([...BOOK_CODES.keys()].sort());
  });

  it('starts and ends on the right days', () => {
    expect(dayOfPlan('2026-12-31')).toBe(0);
    expect(dayOfPlan('2027-01-01')).toBe(1);
    expect(dayOfPlan('2027-12-31')).toBe(365);
    expect(dateOfDay(1)).toEqual({ month: 1, date: 1, weekday: '五' });
    expect(readingOf(1, 'ot')).toBe('創世記 1:1–2:25');
    expect(readingOf(365, 'nt')).toBe('啟示錄 22:1–21');
  });

  it('links to the chapter each passage starts in', () => {
    expect(bibleUrl('創世記 3:1–5:32')).toContain('/46/GEN.3.CUNP-');
    expect(bibleUrl('詩篇 7–10')).toContain('/46/PSA.7.');
    expect(bibleUrl('猶大書 1–25 節')).toContain('/46/JUD.1.');
    expect(booksOf('列王紀上 22:51–列王紀下 2:18')).toEqual(['列王紀上', '列王紀下']);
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

  it.each([
    ['the first day', readDays(1), 'nt', 1, 1, '你好棒！'],
    ['a finished book', readDays(...range(1, 22)), 'ot', 22, 22, '讀完創世記了'],
    ['a week in a row', readDays(1, ...range(10, 16)), 'nt', 16, 16, '連續 7 天'],
    ['catching up', readDays(...range(1, 9)), 'nt', 3, 9, '全部補上了'],
    ['the whole Bible', readDays(...range(1, 365)), 'nt', 365, 365, '恭喜你讀完整本聖經'],
  ] as const)('cheers for %s', (_label, after, part, day, now, title) => {
    expect(cheerFor(without(after, part, day), after, { part, day, today: now })?.title).toBe(
      title,
    );
  });

  it('stays quiet on ordinary days and when a tick is taken back', () => {
    const after = readDays(1, 2);
    expect(cheerFor(without(after, 'ot', 2), after, { part: 'ot', day: 2, today: 5 })).toBeNull();
    expect(cheerFor(after, without(after, 'ot', 2), { part: 'ot', day: 2, today: 5 })).toBeNull();
  });
});

describe('/reading', () => {
  beforeEach(() => {
    // 08:00 on 5 January in Taipei
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-05T00:00:00Z') });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function reader(name: string, isPublic = true) {
    const user = await createUser(name);
    await saveReader(env.DB, user.id, { displayName: name, isPublic });
    return { user, cookie: await signInAs(user.id) };
  }

  it('shows today to visitors without anyone’s name', async () => {
    await reader('王小明');
    const html = await (await get('/reading')).text();
    expect(html).toContain('第 5 天');
    expect(html).toContain(readingOf(5, 'ot'));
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

  it('lets a member join, needing a name', async () => {
    const user = await createUser('王小明');
    const cookie = await signInAs(user.id);
    expect(await (await get('/reading', cookie)).text()).toContain('value="王小明"');
    expect(flashOf(await post('/reading/join', { displayName: ' ' }, cookie))?.type).toBe('alert');
    expect(await findReader(env.DB, user.id)).toBeUndefined();

    await post('/reading/join', { displayName: '小明', isPublic: '1' }, cookie);
    expect(await findReader(env.DB, user.id)).toMatchObject({
      displayName: '小明',
      isPublic: true,
    });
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
    const row = await findReader(env.DB, user.id);
    expect(row?.ot).toBe(EMPTY_BITS);
    expect(row?.nt).toBe(`1${'0'.repeat(364)}`);
  });

  it('refuses future days, bad input and people who have not joined', async () => {
    const { user, cookie } = await reader('王小明');
    const future = await post('/reading/tick', { day: '6', part: 'ot', done: '1' }, cookie);
    expect(flashOf(future)?.message).toContain('還沒到');
    for (const fields of [
      { day: '0', part: 'ot' },
      { day: '366', part: 'ot' },
      { day: '1', part: 'xx' },
    ]) {
      await post('/reading/tick', { ...fields, done: '1' }, cookie);
    }
    expect(await findReader(env.DB, user.id)).toMatchObject({ ot: EMPTY_BITS, nt: EMPTY_BITS });

    const visitor = await post('/reading/tick', { day: '1', part: 'ot', done: '1' });
    expect(visitor.headers.get('location')).toBe('/login?next=/reading');
    const stranger = await createUser('路人');
    await post('/reading/tick', { day: '1', part: 'ot', done: '1' }, await signInAs(stranger.id));
    expect(await findReader(env.DB, stranger.id)).toBeUndefined();
  });

  it('shows other readers, except those who keep their progress private', async () => {
    const { cookie } = await reader('王小明');
    const open = await reader('陳美惠');
    await reader('林低調', false);
    await setRead(env.DB, open.user.id, { part: 'ot', day: 5, done: true });
    await setRead(env.DB, open.user.id, { part: 'nt', day: 5, done: true });
    const html = await (await get('/reading', cookie)).text();
    expect(html).toContain('這天已讀完：陳美惠');
    expect(html).not.toContain('林低調');
  });

  it('keeps the last day and the first day in place', async () => {
    const { user } = await reader('王小明');
    await setRead(env.DB, user.id, { part: 'ot', day: 1, done: true });
    const row = await setRead(env.DB, user.id, { part: 'ot', day: 365, done: true });
    expect(row?.ot).toBe(`1${'0'.repeat(363)}1`);
  });

  it('keeps what either account has read when two accounts are merged', async () => {
    const kept = await reader('王小明');
    const old = await reader('王小明舊帳號');
    await setRead(env.DB, kept.user.id, { part: 'ot', day: 1, done: true });
    await setRead(env.DB, old.user.id, { part: 'ot', day: 2, done: true });
    await mergeMembers(env.DB, kept.user.id, old.user.id);
    expect((await findReader(env.DB, kept.user.id))?.ot.startsWith('110')).toBe(true);

    const plain = await createUser('陳美惠');
    await mergeMembers(env.DB, plain.id, kept.user.id);
    expect(await findReader(env.DB, plain.id)).toMatchObject({ displayName: '王小明' });
  });
});
