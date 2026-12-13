// 服事表的修改紀錄（schedule_changes）。每一種寫入都在同一個 batch 裡記一筆，
// 寫入失敗時紀錄也不會留下來。
import { desc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { scheduleChanges } from '../db/schema';

/** 一起成立才寫入的條件（例如設定的版本相符）；放進每一句的 WHERE。 */
export interface Guard {
  sql: string;
  args: unknown[];
}
export const ALWAYS: Guard = { sql: '1', args: [] };

export type ChangeAction = 'config' | 'cells' | 'solve' | 'member';

export interface Change {
  /** 成員異動不屬於某一年 */
  year: number | null;
  who: string;
  action: ChangeAction;
  summary: string;
  detail?: string | null;
}

export function logChange(d1: D1Database, ch: Change, guard: Guard = ALWAYS) {
  return d1
    .prepare(
      `INSERT INTO schedule_changes (year, who, action, summary, detail) SELECT ?, ?, ?, ?, ? WHERE ${guard.sql}`,
    )
    .bind(ch.year, ch.who, ch.action, ch.summary.slice(0, 200), ch.detail ?? null, ...guard.args);
}

export async function listChanges(d1: D1Database, year: number, limit = 200) {
  return drizzle(d1)
    .select({
      id: scheduleChanges.id,
      at: scheduleChanges.at,
      who: scheduleChanges.who,
      action: scheduleChanges.action,
      summary: scheduleChanges.summary,
      detail: scheduleChanges.detail,
    })
    .from(scheduleChanges)
    .where(eq(scheduleChanges.year, year))
    .orderBy(desc(scheduleChanges.id))
    .limit(limit);
}
