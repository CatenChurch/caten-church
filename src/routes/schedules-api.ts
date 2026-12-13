import { asc, desc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { getSettings, type AppContext, type AppEnv } from '../app';
import {
  calendarClientFromEnv,
  calendarSettings,
  calendarStatus,
  syncScheduleCalendar,
} from '../data/schedule-calendar';
import {
  displayActors,
  resolveScheduleActor,
  type ScheduleActor,
  type ScheduleRole,
} from '../data/schedules';
import { scheduleCells, scheduleChanges, scheduleMembers, scheduleYears } from '../db/schema';
import { ensureNormalized, getYearRow, readForm, saveForm } from '../data/schedule-config';
import { readCells, replaceFixed } from '../data/schedule-sheet';
import { label, loadYaml } from '../schedule/config';
import {
  type FixedRow,
  type FormConfig,
  SCHEDULER_SECTIONS,
  SECTIONS,
  checkDuplicates,
  type Section,
  coerceFixed,
  coerceSection,
  fixedFromYaml,
  fromYaml,
  nextProposalId,
  toYaml,
  validateForm,
} from '../schedule/normalize';
import { fixedOf } from '../schedule/sheet';

/** RESTful JSON API for the service schedule workbench (`/api/schedules/*`). */
export const schedulesApi = new Hono<AppEnv>();

class ApiError extends Error {
  constructor(
    public status: ContentfulStatusCode,
    message: string,
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

const isNames = (v: unknown): v is string[] =>
  Array.isArray(v) &&
  v.length <= 20 &&
  v.every((x) => typeof x === 'string' && x.trim() !== '' && x.length <= 40);

function parseYear(raw: string): number {
  const y = Number(raw);
  if (!Number.isInteger(y) || y < 2000 || y > 2100) throw new ApiError(400, '年份不對');
  return y;
}

function validateYaml(text: string, year: number) {
  try {
    const cfg = loadYaml(text);
    if (cfg.year !== year) throw new Error(`設定檔的 year 是 ${cfg.year}，不是 ${year}`);
    return cfg;
  } catch (e) {
    throw new ApiError(400, `設定檔有問題：${(e as Error).message}`);
  }
}

async function readJson<T>(c: AppContext): Promise<T> {
  try {
    return (await c.req.json()) as T;
  } catch {
    throw new ApiError(400, '送來的資料不是 JSON');
  }
}

const SECTION_NAME: Record<Section, string> = {
  groups: '群組',
  roles: '崗位',
  events: '行事曆',
  unavailable: '不能服事',
  extraServices: '特別聚會',
  rules: '規則',
};

/** 讀一年的設定（資料表格式）；舊的年度第一次讀時先把 YAML 拆進資料表。 */
async function loadForm(c: AppContext, year: number) {
  let y = await getYearRow(c.env.DB, year);
  if (!y) throw new ApiError(404, `沒有 ${year} 年的資料`);
  if (!y.normalizedAt) {
    await ensureNormalized(c.env.DB, y);
    y = (await getYearRow(c.env.DB, year))!;
  }
  return { row: y, form: y.normalizedAt ? await readForm(c.env.DB, year) : null };
}

async function saveOrConflict(
  c: AppContext,
  form: FormConfig,
  yaml: string,
  who: string,
  version: number,
  summary: string,
  also?: Parameters<typeof saveForm>[6],
) {
  const ok = await saveForm(c.env.DB, form, yaml, who, version, summary, also);
  if (!ok) throw new ApiError(409, '設定在你編輯的時候被別人改過了，請重新載入再改');
  return version + 1;
}

function requireAdmin(actor: ScheduleActor) {
  if (actor.role !== 'admin') throw new ApiError(403, '只有管理員可以做這件事');
}

async function requireActor(c: AppContext): Promise<ScheduleActor> {
  const user = c.get('user');
  if (!user) throw new ApiError(401, '請先登入');
  const actor = await resolveScheduleActor(c.env.DB, user);
  if (!actor) {
    throw new ApiError(
      403,
      `${user.email ?? '此帳號'} 還沒有受邀使用排服事表。請管理員在「成員」把你加進來。`,
    );
  }
  return actor;
}

schedulesApi.use('*', async (c, next) => {
  await next();
  if (c.error instanceof ApiError) {
    const err = c.error;
    c.error = undefined;
    c.res = c.json({ error: err.message, ...err.extra }, err.status);
  }
  c.res.headers.set('Cache-Control', 'no-store');
});

// --- Actor ---

schedulesApi.get('/me', async (c) => {
  const actor = await requireActor(c);
  return c.json({ email: actor.email, name: actor.name, role: actor.role });
});

// --- Years ---

schedulesApi.get('/years', async (c) => {
  await requireActor(c);
  const rows = await drizzle(c.env.DB)
    .select({
      year: scheduleYears.year,
      version: scheduleYears.version,
      updated_at: scheduleYears.updatedAt,
      updated_by: scheduleYears.updatedBy,
    })
    .from(scheduleYears)
    .orderBy(desc(scheduleYears.year));
  return c.json(rows);
});

schedulesApi.post('/years', async (c) => {
  const actor = await requireActor(c);
  requireAdmin(actor);
  const b = await readJson<{ year: number; yaml: string }>(c);
  const year = parseYear(String(b.year));
  if (typeof b.yaml !== 'string') throw new ApiError(400, '缺少設定檔內容');
  validateYaml(b.yaml, year);
  try {
    const form = fromYaml(b.yaml);
    checkDuplicates(form);
    coerceFixed(
      fixedFromYaml(b.yaml),
      year,
      form.roles.map((r) => r.name),
    );
  } catch (e) {
    throw new ApiError(400, `設定檔有問題：${(e as Error).message}`);
  }

  const db = drizzle(c.env.DB);
  const [exists] = await db
    .select({ year: scheduleYears.year })
    .from(scheduleYears)
    .where(eq(scheduleYears.year, year))
    .limit(1);
  if (exists) throw new ApiError(409, `${year} 年已經有了`);

  await c.env.DB.batch([
    c.env.DB.prepare(
      'INSERT INTO schedule_years (year, config_yaml, updated_by) VALUES (?, ?, ?)',
    ).bind(year, b.yaml, actor.email),
    c.env.DB.prepare(
      "INSERT INTO schedule_changes (year, who, action, summary) VALUES (?, ?, 'config', ?)",
    ).bind(year, actor.email, `建立 ${year} 年`),
  ]);
  await ensureNormalized(c.env.DB, {
    year,
    configYaml: b.yaml,
    version: 1,
    normalizedAt: null,
  });
  return c.json({ ok: true }, 201);
});

schedulesApi.get('/years/:year', async (c) => {
  await requireActor(c);
  const year = parseYear(c.req.param('year'));
  const { row: y, form } = await loadForm(c, year);
  const cells = await readCells(c.env.DB, year);
  const who = await displayActors(c.env.DB, [y.updatedBy]);

  return c.json({
    year,
    /** plugin 格式的整份設定，含指定格子；讀不懂的舊資料原樣給，讓管理員修 */
    yaml: form ? toYaml(form, fixedOf(cells)) : y.configYaml,
    /** 表單格式的設定；YAML 讀不懂（舊資料）時是 null，要先在「進階」修好 */
    config: form,
    version: y.version,
    updatedAt: y.updatedAt,
    updatedBy: y.updatedBy ? (who.get(y.updatedBy) ?? y.updatedBy) : y.updatedBy,
    cells: cells.map((r) => ({
      date: r.date,
      role: r.role,
      names: r.names,
      locked: r.locked,
      updated_at: r.updatedAt,
      updated_by: r.updatedBy,
    })),
  });
});

/** 進階：整份 YAML 匯入（管理員）。資料表跟著換成這份的內容，`fixed:` 換掉服事表上的指定格子。 */
schedulesApi.put('/years/:year/config', async (c) => {
  const actor = await requireActor(c);
  requireAdmin(actor);
  const year = parseYear(c.req.param('year'));
  const b = await readJson<{ yaml: string; version: number; summary?: string }>(c);
  if (typeof b.yaml !== 'string') throw new ApiError(400, '缺少設定檔內容');
  validateYaml(b.yaml, year);
  let form: FormConfig;
  let fixed: FixedRow[];
  let yaml: string;
  try {
    form = { ...fromYaml(b.yaml), year };
    checkDuplicates(form);
    fixed = coerceFixed(
      fixedFromYaml(b.yaml),
      year,
      form.roles.map((r) => r.name),
    );
    yaml = validateForm(form);
  } catch (e) {
    throw new ApiError(400, `設定檔有問題：${(e as Error).message}`);
  }
  await loadForm(c, year); // 404 if missing
  const version = await saveOrConflict(
    c,
    form,
    yaml,
    actor.email,
    Number(b.version),
    b.summary?.slice(0, 200) || '匯入整份設定檔',
    (guard) => replaceFixed(c.env.DB, year, fixed, actor.email, guard),
  );
  return c.json({ ok: true, version });
});

/**
 * 表單：換掉設定的某一區（群組、崗位、行事曆、不能服事、特別聚會、規則）。
 * 排班者可以改行事曆、不能服事；其他區只有管理員可以改。指定格子見 `PUT /years/:year/fixed`。
 */
schedulesApi.put('/years/:year/config/:section', async (c) => {
  const actor = await requireActor(c);
  const year = parseYear(c.req.param('year'));
  const section = c.req.param('section') as Section;
  if (!SECTIONS.includes(section)) throw new ApiError(404, '沒有這個設定區塊');
  if (!(SCHEDULER_SECTIONS as readonly string[]).includes(section)) requireAdmin(actor);
  const b = await readJson<{ items: unknown; version: number; summary?: string }>(c);

  const { form } = await loadForm(c, year);
  if (!form) throw new ApiError(409, '這一年的設定檔讀不懂，請管理員先到「進階」修好');
  let next: FormConfig;
  let yaml: string;
  try {
    next = { ...form, [section]: coerceSection(section, b.items, year) };
    yaml = validateForm(next);
  } catch (e) {
    throw new ApiError(400, `${SECTION_NAME[section]}有問題：${(e as Error).message}`);
  }
  const version = await saveOrConflict(
    c,
    next,
    yaml,
    actor.email,
    Number(b.version),
    b.summary?.slice(0, 200) || `修改${SECTION_NAME[section]}`,
  );
  return c.json({ ok: true, version, config: next });
});

/** 任何成員都可以用一句中文提出新規則；先存成「待處理」，不影響排班，等管理員翻成寫法再生效。 */
schedulesApi.post('/years/:year/rules', async (c) => {
  const actor = await requireActor(c);
  const year = parseYear(c.req.param('year'));
  const b = await readJson<{ text: string }>(c);
  const text = String(b.text ?? '').trim();
  if (!text) throw new ApiError(400, '請寫下規則的內容');
  if (text.length > 500) throw new ApiError(400, '規則太長了，請寫在 500 字以內');

  for (let attempt = 0; attempt < 3; attempt++) {
    const { row, form } = await loadForm(c, year);
    if (!form) throw new ApiError(409, '這一年的設定檔讀不懂，請管理員先到「進階」修好');
    const id = nextProposalId(form.rules);
    const next: FormConfig = {
      ...form,
      rules: [
        ...form.rules,
        {
          id,
          text,
          type: 'note',
          hard: null,
          weight: null,
          status: 'pending',
          params: {},
          proposedBy: actor.email,
        },
      ],
    };
    const ok = await saveForm(
      c.env.DB,
      next,
      validateForm(next),
      actor.email,
      row.version,
      `提出規則 ${id}：${text}`,
    );
    if (ok) return c.json({ ok: true, id, version: row.version + 1 }, 201);
  }
  throw new ApiError(409, '設定一直被別人同時修改，請稍後再試');
});

schedulesApi.patch('/years/:year/cells', async (c) => {
  const actor = await requireActor(c);
  const year = parseYear(c.req.param('year'));
  const db = drizzle(c.env.DB);
  const [y] = await db
    .select({ year: scheduleYears.year, configYaml: scheduleYears.configYaml })
    .from(scheduleYears)
    .where(eq(scheduleYears.year, year))
    .limit(1);
  if (!y) throw new ApiError(404, `沒有 ${year} 年的資料`);

  const b = await readJson<{
    changes: Array<{ date: string; role: string; names: string[]; expect: string[] }>;
    summary?: string;
    action?: 'cells' | 'solve';
    report?: string;
  }>(c);
  if (!Array.isArray(b.changes) || !b.changes.length) {
    throw new ApiError(400, '沒有要改的格子');
  }
  if (b.changes.length > 2000) throw new ApiError(400, '一次改太多格了');

  // Validate role names against the year's YAML config when parseable.
  let knownRoles: Set<string> | null = null;
  try {
    knownRoles = new Set(loadYaml(y.configYaml).roles.keys());
  } catch {
    knownRoles = null;
  }

  for (const ch of b.changes) {
    if (
      !DATE_RE.test(ch.date) ||
      !ch.date.startsWith(`${year}-`) ||
      typeof ch.role !== 'string' ||
      !ch.role
    ) {
      throw new ApiError(400, '格子的日期或崗位不對');
    }
    if (knownRoles && !knownRoles.has(ch.role)) {
      throw new ApiError(400, `設定檔中沒有「${ch.role}」這個崗位`);
    }
    if (!isNames(ch.names) || !Array.isArray(ch.expect)) {
      throw new ApiError(400, `${ch.date} ${ch.role} 的名字格式不對`);
    }
  }

  const currentRows = await readCells(c.env.DB, year);
  const nowMap = new Map(currentRows.map((r) => [`${r.date}|${r.role}`, r.names]));
  const locked = new Set(currentRows.filter((r) => r.locked).map((r) => `${r.date}|${r.role}`));
  const hitLocked = b.changes.find((ch) => locked.has(`${ch.date}|${ch.role}`));
  if (hitLocked) {
    throw new ApiError(
      400,
      `${label(hitLocked.date)} ${hitLocked.role} 是指定格子，請到「設定 → 指定格子」改`,
    );
  }
  const same = (a: string[], bArr: string[]) =>
    a.length === bArr.length && a.every((x, i) => x === bArr[i]);
  const conflicts = b.changes
    .filter((ch) => !same(nowMap.get(`${ch.date}|${ch.role}`) ?? [], ch.expect))
    .map((ch) => ({
      date: ch.date,
      role: ch.role,
      now: nowMap.get(`${ch.date}|${ch.role}`) ?? [],
      expect: ch.expect,
    }));
  if (conflicts.length) {
    throw new ApiError(
      409,
      `有 ${conflicts.length} 格在你排班或編輯的時候被別人改過了，沒有寫入。請重新載入再試。`,
      { conflicts },
    );
  }

  const nowIso = new Date().toISOString();
  const stmts = b.changes.map((ch) =>
    ch.names.length
      ? c.env.DB.prepare(
          'INSERT INTO schedule_cells (year, date, role, names, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (year, date, role) DO UPDATE SET names = excluded.names, updated_at = excluded.updated_at, updated_by = excluded.updated_by WHERE schedule_cells.locked = 0',
        ).bind(
          year,
          ch.date,
          ch.role,
          JSON.stringify(ch.names.map((x) => x.trim())),
          nowIso,
          actor.email,
        )
      : c.env.DB.prepare(
          'DELETE FROM schedule_cells WHERE year = ? AND date = ? AND role = ? AND locked = 0',
        ).bind(year, ch.date, ch.role),
  );
  const detail =
    b.action === 'solve' && b.report
      ? b.report.slice(0, 200_000)
      : JSON.stringify(
          b.changes.map((ch) => ({
            date: ch.date,
            role: ch.role,
            from: ch.expect,
            to: ch.names,
          })),
        );
  stmts.push(
    c.env.DB.prepare(
      'INSERT INTO schedule_changes (year, who, action, summary, detail) VALUES (?, ?, ?, ?, ?)',
    ).bind(
      year,
      actor.email,
      b.action === 'solve' ? 'solve' : 'cells',
      String(b.summary ?? '').slice(0, 200) || `改了 ${b.changes.length} 格`,
      detail,
    ),
  );
  await c.env.DB.batch(stmts);
  return c.json({ ok: true, written: b.changes.length });
});

/**
 * 指定格子：換掉一年的全部指定格子（排班者和管理員都可以）。
 * `expect` 是畫面載入時的指定格子；跟現在不一樣代表有人同時改過，回 409。
 */
schedulesApi.put('/years/:year/fixed', async (c) => {
  const actor = await requireActor(c);
  const year = parseYear(c.req.param('year'));
  const b = await readJson<{ items: unknown; expect: unknown; summary?: string }>(c);
  const { form } = await loadForm(c, year);
  if (!form) throw new ApiError(409, '這一年的設定檔讀不懂，請管理員先到「進階」修好');
  const roles = form.roles.map((r) => r.name);
  let items: FixedRow[];
  let expect: FixedRow[];
  try {
    items = coerceFixed(b.items, year, roles);
    expect = coerceFixed(b.expect ?? [], year, roles);
  } catch (e) {
    throw new ApiError(400, `指定格子有問題：${(e as Error).message}`);
  }

  const key = (r: FixedRow) => `${r.date}|${r.role}|${JSON.stringify(r.names)}`;
  const now = fixedOf(await readCells(c.env.DB, year));
  const same = (a: FixedRow[], bb: FixedRow[]) =>
    a.length === bb.length && a.map(key).sort().join('\n') === bb.map(key).sort().join('\n');
  if (!same(now, expect)) {
    throw new ApiError(409, '指定格子在你編輯的時候被別人改過了，請重新載入再改');
  }

  const before = new Map(now.map((r) => [`${r.date}|${r.role}`, r.names]));
  const after = new Map(items.map((r) => [`${r.date}|${r.role}`, r.names]));
  const diff = [...new Set([...before.keys(), ...after.keys()])]
    .map((k) => {
      const [date, role] = k.split('|') as [string, string];
      return { date, role, from: before.get(k) ?? [], to: after.get(k) ?? [] };
    })
    .filter((d) => JSON.stringify(d.from) !== JSON.stringify(d.to));
  if (!diff.length) return c.json({ ok: true, written: 0 });

  await c.env.DB.batch([
    ...replaceFixed(c.env.DB, year, items, actor.email),
    c.env.DB.prepare(
      "INSERT INTO schedule_changes (year, who, action, summary, detail) VALUES (?, ?, 'cells', ?, ?)",
    ).bind(
      year,
      actor.email,
      String(b.summary ?? '').slice(0, 200) || `修改指定格子 ${diff.length} 格`,
      JSON.stringify(diff),
    ),
  ]);
  return c.json({ ok: true, written: diff.length });
});

/**
 * 行事曆狀態，以及「發送到行事曆」（排班者和管理員都可以）。不在每次存檔時自動送，
 * 免得排班途中一直寄邀請和更新通知給同工；排好之後按一次就好。
 */
schedulesApi.get('/years/:year/calendar', async (c) => {
  await requireActor(c);
  const year = parseYear(c.req.param('year'));
  const cal = await calendarClientFromEnv(c.env, await getSettings(c));
  return c.json(await calendarStatus(c.env.DB, year, cal?.account ?? null));
});

schedulesApi.post('/years/:year/calendar/sync', async (c) => {
  await requireActor(c);
  const year = parseYear(c.req.param('year'));
  await getYearRow(c.env.DB, year).then((y) => {
    if (!y) throw new ApiError(404, `沒有 ${year} 年的資料`);
  });
  const s = await getSettings(c);
  const cal = await calendarClientFromEnv(c.env, s);
  if (!cal) throw new ApiError(400, '還沒在後台連結教會的 Google 行事曆');
  await syncScheduleCalendar(c.env.DB, year, cal.client, calendarSettings(s));
  return c.json(await calendarStatus(c.env.DB, year, cal.account));
});

schedulesApi.get('/years/:year/changes', async (c) => {
  await requireActor(c);
  const year = parseYear(c.req.param('year'));
  const [exists] = await drizzle(c.env.DB)
    .select({ year: scheduleYears.year })
    .from(scheduleYears)
    .where(eq(scheduleYears.year, year))
    .limit(1);
  if (!exists) throw new ApiError(404, `沒有 ${year} 年的資料`);

  const rows = await drizzle(c.env.DB)
    .select({
      id: scheduleChanges.id,
      at: scheduleChanges.at,
      who: scheduleChanges.who,
      action: scheduleChanges.action,
      summary: scheduleChanges.summary,
      detail: scheduleChanges.detail,
    })
    .from(scheduleChanges)
    .where(eq(scheduleChanges.year, year))
    .orderBy(desc(scheduleChanges.id))
    .limit(200);
  const who = await displayActors(
    c.env.DB,
    rows.map((r) => r.who),
  );
  return c.json(rows.map((r) => ({ ...r, who: who.get(r.who) ?? r.who })));
});

// --- Schedule Members ---

schedulesApi.get('/members', async (c) => {
  const actor = await requireActor(c);
  requireAdmin(actor);
  const rows = await drizzle(c.env.DB)
    .select({
      email: scheduleMembers.email,
      name: scheduleMembers.name,
      role: scheduleMembers.role,
      invited_by: scheduleMembers.invitedBy,
      created_at: scheduleMembers.createdAt,
    })
    .from(scheduleMembers)
    .orderBy(asc(scheduleMembers.role), asc(scheduleMembers.email));
  return c.json(rows);
});

schedulesApi.post('/members', async (c) => {
  const actor = await requireActor(c);
  requireAdmin(actor);
  const b = await readJson<{ email: string; name?: string; role: ScheduleRole }>(c);
  const email = String(b.email ?? '')
    .trim()
    .toLowerCase();
  if (!EMAIL_RE.test(email)) throw new ApiError(400, 'email 格式不對');
  if (b.role !== 'admin' && b.role !== 'scheduler') {
    throw new ApiError(400, '角色只能是管理員或排班者');
  }
  if (email === actor.email && !actor.isSiteAdmin && b.role !== 'admin') {
    throw new ApiError(400, '不能將自己降級為非管理員');
  }

  await c.env.DB.batch([
    c.env.DB.prepare(
      'INSERT INTO schedule_members (email, name, role, invited_by) VALUES (?, ?, ?, ?) ON CONFLICT (email) DO UPDATE SET name = excluded.name, role = excluded.role',
    ).bind(email, String(b.name ?? '').slice(0, 40), b.role, actor.email),
    c.env.DB.prepare(
      "INSERT INTO schedule_changes (who, action, summary) VALUES (?, 'member', ?)",
    ).bind(actor.email, `邀請 ${email}（${b.role === 'admin' ? '管理員' : '排班者'}）`),
  ]);
  return c.json({ ok: true }, 201);
});

schedulesApi.delete('/members/:email', async (c) => {
  const actor = await requireActor(c);
  requireAdmin(actor);
  const email = decodeURIComponent(c.req.param('email')).trim().toLowerCase();
  if (email === actor.email) throw new ApiError(400, '不能移除自己');

  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM schedule_members WHERE email = ?').bind(email),
    c.env.DB.prepare(
      "INSERT INTO schedule_changes (who, action, summary) VALUES (?, 'member', ?)",
    ).bind(actor.email, `移除 ${email}`),
  ]);
  return c.json({ ok: true });
});
