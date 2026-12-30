import { and, asc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { readingMembers } from '../db/schema';
import { EMPTY_BITS, PLAN_YEAR, type Part } from '../reading/progress';

export type Reader = typeof readingMembers.$inferSelect;

export const MAX_DISPLAY_NAME = 12;

export const readDisplayName = (value: unknown) =>
  typeof value === 'string'
    ? [...value.trim().replace(/\s+/g, ' ')].slice(0, MAX_DISPLAY_NAME).join('')
    : '';

const isReader = (userId: number) =>
  and(eq(readingMembers.year, PLAN_YEAR), eq(readingMembers.userId, userId));

export async function findReader(d1: D1Database, userId: number): Promise<Reader | undefined> {
  const [row] = await drizzle(d1).select().from(readingMembers).where(isReader(userId)).limit(1);
  return row;
}

/** Everyone who shares their progress, in the order they joined. */
export function listPublicReaders(d1: D1Database) {
  return drizzle(d1)
    .select({
      userId: readingMembers.userId,
      displayName: readingMembers.displayName,
      ot: readingMembers.ot,
      nt: readingMembers.nt,
    })
    .from(readingMembers)
    .where(and(eq(readingMembers.year, PLAN_YEAR), eq(readingMembers.isPublic, true)))
    .orderBy(asc(readingMembers.createdAt), asc(readingMembers.userId));
}

/** Joins the plan, or changes the name and visibility of someone who already has. */
export async function saveReader(
  d1: D1Database,
  userId: number,
  input: Pick<Reader, 'displayName' | 'isPublic'>,
) {
  await drizzle(d1)
    .insert(readingMembers)
    .values({ year: PLAN_YEAR, userId, ot: EMPTY_BITS, nt: EMPTY_BITS, ...input })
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
    .where(isReader(userId))
    .returning();
  return row;
}

const union = (a: string, b: string) =>
  [...a].map((bit, i) => (bit === '1' || b.charAt(i) === '1' ? '1' : '0')).join('');

/**
 * Statements that carry reading progress over when two accounts are merged: a year only the old
 * account joined moves as it is; for a year both joined, whatever either has read counts.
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
    return d1
      .prepare('UPDATE reading_members SET ot = ?1, nt = ?2 WHERE user_id = ?3 AND year = ?4')
      .bind(union(kept.ot, row.ot), union(kept.nt, row.nt), targetId, row.year);
  });
}
