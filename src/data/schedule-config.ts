// 讀寫一年的排班設定（表單格式 ↔ schedule_* 資料表）。
// 規則：資料表是設定唯一的正本。YAML 只是匯出入的格式，不存。
// schedule_years.config_yaml 只有建立資料表之前的舊年度才有，第一次讀時拆進資料表後清成空字串。
// 指定格子不在這裡，在服事表的格子裡（見 schedule-sheet.ts）。
import { asc, desc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import {
  scheduleEvents,
  scheduleExtraServices,
  scheduleGroupMembers,
  scheduleGroups,
  scheduleRolePeople,
  scheduleRoles,
  scheduleRules,
  scheduleUnavailable,
  scheduleYears,
} from '../db/schema';
import {
  type FixedRow,
  type FormConfig,
  type RuleStatus,
  checkDuplicates,
  coerceFixed,
  sortForm,
} from '../schedule/normalize';
import { fixedFromYaml, fromYaml } from '../schedule/yaml';
import { type Guard, logChange } from './schedule-changes';
import { replaceFixed } from './schedule-sheet';

const TABLES = [
  'schedule_groups',
  'schedule_group_members',
  'schedule_roles',
  'schedule_role_people',
  'schedule_events',
  'schedule_unavailable',
  'schedule_extra_services',
  'schedule_rules',
] as const;

const parseList = (s: string): string[] => {
  const parsed: unknown = JSON.parse(s);
  return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
};

const parseParams = (s: string): Record<string, unknown> => {
  const parsed: unknown = JSON.parse(s);
  return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
    ? Object.fromEntries(Object.entries(parsed))
    : {};
};

const toRuleStatus = (s: string): RuleStatus =>
  s === 'active' || s === 'pending' || s === 'disabled' ? s : 'pending';
const uniq = (xs: string[]) => [...new Set(xs.map((x) => x.trim()).filter((x) => x))];

/** 從資料表組回一年的表單格式。 */
export async function readForm(d1: D1Database, year: number): Promise<FormConfig> {
  const db = drizzle(d1);
  const [groups, members, roles, people, events, unavailable, extras, rules] = await Promise.all([
    db
      .select()
      .from(scheduleGroups)
      .where(eq(scheduleGroups.year, year))
      .orderBy(asc(scheduleGroups.sort)),
    db
      .select()
      .from(scheduleGroupMembers)
      .where(eq(scheduleGroupMembers.year, year))
      .orderBy(asc(scheduleGroupMembers.sort)),
    db
      .select()
      .from(scheduleRoles)
      .where(eq(scheduleRoles.year, year))
      .orderBy(asc(scheduleRoles.sort)),
    db
      .select()
      .from(scheduleRolePeople)
      .where(eq(scheduleRolePeople.year, year))
      .orderBy(asc(scheduleRolePeople.sort)),
    db.select().from(scheduleEvents).where(eq(scheduleEvents.year, year)),
    db
      .select()
      .from(scheduleUnavailable)
      .where(eq(scheduleUnavailable.year, year))
      .orderBy(asc(scheduleUnavailable.id)),
    db.select().from(scheduleExtraServices).where(eq(scheduleExtraServices.year, year)),
    db
      .select()
      .from(scheduleRules)
      .where(eq(scheduleRules.year, year))
      .orderBy(asc(scheduleRules.sort)),
  ]);

  const peopleOf = (role: string, kind: string) =>
    people.filter((p) => p.role === role && p.kind === kind).map((p) => p.member);

  return sortForm({
    year,
    groups: groups.map((g) => ({
      name: g.name,
      members: members.filter((m) => m.groupName === g.name).map((m) => m.person),
    })),
    roles: roles.map((r) => ({
      name: r.name,
      count: r.count,
      input: r.input,
      weekly: r.weekly,
      pool: peopleOf(r.name, 'pool'),
      manual: peopleOf(r.name, 'manual'),
    })),
    events: events.map((e) => ({ date: e.date, name: e.name })),
    unavailable: unavailable.map((u) => ({
      person: u.person,
      when: u.when,
      only: u.only,
      note: u.note,
    })),
    extraServices: extras.map((x) => ({
      date: x.date,
      name: x.name,
      tags: parseList(x.tags),
      roles: parseList(x.roles),
      needInput: parseList(x.needInput),
      time: x.time,
    })),
    rules: rules.map((r) => ({
      id: r.id,
      text: r.text,
      type: r.type,
      hard: r.hard,
      weight: r.weight,
      status: toRuleStatus(r.status),
      params: parseParams(r.params),
      proposedBy: r.proposedBy,
    })),
  });
}

/**
 * 換掉一年的全部設定列：每張表一句 DELETE、一句 INSERT（資料用 JSON 傳進去，用 json_each 展開），
 * 不管設定多大都是固定的句數，不會碰到 D1 每次請求的查詢數上限。
 * 每一句都加上 `guard`：只有 schedule_years 已經是這次存檔的版本時才會生效，
 * 所以和前面那句「版本相符才更新」放在同一個 batch 裡，就不會蓋掉別人同時存的設定。
 */
function replaceRows(d1: D1Database, f: FormConfig, guard: Guard) {
  const y = f.year;
  const stmts: D1PreparedStatement[] = TABLES.map((t) =>
    d1.prepare(`DELETE FROM ${t} WHERE year = ? AND ${guard.sql}`).bind(y, ...guard.args),
  );
  const insert = (table: string, cols: string[], rows: unknown[][]) => {
    if (!rows.length) return;
    const pick = cols.map((_, i) => `json_extract(j.value, '$[${i}]')`).join(', ');
    stmts.push(
      d1
        .prepare(
          `INSERT INTO ${table} (year, ${cols.join(', ')}) SELECT ?, ${pick} FROM json_each(?) AS j WHERE ${guard.sql}`,
        )
        .bind(y, JSON.stringify(rows), ...guard.args),
    );
  };

  const name = (s: string) => s.trim();
  insert(
    'schedule_groups',
    ['name', 'sort'],
    f.groups.map((g, i) => [name(g.name), i]),
  );
  insert(
    'schedule_group_members',
    ['group_name', 'person', 'sort'],
    f.groups.flatMap((g) => uniq(g.members).map((p, j) => [name(g.name), p, j])),
  );
  insert(
    'schedule_roles',
    ['name', 'sort', 'count', 'input', 'weekly'],
    f.roles.map((r, i) => [name(r.name), i, r.count, r.input ? 1 : 0, r.weekly ? 1 : 0]),
  );
  insert(
    'schedule_role_people',
    ['role', 'kind', 'member', 'sort'],
    f.roles.flatMap((r) =>
      (['pool', 'manual'] as const).flatMap((kind) =>
        uniq(r[kind]).map((m, j) => [name(r.name), kind, m, j]),
      ),
    ),
  );
  insert(
    'schedule_events',
    ['date', 'name'],
    f.events.map((e) => [e.date, name(e.name)]),
  );
  insert(
    'schedule_unavailable',
    ['person', '"when"', 'only', 'note'],
    f.unavailable.map((u) => [name(u.person), name(u.when), u.only ? 1 : 0, name(u.note)]),
  );
  insert(
    'schedule_extra_services',
    ['date', 'name', 'tags', 'roles', 'need_input', 'time'],
    f.extraServices.map((x) => [
      x.date,
      x.name,
      JSON.stringify(x.tags),
      JSON.stringify(x.roles),
      JSON.stringify(x.needInput),
      x.time,
    ]),
  );
  insert(
    'schedule_rules',
    ['id', 'sort', 'text', 'type', 'hard', 'weight', 'status', 'params', 'proposed_by'],
    f.rules.map((r, i) => [
      name(r.id),
      i,
      r.text,
      r.type,
      r.hard === null ? null : r.hard ? 1 : 0,
      r.weight,
      r.status,
      JSON.stringify(r.params),
      r.proposedBy,
    ]),
  );
  return stmts;
}

/**
 * 存一年的設定：版本相符才寫入（`expectVersion`），寫入全部資料表，版本加一，
 * 並在修改紀錄（schedule_changes）記一筆 `summary`。
 * 修改紀錄也加上同一個 `guard`，版本不符時跟資料表一樣不會寫進去。
 * `also` 是要跟著設定一起寫、一起受版本保護的句子（例如整份匯入時的指定格子）。
 * 回傳 false 代表版本不符（有人同時改過），什麼都沒寫。
 */
export async function saveForm(
  d1: D1Database,
  f: FormConfig,
  who: string,
  expectVersion: number,
  summary: string,
  also: (guard: Guard) => D1PreparedStatement[] = () => [],
): Promise<boolean> {
  const nowIso = new Date().toISOString();
  const guard = {
    sql: 'EXISTS (SELECT 1 FROM schedule_years WHERE year = ? AND version = ? AND updated_at = ?)',
    args: [f.year, expectVersion + 1, nowIso],
  };
  const results = await d1.batch([
    d1
      .prepare(
        "UPDATE schedule_years SET config_yaml = '', version = version + 1, updated_at = ?, updated_by = ?, normalized_at = ? WHERE year = ? AND version = ?",
      )
      .bind(nowIso, who, nowIso, f.year, expectVersion),
    ...replaceRows(d1, f, guard),
    ...also(guard),
    logChange(d1, { year: f.year, who, action: 'config', summary }, guard),
  ]);
  return Boolean(results[0]?.meta.changes);
}

/**
 * 建立資料表之前就有的年度：第一次讀的時候把 YAML 拆進資料表（不改版本），
 * YAML 裡的 `fixed:` 寫成服事表上的指定格子，拆好就把 config_yaml 清成空字串。
 * YAML 讀不懂就先不拆，讓管理員在「進階」修好。
 */
export async function ensureNormalized(
  d1: D1Database,
  year: { year: number; configYaml: string; version: number; normalizedAt: string | null },
) {
  if (year.normalizedAt) return;
  let f: FormConfig;
  try {
    f = { ...fromYaml(year.configYaml), year: year.year };
  } catch {
    return;
  }
  const nowIso = new Date().toISOString();
  const guard = {
    sql: 'EXISTS (SELECT 1 FROM schedule_years WHERE year = ? AND version = ? AND normalized_at = ?)',
    args: [year.year, year.version, nowIso],
  };
  try {
    checkDuplicates(f);
    const fixed = coerceFixed(
      fixedFromYaml(year.configYaml),
      year.year,
      f.roles.map((r) => r.name),
    );
    await d1.batch([
      d1
        .prepare(
          "UPDATE schedule_years SET normalized_at = ?, config_yaml = '' WHERE year = ? AND version = ? AND normalized_at IS NULL",
        )
        .bind(nowIso, year.year, year.version),
      ...replaceRows(d1, f, guard),
      ...replaceFixed(d1, year.year, fixed, 'migration', guard),
    ]);
  } catch (e) {
    // 舊 YAML 裡有重複（撞到主鍵）等寫不進資料表的情況：batch 會整批取消，normalized_at 維持空的，
    // 這一年就跟「YAML 讀不懂」一樣，由管理員到「進階」修好重新匯入，工作台本身不會因此打不開。
    console.warn(
      `schedule ${year.year}: 無法把 YAML 拆進資料表：${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

/**
 * 建立新的一年：設定直接寫進資料表，指定格子寫成服事表上鎖住的格子，並記修改紀錄。
 * 這一年已經有了就回傳 false，什麼都不寫。
 */
export async function createYear(
  d1: D1Database,
  f: FormConfig,
  fixed: FixedRow[],
  who: string,
): Promise<boolean> {
  if (await getYearRow(d1, f.year)) return false;
  const nowIso = new Date().toISOString();
  const guard = {
    sql: 'EXISTS (SELECT 1 FROM schedule_years WHERE year = ? AND normalized_at = ?)',
    args: [f.year, nowIso],
  };
  const res = await d1.batch([
    d1
      .prepare(
        "INSERT INTO schedule_years (year, config_yaml, updated_at, updated_by, normalized_at) VALUES (?, '', ?, ?, ?) ON CONFLICT (year) DO NOTHING",
      )
      .bind(f.year, nowIso, who, nowIso),
    ...replaceRows(d1, f, guard),
    ...replaceFixed(d1, f.year, fixed, who, guard),
    logChange(d1, { year: f.year, who, action: 'config', summary: `建立 ${f.year} 年` }, guard),
  ]);
  return Boolean(res[0]?.meta.changes);
}

/**
 * 讀一年的設定（表單格式）；舊年度第一次讀時先把 YAML 拆進資料表。
 * 沒有這一年回傳 null；YAML 讀不懂（還沒拆）時 form 是 null。
 */
export async function loadYear(d1: D1Database, year: number) {
  let row = await getYearRow(d1, year);
  if (!row) return null;
  if (!row.normalizedAt) {
    await ensureNormalized(d1, row);
    row = (await getYearRow(d1, year))!;
  }
  return { row, form: row.normalizedAt ? await readForm(d1, year) : null };
}

export async function getYearRow(d1: D1Database, year: number) {
  const [y] = await drizzle(d1)
    .select({
      year: scheduleYears.year,
      configYaml: scheduleYears.configYaml,
      version: scheduleYears.version,
      updatedAt: scheduleYears.updatedAt,
      updatedBy: scheduleYears.updatedBy,
      normalizedAt: scheduleYears.normalizedAt,
    })
    .from(scheduleYears)
    .where(eq(scheduleYears.year, year))
    .limit(1);
  return y ?? null;
}

export async function listYears(d1: D1Database) {
  return drizzle(d1)
    .select({
      year: scheduleYears.year,
      version: scheduleYears.version,
      updated_at: scheduleYears.updatedAt,
      updated_by: scheduleYears.updatedBy,
    })
    .from(scheduleYears)
    .orderBy(desc(scheduleYears.year));
}
