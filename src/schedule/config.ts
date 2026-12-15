// 設定型別與解析（展開群組、產生一年的主日清單、判斷規則的「什麼時候」）。
// 照 Python 版 service_schedule/config.py 一行一行移植；行為要一模一樣，tests/golden.test.ts 會跟 Python 版產生的標準答案逐字比對。

export const RULE_TYPES = new Set([
  'same_week_once',
  'when',
  'count',
  'pair_count',
  'balance_role',
  'balance_person',
  'no_consecutive',
  'max_load',
  'note',
]);
const SOFT_ONLY = new Set(['balance_role', 'balance_person']);

/** 日期一律用 "YYYY-MM-DD" 字串，避免時區問題。 */
export type DateStr = string;

export interface Role {
  name: string;
  pool: string[];
  count: number;
  input: boolean; // true：不排，只讀表上已填的（例如領唱、主禮）
  weekly: boolean; // false：主日不排，只在列出它的特別聚會排
  manual: string[]; // 可以人手填、但程式不主動排的人
}

export interface Service {
  idx: number;
  date: DateStr;
  name: string;
  tags: string[];
  roles: string[];
  extra: boolean;
  /** 特別聚會的時間，例如 `19:30-21:00`；主日和沒填的是空字串 */
  time?: string;
}

export type Rule = Record<string, any> & { id: string; type: string };

export interface ExtraService {
  date: DateStr;
  name?: string;
  tags?: string[];
  roles: string[];
  need_input?: string[];
  /** `19:30-21:00`；不填就是整天（發送行事曆邀請用） */
  time?: string;
}

export interface Config {
  year: number;
  groups: Record<string, string[]>;
  roles: Map<string, Role>;
  rules: Rule[];
  events: Map<DateStr, string[]>;
  /** 停止聚會的主日（網站才有的設定 `no_service`，plugin 不認得）：不產生這天的主日聚會 */
  noService: Set<DateStr>;
  fixed: Map<string, string[]>; // key: cellKey(date, role)
  unavailable: Map<string, Set<DateStr>>;
  extraServices: ExtraService[];
}

export const cellKey = (date: DateStr, role: string) => `${date}|${role}`;
export const splitKey = (k: string): [DateStr, string] => {
  const i = k.indexOf('|');
  return [k.slice(0, i), k.slice(i + 1)];
};

// ---- 日期 ----
const pad = (n: number) => String(n).padStart(2, '0');
export const ymd = (y: number, m: number, d: number): DateStr => `${y}-${pad(m)}-${pad(d)}`;
export const parts = (d: DateStr) => d.split('-').map(Number) as [number, number, number];
export const month = (d: DateStr) => parts(d)[1];
export const day = (d: DateStr) => parts(d)[2];
export const quarterOf = (d: DateStr) => Math.floor((month(d) - 1) / 3) + 1;
export const label = (d: DateStr) => `${month(d)}/${day(d)}`;
const toUTC = (d: DateStr) => {
  const [y, m, dd] = parts(d);
  return Date.UTC(y, m - 1, dd);
};
const fromUTC = (t: number): DateStr => {
  const x = new Date(t);
  return ymd(x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate());
};
export const addDays = (d: DateStr, n: number) => fromUTC(toUTC(d) + n * 86400000);
/** 0 = 星期一 … 6 = 星期日（同 Python 的 weekday()） */
export const weekday = (d: DateStr) => (new Date(toUTC(d)).getUTCDay() + 6) % 7;

export function serviceQuarter(s: Service) {
  return quarterOf(s.date);
}
export function serviceLabel(s: Service) {
  return label(s.date);
}
export function weekOfMonth(s: Service) {
  return Math.floor((day(s.date) - 1) / 7) + 1;
}
export function period(s: Service, per: string): string {
  if (per === 'year') return String(parts(s.date)[0]);
  if (per === 'quarter') return `Q${serviceQuarter(s)}`;
  if (per === 'month') return `${month(s.date)}月`;
  throw new Error(`不認得的期間 per: ${per}（可用 year、quarter、month）`);
}

