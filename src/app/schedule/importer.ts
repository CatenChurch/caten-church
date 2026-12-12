// 匯入 Excel／CSV：把表格讀成「哪天、哪個崗位、誰」，跟目前的服事表比出要改的格子。
// 純函式，不碰畫面和網路，方便測試。
import type { Table } from '../../schedule/cells';
import { cellKey, label, splitNames } from '../../schedule/config';
import type { Prepared } from '../../schedule/pipeline';

export type Grid = unknown[][];

export interface CellChange {
  date: string;
  role: string;
  from: string[];
  to: string[];
}

export interface ImportDiff {
  changes: CellChange[];
  /** 設定檔指定的格子（灰色），檔案裡寫了不一樣的人：不會寫入 */
  skippedFixed: string[];
  /** 不是這一年的聚會日期 */
  unknownDates: string[];
  /** 設定裡沒有的崗位 */
  unknownRoles: string[];
  /** 那天沒有這個崗位（例如特別聚會只有幾個崗位） */
  notACell: string[];
  /** 不在任何崗位的人員名單裡（只提醒，照樣寫入） */
  unknownNames: string[];
}

export interface ImportOptions {
  /** 檔案裡空白的格子要不要清空；預設不動 */
  clearBlanks?: boolean;
}

const SKIP_LABELS = new Set(['行事曆', '節期', '聚會']);

const text = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return ymdOf(v);
  return String(v).trim();
};

const pad = (n: number) => String(n).padStart(2, '0');
const ymdOf = (d: Date) =>
  `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

/**
 * 認得 `1/3`、`2027/1/3`、`2027-01-03`，後面可以接聚會名稱（例如 `1/3長老封立`）。
 * 認不得回 null；年份跟這一年不同也照實回傳，交給呼叫的人判斷。
 */
export function parseCellDate(v: unknown, year: number): string | null {
  if (v instanceof Date) return ymdOf(v);
  const s = text(v);
  const m = /^(?:(\d{4})[/.-])?(\d{1,2})[/.-](\d{1,2})(?!\d)/.exec(s);
  if (!m) return null;
  const y = m[1] ? Number(m[1]) : year;
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}-${pad(mo)}-${pad(d)}`;
}

interface Entry {
  date: string;
  role: string;
  raw: string;
  dateText: string;
}

/**
 * 一張表可以是匯出的樣子（第一列日期、往下每列一個崗位），
 * 也可以反過來（第一欄日期、往右每欄一個崗位，像公開服事表）。哪個方向認得的日期多就用哪個。
 */
export function readGrid(grid: Grid, year: number): Entry[] {
  const rows = grid.map((r) => (Array.isArray(r) ? r : []));
  if (!rows.length) return [];
  const across = (rows[0] ?? []).slice(1).filter((v) => parseCellDate(v, year)).length;
  const down = rows.slice(1).filter((r) => parseCellDate(r[0], year)).length;
  const out: Entry[] = [];
  if (across >= down) {
    const header = rows[0]!;
    for (const r of rows.slice(1)) {
      const role = text(r[0]);
      if (!role || SKIP_LABELS.has(role)) continue;
      for (let j = 1; j < header.length; j++) {
        const date = parseCellDate(header[j], year);
        if (date) out.push({ date, role, raw: text(r[j]), dateText: text(header[j]) });
      }
    }
  } else {
    const header = rows[0]!;
    for (const r of rows.slice(1)) {
      const date = parseCellDate(r[0], year);
      if (!date) continue;
      for (let j = 1; j < header.length; j++) {
        const role = text(header[j]);
        if (!role || SKIP_LABELS.has(role)) continue;
        out.push({ date, role, raw: text(r[j]), dateText: text(r[0]) });
      }
    }
  }
  return out;
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** 把一張或多張表跟目前的服事表比，算出要改的格子。同一格出現多次以後面的為準。 */
export function diffImport(
  grids: Grid[],
  prep: Prepared,
  table: Table,
  opts: ImportOptions = {},
): ImportDiff {
  const { cfg, services } = prep;
  const rolesAt = new Map<string, Set<string>>();
  for (const s of services) {
    const set = rolesAt.get(s.date) ?? new Set<string>();
    for (const r of s.roles) set.add(r);
    rolesAt.set(s.date, set);
  }
  const known = new Set<string>();
  for (const r of cfg.roles.values()) for (const p of [...r.pool, ...r.manual]) known.add(p);

  const unknownDates = new Set<string>();
  const unknownRoles = new Set<string>();
  const notACell = new Set<string>();
  const skippedFixed = new Set<string>();
  const unknownNames = new Set<string>();
  const wanted = new Map<string, { date: string; role: string; to: string[] }>();

  for (const grid of grids) {
    for (const e of readGrid(grid, cfg.year)) {
      const names = splitNames(e.raw);
      if (!cfg.roles.has(e.role)) {
        if (names.length) unknownRoles.add(e.role);
        continue;
      }
      const roles = rolesAt.get(e.date);
      if (!roles) {
        if (names.length) unknownDates.add(e.dateText || e.date);
        continue;
      }
      if (!roles.has(e.role)) {
        if (names.length) notACell.add(`${label(e.date)} ${e.role}`);
        continue;
      }
      if (!names.length && !opts.clearBlanks) continue;
      const k = cellKey(e.date, e.role);
      const fixed = cfg.fixed.get(k);
      if (fixed) {
        if (names.length && !same(names, fixed)) skippedFixed.add(`${label(e.date)} ${e.role}`);
        continue;
      }
      wanted.set(k, { date: e.date, role: e.role, to: names });
    }
  }

  const order = new Map(services.map((s, i) => [s.date, i]));
  const roleOrder = [...cfg.roles.keys()];
  const changes: CellChange[] = [];
  for (const [k, w] of wanted) {
    const from = table.get(k) ?? [];
    if (same(from, w.to)) continue;
    changes.push({ date: w.date, role: w.role, from, to: w.to });
    for (const n of w.to) if (known.size && !known.has(n)) unknownNames.add(n);
  }
  changes.sort(
    (a, b) =>
      (order.get(a.date) ?? 0) - (order.get(b.date) ?? 0) ||
      roleOrder.indexOf(a.role) - roleOrder.indexOf(b.role),
  );
  return {
    changes,
    skippedFixed: [...skippedFixed],
    unknownDates: [...unknownDates],
    unknownRoles: [...unknownRoles],
    notACell: [...notACell],
    unknownNames: [...unknownNames],
  };
}

/** 讀 CSV（支援引號、逗號和換行在引號裡、Excel 的 BOM）。 */
export function parseCsv(input: string): string[][] {
  const s = input.replace(/^﻿/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
