// 把規則建成 0/1 整數規劃模型，交給 HiGHS（WebAssembly）解。
//
// 照 Python 版 service_schedule/model.py 的 Builder 移植，但不經過 CP-SAT：每條限制直接寫成線性式子。
// - 布林變數 x[s,r,p]：某人在某次聚會擔任某崗位
// - clause(a ∨ b ∨ …)：Σ lit ≥ 1，¬x 寫成 (1 − x)
// - trig = max(c)：trig ≥ cᵢ、trig ≤ Σ cᵢ
// 「一定要」的規則先嚴格解；解不出來（互相衝突）時改成重罰再解一次（放寬模式）。
import {
  type Config,
  type Rule,
  type Service,
  expand as expandNames,
  isHard,
  lastSundayOfQuarter,
  peopleOf,
  period,
  rolesOf,
  staticMatch,
} from './config';
import { type Assignment, type Cells, hasDynamic, sKey } from './cells';

export const W_UNFILLED = 100_000; // 空著沒人
export const W_HARD_RELAXED = 10_000; // 放寬模式下，違反一條「一定要」規則
export const DEFAULT_SOFT: Record<string, number> = {
  when: 20,
  count: 20,
  pair_count: 20,
  balance_role: 5,
  balance_person: 3,
  no_consecutive: 2,
  same_week_once: 50,
  max_load: 10,
};

interface Lit {
  v: number;
  neg: boolean;
}
type Terms = Array<[number, number]>; // [欄位, 係數]

/** 交給 HiGHS 的模型（欄位順序固定，解出來的向量可以直接對回 x）。 */
export interface LinearModel {
  numCols: number;
  colCost: number[];
  colLower: number[];
  colUpper: number[];
  integrality: number[]; // 1 = 整數
  rowLower: number[];
  rowUpper: number[];
  /** CSR */
  starts: number[];
  index: number[];
  value: number[];
  /** x 變數：欄位 → [聚會 idx, 崗位, 人] */
  xvars: Array<[number, number, string, string]>;
  relaxed: boolean;
}

export class Builder {
  colCost: number[] = [];
  colLower: number[] = [];
  colUpper: number[] = [];
  integrality: number[] = [];
  rowLower: number[] = [];
  rowUpper: number[] = [];
  starts: number[] = [0];
  index: number[] = [];
  value: number[] = [];
  x = new Map<string, number>(); // `${s}|${role}|${person}` → 欄位
  xlist: Array<[number, number, string, string]> = [];
  lockedIdx = new Set<number>(); // 鎖住（固定為 1）的變數；只牽涉這些變數的條件，排班改變不了
  lastQ: Set<number>;

  constructor(
    public cfg: Config,
    public services: Service[],
    public cells: Cells,
    public relaxed: boolean,
  ) {
    this.lastQ = lastSundayOfQuarter(services);
  }

  // ---- 變數和限制 ----
  newVar(lo: number, hi: number, cost = 0): number {
    this.colCost.push(cost);
    this.colLower.push(lo);
    this.colUpper.push(hi);
    this.integrality.push(1);
    return this.colCost.length - 1;
  }

  addCost(v: number, w: number) {
    this.colCost[v] = (this.colCost[v] ?? 0) + w;
  }

  /** lo ≤ Σ coef·var ≤ hi（null 代表沒有界） */
  addRow(terms: Terms, lo: number | null, hi: number | null) {
    const merged = new Map<number, number>();
    for (const [v, c] of terms) merged.set(v, (merged.get(v) ?? 0) + c);
    for (const [v, c] of merged) {
      if (c === 0) continue;
      this.index.push(v);
      this.value.push(c);
    }
    this.starts.push(this.index.length);
    this.rowLower.push(lo ?? -Infinity);
    this.rowUpper.push(hi ?? Infinity);
  }

  /** 某人在某次聚會擔任某崗位的布林變數；不可能的話回傳 null。 */
  lit(s: number, role: string, person: string): number | null {
    const cell = this.cells.get(sKey(s, role));
    if (!cell || !cell.candidates.includes(person) || cell.count === 0) return null;
    const key = `${s}|${role}|${person}`;
    let v = this.x.get(key);
    if (v === undefined) {
      v = this.newVar(0, 1);
      this.x.set(key, v);
      this.xlist.push([v, s, role, person]);
    }
    return v;
  }

  lits(s: number, roles: string[], people: string[]): number[] {
    const out: number[] = [];
    for (const r of roles)
      for (const p of people) {
        const v = this.lit(s, r, p);
        if (v !== null) out.push(v);
      }
    return out;
  }

