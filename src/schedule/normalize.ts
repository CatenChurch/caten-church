// 設定的「表單格式」：人員群組、崗位、行事曆、不能服事、特別聚會、規則各自一張清單。
// 資料庫照這個格式一筆一筆存（見 src/db/schema.ts 的 schedule_* 資料表），畫面也照這個格式做表單。
// 排班、檢查、公開服事表用 sheet.ts 的 prepareForm() 從這個格式組出設定；YAML 只用在匯出入。
// 指定格子不是設定，是服事表上鎖住的格子（schedule_cells.locked），見 sheet.ts；
// 只有 YAML 匯出入（plugin 的格式）時才以 `fixed:` 出現，這裡負責讀寫那一段。
// 前端和後端共用這支檔案，所以不能用到 Node 或 Workers 才有的東西。
import { dump as yamlDump, load as yamlLoad } from 'js-yaml';
import { type DateStr, label, loadYaml, parseDate, parseDates, splitNames } from './config';

export type RuleStatus = 'active' | 'pending' | 'disabled';

export interface GroupRow {
  name: string;
  members: string[];
}
export interface RoleRow {
  name: string;
  count: number;
  /** true：程式不排，只讀「指定格子」（例如主禮、領唱、招待） */
  input: boolean;
  /** false：主日不排，只在特別聚會排 */
  weekly: boolean;
  /** 可以排的人；`group:執事` 代表整個群組 */
  pool: string[];
  /** 可以人手填、但程式不主動排的人 */
  manual: string[];
}
export interface EventRow {
  date: DateStr;
  /** 這天的節日，多個用「/」分開，例如「復活節/聖餐」 */
  name: string;
}
export interface FixedRow {
  date: DateStr;
  role: string;
  names: string[];
}
export interface UnavailableRow {
  person: string;
  /** Q2、3/7、2027-07-01~2027-08-15 */
  when: string;
  /** true：只有 `when` 可以，其他日子都不能（YAML 的 available_only） */
  only: boolean;
  note: string;
}
export interface ExtraServiceRow {
  date: DateStr;
  name: string;
  tags: string[];
  roles: string[];
  needInput: string[];
  /** `19:30-21:00`；空字串＝整天 */
  time: string;
}
export interface RuleRow {
  id: string;
  text: string;
  type: string;
  /** null：沒寫（照規則種類的預設） */
  hard: boolean | null;
  weight: number | null;
  status: RuleStatus;
  /** 規則種類自己的欄位，例如 if、require、role、per、min */
  params: Record<string, unknown>;
  proposedBy: string;
}

export interface FormConfig {
  year: number;
  groups: GroupRow[];
  roles: RoleRow[];
  events: EventRow[];
  unavailable: UnavailableRow[];
  extraServices: ExtraServiceRow[];
  rules: RuleRow[];
}

/** 排班者可以改的區塊；其餘只有管理員可以改。 */
export const SCHEDULER_SECTIONS = ['events', 'unavailable', 'rules'] as const;
export const SECTIONS = [
  'groups',
  'roles',
  'events',
  'unavailable',
  'extraServices',
  'rules',
] as const;
export type Section = (typeof SECTIONS)[number];

export const RULE_STATUS_NAME: Record<RuleStatus, string> = {
  active: '生效',
  pending: '待處理',
  disabled: '停用',
};

const RULE_KEYS = new Set(['id', 'text', 'type', 'hard', 'weight', 'status', 'proposed_by']);

const asList = (v: unknown): unknown[] =>
  v === null || v === undefined ? [] : Array.isArray(v) ? v : [v];
const strList = (v: unknown) =>
  asList(v)
    .map((x) => String(x).trim())
    .filter((x) => x);
const isDateObj = (v: unknown): v is Date => v instanceof Date;
const pad = (n: number) => String(n).padStart(2, '0');
const specOf = (v: unknown): string =>
  isDateObj(v)
    ? `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}`
    : String(v).trim();

