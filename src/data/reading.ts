import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { toCsv } from '../csv';
import { profiles, readingMembers, users } from '../db/schema';
import { formatDateTime } from '../format';
import type { Plan } from '../reading/plan';
import { DEFAULT_BIBLE_VERSION, resolveBibleVersion, type BibleVersion } from '../reading/versions';
import {
  countRead,
  emptyProgress,
  GOAL_LABELS,
  isPartDone,
  missedDays,
  type Part,
  type Progress,
} from '../reading/progress';

export type Reader = typeof readingMembers.$inferSelect;

export const MAX_DISPLAY_NAME = 12;

export const readDisplayName = (value: unknown) =>
  typeof value === 'string'
    ? [...value.trim().replace(/\s+/g, ' ')].slice(0, MAX_DISPLAY_NAME).join('')
    : '';

const isReader = (year: number, userId: number) =>
  and(eq(readingMembers.year, year), eq(readingMembers.userId, userId));

export async function findReader(
  d1: D1Database,
  year: number,
  userId: number,
): Promise<Reader | undefined> {
  const [row] = await drizzle(d1)
    .select()
    .from(readingMembers)
    .where(isReader(year, userId))
    .limit(1);
  return row;
}

/** Everyone who shares their progress, in the order they joined. */
export function listPublicReaders(d1: D1Database, year: number) {
  return drizzle(d1)
    .select({
      userId: readingMembers.userId,
      displayName: readingMembers.displayName,
      goal: readingMembers.goal,
      ot: readingMembers.ot,
      nt: readingMembers.nt,
    })
    .from(readingMembers)
    .where(and(eq(readingMembers.year, year), eq(readingMembers.isPublic, true)))
    .orderBy(asc(readingMembers.createdAt), asc(readingMembers.userId));
}

/**
 * Joins the plan, or changes the name, goal and visibility of someone who already has.
 * A returning reader joining a new year keeps their most recently chosen Bible translation.
 */
export async function saveReader(
  d1: D1Database,
  plan: Plan,
  userId: number,
  input: Pick<Reader, 'displayName' | 'goal' | 'isPublic'>,
) {
  const db = drizzle(d1);
  const [previous] = await db
    .select({ bibleVersion: readingMembers.bibleVersion })
    .from(readingMembers)
    .where(eq(readingMembers.userId, userId))
    .orderBy(desc(readingMembers.year))
    .limit(1);
  await db
    .insert(readingMembers)
    .values({
      year: plan.year,
      userId,
      bibleVersion: resolveBibleVersion(previous?.bibleVersion),
      ...emptyProgress(plan.days),
      ...input,
    })
    .onConflictDoUpdate({
      target: [readingMembers.year, readingMembers.userId],
      set: { ...input, updatedAt: new Date().toISOString() },
    });
}

/**
 * Marks one reading as read or not. Only that day's character changes, in a single statement,
 * so two devices ticking different days at once do not overwrite each other.
 */
export async function setRead(
  d1: D1Database,
  year: number,
  userId: number,
  tick: { part: Part; day: number; done: boolean },
): Promise<Reader | undefined> {
  const column = tick.part === 'ot' ? readingMembers.ot : readingMembers.nt;
  const bits = sql`substr(${column}, 1, ${tick.day - 1}) || ${tick.done ? '1' : '0'} || substr(${column}, ${tick.day + 1})`;
  const [row] = await drizzle(d1)
    .update(readingMembers)
    .set({
      ...(tick.part === 'ot' ? { ot: bits } : { nt: bits }),
      updatedAt: new Date().toISOString(),
    })
    .where(isReader(year, userId))
    .returning();
  return row;
}

/**
 * Which translation the chapter links open. Not progress, so the last-updated time stays.
 * Returns false if the user has not joined this year's plan.
 */
export async function setBibleVersion(
  d1: D1Database,
  year: number,
  userId: number,
  bibleVersion: BibleVersion,
): Promise<boolean> {
  const [row] = await drizzle(d1)
    .update(readingMembers)
    .set({ bibleVersion })
    .where(isReader(year, userId))
    .returning({ userId: readingMembers.userId });
  return row !== undefined;
}

const union = (a: string, b: string) =>
  [...a].map((bit, i) => (bit === '1' || b.charAt(i) === '1' ? '1' : '0')).join('');

/**
 * Statements that carry reading progress over when two accounts are merged: a year only the old
 * account joined moves as it is; for a year both joined, whatever either has read counts, and
 * a non-default translation from the old account is kept if the target is still on the default.
 */
export async function mergeReadingStatements(d1: D1Database, targetId: number, fromId: number) {
  const db = drizzle(d1);
  const rowsOf = (userId: number) =>
    db.select().from(readingMembers).where(eq(readingMembers.userId, userId));
  const [target, from] = await Promise.all([rowsOf(targetId), rowsOf(fromId)]);
  const targetByYear = new Map(target.map((row) => [row.year, row]));
  return from.map((row) => {
    const kept = targetByYear.get(row.year);
    if (!kept) {
      return d1
        .prepare('UPDATE reading_members SET user_id = ?1 WHERE user_id = ?2 AND year = ?3')
        .bind(targetId, fromId, row.year);
    }
    const keptVersion = resolveBibleVersion(kept.bibleVersion);
    const bibleVersion =
      keptVersion !== DEFAULT_BIBLE_VERSION ? keptVersion : resolveBibleVersion(row.bibleVersion);
    return d1
      .prepare(
        'UPDATE reading_members SET ot = ?1, nt = ?2, bible_version = ?3 WHERE user_id = ?4 AND year = ?5',
      )
      .bind(union(kept.ot, row.ot), union(kept.nt, row.nt), bibleVersion, targetId, row.year);
  });
}

/** Everyone in a year's plan for the admins, including those hidden from the other readers. */
export function listAllReaders(d1: D1Database, year: number) {
  return drizzle(d1)
    .select({
      userId: readingMembers.userId,
      displayName: readingMembers.displayName,
      name: profiles.name,
      email: users.email,
      goal: readingMembers.goal,
      isPublic: readingMembers.isPublic,
      ot: readingMembers.ot,
      nt: readingMembers.nt,
      updatedAt: readingMembers.updatedAt,
    })
    .from(readingMembers)
    .innerJoin(users, eq(users.id, readingMembers.userId))
    .leftJoin(profiles, eq(profiles.userId, readingMembers.userId))
    .where(eq(readingMembers.year, year))
    .orderBy(asc(readingMembers.createdAt), asc(readingMembers.userId));
}

export type ReaderRow = Awaited<ReturnType<typeof listAllReaders>>[number];

/** What someone can be certified for, whatever goal they chose: the award goes by what was read. */
export function completionOf(progress: Progress) {
  const ot = isPartDone(progress, 'ot');
  const nt = isPartDone(progress, 'nt');
  if (ot && nt) return '全本';
  return ot ? '舊約' : nt ? '新約' : '';
}

export function readersCsv(rows: ReaderRow[], today: number) {
  return toCsv(
    [
      '名字',
      '會員姓名',
      'Email',
      '目標',
      '已讀完',
      '舊約已讀天數',
      '新約已讀天數',
      '全年天數',
      '落後天數',
      '公開進度',
      '最後更新',
    ],
    rows.map((row) => [
      row.displayName,
      row.name,
      row.email,
      GOAL_LABELS[row.goal],
      completionOf(row),
      countRead(row.ot),
      countRead(row.nt),
      row.ot.length,
      missedDays(row, today).length,
      row.isPublic ? '公開' : '不公開',
      formatDateTime(row.updatedAt),
    ]),
  );
}