  weight(rule: Rule): number {
    return parseInt(String(rule.weight ?? DEFAULT_SOFT[rule.type]), 10);
  }

  /** 違反這條規則一次的懲罰變數。hard 且不放寬時回傳 null（一定要做到）。 */
  violation(rule: Rule): number | null {
    const hard = isHard(rule);
    if (hard && !this.relaxed) return null;
    return this.newVar(0, 1, hard ? W_HARD_RELAXED : this.weight(rule));
  }

  slack(rule: Rule, ub: number): number | null {
    const hard = isHard(rule);
    if (hard && !this.relaxed) return null;
    return this.newVar(0, ub, hard ? W_HARD_RELAXED : this.weight(rule));
  }

  isLocked(v: number) {
    return this.lockedIdx.has(v);
  }

  /** a ∨ b ∨ … ∨ violation */
  clause(items: Lit[], viol: number | null) {
    // 沒有任何可以調的格子（例如兩格都是保留的）：排班管不到，交給檢查報告，
    // 不要讓整次排班因此變成「規則互相衝突」而全部放寬。
    if (items.every((l) => this.isLocked(l.v))) return;
    let rhs = 1;
    const terms: Terms = [];
    for (const l of items) {
      if (l.neg) {
        terms.push([l.v, -1]);
        rhs -= 1;
      } else terms.push([l.v, 1]);
    }
    if (viol !== null) terms.push([viol, 1]);
    this.addRow(terms, rhs, null);
  }

  lockedCount(vs: number[]) {
    return vs.filter((v) => this.isLocked(v)).length;
  }

  // ---- 建模 ----
  build(): LinearModel {
    for (const [, cell] of this.cells) {
      const s = cell.service.idx;
      const vs = cell.candidates
        .map((p) => this.lit(s, cell.role, p))
        .filter((v): v is number => v !== null);
      if (cell.locked !== null) {
        for (const v of vs) {
          this.colLower[v] = 1;
          this.lockedIdx.add(v);
        }
        continue;
      }
      if (cell.count === 0) continue;
      const short = this.newVar(0, cell.count, W_UNFILLED);
      this.addRow([...vs.map((v): [number, number] => [v, 1]), [short, 1]], cell.count, cell.count);
    }
    for (const rule of this.cfg.rules) {
      const fn = (this as unknown as Record<string, ((r: Rule) => void) | undefined>)[
        'r_' + rule.type
      ];
      if (!fn) throw new Error(`不認得的規則：${rule.type}`);
      fn.call(this, rule);
    }
    return {
      numCols: this.colCost.length,
      colCost: this.colCost,
      colLower: this.colLower,
      colUpper: this.colUpper,
      integrality: this.integrality,
      rowLower: this.rowLower,
      rowUpper: this.rowUpper,
      starts: this.starts,
      index: this.index,
      value: this.value,
      xvars: this.xlist,
      relaxed: this.relaxed,
    };
  }

