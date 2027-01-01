import { BOOK_BY_NAME, BOOKS } from './books';

/** 一天的 [舊約, 新約] 經文，例如 `['創世記 1:1–2:25', '馬太福音 1:1–25']`。 */
export type Reading = readonly [ot: string, nt: string];

/** 一年的讀經進度表，加上預先算好的對照表。 */
export interface Plan {
  year: number;
  /** 365，閏年 366。 */
  days: number;
  readings: readonly Reading[];
  /** 每個月有哪幾天。 */
  months: readonly { month: number; days: readonly number[] }[];
  /** 每卷書在哪幾天讀。 */
  bookDays: ReadonlyMap<string, readonly number[]>;
}

const DAY_MS = 86_400_000;

export const daysInYear = (year: number) =>
  (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / DAY_MS;

/** 台北日期 `YYYY-MM-DD` 是那一年的第幾天；年初以前是 0 或負數，過了年底會大於全年天數。 */
export const dayOfPlan = (year: number, date: string) =>
  Math.round((Date.parse(`${date}T00:00:00Z`) - Date.UTC(year, 0, 1)) / DAY_MS) + 1;

export function dateOfDay(year: number, day: number) {
  const date = new Date(Date.UTC(year, 0, day));
  return {
    month: date.getUTCMonth() + 1,
    date: date.getUTCDate(),
    weekday: '日一二三四五六'.charAt(date.getUTCDay()),
  };
}

/** 經文橫跨的書卷；多半一卷，換卷那天可能兩卷（`列王紀上 22:51–列王紀下 2:18`）。 */
export function booksOf(reading: string) {
  return reading
    .split('–')
    .map((side) => side.split(' ')[0] ?? '')
    .filter((name) => BOOK_BY_NAME.has(name));
}

export function buildPlan(year: number, readings: readonly Reading[]): Plan {
  const days = daysInYear(year);
  if (readings.length !== days) {
    throw new RangeError(`${year} needs ${days} days of readings, got ${readings.length}`);
  }
  const bookDays = new Map<string, number[]>();
  readings.forEach((reading, i) => {
    for (const book of new Set(reading.flatMap(booksOf))) {
      const list = bookDays.get(book);
      if (list) list.push(i + 1);
      else bookDays.set(book, [i + 1]);
    }
  });
  const months = Array.from({ length: 12 }, (_, i) => {
    const first = Math.round((Date.UTC(year, i, 1) - Date.UTC(year, 0, 1)) / DAY_MS) + 1;
    const length = new Date(Date.UTC(year, i + 1, 0)).getUTCDate();
    return { month: i + 1, days: Array.from({ length }, (_, d) => first + d) };
  });
  return { year, days, readings, months, bookDays };
}

export const clampDay = (plan: Plan, day: number) => Math.min(plan.days, Math.max(1, day));

export function readingOf(plan: Plan, day: number, part: 'ot' | 'nt') {
  const reading = plan.readings[day - 1];
  if (!reading) throw new RangeError(`no reading for day ${day} of ${plan.year}`);
  return part === 'ot' ? reading[0] : reading[1];
}

export interface Chapter {
  book: string;
  chapter: number;
  /** 詩篇是「第 23 篇」，其他是「第 3 章」。 */
  label: string;
  url: string;
}

function chapterOf(book: string, chapter: number): Chapter {
  return {
    book,
    chapter,
    label: `第 ${chapter} ${book === '詩篇' ? '篇' : '章'}`,
    // 新標點和合本，上帝版（繁體）
    url: `https://www.bible.com/bible/414/${BOOK_BY_NAME.get(book)?.code}.${chapter}.CUNP-${encodeURIComponent('上帝')}`,
  };
}

/** 這段經文要讀的每一章，依序。跨書卷時前一卷只到起始那一章（匯入時會檢查那是最後一章）。 */
export function chaptersOf(reading: string): Chapter[] {
  const [first = '', last = first] = booksOf(reading);
  // 「猶大書 1–25 節」只有一章，數字是節
  if (reading.endsWith('節')) return [chapterOf(first, 1)];
  const [from = '', to = ''] = reading.split('–');
  const start = Number(/ (\d+)/.exec(from)?.[1] ?? 1);
  // 結尾沒有冒號時：「1:1–25」的 25 是節，「詩篇 7–10」的 10 是篇
  const endsOnChapter = to.includes(':') || !from.includes(':');
  const end = endsOnChapter ? Number(/(\d+)(?::|$)/.exec(to)?.[1] ?? start) : start;
  const run = (book: string, a: number, b: number) =>
    Array.from({ length: b - a + 1 }, (_, i) => chapterOf(book, a + i));
  return first === last ? run(first, start, end) : [chapterOf(first, start), ...run(last, 1, end)];
}

/** 全年都沒排到的章，給後台提醒用，例如 `['列王紀下 25']`。 */
export function missingChapters(plan: Plan) {
  const planned = new Set(
    plan.readings.flatMap((reading) =>
      reading.flatMap(chaptersOf).map(({ book, chapter }) => `${book} ${chapter}`),
    ),
  );
  return BOOKS.flatMap(({ name, chapters }) =>
    Array.from({ length: chapters }, (_, i) => `${name} ${i + 1}`),
  ).filter((chapter) => !planned.has(chapter));
}