/** 讀 YAML 設定檔（plugin 用的格式）轉成表單格式。 */
export function fromYaml(text: string): FormConfig {
  const raw = yamlLoad(text);
  if (!raw || typeof raw !== 'object') throw new Error('設定檔是空的或格式不對');
  return fromRaw(raw as Record<string, any>);
}

export function fromRaw(raw: Record<string, any>): FormConfig {
  const year = parseInt(String(raw.year), 10);
  if (!Number.isInteger(year)) throw new Error('設定檔要寫 year，例如 year: 2027');

  const groups: GroupRow[] = Object.entries(raw.groups ?? {}).map(([name, v]) => ({
    name,
    members: strList(v),
  }));

  const roles: RoleRow[] = asList(raw.roles).map((r0) => {
    const r = r0 as Record<string, unknown>;
    return {
      name: String(r.name),
      count: parseInt(String(r.count ?? 1), 10),
      input: Boolean(r.input ?? false),
      weekly: Boolean(r.weekly ?? true),
      pool: strList(r.pool),
      manual: strList(r.manual),
    };
  });

  const events: EventRow[] = Object.entries(raw.events ?? {}).map(([k, v]) => ({
    date: parseDate(k, year),
    name: (Array.isArray(v) ? v.map(String) : [String(v)]).join('/'),
  }));

  const unavailable: UnavailableRow[] = [];
  for (const [key, only] of [
    ['unavailable', false],
    ['available_only', true],
  ] as const)
    for (const [person, when] of Object.entries(raw[key] ?? {}))
      for (const spec of asList(when))
        unavailable.push({ person, when: specOf(spec), only, note: '' });

  const extraServices: ExtraServiceRow[] = asList(raw.extra_services).map((x0) => {
    const x = x0 as Record<string, unknown>;
    return {
      date: parseDate(x.date, year),
      name: String(x.name ?? ''),
      tags: strList(x.tags),
      roles: strList(x.roles),
      needInput: strList(x.need_input),
      time: String(x.time ?? '').trim(),
    };
  });

  const rules: RuleRow[] = asList(raw.rules).map((r0, i) => {
    const r = r0 as Record<string, unknown>;
    const params: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(r)) if (!RULE_KEYS.has(k)) params[k] = v;
    const status = String(r.status ?? 'active') as RuleStatus;
    return {
      id: r.id === undefined ? String(i + 1) : String(r.id),
      text: String(r.text ?? ''),
      type: String(r.type ?? 'note'),
      hard: typeof r.hard === 'boolean' ? r.hard : null,
      weight: typeof r.weight === 'number' ? r.weight : null,
      status: status in RULE_STATUS_NAME ? status : 'active',
      params,
      proposedBy: String(r.proposed_by ?? ''),
    };
  });

  return sortForm({ year, groups, roles, events, unavailable, extraServices, rules });
}

/** 讀 YAML 設定檔裡的 `fixed:`（指定格子）。 */
export function fixedFromYaml(text: string): FixedRow[] {
  const raw = yamlLoad(text);
  if (!raw || typeof raw !== 'object') throw new Error('設定檔是空的或格式不對');
  return fixedFromRaw(raw as Record<string, any>);
}

export function fixedFromRaw(raw: Record<string, any>): FixedRow[] {
  const year = parseInt(String(raw.year), 10);
  if (!Number.isInteger(year)) throw new Error('設定檔要寫 year，例如 year: 2027');
  const fixed: FixedRow[] = [];
  for (const [k, cells] of Object.entries(raw.fixed ?? {})) {
    const date = parseDate(k, year);
    for (const [role, names] of Object.entries((cells as Record<string, unknown>) ?? {}))
      fixed.push({ date, role, names: splitNames(names) });
  }
  return fixed;
}

/** 日期、崗位照順序排好，畫面和產生的 YAML 都比較好讀。 */
export function sortForm(f: FormConfig): FormConfig {
  return {
    ...f,
    events: [...f.events].sort((a, b) => a.date.localeCompare(b.date)),
    extraServices: [...f.extraServices].sort((a, b) => a.date.localeCompare(b.date)),
  };
}

