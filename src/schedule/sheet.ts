// 網站上的服事表：每一格（某次聚會 × 某崗位）只存一份，在 schedule_cells。
// 指定格子＝鎖住的格子（locked）：人手決定、排班不會動，只能在「設定 → 指定格子」改。
//
// 排班核心（照 plugin 移植）的輸入是兩樣：設定（含 `fixed`）和一張「表」。網站一律從資料表的設定
// 和格子組出這兩樣，所以 fixed 和表永遠一致，各處（工作台、檢查、公開頁、我的服事）都不必再判斷誰優先。
// 前端和後端共用這支檔案，所以不能用到 Node 或 Workers 才有的東西。
import type { Table } from './cells';
import { type DateStr, type Service, buildServices, cellKey, fromDict, label } from './config';
import { type FixedRow, type FormConfig, toRaw } from './normalize';
import type { Prepared } from './pipeline';

export interface SheetCell {
  date: DateStr;
  role: string;
  names: string[];
  locked: boolean;
}

/** 表：每一格的人（包含指定格子）。 */
export function tableOf(cells: readonly SheetCell[]): Table {
  return new Map(cells.map((c) => [cellKey(c.date, c.role), c.names]));
}

/** 指定格子（鎖住的格子），照日期排好。 */
export function fixedOf(cells: readonly SheetCell[]): FixedRow[] {
  return cells
    .filter((c) => c.locked)
    .map((c) => ({ date: c.date, role: c.role, names: c.names }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.role.localeCompare(b.role));
}

/** 從表單格式的設定和服事表的格子，組出排班、檢查、公開頁要用的設定與聚會。 */
export function prepareForm(form: FormConfig, cells: readonly SheetCell[]): Prepared {
  const cfg = fromDict(toRaw(form, fixedOf(cells)));
  return { cfg, services: buildServices(cfg) };
}

/**
 * 服事表「行事曆」那一格要列的名稱：主日是那天的節日；特別聚會是聚會名稱，再加上它的標籤和
 * 「行事曆」裡同一天的節日（重複的只列一次）。排班規則判斷節日用的是 `Service.tags`，這裡只管顯示。
 */
export function calendarNames(
  s: Service,
  events: ReadonlyMap<DateStr, readonly string[]>,
): string[] {
  const names = s.extra ? [s.name, ...s.tags, ...(events.get(s.date) ?? [])] : s.tags;
  return [...new Set(names.map((n) => n.trim()).filter((n) => n))];
}

export const calendarLabel = (s: Service, events: ReadonlyMap<DateStr, readonly string[]>) =>
  calendarNames(s, events).join('／');

/**
 * 會落在「不聚會」主日上、還有人的格子（例如「2/7 司會」）。這些格子在服事表上看不到，
 * 所以存設定、改格子、存指定格子時都先擋下來，請使用者先把那天的格子清掉。
 */
export function noServiceConflicts(
  form: Pick<FormConfig, 'events'>,
  cells: ReadonlyArray<Pick<SheetCell, 'date' | 'role' | 'names'>>,
): string[] {
  const off = new Set(form.events.filter((e) => e.noService).map((e) => e.date));
  return cells
    .filter((c) => off.has(c.date) && c.names.length)
    .map((c) => `${label(c.date)} ${c.role}`);
}

export const noServiceMessage = (where: string[]) =>
  `${where.slice(0, 5).join('、')}${where.length > 5 ? ` 等 ${where.length} 格` : ''} 在不聚會的主日還有人，請先清掉那天的格子（指定格子到「設定 → 指定格子」刪）`;