function isDate(v: unknown): v is Date {
  return v instanceof Date;
}

export function parseDate(v: unknown, year: number): DateStr {
  if (isDate(v)) return ymd(v.getUTCFullYear(), v.getUTCMonth() + 1, v.getUTCDate());
  const s = String(v).trim();
  if (s.includes('-')) {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
    if (!m) throw new Error(`看不懂的日期：${s}`);
    return ymd(+m[1]!, +m[2]!, +m[3]!);
  }
  const [mm, dd] = s.split('/');
  if (!mm || !dd || !/^\d+$/.test(mm) || !/^\d+$/.test(dd)) throw new Error(`看不懂的日期：${s}`);
  return ymd(year, +mm, +dd);
}

/** 日期、"1/3"、"2027-01-03~2027-02-14"、"Q1"、"3月" 都可以。 */
export function parseDates(v: unknown, year: number): Set<DateStr> {
  const out = new Set<DateStr>();
  const items = Array.isArray(v) ? v : [v];
  for (const it of items) {
    if (isDate(it)) {
      out.add(parseDate(it, year));
      continue;
    }
    const s = String(it).trim();
    if (/^[Qq]\d+$/.test(s)) {
      const q = +s.slice(1);
      let d = ymd(year, 3 * q - 2, 1);
      while (parts(d)[0] === year && quarterOf(d) === q) {
        out.add(d);
        d = addDays(d, 1);
      }
    } else if (/^\d+月$/.test(s)) {
      const mth = +s.slice(0, -1);
      let d = ymd(year, mth, 1);
      while (month(d) === mth) {
        out.add(d);
        d = addDays(d, 1);
      }
    } else if (s.includes('~')) {
      const [a, b] = s.split('~');
      let d = parseDate(a, year);
      const end = parseDate(b, year);
      while (d <= end) {
        out.add(d);
        d = addDays(d, 1);
      }
    } else {
      out.add(parseDate(s, year));
    }
  }
  return out;
}

export function splitNames(v: unknown): string[] {
  if (v === null || v === undefined) return [];
  const items = Array.isArray(v)
    ? v
    : String(v).replaceAll('、', '\n').replaceAll('，', '\n').replaceAll(',', '\n').split('\n');
  return items.map((x) => String(x).trim()).filter((x) => x);
}

export function expand(cfg: Pick<Config, 'groups'>, names: unknown): string[] {
  if (names === null || names === undefined) return [];
  const list = typeof names === 'string' ? [names] : (names as unknown[]);
  const out: string[] = [];
  for (const raw of list) {
    const n = String(raw).trim();
    let members: string[];
    if (n.startsWith('group:')) {
      const g = n.slice('group:'.length);
      if (!(g in cfg.groups)) throw new Error(`找不到群組「${g}」，請在 groups 裡定義`);
      members = expand(cfg, cfg.groups[g]);
    } else {
      members = [n];
    }
    for (const m of members) if (!out.includes(m)) out.push(m);
  }
  return out;
}