const short = (d: DateStr, year: number) => (d.startsWith(`${year}-`) ? label(d) : d);
const one = (names: string[]) => (names.length === 1 ? names[0]! : names);

/** 指定格子照日期、崗位順序排好。 */
export function sortFixed(rows: FixedRow[], roles: string[]): FixedRow[] {
  const order = new Map(roles.map((r, i) => [r, i]));
  return [...rows].sort(
    (a, b) => a.date.localeCompare(b.date) || (order.get(a.role) ?? 99) - (order.get(b.role) ?? 99),
  );
}

/**
 * 表單格式轉回 plugin 用的設定檔物件。
 * `fixed` 是服事表上鎖住的格子；存進資料庫的 YAML 不帶這段，匯出給 plugin 時才帶。
 */
export function toRaw(f: FormConfig, fixed: FixedRow[] = []): Record<string, unknown> {
  const raw: Record<string, unknown> = { year: f.year };
  raw.groups = Object.fromEntries(f.groups.map((g) => [g.name, g.members]));
  raw.roles = f.roles.map((r) => {
    const o: Record<string, unknown> = { name: r.name };
    if (r.input) o.input = true;
    if (r.pool.length) o.pool = r.pool;
    if (r.count !== 1) o.count = r.count;
    if (!r.weekly) o.weekly = false;
    if (r.manual.length) o.manual = r.manual;
    return o;
  });
  raw.events = Object.fromEntries(f.events.map((e) => [short(e.date, f.year), e.name]));
  raw.extra_services = f.extraServices.map((x) => {
    const o: Record<string, unknown> = { date: short(x.date, f.year) };
    if (x.name) o.name = x.name;
    if (x.tags.length) o.tags = x.tags;
    o.roles = x.roles;
    if (x.needInput.length) o.need_input = x.needInput;
    if (x.time) o.time = x.time;
    return o;
  });
  const fixedRaw: Record<string, Record<string, unknown>> = {};
  for (const c of sortFixed(
    fixed,
    f.roles.map((r) => r.name),
  )) {
    if (!c.names.length) continue;
    (fixedRaw[short(c.date, f.year)] ??= {})[c.role] = one(c.names);
  }
  if (Object.keys(fixedRaw).length) raw.fixed = fixedRaw;
  const unavailable: Record<string, string[]> = {};
  const availableOnly: Record<string, string[]> = {};
  for (const u of f.unavailable)
    ((u.only ? availableOnly : unavailable)[u.person] ??= []).push(u.when);
  raw.unavailable = unavailable;
  if (Object.keys(availableOnly).length) raw.available_only = availableOnly;
  raw.rules = f.rules.map((r) => {
    const o: Record<string, unknown> = { id: r.id, text: r.text, type: r.type };
    if (r.hard !== null) o.hard = r.hard;
    if (r.weight !== null) o.weight = r.weight;
    Object.assign(o, r.params);
    if (r.status !== 'active') o.status = r.status;
    if (r.proposedBy) o.proposed_by = r.proposedBy;
    return o;
  });
  return raw;
}

/** 表單格式轉成 YAML 設定檔文字（排班程式、plugin 和「進階」匯出都用這份）。 */
export function toYaml(f: FormConfig, fixed: FixedRow[] = []): string {
  const head =
    `# 茄典教會 ${f.year} 年服事表設定\n` +
    '# 這份是從網站「設定」的表單產生的；要改請到網站改，或在「進階」整份匯入。\n\n';
  return head + yamlDump(toRaw(sortForm(f), fixed), { lineWidth: -1, noRefs: true, flowLevel: 2 });
}

/**
 * 檢查會撞到資料表主鍵的重複（群組名稱、崗位名稱、行事曆日期、特別聚會日期、規則編號），
 * 用中文說是哪一筆重複，不要等到寫進資料庫才變成看不懂的錯誤。
 * 名字和存進資料表時一樣先去掉前後空白再比。
 */
