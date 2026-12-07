import { asc, desc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppContext, AppEnv } from '../app';
import { resolveScheduleActor, type ScheduleActor, type ScheduleRole } from '../data/schedules';
import { scheduleCells, scheduleChanges, scheduleMembers, scheduleYears } from '../db/schema';
import { loadYaml } from '../schedule/config';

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
  return c.json({ ok: true }, 201);
});

schedulesApi.get('/years/:year', async (c) => {
  await requireActor(c);
  const year = parseYear(c.req.param('year'));
  const db = drizzle(c.env.DB);
  const [y] = await db
    .select({
      year: scheduleYears.year,
      configYaml: scheduleYears.configYaml,
      version: scheduleYears.version,
      updatedAt: scheduleYears.updatedAt,
      updatedBy: scheduleYears.updatedBy,
    })
    .from(scheduleYears)
    .where(eq(scheduleYears.year, year))
    .limit(1);
  if (!y) throw new ApiError(404, `沒有 ${year} 年的資料`);

  const rows = await db
    .select({
      date: scheduleCells.date,
      role: scheduleCells.role,
      names: scheduleCells.names,
      updated_at: scheduleCells.updatedAt,
      updated_by: scheduleCells.updatedBy,
    })
    .from(scheduleCells)
    .where(eq(scheduleCells.year, year))
    .orderBy(asc(scheduleCells.date), asc(scheduleCells.role));

  return c.json({
    year,
    yaml: y.configYaml,
    version: y.version,
    updatedAt: y.updatedAt,
    updatedBy: y.updatedBy,
    cells: rows.map((r) => ({ ...r, names: JSON.parse(r.names) as string[] })),
  });
});

schedulesApi.put('/years/:year/config', async (c) => {
  const actor = await requireActor(c);
  requireAdmin(actor);
  const year = parseYear(c.req.param('year'));
  const b = await readJson<{ yaml: string; version: number; summary?: string }>(c);
  if (typeof b.yaml !== 'string') throw new ApiError(400, '缺少設定檔內容');
  validateYaml(b.yaml, year);

  const [exists] = await drizzle(c.env.DB)
    .select({ year: scheduleYears.year })
    .from(scheduleYears)
    .where(eq(scheduleYears.year, year))
    .limit(1);
  if (!exists) throw new ApiError(404, `沒有 ${year} 年的資料`);

  const nowIso = new Date().toISOString();
  const r = await c.env.DB.prepare(
    'UPDATE schedule_years SET config_yaml = ?, version = version + 1, updated_at = ?, updated_by = ? WHERE year = ? AND version = ?',
  )
    .bind(b.yaml, nowIso, actor.email, year, b.version)
    .run();
  if (!r.meta.changes) {
    throw new ApiError(409, '設定在你編輯的時候被別人改過了，請重新載入再改');
  }
  await drizzle(c.env.DB)
    .insert(scheduleChanges)
    .values({
      year,
      who: actor.email,
      action: 'config',
      summary: b.summary?.slice(0, 200) || '修改設定',
    });
  return c.json({ ok: true, version: b.version + 1 });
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

  const currentRows = await db
    .select({
      date: scheduleCells.date,
      role: scheduleCells.role,
      names: scheduleCells.names,
    })
    .from(scheduleCells)
    .where(eq(scheduleCells.year, year));
  const nowMap = new Map(
    currentRows.map((r) => [`${r.date}|${r.role}`, JSON.parse(r.names) as string[]]),
  );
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
          'INSERT INTO schedule_cells (year, date, role, names, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (year, date, role) DO UPDATE SET names = excluded.names, updated_at = excluded.updated_at, updated_by = excluded.updated_by',
        ).bind(
          year,
          ch.date,
          ch.role,
          JSON.stringify(ch.names.map((x) => x.trim())),
          nowIso,
          actor.email,
        )
      : c.env.DB.prepare(
          'DELETE FROM schedule_cells WHERE year = ? AND date = ? AND role = ?',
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
  return c.json(rows);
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