export function fromDict(raw: Record<string, any>): Config {
  const year = parseInt(String(raw.year), 10);
  if (!Number.isFinite(year)) throw new Error('設定檔缺少 year');
  const groups: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(raw.groups ?? {}))
    groups[k] = ((v as unknown[]) ?? []).map(String);
  const cfg: Config = {
    year,
    groups,
    roles: new Map(),
    rules: [],
    events: new Map(),
    noService: new Set(),
    fixed: new Map(),
    unavailable: new Map(),
    extraServices: ((raw.extra_services ?? []) as Record<string, unknown>[]).map((x) => ({
      ...x,
    })) as unknown as ExtraService[],
  };

  for (const r of raw.roles ?? []) {
    const role: Role = {
      name: String(r.name),
      count: parseInt(String(r.count ?? 1), 10),
      input: Boolean(r.input ?? false),
      weekly: Boolean(r.weekly ?? true),
      pool: expand(cfg, r.pool),
      manual: expand(cfg, r.manual),
    };
    cfg.roles.set(role.name, role);
  }

  for (const [k, v] of Object.entries(raw.events ?? {})) {
    const tags = Array.isArray(v)
      ? v
      : String(v)
          .split('/')
          .filter((x) => x);
    cfg.events.set(
      parseDate(k, year),
      tags.map((t) => String(t).trim()),
    );
  }

  for (const v of asList(raw.no_service ?? [])) {
    const d = parseDate(v, year);
    if (weekday(d) !== 6) throw new Error(`不聚會的 ${label(d)} 不是主日`);
    cfg.noService.add(d);
  }

  for (const [k, cells] of Object.entries(raw.fixed ?? {})) {
    const d = parseDate(k, year);
    for (const [role, names] of Object.entries((cells as Record<string, unknown>) ?? {})) {
      cfg.fixed.set(cellKey(d, role), splitNames(names));
    }
  }

  for (const [name, when] of Object.entries(raw.unavailable ?? {})) {
    const set = cfg.unavailable.get(name) ?? new Set<DateStr>();
    for (const d of parseDates(when, year)) set.add(d);
    cfg.unavailable.set(name, set);
  }

  // available_only：只寫「可以」的日期（例如只有 3/7、Q2 可以）；這一年其他日子都算不能服事。
  // 同一個人寫好幾筆就是聯集；跟 unavailable 一起寫時，兩邊不能的日子都不排。
  for (const [name, when] of Object.entries(raw.available_only ?? {})) {
    const ok = parseDates(when, year);
    const set = cfg.unavailable.get(name) ?? new Set<DateStr>();
    for (let d = ymd(year, 1, 1); d.startsWith(`${year}-`); d = addDays(d, 1))
      if (!ok.has(d)) set.add(d);
    cfg.unavailable.set(name, set);
  }

  (raw.rules ?? []).forEach((r0: Record<string, unknown>, i: number) => {
    // 網站上「待處理」（剛提出、還沒翻成寫法）和「停用」的規則不參與排班和檢查
    if (r0.status !== undefined && r0.status !== 'active') return;
    const rule = { ...r0 } as Rule;
    delete rule.status;
    delete rule.proposed_by;
    if (rule.id === undefined) rule.id = String(i + 1);
    rule.id = String(rule.id);
    if (!RULE_TYPES.has(rule.type)) {
      throw new Error(
        `規則 ${rule.id} 的 type「${rule.type}」不認得；可用：${[...RULE_TYPES].sort().join(', ')}`,
      );
    }
    validateRule(rule);
    cfg.rules.push(rule);
  });

  for (const svc of cfg.extraServices) {
    svc.date = parseDate(svc.date, year);
    for (const role of svc.roles ?? []) {
      if (!cfg.roles.has(role))
        throw new Error(`特別聚會 ${svc.date} 的崗位「${role}」不在 roles 裡`);
    }
  }
  return cfg;
}

/** 設定檔是人和 AI 都會寫的格式：寫了卻不會生效的欄位，讀檔時就擋下來，不要默默忽略。 */
export function validateRule(rule: Rule) {
  const { id: rid, type: typ } = rule;
  if (SOFT_ONLY.has(typ)) {
    if (rule.hard === true)
      throw new Error(`規則 ${rid}（${typ}）只能「盡量」做到，請拿掉 hard: true`);
    rule.hard = false;
  }
  if (typ === 'when') {
    const cond = rule.if ?? {};
    if ('role' in cond || 'person' in cond) {
      const bad = ['pool', 'blank', 'fill'].filter((k) => truthy(rule[k]));
      if (bad.length) {
        throw new Error(
          `規則 ${rid}：條件跟人有關（if 裡有 role／person）時不能用 ${bad.join('、')}，只能用 require／forbid`,
        );
      }
    }
    if (!['require', 'forbid', 'pool', 'blank', 'fill'].some((k) => truthy(rule[k]))) {
      throw new Error(`規則 ${rid}：when 規則要有 require、forbid、pool、blank 或 fill 其中之一`);
    }
  }
}

