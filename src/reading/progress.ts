import { BOOK_CODES } from './books';
import { PLAN_2027 } from './plan-2027';

/** 讀經進度的規則，全部是純函式。「第幾天」從 1 開始，1 = 1 月 1 日。 */
export const PLAN_YEAR = 2027;
export const PLAN_DAYS = PLAN_2027.length;

export const PARTS = ['ot', 'nt'] as const;
export type Part = (typeof PARTS)[number];
export const PART_LABELS: Record<Part, string> = { ot: '舊約', nt: '新約' };

/** 每天一個字元，`1` = 讀完。 */
export type Progress = Record<Part, string>;

export const EMPTY_BITS = '0'.repeat(PLAN_DAYS);

const DAY_MS = 86_400_000;
const START = Date.UTC(PLAN_YEAR, 0, 1);
const ALL_DAYS = Array.from({ length: PLAN_DAYS }, (_, i) => i + 1);

export const isPart = (value: unknown): value is Part => PARTS.some((part) => part === value);

/** 台北日期 `YYYY-MM-DD` 是計畫的第幾天；開始以前是 0 或負數，結束以後大於 PLAN_DAYS。 */
export function dayOfPlan(date: string) {
  return Math.round((Date.parse(`${date}T00:00:00Z`) - START) / DAY_MS) + 1;
}

export function dateOfDay(day: number) {
  const date = new Date(START + (day - 1) * DAY_MS);
  return {
    month: date.getUTCMonth() + 1,
    date: date.getUTCDate(),
    weekday: '日一二三四五六'.charAt(date.getUTCDay()),
  };
}

export const clampDay = (day: number) => Math.min(PLAN_DAYS, Math.max(1, day));

/** 某一天的經文，例如 `創世記 1:1–2:25`。 */
export function readingOf(day: number, part: Part) {
  const row = PLAN_2027[day - 1];
  if (!row) throw new RangeError(`no reading for day ${day}`);
  return part === 'ot' ? row[0] : row[1];
}

/** 經文橫跨的書卷；多半一卷，換卷那天可能兩卷（`列王紀上 22:51–列王紀下 2:18`）。 */
export function booksOf(reading: string) {
  return reading
    .split('–')
    .map((side) => side.split(' ')[0] ?? '')
    .filter((name) => BOOK_CODES.has(name));
}

/** 在 bible.com 開啟這段經文的第一章（新標點和合本，神版）。 */
export function bibleUrl(reading: string) {
  const code = BOOK_CODES.get(booksOf(reading)[0] ?? '');
  // 「猶大書 1–25 節」只有一章，數字是節
  const chapter = reading.endsWith('節') ? '1' : (/ (\d+)/.exec(reading)?.[1] ?? '1');
  return `https://www.bible.com/bible/46/${code}.${chapter}.CUNP-${encodeURIComponent('神')}`;
}

export const isRead = (progress: Progress, part: Part, day: number) =>
  progress[part].charAt(day - 1) === '1';

/** 這一天讀了幾段：0、1 或 2。 */
export const partsRead = (progress: Progress, day: number) =>
  PARTS.filter((part) => isRead(progress, part, day)).length;

export const isDayDone = (progress: Progress, day: number) => partsRead(progress, day) === 2;

const countRead = (bits: string) => bits.replaceAll('0', '').length;

export const daysDone = (progress: Progress) =>
  ALL_DAYS.filter((day) => isDayDone(progress, day)).length;

/** 舊約加新約讀了百分之幾（0–100，不四捨五入）。 */
export const percentRead = (progress: Progress) =>
  ((countRead(progress.ot) + countRead(progress.nt)) / (PLAN_DAYS * 2)) * 100;

/** 今天以前還沒讀完的日子，由早到晚。 */
export const missedDays = (progress: Progress, today: number) =>
  ALL_DAYS.filter((day) => day < today && !isDayDone(progress, day));

/** 連續讀完幾天；今天還沒讀完時從昨天算起，不會因為天還沒過完就歸零。 */
export function streak(progress: Progress, today: number) {
  const last = Math.min(today, PLAN_DAYS);
  const from = last >= 1 && !isDayDone(progress, last) ? last - 1 : last;
  let day = from;
  while (day >= 1 && isDayDone(progress, day)) day -= 1;
  return Math.max(0, from - day);
}

export interface Cheer {
  title: string;
  text: string;
}

const DAY_MILESTONES: ReadonlyMap<number, string> = new Map([
  [1, '第一天完成，好的開始'],
  [7, '已經讀完 7 天'],
  [14, '已經讀完 14 天'],
  [30, '已經讀完 30 天'],
  [50, '已經讀完 50 天'],
  [100, '100 天達成'],
  [150, '150 天達成'],
  [183, '已經走過一半'],
  [200, '200 天達成'],
  [250, '250 天達成'],
  [300, '300 天達成'],
  [350, '只剩最後 15 天'],
]);
const STREAK_MILESTONES: ReadonlySet<number> = new Set([7, 21, 40, 100, 200]);

function finishedBook(progress: Progress, part: Part, day: number) {
  return booksOf(readingOf(day, part)).find((book) =>
    ALL_DAYS.filter((d) => booksOf(readingOf(d, part)).includes(book)).every((d) =>
      isRead(progress, part, d),
    ),
  );
}

/** 勾了某一段之後要不要跳出鼓勵；同時符合好幾項時只選最重要的一項。 */
export function cheerFor(
  before: Progress,
  after: Progress,
  tick: { part: Part; day: number; today: number },
): Cheer | null {
  const { part, day, today } = tick;
  if (isRead(before, part, day) || !isRead(after, part, day)) return null;

  const finished = PARTS.filter((p) => !after[p].includes('0'));
  if (finished.length === 2) {
    return { title: '恭喜你讀完整本聖經', text: '舊約和新約全部讀完了，你真的做到了！' };
  }
  if (finished.includes(part)) {
    return { title: `${PART_LABELS[part]}全部讀完了`, text: '你好棒！繼續加油。' };
  }

  const done = daysDone(after);
  const milestone = done > daysDone(before) ? DAY_MILESTONES.get(done) : undefined;
  if (milestone) return { title: '你好棒！', text: `${milestone}，繼續加油。` };

  const book = finishedBook(after, part, day);
  if (book) return { title: `讀完${book}了`, text: '又完成一卷書，你好棒！繼續加油。' };

  const run = streak(after, today);
  if (run > streak(before, today) && STREAK_MILESTONES.has(run)) {
    return { title: `連續 ${run} 天`, text: '每天都沒有停下來，繼續加油！' };
  }
  if (missedDays(before, today).length > 0 && missedDays(after, today).length === 0) {
    return { title: '全部補上了', text: '你已經跟上教會的進度，繼續加油！' };
  }
  return null;
}
