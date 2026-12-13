// 逐條檢查一張服事表（不管是程式排的還是人手排的）。照 Python 版 service_schedule/check.py 移植。
// 刻意不共用 model.ts 的建模程式，用最直接的寫法重算一次，才能抓到排班程式的錯。
import {
  type Config,
  type Rule,
  type Service,
  expand,
  isHard,
  lastSundayOfQuarter,
  peopleOf,
  period,
  rolesOf,
  serviceLabel,
  serviceQuarter,
  staticMatch,
} from './config';
import { type Assignment, type Cells, hasDynamic, sKey } from './cells';
import { type DateRange, inRange } from './range';

export interface RuleResult {
  rule: Rule;
  problems: string[];
  info: string[];
  hard: boolean;
  icon: '📝' | '✅' | '❌' | '⚠️';
}

function finish(rule: Rule, problems: string[], info: string[]): RuleResult {
  const hard = isHard(rule);
  const icon = rule.type === 'note' ? '📝' : !problems.length ? '✅' : hard ? '❌' : '⚠️';
  return { rule, problems, info, hard, icon };
}

/** 依序計數（保留第一次出現的順序），跟 Python 的 Counter 一樣 */
class Counter extends Map<string, number> {
  inc(k: string, n = 1) {
    this.set(k, (this.get(k) ?? 0) + n);
  }
  /** 次數由多到少；一樣多時照出現順序（Python sorted 是穩定的） */
  sortedDesc(): Array<[string, number]> {
    return [...this.entries()].sort((a, b) => b[1] - a[1]);
  }
}

const pairKey = (a: string, b: string) => [a, b].sort().join('|');

export class Checker {
  lastQ: Set<number>;
  constructor(
    public cfg: Config,
    public services: Service[],
    public cells: Cells,
    public a: Assignment,
    public range: DateRange = {},
  ) {
    this.lastQ = lastSundayOfQuarter(services);
  }

  inCheckRange(s: Service): boolean {
    return inRange(s.date, this.range);
  }

  svcsInRange(rule: Rule): Service[] {
    return this.svcs(rule).filter((s) => this.inCheckRange(s));
  }

  /**
   * 依期間分組，但只留下跟檢查範圍有重疊的期間；每個留下來的期間仍保有該期間全部聚會，
   * 所以「每季」只檢查所選的季，「每年」照樣看全年。
   */
  groupByInRange(svcs: Service[], per: string): Map<string, Service[]> {
    const all = this.groupBy(svcs, per);
    if (!this.range.from && !this.range.to) return all;
    const filtered = new Map<string, Service[]>();
    for (const [k, list] of all) {
      if (list.some((s) => this.inCheckRange(s))) filtered.set(k, list);
    }
    return filtered;
  }

  who(s: Service, role: string): string[] {
    return this.a.get(sKey(s.idx, role)) ?? [];
  }

  locked(s: Service, role: string) {
    const c = this.cells.get(sKey(s.idx, role));
    return c !== undefined && c.locked !== null;
  }

  poolRuleApplies(s: Service, role: string) {
    return this.cfg.rules.some(
      (r) =>
        r.type === 'when' &&
        !hasDynamic(r.if) &&
        role in (r.pool ?? {}) &&
        staticMatch(r.if, s, this.lastQ, this.cfg.year),
    );
  }

  has(s: Service, roles: string[], people: string[]) {
    return roles.some((r) => people.some((p) => this.who(s, r).includes(p)));
  }

  svcs(rule: Rule) {
    return this.services.filter((s) => staticMatch(rule.if, s, this.lastQ, this.cfg.year));
  }

  groupBy(svcs: Service[], per: string) {
    const groups = new Map<string, Service[]>();
    for (const s of svcs) {
      const k = period(s, per);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(s);
    }
    return groups;
  }

