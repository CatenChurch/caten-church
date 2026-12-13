// 讀寫服事表的格子（schedule_cells）。指定格子是 locked 的格子，只經過 replaceFixed 改。
import { asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { scheduleCells } from '../db/schema';
import type { FixedRow } from '../schedule/normalize';
import { type SheetCell, fixedOf } from '../schedule/sheet';
import { ALWAYS, type Guard, logChange } from './schedule-changes';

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
  guard: Guard = ALWAYS,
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

export interface CellChange {
  date: string;
  role: string;
  names: string[];
  /** 畫面上看到的舊值；跟現在不一樣代表有人同時改過 */
  expect: string[];
}

export type WriteCellsResult =
  | { ok: true; written: number }
  | { ok: false; locked: { date: string; role: string } }
  | {
      ok: false;
      conflicts: Array<{ date: string; role: string; now: string[]; expect: string[] }>;
    };

const sameNames = (a: string[], b: string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * 改服事表的格子（人手改、匯入、排班寫回），並記一筆修改紀錄。
 * 指定格子不能從這裡改；有任何一格跟 `expect` 不一樣就整批不寫。
 */
export async function writeCells(
  d1: D1Database,
  year: number,
  changes: CellChange[],
  who: string,
  log: { action: 'cells' | 'solve'; summary: string; detail?: string },
): Promise<WriteCellsResult> {
  const current = await readCells(d1, year);
  const now = new Map(current.map((r) => [`${r.date}|${r.role}`, r]));
  const hit = changes.find((ch) => now.get(`${ch.date}|${ch.role}`)?.locked);
  if (hit) return { ok: false, locked: { date: hit.date, role: hit.role } };
  const conflicts = changes
    .map((ch) => ({ ...ch, now: now.get(`${ch.date}|${ch.role}`)?.names ?? [] }))
    .filter((ch) => !sameNames(ch.now, ch.expect))
    .map(({ date, role, now: n, expect }) => ({ date, role, now: n, expect }));
  if (conflicts.length) return { ok: false, conflicts };

  const nowIso = new Date().toISOString();
  const stmts = changes.map((ch) =>
    ch.names.length
      ? d1
          .prepare(
            'INSERT INTO schedule_cells (year, date, role, names, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (year, date, role) DO UPDATE SET names = excluded.names, updated_at = excluded.updated_at, updated_by = excluded.updated_by WHERE schedule_cells.locked = 0',
          )
          .bind(year, ch.date, ch.role, JSON.stringify(ch.names.map((x) => x.trim())), nowIso, who)
      : d1
          .prepare(
            'DELETE FROM schedule_cells WHERE year = ? AND date = ? AND role = ? AND locked = 0',
          )
          .bind(year, ch.date, ch.role),
  );
  const detail =
    log.detail ??
    JSON.stringify(
      changes.map((ch) => ({ date: ch.date, role: ch.role, from: ch.expect, to: ch.names })),
    );
  stmts.push(
    logChange(d1, {
      year,
      who,
      action: log.action,
      summary: log.summary || `改了 ${changes.length} 格`,
      detail,
    }),
  );
  await d1.batch(stmts);
  return { ok: true, written: changes.length };
}

/**
 * 換掉一年的指定格子，並記一筆修改紀錄。`expect` 是畫面載入時的指定格子；
 * 跟現在不一樣代表有人同時改過，什麼都不寫，回傳 conflict。
 */
export async function saveFixed(
  d1: D1Database,
  year: number,
  items: FixedRow[],
  expect: FixedRow[],
  who: string,
  summary = '',
): Promise<{ ok: true; written: number } | { ok: false; conflict: true }> {
  const key = (r: FixedRow) => `${r.date}|${r.role}|${JSON.stringify(r.names)}`;
  const sameSet = (a: FixedRow[], b: FixedRow[]) =>
    a.length === b.length && a.map(key).sort().join('\n') === b.map(key).sort().join('\n');
  const now = fixedOf(await readCells(d1, year));
  if (!sameSet(now, expect)) return { ok: false, conflict: true };

  const before = new Map(now.map((r) => [`${r.date}|${r.role}`, r.names]));
  const after = new Map(items.map((r) => [`${r.date}|${r.role}`, r.names]));
  const diff = [...new Set([...before.keys(), ...after.keys()])]
    .map((k) => {
      const i = k.indexOf('|');
      const date = k.slice(0, i);
      const role = k.slice(i + 1);
      return { date, role, from: before.get(k) ?? [], to: after.get(k) ?? [] };
    })
    .filter((d) => !sameNames(d.from, d.to));
  if (!diff.length) return { ok: true, written: 0 };

  await d1.batch([
    ...replaceFixed(d1, year, items, who),
    logChange(d1, {
      year,
      who,
      action: 'cells',
      summary: summary || `修改指定格子 ${diff.length} 格`,
      detail: JSON.stringify(diff),
    }),
  ]);
  return { ok: true, written: diff.length };
}