export function checkDuplicates(f: FormConfig) {
  const seen = (what: string, keys: string[], show: (k: string) => string) => {
    const s = new Set<string>();
    for (const k of keys) {
      if (s.has(k)) throw new Error(`${what}${show(k)}重複了，同一個只能有一筆`);
      s.add(k);
    }
  };
  const quote = (k: string) => `「${k}」`;
  seen(
    '群組',
    f.groups.map((g) => g.name.trim()),
    quote,
  );
  seen(
    '崗位',
    f.roles.map((r) => r.name.trim()),
    quote,
  );
  seen(
    '行事曆的日期',
    f.events.map((e) => e.date),
    (d) => ` ${label(d as DateStr)} `,
  );
  seen(
    '特別聚會的日期',
    f.extraServices.map((x) => x.date),
    (d) => ` ${label(d as DateStr)} `,
  );
  seen(
    '規則編號',
    f.rules.map((r) => r.id.trim()),
    quote,
  );
}

/** 檢查表單格式能不能變成可以排班的設定；不行就丟出中文的錯誤訊息。回傳對應的 YAML（測試和匯出用）。 */
const TIME_RANGE = /^([01]?\d|2[0-3]):[0-5]\d\s*[-~～–]\s*([01]?\d|2[0-3]):[0-5]\d$/;

export function validateForm(f: FormConfig): string {
  for (const g of f.groups) if (!g.name.trim()) throw new Error('有群組沒有名字');
  checkDuplicates(f);
  const roleNames = new Set<string>();
  for (const r of f.roles) {
    if (!r.name.trim()) throw new Error('有崗位沒有名字');
    if (roleNames.has(r.name)) throw new Error(`崗位「${r.name}」重複了`);
    roleNames.add(r.name);
    if (!Number.isInteger(r.count) || r.count < 1 || r.count > 10)
      throw new Error(`崗位「${r.name}」的人數要是 1～10`);
  }
  const groups = new Set(f.groups.map((g) => g.name));
  for (const r of f.roles)
    for (const p of [...r.pool, ...r.manual])
      if (p.startsWith('group:') && !groups.has(p.slice(6)))
        throw new Error(`崗位「${r.name}」用到的群組「${p.slice(6)}」不存在`);
  for (const u of f.unavailable)
    if (!u.person.trim() || !u.when.trim()) throw new Error('「不能服事」要填人和時間');
  for (const x of f.extraServices)
    if (x.time && !TIME_RANGE.test(x.time))
      throw new Error(`特別聚會 ${label(x.date)} 的時間要寫成 19:30-21:00 這樣，或留空（整天）`);
  const ids = new Set<string>();
  for (const r of f.rules) {
    if (!r.id.trim()) throw new Error('有規則沒有編號');
    if (ids.has(r.id)) throw new Error(`規則編號「${r.id}」重複了`);
    ids.add(r.id);
  }
  const text = toYaml(f);
  const cfg = loadYaml(text); // 跟排班程式用同一支讀檔，錯誤訊息也一樣
  if (cfg.year !== f.year) throw new Error(`設定檔的 year 是 ${cfg.year}，不是 ${f.year}`);
  return text;
}

/** 下一個「提出的規則」編號：提1、提2… */
export function nextProposalId(rules: RuleRow[]): string {
  let n = 1;
  const ids = new Set(rules.map((r) => r.id));
  while (ids.has(`提${n}`)) n++;
  return `提${n}`;
}

// ---- 表單送來的資料：型別不對就擋下來 ----
const str = (v: unknown, max = 200) => {
  if (typeof v !== 'string' && typeof v !== 'number') throw new Error('欄位格式不對');
  const s = String(v).trim();
  if (s.length > max) throw new Error(`「${s.slice(0, 10)}…」太長了`);
  return s;
};
const strs = (v: unknown, max = 200) => {
  if (!Array.isArray(v)) throw new Error('名單格式不對');
  if (v.length > max) throw new Error('名單太長了');
  return [...new Set(v.map((x) => str(x, 40)).filter((x) => x))];
};
const ymdOf = (v: unknown, year: number) => {
  const s = str(v, 20);
  const d = parseDate(s, year);
  if (!d.startsWith(`${year}-`)) throw new Error(`日期 ${s} 不在 ${year} 年`);
  return d;
};
const obj = (v: unknown) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('資料格式不對');
  return v as Record<string, unknown>;
};