  run(): { results: RuleResult[]; general: string[] } {
    const general: string[] = [];
    for (const [k, cell] of this.cells) {
      if (!this.inCheckRange(cell.service)) continue;
      const role = cell.role;
      const got = this.a.get(k) ?? [];
      const lb = serviceLabel(cell.service);
      if (got.length < cell.count) general.push(`${lb} ${role} 還缺 ${cell.count - got.length} 位`);
      if (
        cell.locked !== null &&
        [...got].sort().join('\n') !== [...cell.locked].sort().join('\n')
      ) {
        general.push(`${lb} ${role} 原本填「${cell.locked.join('、')}」被改掉了`);
      }
      if (cell.locked === null) {
        for (const p of got) {
          // 不能服事的時間直接從設定檔重算，不靠 cells 的候選名單
          if (this.cfg.unavailable.get(p)?.has(cell.service.date)) {
            general.push(`${lb} ${role} 排了「${p}」，但這天不能服事`);
          } else if (
            !cell.candidates.includes(p) &&
            !this.cfg.roles.get(role)!.manual.includes(p) &&
            !this.poolRuleApplies(cell.service, role)
          ) {
            // 有 when + pool 規則管這一格時，由那條規則報告，這裡不重複列
            general.push(`${lb} ${role} 排了不在可排名單裡的「${p}」`);
          }
        }
      }
    }
    const results = this.cfg.rules.map((r) => {
      const fn = (this as unknown as Record<string, ((r: Rule) => RuleResult) | undefined>)[
        'c_' + r.type
      ];
      if (!fn) throw new Error(`不認得的規則：${r.type}`);
      return fn.call(this, r);
    });
    return { results, general };
  }

  c_note(r: Rule) {
    return finish(r, [], ['流程說明，不用程式檢查']);
  }

  c_same_week_once(r: Rule) {
    const problems: string[] = [];
    const ignore = new Set<string>(r.ignore_roles ?? []);
    const allow = new Set<string>((r.allow_with ?? []).map((p: string[]) => pairKey(p[0]!, p[1]!)));
    for (const s of this.svcsInRange(r)) {
      const seen = new Map<string, string[]>();
      for (const role of s.roles) {
        if (ignore.has(role)) continue;
        for (const p of this.who(s, role)) {
          if (!seen.has(p)) seen.set(p, []);
          seen.get(p)!.push(role);
        }
      }
      for (const [p, rs] of seen) {
        for (let i = 0; i < rs.length; i++)
          for (let j = i + 1; j < rs.length; j++) {
            const ri = rs[i]!;
            const rj = rs[j]!;
            if (!allow.has(pairKey(ri, rj)))
              problems.push(`${serviceLabel(s)} ${p} 同時是${ri}和${rj}`);
          }
      }
    }
    return finish(r, problems, []);
  }

  c_when(r: Rule) {
    const problems: string[] = [];
    const cond = r.if ?? {};
    for (const s of this.svcsInRange(r)) {
      if (hasDynamic(cond) && !this.has(s, rolesOf(cond, this.cfg), peopleOf(cond, this.cfg)))
        continue;
      const lb = serviceLabel(s);
      for (const item of r.require ?? []) {
        const roles = rolesOf(item, this.cfg);
        const people = peopleOf(item, this.cfg);
        if (!this.has(s, roles, people)) {
          const now = roles.flatMap((x) => this.who(s, x)).join('、') || '空白';
          problems.push(`${lb} ${roles.join('／')}應該是${people.join('或')}，目前是${now}`);
        }
      }
      for (const item of r.forbid ?? []) {
        for (const role of rolesOf(item, this.cfg)) {
          for (const p of peopleOf(item, this.cfg)) {
            if (this.who(s, role).includes(p)) problems.push(`${lb} ${role}不應該排${p}`);
          }
        }
      }
      if (!hasDynamic(cond)) {
        for (const role of r.blank ?? []) {
          if (this.who(s, role).length && this.cells.has(sKey(s.idx, role)))
            problems.push(`${lb} ${role}應該留空`);
        }
        for (const [role, allowed] of Object.entries(r.pool ?? {})) {
          const ok = new Set(expand(this.cfg, allowed));
          for (const p of this.who(s, role)) {
            if (!ok.has(p))
              problems.push(`${lb} ${role}應該從「${[...ok].sort().join('、')}」裡排，目前是${p}`);
          }
        }
      }
    }
    return finish(r, problems, []);
  }

  c_count(r: Rule) {
    const problems: string[] = [];
    const roles = rolesOf(r, this.cfg);
    const people = peopleOf(r, this.cfg);
    const groups = this.groupByInRange(this.svcs(r), r.per ?? 'year');
    const targets = (r.each ?? true) ? people.map((p) => [p]) : [people];
    for (const [per, svcs] of groups) {
      for (const t of targets) {
        let n = 0;
        for (const s of svcs)
          for (const role of roles) for (const p of t) if (this.who(s, role).includes(p)) n++;
        const name = t.length === 1 ? t[0] : '這些人';
        if ('min' in r && n < parseInt(r.min, 10))
          problems.push(`${per} ${name} 只有 ${n} 次，至少要 ${r.min} 次`);
        if ('max' in r && n > parseInt(r.max, 10))
          problems.push(`${per} ${name} 有 ${n} 次，最多 ${r.max} 次`);
      }
    }
    return finish(r, problems, []);
  }

