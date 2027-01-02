/** 讀經進度的規則，全部是純函式。「第幾天」從 1 開始，1 = 1 月 1 日；全年天數由計畫決定。 */
import { booksOf, readingOf, type Plan } from './plan';

export const PARTS = ['ot', 'nt'] as const;
export type Part = (typeof PARTS)[number];
export const PART_LABELS: Record<Part, string> = { ot: '舊約', nt: '新約' };
export const isPart = (value: unknown): value is Part => PARTS.some((part) => part === value);

/** 要讀全本，還是照獎勵辦法只讀一約。 */
export const GOALS = ['all', 'ot', 'nt'] as const;
export type Goal = (typeof GOALS)[number];
export const GOAL_LABELS: Record<Goal, string> = {
  all: '全本聖經',
  ot: '只讀舊約',
  nt: '只讀新約',
};
export const isGoal = (value: unknown): value is Goal => GOALS.some((goal) => goal === value);
export const partsOf = (goal: Goal): readonly Part[] => (goal === 'all' ? PARTS : [goal]);

/** 每天一個字元，`1` = 讀完。 */
export type Progress = Record<Part, string>;
/** 某個人的進度；「讀完一天」是指讀完他的目標那天要讀的部分。 */
export interface ReaderProgress extends Progress {
  goal: Goal;
}

export const emptyProgress = (days: number, goal: Goal = 'all'): ReaderProgress => ({
  goal,
  ot: '0'.repeat(days),
  nt: '0'.repeat(days),
});

const range = (from: number, to: number) =>
  Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
const allDays = (progress: Progress) => range(1, progress.ot.length);

export const isRead = (progress: Progress, part: Part, day: number) =>
  progress[part].charAt(day - 1) === '1';

export const isDayDone = (reader: ReaderProgress, day: number) =>
  partsOf(reader.goal).every((part) => isRead(reader, part, day));

/** 畫面上這一天的顏色：0 還沒讀、1 讀了一部分、2 讀完。 */
export function dayLevel(reader: ReaderProgress, day: number): 0 | 1 | 2 {
  if (isDayDone(reader, day)) return 2;
  return partsOf(reader.goal).some((part) => isRead(reader, part, day)) ? 1 : 0;
}

export const countRead = (bits: string) => bits.replaceAll('0', '').length;

export const isPartDone = (progress: Progress, part: Part) => !progress[part].includes('0');

export const daysDone = (reader: ReaderProgress) =>
  allDays(reader).filter((day) => isDayDone(reader, day)).length;

/** 自己的目標讀了百分之幾（0–100，不四捨五入）。 */
export function percentRead(reader: ReaderProgress) {
  const parts = partsOf(reader.goal);
  const read = parts.reduce((sum, part) => sum + countRead(reader[part]), 0);
  return (read / (reader.ot.length * parts.length)) * 100;
}

/** 今天以前還沒讀完的日子，由早到晚。 */
export const missedDays = (reader: ReaderProgress, today: number) =>
  range(1, Math.min(today - 1, reader.ot.length)).filter((day) => !isDayDone(reader, day));

interface OnTrack {
  kind: 'on-track';
}
interface OffTrack {
  kind: 'behind' | 'ahead';
  days: number;
}
export type Pace = OnTrack | OffTrack;

/** 和教會的進度比：今天以前都讀完就算跟上，今天還沒讀不算落後；今天也讀完且多讀才算超前。 */
export function paceOf(reader: ReaderProgress, today: number): Pace {
  const behind = missedDays(reader, today).length;
  if (behind > 0) return { kind: 'behind', days: behind };
  if (today >= 1 && today <= reader.ot.length && !isDayDone(reader, today)) {
    return { kind: 'on-track' };
  }
  const ahead = range(today + 1, reader.ot.length).filter(
    (day) => day >= 1 && isDayDone(reader, day),
  ).length;
  return ahead > 0 ? { kind: 'ahead', days: ahead } : { kind: 'on-track' };
}

/** 連續讀完幾天；今天還沒讀完時從昨天算起，不會因為天還沒過完就歸零。 */
export function streak(reader: ReaderProgress, today: number) {
  const last = Math.min(today, reader.ot.length);
  const from = last >= 1 && !isDayDone(reader, last) ? last - 1 : last;
  let day = from;
  while (day >= 1 && isDayDone(reader, day)) day -= 1;
  return Math.max(0, from - day);
}

export interface Cheer {
  title: string;
  text: string;
}

const DAY_MILESTONES: ReadonlySet<number> = new Set([7, 14, 30, 50, 100, 150, 200, 250, 300]);
const STREAK_MILESTONES: ReadonlySet<number> = new Set([7, 21, 40, 100, 200]);
const LAST_DAYS = 15;

function dayMilestone(done: number, days: number) {
  if (done === 1) return '第一天完成，好的開始';
  if (done === Math.ceil(days / 2)) return '已經走過一半';
  if (done === days - LAST_DAYS) return `只剩最後 ${LAST_DAYS} 天`;
  return DAY_MILESTONES.has(done) ? `已經讀完 ${done} 天` : undefined;
}

const finishedBook = (plan: Plan, progress: Progress, part: Part, day: number) =>
  booksOf(readingOf(plan, day, part)).find((book) =>
    plan.bookDays.get(book)?.every((d) => isRead(progress, part, d)),
  );

/** 勾了某一段之後要不要跳出鼓勵；同時符合好幾項時只選最重要的一項。 */
export function cheerFor(
  plan: Plan,
  before: ReaderProgress,
  after: ReaderProgress,
  tick: { part: Part; day: number; today: number },
): Cheer | null {
  const { part, day, today } = tick;
  if (isRead(before, part, day) || !isRead(after, part, day)) return null;

  if (PARTS.every((p) => isPartDone(after, p))) {
    return { title: '恭喜你讀完整本聖經', text: '舊約和新約全部讀完了，你真的做到了！' };
  }
  if (isPartDone(after, part)) {
    return { title: `${PART_LABELS[part]}全部讀完了`, text: '你好棒！繼續加油。' };
  }

  const done = daysDone(after);
  const milestone = done > daysDone(before) ? dayMilestone(done, plan.days) : undefined;
  if (milestone) return { title: '你好棒！', text: `${milestone}，繼續加油。` };

  const book = finishedBook(plan, after, part, day);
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
