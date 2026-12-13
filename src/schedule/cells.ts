// 每個「格子」（某次聚會 × 某崗位）可以排誰、要排幾個人。排班和檢查共用。照 Python 版 service_schedule/cells.py 移植。
import {
  type Config,
  type Service,
  cellKey,
  expand,
  lastSundayOfQuarter,
  serviceLabel,
  staticMatch,
  truthy,
} from './config';
import { type DateRange, inRange } from './range';

export interface Cell {
  service: Service;
  role: string;
  count: number;
  candidates: string[];
  /** 排班時鎖住、不能改的人（保留的格子、設定檔的 fixed、input 崗位）。 */
  locked: string[] | null;
  /** 規則要求留空（例如青少年主日的司會） */
  blank: boolean;
}

/** key：`${service.idx}|${role}` */
export type Cells = Map<string, Cell>;
/** key：`${service.idx}|${role}` → 排的人 */
export type Assignment = Map<string, string[]>;
/** key：cellKey(date, role) → 表上的人 */
export type Table = Map<string, string[]>;

export const sKey = (idx: number, role: string) => `${idx}|${role}`;

export function hasDynamic(cond: Record<string, any> | undefined | null): boolean {
  return truthy(cond) && ('role' in cond! || 'person' in cond!);
}

export function buildCells(
  cfg: Config,
  services: Service[],
  locked: Table,
  warnRange?: DateRange,
): { cells: Cells; warnings: string[] } {
  const lastQ = lastSundayOfQuarter(services);
  const cells: Cells = new Map();
  const warnings: string[] = [];
  for (const s of services) {
    for (const rname of s.roles) {
      const role = cfg.roles.get(rname)!;
      const key = cellKey(s.date, rname);
      const lk = locked.get(key);
      if (lk !== undefined && (lk.length > 0 || role.input)) {
        const names = [...lk];
        cells.set(sKey(s.idx, rname), {
          service: s,
          role: rname,
          count: names.length,
          candidates: names,
          locked: names,
          blank: false,
        });
        continue;
      }
      if (role.input) continue;
      let pool = [...role.pool];
      let blank = false;
      for (const rule of cfg.rules) {
        if (rule.type !== 'when' || hasDynamic(rule.if)) continue;
        if (!staticMatch(rule.if, s, lastQ, cfg.year)) continue;
        if ((rule.blank ?? []).includes(rname)) blank = true;
        const restrict = (rule.pool ?? {})[rname];
        if (restrict !== undefined && restrict !== null) {
          const allowed = expand(cfg, restrict);
          // 不是取交集：特殊主日的 pool 直接取代平常的 pool（例如聖餐改由長老司會）
          pool = rule.pool_mode === 'intersect' ? allowed.filter((p) => pool.includes(p)) : allowed;
        }
      }
      const cand = pool.filter((p) => !(cfg.unavailable.get(p)?.has(s.date) ?? false));
      cells.set(sKey(s.idx, rname), {
        service: s,
        role: rname,
        count: blank ? 0 : role.count,
        candidates: cand,
        locked: null,
        blank,
      });
      if (!blank && cand.length < role.count && (!warnRange || inRange(s.date, warnRange))) {
        warnings.push(
          `${serviceLabel(s)} ${rname}：可排的人只有 ${cand.length} 位，不夠 ${role.count} 位`,
        );
      }
    }
  }

  const known = new Set<string>();
  for (const r of cfg.roles.values()) {
    r.pool.forEach((p) => known.add(p));
    r.manual.forEach((p) => known.add(p));
  }
  for (const g of Object.keys(cfg.groups)) expand(cfg, `group:${g}`).forEach((p) => known.add(p));
  for (const c of cells.values()) {
    if (warnRange && !inRange(c.service.date, warnRange)) continue;
    if (c.locked && c.locked.length && !cfg.roles.get(c.role)!.input) {
      for (const p of c.locked) {
        if (!cfg.roles.get(c.role)!.pool.includes(p) && !known.has(p)) {
          warnings.push(
            `${serviceLabel(c.service)} ${c.role} 已填「${p}」，但這個名字不在任何名單裡（打錯字？）`,
          );
        }
      }
    }
  }
  return { cells, warnings };
}

/** 檢查一張現成的表：只鎖設定檔的 fixed 和 input 崗位；表上的內容放在 assignment 裡讓 Checker 逐條檢查。 */
export function cellsForCheck(cfg: Config, services: Service[], table: Table, range?: DateRange) {
  const locked: Table = new Map(cfg.fixed);
  for (const [k, names] of table) {
    const role = k.slice(k.indexOf('|') + 1);
    if (cfg.roles.get(role)?.input && !locked.has(k)) locked.set(k, names);
  }
  const { cells, warnings } = buildCells(cfg, services, locked, range);
  const assignment: Assignment = new Map();
  for (const s of services) {
    for (const r of s.roles) {
      const v = table.get(cellKey(s.date, r));
      if (v !== undefined) assignment.set(sKey(s.idx, r), [...v]);
    }
  }
  for (const [k, c] of cells) {
    if (c.locked === null) continue;
    // 手填崗位以指定格子為準；其他崗位跟工作台一樣：表上沒填才用指定格子
    if (cfg.roles.get(c.role)!.input || !assignment.has(k)) assignment.set(k, [...c.locked]);
  }
  return { cells, assignment, warnings };
}