  c_pair_count(r: Rule) {
    const problems: string[] = [];
    const info: string[] = [];
    const [a, b] = r.pair;
    const min = r.min ?? 1;
    for (const [per, svcs] of this.groupByInRange(this.svcs(r), r.per ?? 'quarter')) {
      const hits = svcs
        .filter(
          (s) =>
            this.has(s, rolesOf(a, this.cfg), peopleOf(a, this.cfg)) &&
            this.has(s, rolesOf(b, this.cfg), peopleOf(b, this.cfg)),
        )
        .map(serviceLabel);
      if (hits.length < parseInt(String(min), 10))
        problems.push(`${per} 只搭配了 ${hits.length} 次，至少要 ${min} 次`);
      else info.push(`${per}：${hits.join('、')}`);
    }
    return finish(r, problems, info);
  }

  c_balance_role(r: Rule) {
    const problems: string[] = [];
    const roles: string[] =
      r.roles ?? [...this.cfg.roles.values()].filter((x) => !x.input).map((x) => x.name);
    const exclude = new Set(expand(this.cfg, r.exclude));
    const tol = parseInt(String(r.tolerance ?? 1), 10);
    const groups = this.groupByInRange(this.svcs(r), r.per ?? 'quarter');
    for (const role of roles) {
      const members = this.cfg.roles.get(role)!.pool.filter((p) => !exclude.has(p));
      for (const [per, svcs] of groups) {
        const c = new Counter(members.map((p) => [p, 0]));
        for (const s of svcs) for (const p of this.who(s, role)) if (c.has(p)) c.inc(p);
        const vals = [...c.values()];
        if (c.size > 1 && Math.max(...vals) - Math.min(...vals) > tol) {
          const detail = c
            .sortedDesc()
            .map(([p, n]) => `${p}${n}`)
            .join('、');
          problems.push(
            `${per} ${role}次數差距 ${Math.max(...vals) - Math.min(...vals)}：${detail}`,
          );
        }
      }
    }
    return finish(r, problems, []);
  }

  c_balance_person(r: Rule) {
    const problems: string[] = [];
    const per = r.per ?? 'quarter';
    const ignore = new Set<string>(r.ignore_roles ?? []);
    const tol = parseInt(String(r.tolerance ?? 2), 10);
    const groups = this.groupByInRange(this.svcs(r), per);
    const load = new Map<string, Counter>();
    for (const [q, svcs] of groups) {
      for (const s of svcs)
        for (const role of s.roles) {
          if (ignore.has(role)) continue;
          for (const p of this.who(s, role)) {
            if (!load.has(p)) load.set(p, new Counter());
            load.get(p)!.inc(q);
          }
        }
    }
    const listed = expand(this.cfg, r.people);
    const people = listed.length ? listed : [...load.keys()].sort();
    for (const p of people) {
      const lp = load.get(p) ?? new Counter();
      const vals = [...groups.keys()].map((q) => lp.get(q) ?? 0);
      if (vals.length && Math.max(...vals) - Math.min(...vals) > tol) {
        problems.push(
          `${p} 各${per === 'quarter' ? '季' : '期'}：` +
            [...groups.keys()].map((q) => `${q} ${lp.get(q) ?? 0}`).join('、'),
        );
      }
    }
    return finish(r, problems, []);
  }

  c_max_load(r: Rule) {
    const problems: string[] = [];
    const info: string[] = [];
    const ignore = new Set<string>(r.ignore_roles ?? []);
    const people = new Set(expand(this.cfg, r.people));
    for (const [per, svcs] of this.groupByInRange(this.svcs(r), r.per ?? 'quarter')) {
      const c = new Counter();
      for (const s of svcs)
        for (const role of s.roles) {
          if (ignore.has(role)) continue;
          for (const p of this.who(s, role)) if (!people.size || people.has(p)) c.inc(p);
        }
      const top = c.sortedDesc().slice(0, 4);
      info.push(`${per} 最多：` + top.map(([p, n]) => `${p}${n}`).join('、'));
      if ('max' in r) {
        for (const [p, n] of c)
          if (n > parseInt(r.max, 10)) problems.push(`${per} ${p} 服事 ${n} 次，超過 ${r.max} 次`);
      }
    }
    return finish(r, problems, info);
  }

