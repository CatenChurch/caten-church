import { count, desc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import { readingMembers, readingPlans, settingChanges, settings } from '../db/schema';
import { buildPlan, type Plan, type Reading } from '../reading/plan';

const storedReadings = z.array(z.tuple([z.string(), z.string()]));

export async function findPlan(d1: D1Database, year: number): Promise<Plan | undefined> {
  const [row] = await drizzle(d1)
    .select({ readings: readingPlans.readings })
    .from(readingPlans)
    .where(eq(readingPlans.year, year))
    .limit(1);
  return row && buildPlan(year, storedReadings.parse(JSON.parse(row.readings)));
}

/** Every year's plan with how many people joined, newest first. */
export function listPlans(d1: D1Database) {
  return drizzle(d1)
    .select({
      year: readingPlans.year,
      updatedAt: readingPlans.updatedAt,
      readers: count(readingMembers.userId),
    })
    .from(readingPlans)
    .leftJoin(readingMembers, eq(readingMembers.year, readingPlans.year))
    .groupBy(readingPlans.year)
    .orderBy(desc(readingPlans.year));
}

/** Adds a year's plan or replaces its readings. What people have ticked stays. */
export async function savePlan(
  d1: D1Database,
  plan: { year: number; readings: readonly Reading[]; userId: number },
) {
  const row = { readings: JSON.stringify(plan.readings), updatedBy: plan.userId };
  await drizzle(d1)
    .insert(readingPlans)
    .values({ year: plan.year, ...row })
    .onConflictDoUpdate({
      target: readingPlans.year,
      set: { ...row, updatedAt: new Date().toISOString() },
    });
}

/** Corrects one day in place, so two people fixing different days do not undo each other. */
export async function saveDay(
  d1: D1Database,
  edit: { year: number; day: number; reading: Reading; userId: number },
) {
  const index = edit.day - 1;
  const [ot, nt] = edit.reading;
  await drizzle(d1)
    .update(readingPlans)
    .set({
      readings: sql`json_set(${readingPlans.readings}, ${`$[${index}][0]`}, ${ot}, ${`$[${index}][1]`}, ${nt})`,
      updatedBy: edit.userId,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(readingPlans.year, edit.year));
}

/** Opens a year's plan on the site, or closes the page when `next` is empty. Logged like any setting. */
export async function setReadingYear(
  d1: D1Database,
  change: { current: string; next: string; userId: number },
) {
  if (change.current === change.next) return;
  const db = drizzle(d1);
  const key = 'readingYear';
  const log = db
    .insert(settingChanges)
    .values({ key, oldValue: change.current, newValue: change.next, userId: change.userId });
  if (change.next === '') {
    await db.batch([log, db.delete(settings).where(eq(settings.key, key))]);
    return;
  }
  const row = {
    value: change.next,
    updatedBy: change.userId,
    updatedAt: new Date().toISOString(),
  };
  await db.batch([
    log,
    db
      .insert(settings)
      .values({ key, ...row })
      .onConflictDoUpdate({ target: settings.key, set: row }),
  ]);
}
