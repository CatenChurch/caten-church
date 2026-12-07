// 排班和檢查的前置作業，對應 service_schedule.py 的 cmd_solve／cmd_check。
// 網站上「表」存在 D1；這裡把它當成 Python 版的 --sheet。
import {
  type Config,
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

export interface SolveOptions {
  /** 只排這些崗位（預設全部非 input 崗位） */
  roles?: string[];
  /** 另外保留表上已填的崗位（input 崗位和這次不排的崗位一定保留） */
  keep?: string[];
}

export interface SolveJob {
  cells: Cells;
  warnings: string[];
  solveRoles: string[];
  keepRoles: string[];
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
  const locked: Table = new Map(cfg.fixed);
  for (const [k, names] of table) {
    const role = k.slice(k.indexOf('|') + 1);
    if (keep.has(role) && !locked.has(k)) locked.set(k, names);
  }
  const built = buildCells(cfg, services, locked);
  // 這次不排、表上也沒填的崗位：不檢查空格
  const cells: Cells = new Map(
    [...built.cells].filter(([, c]) => solveRoles.has(c.role) || c.locked !== null),
  );
  const warnings = [...built.warnings];
  for (const x of cfg.extraServices) {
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