  c_no_consecutive(r: Rule) {
    const problems: string[] = [];
    const roles: string[] =
      r.roles ?? [...this.cfg.roles.values()].filter((x) => !x.input).map((x) => x.name);
    const sundays = this.svcs(r).filter((s) => !s.extra);
    for (let i = 0; i + 1 < sundays.length; i++) {
      const a = sundays[i]!;
      const b = sundays[i + 1]!;
      if (!this.inCheckRange(a) && !this.inCheckRange(b)) continue;
      for (const role of roles) {
        const wb = new Set(this.who(b, role));
        // Python 用 set 交集，順序不固定；這裡照 a 的順序
        for (const p of new Set(this.who(a, role))) {
          if (!wb.has(p)) continue;
          if (this.locked(a, role) && this.locked(b, role)) continue; // 兩格都是排班前就鎖住的，程式改不了
          problems.push(`${serviceLabel(a)}、${serviceLabel(b)} ${p} 連續兩週${role}`);
        }
      }
    }
    return finish(r, problems, []);
  }
}

/** 每人每季服事次數（不含 input 崗位）。 */
export function stats(cfg: Config, services: Service[], a: Assignment): Map<string, Counter> {
  const out = new Map<string, Counter>();
  for (const s of services) {
    for (const role of s.roles) {
      if (cfg.roles.get(role)!.input) continue;
      for (const p of a.get(sKey(s.idx, role)) ?? []) {
        if (!out.has(p)) out.set(p, new Counter());
        out.get(p)!.inc(`Q${serviceQuarter(s)}`);
      }
    }
  }
  return out;
}

export interface Report {
  results: RuleResult[];
  general: string[];
  warnings: string[];
  ok: boolean; // 沒有 ❌ 也沒有「其他要注意的」一般問題
  hardFails: number;
  softFails: number;
  stats: Array<{ name: string; byQuarter: Record<string, number>; total: number }>;
  quarters: string[];
  markdown: string;
}

export function report(
  cfg: Config,
  services: Service[],
  cells: Cells,
  a: Assignment,
  warnings: string[],
  header = '',
  range: DateRange = {},
): Report {
  const { results, general } = new Checker(cfg, services, cells, a, range).run();
  const lines: string[] = header ? [header] : [];
  const hardFail = results.some((r) => r.problems.length && r.hard) || general.length > 0;
  lines.push('## 逐條檢查\n');
  for (const res of results) {
    const r = res.rule;
    const text = r.text || r.type;
    const tag = res.hard ? '' : '（盡量）';
    lines.push(`- ${res.icon} 【${r.id}】${tag}${text}`);
    for (const p of res.problems.slice(0, 15)) lines.push(`  - ${p}`);
    if (res.problems.length > 15) lines.push(`  - ……還有 ${res.problems.length - 15} 處`);
    for (const i of res.info) lines.push(`  - ${i}`);
  }
  if (general.length || warnings.length) {
    lines.push('\n## 其他要注意的\n');
    for (const w of [...warnings, ...general]) lines.push(`- ${w}`);
  }
  lines.push('\n## 每人每季服事次數\n');
  const st = stats(cfg, services, a);
  const qs = [...new Set(services.map((s) => `Q${serviceQuarter(s)}`))].sort();
  lines.push('| 姓名 | ' + qs.join(' | ') + ' | 合計 |');
  lines.push('|---|' + '---|'.repeat(qs.length + 1));
  const sum = (c: Counter) => [...c.values()].reduce((x, y) => x + y, 0);
  const rows = [...st.entries()].sort((x, y) => sum(y[1]) - sum(x[1]));
  for (const [p, c] of rows)
    lines.push(`| ${p} | ` + qs.map((q) => String(c.get(q) ?? 0)).join(' | ') + ` | ${sum(c)} |`);
  return {
    results,
    general,
    warnings,
    ok: !hardFail,
    hardFails: results.filter((r) => r.icon === '❌').length,
    softFails: results.filter((r) => r.icon === '⚠️').length,
    stats: rows.map(([name, c]) => ({
      name,
      byQuarter: Object.fromEntries(qs.map((q) => [q, c.get(q) ?? 0])),
      total: sum(c),
    })),
    quarters: qs,
    markdown: lines.join('\n') + '\n',
  };
}
