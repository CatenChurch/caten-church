// 規則的表單：每一種規則有哪些欄位、各是什麼型態。
// 這份是宣告式的資料，工作台照它畫表單；排班程式（model.ts、check.ts）怎麼讀這些欄位才是正本，
// 欄位名稱和預設值要跟那邊一致。表單沒有列出的欄位（例如 fill）原樣保留，放在「其他寫法」。

/** 欄位的型態 */
export type ParamKind =
  /** 崗位清單；空的＝全部崗位（或該規則自己的預設） */
  | 'roles'
  /** 名字或 group:群組 的清單 */
  | 'people'
  /** 每年／每季／每月 */
  | 'per'
  | 'int'
  | 'bool'
  /** 條件（when 的 if） */
  | 'cond'
  /** 「崗位＋人」的清單（require、forbid） */
  | 'slots'
  /** 兩組「崗位＋人」（pair_count 的 pair） */
  | 'pair'
  /** 崗位 → 只能排哪些人（when 的 pool） */
  | 'pool'
  /** 兩個崗位一組的清單（same_week_once 的 allow_with） */
  | 'rolePairs';

export interface ParamField {
  key: string;
  label: string;
  kind: ParamKind;
  /** 也接受的舊名字（例如 count 的 person）；表單存回去時改用 key */
  alias?: string;
  hint?: string;
  /** bool、per、int 沒填時排班用的值，畫面上顯示用 */
  fallback?: string;
}

export const PER_NAME: Record<string, string> = { year: '每年', quarter: '每季', month: '每月' };

const roles = (key: string, label: string, hint?: string): ParamField => ({
  key,
  label,
  kind: 'roles',
  hint,
});
const people = (key: string, label: string, hint?: string, alias?: string): ParamField => ({
  key,
  label,
  kind: 'people',
  hint,
  alias,
});
const per = (fallback: string): ParamField => ({
  key: 'per',
  label: '期間',
  kind: 'per',
  fallback,
});
const int = (key: string, label: string, fallback?: string, hint?: string): ParamField => ({
  key,
  label,
  kind: 'int',
  fallback,
  hint,
});
const IGNORE = roles('ignore_roles', '不算的崗位', '例如主禮、招待');

export const RULE_FORMS: Record<string, ParamField[]> = {
  note: [],
  when: [
    { key: 'if', label: '什麼時候', kind: 'cond', hint: '都不填＝每次聚會' },
    { key: 'require', label: '一定要排', kind: 'slots' },
    { key: 'forbid', label: '不能排', kind: 'slots' },
    { key: 'pool', label: '只能從這些人排', kind: 'pool', hint: '條件裡有崗位或人時不能用' },
    roles('blank', '留空的崗位', '條件裡有崗位或人時不能用'),
  ],
  count: [
    roles('role', '崗位', '空的＝全部崗位'),
    people('people', '誰', undefined, 'person'),
    {
      key: 'each',
      label: '每個人分開算',
      kind: 'bool',
      fallback: 'true',
      hint: '選「否」＝這些人加起來算',
    },
    per('year'),
    int('min', '至少幾次'),
    int('max', '最多幾次'),
  ],
  pair_count: [
    { key: 'pair', label: '哪兩組搭配', kind: 'pair' },
    per('quarter'),
    int('min', '至少幾次', '1'),
  ],
  same_week_once: [
    IGNORE,
    { key: 'allow_with', label: '可以同一週兼的崗位', kind: 'rolePairs', hint: '例如司獻＋領唱' },
  ],
  no_consecutive: [roles('roles', '崗位', '空的＝全部由程式排的崗位')],
  balance_role: [
    roles('roles', '崗位', '空的＝全部由程式排的崗位'),
    people('exclude', '不算的人'),
    per('quarter'),
  ],
  balance_person: [
    IGNORE,
    people('people', '誰', '空的＝所有人'),
    per('quarter'),
    int('tolerance', '檢查時容許差幾次', '2'),
  ],
  max_load: [
    IGNORE,
    people('people', '誰', '空的＝所有人'),
    per('quarter'),
    int('max', '最多幾次'),
  ],
};

/** 條件（if）的欄位 */
export const COND_FIELDS: ParamField[] = [
  { key: 'event', label: '節日名稱有', kind: 'people', hint: '例如聖餐；多個用「、」分開' },
  { key: 'not_event', label: '節日名稱沒有', kind: 'people' },
  { key: 'week_of_month', label: '每月第幾週', kind: 'people', hint: '例如 1、3' },
  { key: 'quarter', label: '第幾季', kind: 'people', hint: '例如 Q2' },
  { key: 'date', label: '日期', kind: 'people', hint: '例如 3/7、2027-07-01~2027-08-15' },
  { key: 'last_of_quarter', label: '每季最後一次', kind: 'bool' },
  { key: 'role', label: '某崗位', kind: 'roles', hint: '和「誰」一起填：誰排到這個崗位時' },
  { key: 'person', label: '誰', kind: 'people' },
];

const RESERVED = new Set(['id', 'text', 'type', 'hard', 'weight', 'status', 'proposed_by']);

/** 這種規則的表單有照顧到的欄位名稱（含舊名字） */
export function formKeys(type: string): Set<string> {
  const s = new Set<string>();
  for (const f of RULE_FORMS[type] ?? []) {
    s.add(f.key);
    if (f.alias) s.add(f.alias);
  }
  return s;
}

/** 表單沒有照顧到的欄位，原樣放在「其他寫法」 */
export function extraParams(type: string, params: Record<string, unknown>) {
  const keys = formKeys(type);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(params)) if (!keys.has(k) && !RESERVED.has(k)) out[k] = v;
  return out;
}

/** 把值寫回 params；空的（空清單、空字串、null、空物件）就拿掉，讓排班用預設 */
export function setParam(
  params: Record<string, unknown>,
  field: Pick<ParamField, 'key' | 'alias'>,
  value: unknown,
): Record<string, unknown> {
  const out = { ...params };
  if (field.alias) delete out[field.alias];
  if (isEmpty(value)) delete out[field.key];
  else out[field.key] = value;
  return out;
}

/** 讀欄位的值（也看舊名字） */
export function getParam(
  params: Record<string, unknown>,
  field: Pick<ParamField, 'key' | 'alias'>,
) {
  return field.key in params ? params[field.key] : field.alias ? params[field.alias] : undefined;
}

export function isEmpty(v: unknown): boolean {
  if (v === null || v === undefined || v === '') return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === 'object') return Object.values(v as object).every(isEmpty);
  return false;
}

/** 單一值或清單都當成清單讀 */
export function asStrings(v: unknown): string[] {
  if (v === null || v === undefined || v === '') return [];
  return (Array.isArray(v) ? v : [v]).map((x) => String(x).trim()).filter((x) => x);
}

/** 換規則種類時，留下新種類也有的欄位，其他拿掉（避免留下不會生效、讀檔會被擋的欄位） */
export function changeType(
  params: Record<string, unknown>,
  from: string,
  to: string,
): Record<string, unknown> {
  const keep = formKeys(to);
  const extra = extraParams(from, params);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(params)) if (keep.has(k) || k in extra) out[k] = v;
  return out;
}