/** 把表單送來的某一區資料整理成正確的型別；格式不對就丟出中文錯誤。 */
export function coerceSection(section: Section, items: unknown, year: number): FormConfig[Section] {
  if (!Array.isArray(items)) throw new Error('資料格式不對');
  if (items.length > 2000) throw new Error('資料太多了');
  switch (section) {
    case 'groups':
      return items.map((x) => {
        const o = obj(x);
        return { name: str(o.name, 40), members: strs(o.members) };
      });
    case 'roles':
      return items.map((x) => {
        const o = obj(x);
        return {
          name: str(o.name, 40),
          count: Number(o.count ?? 1),
          input: Boolean(o.input),
          weekly: o.weekly === undefined ? true : Boolean(o.weekly),
          pool: strs(o.pool ?? []),
          manual: strs(o.manual ?? []),
        };
      });
    case 'events':
      return items.map((x) => {
        const o = obj(x);
        const name = str(o.name, 100);
        if (!name) throw new Error('行事曆要填節日名稱');
        return { date: ymdOf(o.date, year), name };
      });
    case 'unavailable':
      return items.map((x) => {
        const o = obj(x);
        const when = str(o.when, 40);
        parseDates(when, year); // 讀不懂的時間現在就擋下來
        return {
          person: str(o.person, 40),
          when,
          only: o.only === true || o.only === 'true',
          note: str(o.note ?? '', 200),
        };
      });
    case 'extraServices':
      return items.map((x) => {
        const o = obj(x);
        return {
          date: ymdOf(o.date, year),
          name: str(o.name ?? '', 40),
          tags: strs(o.tags ?? []),
          roles: strs(o.roles ?? []),
          needInput: strs(o.needInput ?? []),
          time: str(o.time ?? '', 20),
        };
      });
    case 'rules':
      return items.map((x) => {
        const o = obj(x);
        const status = str(o.status ?? 'active', 20) as RuleStatus;
        if (!(status in RULE_STATUS_NAME)) throw new Error('規則狀態不對');
        const weight =
          o.weight === null || o.weight === undefined || o.weight === '' ? null : Number(o.weight);
        if (weight !== null && !Number.isFinite(weight)) throw new Error('規則的權重要是數字');
        return {
          id: str(o.id, 20),
          text: str(o.text ?? '', 500),
          type: str(o.type ?? 'note', 40),
          hard: typeof o.hard === 'boolean' ? o.hard : null,
          weight,
          status,
          params: o.params === undefined ? {} : obj(o.params),
          proposedBy: str(o.proposedBy ?? '', 200),
        };
      });
  }
}

/**
 * 檢查指定格子：日期在這一年、崗位存在、同一格只有一筆。名字沒填的列直接拿掉。
 * 格式不對就丟出中文錯誤。表單送來的和 YAML 匯入的都經過這裡。
 */
export function coerceFixed(items: unknown, year: number, roles: string[]): FixedRow[] {
  if (!Array.isArray(items)) throw new Error('資料格式不對');
  if (items.length > 2000) throw new Error('資料太多了');
  const known = new Set(roles);
  const seen = new Set<string>();
  const out: FixedRow[] = [];
  for (const x of items) {
    const o = obj(x);
    const row = { date: ymdOf(o.date, year), role: str(o.role, 40), names: strs(o.names, 20) };
    if (!known.has(row.role))
      throw new Error(`指定格子 ${label(row.date)} 的崗位「${row.role}」不存在`);
    const k = `${row.date}|${row.role}`;
    if (seen.has(k))
      throw new Error(`指定格子 ${label(row.date)} 的「${row.role}」重複了，同一格只能有一筆`);
    seen.add(k);
    if (row.names.length) out.push(row);
  }
  return sortFixed(out, roles);
}
