// 讀寫服事表的格子（schedule_cells）。指定格子是 locked 的格子，只經過 replaceFixed 改。
import { asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { scheduleCells } from '../db/schema';
import type { FixedRow } from '../schedule/normalize';
import type { SheetCell } from '../schedule/sheet';

export interface StoredCell extends SheetCell {
  updatedAt: string;
  updatedBy: string | null;
}

/** 一年的全部格子；名字欄位壞掉的列略過，不讓整頁打不開。 */
export async function readCells(d1: D1Database, year: number): Promise<StoredCell[]> {
  const rows = await drizzle(d1)
    .select()
    .from(scheduleCells)
    .where(eq(scheduleCells.year, year))
    .orderBy(asc(scheduleCells.date), asc(scheduleCells.role));
  const out: StoredCell[] = [];
  for (const r of rows) {
    let names: unknown;
    try {
      names = JSON.parse(r.names);
    } catch {
      continue;
    }
    if (!Array.isArray(names)) continue;
    out.push({
      date: r.date,
      role: r.role,
      names: names.map(String),
      locked: r.locked,
      updatedAt: r.updatedAt,
      updatedBy: r.updatedBy,
    });
  }
  return out;
}

/**
 * 換掉一年的指定格子：原本鎖住、這次沒列到的格子刪掉；列到的格子寫入並鎖住
 * （原本是排班排的格子也一樣，改成指定）。固定兩句，不管有幾格。
 * `guard` 是要一起成立的條件（例如設定的版本相符），跟其他句子放在同一個 batch 裡用。
 */
export function replaceFixed(
  d1: D1Database,
  year: number,
  rows: FixedRow[],
  who: string,
  guard: { sql: string; args: unknown[] } = { sql: '1', args: [] },
): D1PreparedStatement[] {
  const stmts = [
    d1
      .prepare(`DELETE FROM schedule_cells WHERE year = ? AND locked = 1 AND ${guard.sql}`)
      .bind(year, ...guard.args),
  ];
  const data = rows
    .filter((r) => r.names.length)
    .map((r) => [r.date, r.role, JSON.stringify(r.names)]);
  if (data.length) {
    stmts.push(
      d1
        .prepare(
          `INSERT INTO schedule_cells (year, date, role, names, locked, updated_at, updated_by)
           SELECT ?, json_extract(j.value, '$[0]'), json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]'), 1, ?, ?
           FROM json_each(?) AS j WHERE ${guard.sql}
           ON CONFLICT (year, date, role) DO UPDATE SET
             names = excluded.names, locked = 1, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
        )
        .bind(year, new Date().toISOString(), who, JSON.stringify(data), ...guard.args),
    );
  }
  return stmts;
}