/** Python 的真假值：空 list、空 dict、空字串、0、None 都是假。 */
export function truthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === '') return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'object') return Object.keys(v as object).length > 0;
  return true;
}

export const isHard = (rule: Rule) => rule.hard ?? true;

/** 預設是那一年的每個主日，加上 extra_services。 */
export function buildServices(cfg: Config, dates?: DateStr[]): Service[] {
  if (!dates) {
    let d = ymd(cfg.year, 1, 1);
    d = addDays(d, (6 - weekday(d) + 7) % 7);
    dates = [];
    while (parts(d)[0] === cfg.year) {
      if (!cfg.noService.has(d)) dates.push(d);
      d = addDays(d, 7);
    }
  }
  const weeklyRoles = [...cfg.roles.values()].filter((r) => r.weekly).map((r) => r.name);
  const services: Service[] = dates.map((d) => ({
    idx: 0,
    date: d,
    name: '',
    tags: [...(cfg.events.get(d) ?? [])],
    roles: [...weeklyRoles],
    extra: false,
  }));
  for (const x of cfg.extraServices) {
    const tags = x.tags?.length ? [...x.tags] : [x.name ?? ''];
    services.push({
      idx: 0,
      date: x.date,
      name: x.name ?? '',
      tags,
      roles: [...x.roles],
      extra: true,
      time: x.time ?? '',
    });
  }
  services.sort((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : Number(a.extra) - Number(b.extra),
  );
  services.forEach((s, i) => (s.idx = i));
  return services;
}

export function lastSundayOfQuarter(services: Service[]): Set<number> {
  const last = new Map<number, Service>();
  for (const s of services) if (!s.extra) last.set(serviceQuarter(s), s);
  return new Set([...last.values()].map((s) => s.idx));
}

const asList = (v: unknown) => (Array.isArray(v) ? v : [v]);

/** 規則 if 裡跟人無關的條件：節期、第幾週、季末、日期。 */
export function staticMatch(
  cond: Record<string, any> | undefined | null,
  svc: Service,
  lastQ: Set<number>,
  year: number,
): boolean {
  if (!truthy(cond)) return true;
  const c = cond!;
  if ('event' in c) {
    const kws = asList(c.event).map(String);
    if (!kws.some((kw) => svc.tags.some((tag) => tag.includes(kw)))) return false;
  }
  if ('not_event' in c) {
    const kws = asList(c.not_event).map(String);
    if (kws.some((kw) => svc.tags.some((tag) => tag.includes(kw)))) return false;
  }
  if ('week_of_month' in c) {
    const w = asList(c.week_of_month).map((x) => parseInt(String(x), 10));
    if (svc.extra || !w.includes(weekOfMonth(svc))) return false;
  }
  if (truthy(c.last_of_quarter) && !lastQ.has(svc.idx)) return false;
  if ('quarter' in c) {
    const q = asList(c.quarter).map((x) => parseInt(String(x).replace(/^[Qq]+/, ''), 10));
    if (!q.includes(serviceQuarter(svc))) return false;
  }
  if ('date' in c) {
    if (!parseDates(c.date, year).has(svc.date)) return false;
  }
  if ('extra' in c && Boolean(c.extra) !== svc.extra) return false;
  return true;
}

export function peopleOf(item: Record<string, any>, cfg: Config): string[] {
  return expand(cfg, 'person' in item ? item.person : item.people);
}

export function rolesOf(item: Record<string, any>, cfg: Config): string[] {
  const r = item.role ?? '*';
  if (r === '*') return [...cfg.roles.keys()];
  return Array.isArray(r) ? r.map(String) : [String(r)];
}
