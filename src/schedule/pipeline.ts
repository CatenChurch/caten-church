// 排班和檢查的前置作業，對應 service_schedule.py 的 cmd_solve／cmd_check。
// 網站上「表」存在 D1；這裡把它當成 Python 版的 --sheet。
import {
  type Config,
  type DateStr,
  type Service,
  buildServices,
  cellKey,
  label,
  loadYaml,
  parseDate,
} from './config';
import { type Assignment, type Cells, type Table, buildCells, cellsForCheck, sKey } from './cells';
import { type LinearModel, buildModel, decode } from './model';
import { type Report, report } from './check';

export interface Prepared {
  cfg: Config;
  services: Service[];
}

export function prepare(yamlText: string): Prepared {
  const cfg = loadYaml(yamlText);
  const services = buildServices(cfg);
  return { cfg, services };
}

/** 一段日期（含頭尾）；沒寫的那一頭不限。 */
export interface DateRange {
  from?: DateStr;
  to?: DateStr;
}

/**
 * 這次要排哪些格子：「崗位 × 日期範圍」。範圍外的格子一律照表上保留，
 * 而且照樣算進每季次數、不連續等規則，所以只重排一季也不會跟其他季衝突。
 */
export interface SolveOptions {
  /** 只排這些崗位（預設全部非 input 崗位） */
  roles?: string[];
  /** 只排這段日期（預設全年） */
  range?: DateRange;
  /** 範圍內另外保留表上已填的崗位（input 崗位和這次不排的崗位一定保留） */
  keep?: string[];
}

export interface SolveJob {
  cells: Cells;
  warnings: string[];
  solveRoles: string[];
  keepRoles: string[];
  range: DateRange;
}

export const inRange = (d: DateStr, r: DateRange) =>
  (!r.from || d >= r.from) && (!r.to || d <= r.to);

/** 某一季的日期範圍，例如 2027 Q1 → 2027-01-01～2027-03-31。 */
export function quarterRange(year: number, q: number): DateRange {
  const pad = (n: number) => String(n).padStart(2, '0');
  const endMonth = q * 3;
  const lastDay = new Date(Date.UTC(year, endMonth, 0)).getUTCDate();
  return { from: `${year}-${pad(endMonth - 2)}-01`, to: `${year}-${pad(endMonth)}-${lastDay}` };
}

export function prepareSolve(p: Prepared, table: Table, opt: SolveOptions = {}): SolveJob {
  const { cfg, services } = p;
  const all = [...cfg.roles.values()];
  const solveRoles = new Set(
    opt.roles?.length ? opt.roles : all.filter((r) => !r.input).map((r) => r.name),
  );
  const unknown = [...solveRoles].filter((r) => !cfg.roles.has(r));
  if (unknown.length) throw new Error(`要排的崗位不在設定檔：${unknown.join('、')}`);
  const keep = new Set<string>([
    ...(opt.keep ?? []),
    ...all.filter((r) => r.input).map((r) => r.name),
    ...all.map((r) => r.name).filter((r) => !solveRoles.has(r)),
  ]);
  const range = opt.range ?? {};
  const locked: Table = new Map(cfg.fixed);
  for (const [k, names] of table) {
    const i = k.indexOf('|');
    const date = k.slice(0, i);
    const role = k.slice(i + 1);
    if ((keep.has(role) || !inRange(date, range)) && !locked.has(k)) locked.set(k, names);
  }
  const built = buildCells(cfg, services, locked);
  // 不在這次範圍（崗位或日期）、表上也沒填的格子：不排，也不檢查空格
  const wanted = (c: { role: string; service: Service }) =>
    solveRoles.has(c.role) && inRange(c.service.date, range);
  const cells: Cells = new Map([...built.cells].filter(([, c]) => wanted(c) || c.locked !== null));
  const warnings = [...built.warnings];
  for (const x of cfg.extraServices) {
    if (!inRange(parseDate(x.date, cfg.year), range)) continue;
    for (const role of x.need_input ?? []) {
      if (!locked.has(cellKey(x.date, role)))
        warnings.push(`${label(x.date)} ${x.name ?? ''}還沒有${role}，請提供`);
    }
  }
  const order = all.map((r) => r.name);
  return {
    cells,
    warnings,
    solveRoles: order.filter((r) => solveRoles.has(r)),
    keepRoles: order.filter((r) => keep.has(r)),
    range,
  };
}

export function modelFor(p: Prepared, job: SolveJob, relaxed: boolean): LinearModel {
  return buildModel(p.cfg, p.services, job.cells, relaxed);
}

export function finishSolve(
  p: Prepared,
  job: SolveJob,
  model: LinearModel,
  values: ArrayLike<number>,
  header = '',
): {
  assignment: Assignment;
  report: Report;
} {
  const assignment = decode(model, job.cells, values);
  return {
    assignment,
    report: report(p.cfg, p.services, job.cells, assignment, job.warnings, header),
  };
}

export function check(p: Prepared, table: Table, header = ''): Report {
  const { cells, assignment, warnings } = cellsForCheck(p.cfg, p.services, table);
  return report(p.cfg, p.services, cells, assignment, warnings, header);
}

/** 排班結果 → 表（date|role → 人），只含這次排到的格子 */
export function assignmentToTable(p: Prepared, a: Assignment): Table {
  const t: Table = new Map();
  for (const s of p.services)
    for (const r of s.roles) {
      const v = a.get(sKey(s.idx, r));
      if (v !== undefined) t.set(cellKey(s.date, r), v);
    }
  return t;
}

/** 表上有、但設定檔沒有的日期（例如 YAML 拿掉的特別聚會） */
export function orphanCells(p: Prepared, table: Table): string[] {
  const keys = new Set(p.services.flatMap((s) => s.roles.map((r) => cellKey(s.date, r))));
  return [...table.keys()].filter((k) => !keys.has(k));
}

export { parseDate };