  servicesFor(rule: Rule) {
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

  r_note() {}

  r_same_week_once(rule: Rule) {
    const ignore = new Set<string>(rule.ignore_roles ?? []);
    const allow = new Set<string>(
      (rule.allow_with ?? []).map((p: string[]) => [...p].sort().join('|')),
    );
    const everyone = new Set<string>();
    for (const c of this.cells.values()) c.candidates.forEach((p) => everyone.add(p));
    for (const s of this.servicesFor(rule)) {
      const roles = s.roles.filter((r) => !ignore.has(r));
      for (const p of everyone) {
        const mine: Array<[string, number]> = [];
        for (const r of roles) {
          const v = this.lit(s.idx, r, p);
          if (v !== null) mine.push([r, v]);
        }
        for (let i = 0; i < mine.length; i++)
          for (let j = i + 1; j < mine.length; j++) {
            const mi = mine[i]!;
            const mj = mine[j]!;
            if (allow.has([mi[0], mj[0]].sort().join('|'))) continue;
            this.clause(
              [
                { v: mi[1], neg: true },
                { v: mj[1], neg: true },
              ],
              this.violation(rule),
            );
          }
      }
    }
  }

  r_when(rule: Rule) {
    const cond = rule.if ?? {};
    const dynamic = hasDynamic(cond);
    const req = rule.require ?? [];
    const fb = rule.forbid ?? [];
    if (!dynamic && !req.length && !fb.length) return; // 只有 pool／blank，已在 cells 處理
    for (const s of this.servicesFor(rule)) {
      let trig: number | null = null;
      if (dynamic) {
        const c = this.lits(s.idx, rolesOf(cond, this.cfg), peopleOf(cond, this.cfg));
        if (!c.length) continue;
        trig = this.newVar(0, 1);
        for (const ci of c)
          this.addRow(
            [
              [trig, 1],
              [ci, -1],
            ],
            0,
            null,
          );
        this.addRow([[trig, 1], ...c.map((ci): [number, number] => [ci, -1])], null, 0);
        if (c.some((ci) => this.isLocked(ci))) this.lockedIdx.add(trig); // 鎖住的格子已經觸發這條規則
      }
      const tlit: Lit[] = trig !== null ? [{ v: trig, neg: true }] : [];
      for (const item of req) {
        const L = this.lits(s.idx, rolesOf(item, this.cfg), peopleOf(item, this.cfg));
        this.clause([...L.map((v) => ({ v, neg: false })), ...tlit], this.violation(rule));
      }
      for (const item of fb) {
        for (const l of this.lits(s.idx, rolesOf(item, this.cfg), peopleOf(item, this.cfg))) {
          this.clause([{ v: l, neg: true }, ...tlit], this.violation(rule));
        }
      }
    }
  }

  r_count(rule: Rule) {
    const roles = rolesOf(rule, this.cfg);
    const people = peopleOf(rule, this.cfg);
    const groups = this.groupBy(this.servicesFor(rule), rule.per ?? 'year');
    const each = rule.each ?? true;
    const targets = each ? people.map((p) => [p]) : [people];
    for (const svcs of groups.values()) {
      for (const t of targets) {
        const lits = svcs.flatMap((s) => this.lits(s.idx, roles, t));
        const n = lits.length + 1;
        const total: Terms = lits.map((v) => [v, 1]);
        if ('min' in rule) {
          // 能排的格子不夠時，排班只能做到「能排的都排」；不足的部分交給檢查報告。
          const floor = Math.min(parseInt(rule.min, 10), lits.length);
          const sl = this.slack(rule, n);
          this.addRow(sl === null ? total : [...total, [sl, 1]], floor, null);
        }
        if ('max' in rule) {
          // 鎖住的格子已經超過上限時，排班只能做到「不再多排」
          const cap = Math.max(parseInt(rule.max, 10), this.lockedCount(lits));
          const sl = this.slack(rule, n);
          this.addRow(sl === null ? total : [...total, [sl, -1]], null, cap);
        }
      }
    }
  }

  r_pair_count(rule: Rule) {
    const [a, b] = rule.pair;
    const groups = this.groupBy(this.servicesFor(rule), rule.per ?? 'quarter');
    for (const svcs of groups.values()) {
      const ys: number[] = [];
      for (const s of svcs) {
        const la = this.lits(s.idx, rolesOf(a, this.cfg), peopleOf(a, this.cfg));
        const lb = this.lits(s.idx, rolesOf(b, this.cfg), peopleOf(b, this.cfg));
        if (!la.length || !lb.length) continue;
        const y = this.newVar(0, 1);
        this.addRow([[y, 1], ...la.map((v): [number, number] => [v, -1])], null, 0);
        this.addRow([[y, 1], ...lb.map((v): [number, number] => [v, -1])], null, 0);
        ys.push(y);
      }
      const floor = Math.min(parseInt(String(rule.min ?? 1), 10), ys.length);
      const sl = this.slack(rule, svcs.length + 1);
      const terms: Terms = ys.map((y) => [y, 1]);
      this.addRow(sl === null ? terms : [...terms, [sl, 1]], floor, null);
    }
  }

  /** 每組次數的最大減最小，越小越好 */
  spread(rule: Rule, counts: number[][]) {
    if (counts.length < 2) return;
    const ub = this.services.length * 3;
    const w = this.weight(rule);
    const mx = this.newVar(0, ub, w);
    const mn = this.newVar(0, ub, -w);
    for (const c of counts) {
      this.addRow([[mx, 1], ...c.map((v): [number, number] => [v, -1])], 0, null);
      this.addRow([[mn, 1], ...c.map((v): [number, number] => [v, -1])], null, 0);
    }
  }

  r_balance_role(rule: Rule) {
    const roles: string[] =
      rule.roles ?? [...this.cfg.roles.values()].filter((x) => !x.input).map((x) => x.name);
    const exclude = new Set(expandList(this.cfg, rule.exclude));
    const groups = this.groupBy(this.servicesFor(rule), rule.per ?? 'quarter');
    for (const role of roles) {
      const members = this.cfg.roles.get(role)!.pool.filter((p) => !exclude.has(p));
      for (const svcs of groups.values()) {
        const counts = members.map((p) => svcs.flatMap((s) => this.lits(s.idx, [role], [p])));
        this.spread(rule, counts);
      }
    }
  }

  everyoneSorted() {
    const set = new Set<string>();
    for (const c of this.cells.values()) c.candidates.forEach((p) => set.add(p));
    return [...set].sort();
  }

  r_balance_person(rule: Rule) {
    const ignore = new Set<string>(rule.ignore_roles ?? []);
    const roles = [...this.cfg.roles.keys()].filter((r) => !ignore.has(r));
    const people = expandList(this.cfg, rule.people);
    const ps = people.length ? people : this.everyoneSorted();
    const groups = this.groupBy(this.servicesFor(rule), rule.per ?? 'quarter');
    for (const p of ps) {
      const counts = [...groups.values()].map((svcs) =>
        svcs.flatMap((s) => this.lits(s.idx, roles, [p])),
      );
      this.spread(rule, counts);
    }
  }

  /** 每期服事最多的那個人，次數越少越好（避免集中在少數人身上）。 */
  r_max_load(rule: Rule) {
    const ignore = new Set<string>(rule.ignore_roles ?? []);
    const roles = [...this.cfg.roles.keys()].filter((r) => !ignore.has(r));
    const people = expandList(this.cfg, rule.people);
    const ps = people.length ? people : this.everyoneSorted();
    const groups = this.groupBy(this.servicesFor(rule), rule.per ?? 'quarter');
    const w = parseInt(String(rule.weight ?? DEFAULT_SOFT.max_load), 10);
    for (const svcs of groups.values()) {
      const mx = this.newVar(0, svcs.length * roles.length, w);
      for (const p of ps) {
        const lits = svcs.flatMap((s) => this.lits(s.idx, roles, [p]));
        const load: Terms = lits.map((v) => [v, 1]);
        if ('max' in rule) {
          const cap = Math.max(parseInt(rule.max, 10), this.lockedCount(lits));
          const sl = this.slack(rule, lits.length + 1);
          this.addRow(sl === null ? load : [...load, [sl, -1]], null, cap);
        }
        this.addRow([[mx, 1], ...lits.map((v): [number, number] => [v, -1])], 0, null);
      }
    }
  }

  r_no_consecutive(rule: Rule) {
    const roles: string[] =
      rule.roles ?? [...this.cfg.roles.values()].filter((x) => !x.input).map((x) => x.name);
    const sundays = this.servicesFor(rule).filter((s) => !s.extra);
    for (let i = 0; i + 1 < sundays.length; i++) {
      const a = sundays[i]!;
      const b = sundays[i + 1]!;
      for (const role of roles) {
        const cell = this.cells.get(sKey(a.idx, role));
        if (!cell) continue;
        for (const p of cell.candidates) {
          const la = this.lit(a.idx, role, p);
          const lb = this.lit(b.idx, role, p);
          if (la === null || lb === null) continue;
          this.clause(
            [
              { v: la, neg: true },
              { v: lb, neg: true },
            ],
            this.violation(rule),
          );
        }
      }
    }
  }
}

function expandList(cfg: Config, v: unknown): string[] {
  if (v === null || v === undefined) return [];
  return expandNames(cfg, v);
}

export function buildModel(
  cfg: Config,
  services: Service[],
  cells: Cells,
  relaxed: boolean,
): LinearModel {
  return new Builder(cfg, services, cells, relaxed).build();
}

/** 把解出來的向量對回每一格排了誰（順序照候選名單）。 */
export function decode(model: LinearModel, cells: Cells, values: ArrayLike<number>): Assignment {
  const on = new Set<string>();
  for (const [v, s, role, person] of model.xvars)
    if ((values[v] ?? 0) > 0.5) on.add(`${s}|${role}|${person}`);
  const out: Assignment = new Map();
  for (const [k, cell] of cells) {
    out.set(
      k,
      cell.candidates.filter((p) => on.has(`${cell.service.idx}|${cell.role}|${p}`)),
    );
  }
  return out;
}

/** 目標值（跟 Python 版 CP-SAT 模型的目標一致，可以直接比較）。 */
export function objective(model: LinearModel, values: ArrayLike<number>) {
  let o = 0;
  for (let i = 0; i < model.numCols; i++) o += (model.colCost[i] ?? 0) * (values[i] ?? 0);
  return Math.round(o);
}
