import { Hono } from 'hono';
import type * as z from 'zod/mini';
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
  inviteScheduleMember,
  listScheduleMembers,
  removeScheduleMember,
  resolveScheduleActor,
  type ScheduleActor,
  type ScheduleRole,
} from '../data/schedules';
import { listChanges } from '../data/schedule-changes';
import { createYear, getYearRow, listYears, loadYear, saveForm } from '../data/schedule-config';
import { listDirectory, memberEmailHints, saveDirectory } from '../data/schedule-directory';
import { readCells, replaceFixed, saveFixed, writeCells } from '../data/schedule-sheet';
import { label } from '../schedule/config';
import { noServiceConflicts, noServiceMessage } from '../schedule/sheet';
import {
  type FixedRow,
  type FormConfig,
  SCHEDULER_SECTIONS,
  SECTIONS,
  type Section,
  coerceFixed,
  coerceSection,
  nextProposalId,
  sortForm,
  validateForm,
} from '../schedule/normalize';
import {
  CreateYearBodySchema,
  ImportConfigBodySchema,
  InviteMemberBodySchema,
  type Me,
  PatchCellsBodySchema,
  ProposeRuleBodySchema,
  SaveDirectoryBodySchema,
  SaveFixedBodySchema,
  SaveSectionBodySchema,
  type YearData,
} from '../schedule/api-types';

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

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function badRequestOnError<T>(prefix: string, fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    throw new ApiError(400, `${prefix}：${errMsg(e)}`);
  }
}

/** 驗證匯入或建立年度用的整份 JSON 設定與指定格子。格式不對就回 400。 */
function parseImport(
  input: FormConfig,
  fixedInput: readonly FixedRow[] | undefined,
  year: number,
): { form: FormConfig; fixed: FixedRow[] } {
  return badRequestOnError('設定檔有問題', () => {
    if (input.year !== year) throw new Error(`設定檔的 year 是 ${input.year}，不是 ${year}`);
    const form = sortForm(input);
    validateForm(form);
    const fixed = coerceFixed(
      fixedInput ?? [],
      year,
      form.roles.map((r) => r.name),
    );
    return { form, fixed };
  });
}

async function readBody<S extends z.ZodMiniType>(
  c: AppContext,
  schema: S,
  badMsg = '送來的資料格式不對',
): Promise<z.output<S>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new ApiError(400, '送來的資料不是 JSON');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new ApiError(400, badMsg);
  return parsed.data;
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
  const y = await loadYear(c.env.DB, year);
  if (!y) throw new ApiError(404, `沒有 ${year} 年的資料`);
  return y;
}

async function saveOrConflict(
  c: AppContext,
  form: FormConfig,
  who: string,
  version: number,
  summary: string,
  also?: Parameters<typeof saveForm>[5],
) {
  const blocked = noServiceConflicts(form, await readCells(c.env.DB, form.year));
  if (blocked.length) throw new ApiError(400, noServiceMessage(blocked));
  const ok = await saveForm(c.env.DB, form, who, version, summary, also);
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
  const body: Me = { email: actor.email, name: actor.name, role: actor.role };
  return c.json(body);
});

// --- Years ---

schedulesApi.get('/years', async (c) => {
  await requireActor(c);
  return c.json(await listYears(c.env.DB));
});

schedulesApi.post('/years', async (c) => {
  const actor = await requireActor(c);
  requireAdmin(actor);
  const b = await readBody(c, CreateYearBodySchema, '缺少設定檔內容或年份不對');
  const year = parseYear(String(b.year));
  const { form, fixed } = parseImport(b.config, b.fixed, year);
  if (!(await createYear(c.env.DB, form, fixed, actor.email)))
    throw new ApiError(409, `${year} 年已經有了`);
  return c.json({ ok: true }, 201);
});

schedulesApi.get('/years/:year', async (c) => {
  await requireActor(c);
  const year = parseYear(c.req.param('year'));
  const { row: y, form } = await loadForm(c, year);
  const cells = await readCells(c.env.DB, year);
  const who = await displayActors(c.env.DB, [y.updatedBy]);

  const body: YearData = {
    year,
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
  };
  return c.json(body);
});

/** 進階：整份 JSON 設定匯入（管理員）。資料表跟著換成這份的內容，`fixed` 換掉服事表上的指定格子。 */
schedulesApi.put('/years/:year/config', async (c) => {
  const actor = await requireActor(c);
  requireAdmin(actor);
  const year = parseYear(c.req.param('year'));
  const b = await readBody(c, ImportConfigBodySchema, '缺少設定檔內容或版本不對');
  const { form, fixed } = parseImport(b.config, b.fixed, year);
  await loadForm(c, year); // 404 if missing
  const version = await saveOrConflict(
    c,
    form,
    actor.email,
    b.version,
    b.summary?.slice(0, 200) || '匯入整份設定檔',
    (guard) => replaceFixed(c.env.DB, year, fixed, actor.email, guard),
  );
  return c.json({ ok: true, version });
});

/**
 * 表單：換掉設定的某一區（群組、崗位、行事曆、不能服事、特別聚會、規則）。
 * 排班者可以改行事曆、不能服事、規則；其他區只有管理員可以改。指定格子見 `PUT /years/:year/fixed`。
 */
schedulesApi.put('/years/:year/config/:section', async (c) => {
  const actor = await requireActor(c);
  const year = parseYear(c.req.param('year'));
  const section = SECTIONS.find((s) => s === c.req.param('section'));
  if (!section) throw new ApiError(404, '沒有這個設定區塊');
  if (!SCHEDULER_SECTIONS.some((s) => s === section)) requireAdmin(actor);
  const b = await readBody(c, SaveSectionBodySchema);

  const { form } = await loadForm(c, year);
  if (!form) throw new ApiError(409, '這一年的設定檔讀不懂，請管理員先到「進階」修好');
  const next = badRequestOnError(`${SECTION_NAME[section]}有問題`, () => {
    const updated: FormConfig = { ...form, [section]: coerceSection(section, b.items, year) };
    validateForm(updated);
    return updated;
  });
  const version = await saveOrConflict(
    c,
    next,
    actor.email,
    b.version,
    b.summary?.slice(0, 200) || `修改${SECTION_NAME[section]}`,
  );
  return c.json({ ok: true, version, config: next });
});

/** 任何成員都可以用一句中文提出新規則；先存成「待處理」，不影響排班，等管理員翻成寫法再生效。 */
schedulesApi.post('/years/:year/rules', async (c) => {
  const actor = await requireActor(c);
  const year = parseYear(c.req.param('year'));
  const b = await readBody(c, ProposeRuleBodySchema, '請寫下規則的內容');
  const text = b.text.trim();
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
    validateForm(next);
    const ok = await saveForm(c.env.DB, next, actor.email, row.version, `提出規則 ${id}：${text}`);
    if (ok) return c.json({ ok: true, id, version: row.version + 1 }, 201);
  }
  throw new ApiError(409, '設定一直被別人同時修改，請稍後再試');
});

schedulesApi.patch('/years/:year/cells', async (c) => {
  const actor = await requireActor(c);
  const year = parseYear(c.req.param('year'));
  const { form } = await loadForm(c, year);

  const b = await readBody(c, PatchCellsBodySchema, '格子的格式不對');
  if (!b.changes.length) {
    throw new ApiError(400, '沒有要改的格子');
  }
  if (b.changes.length > 2000) throw new ApiError(400, '一次改太多格了');

  // 設定讀得懂時，崗位要是設定裡有的
  const knownRoles = form ? new Set(form.roles.map((r) => r.name)) : null;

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

  if (form) {
    const blocked = noServiceConflicts(form, b.changes);
    if (blocked.length) throw new ApiError(400, noServiceMessage(blocked));
  }

  const res = await writeCells(c.env.DB, year, b.changes, actor.email, {
    action: b.action === 'solve' ? 'solve' : 'cells',
    summary: String(b.summary ?? '').slice(0, 200),
    detail: b.action === 'solve' && b.report ? b.report.slice(0, 200_000) : undefined,
  });
  if ('locked' in res) {
    throw new ApiError(
      400,
      `${label(res.locked.date)} ${res.locked.role} 是指定格子，請到「設定 → 指定格子」改`,
    );
  }
  if ('conflicts' in res) {
    throw new ApiError(
      409,
      `有 ${res.conflicts.length} 格在你排班或編輯的時候被別人改過了，沒有寫入。請重新載入再試。`,
      { conflicts: res.conflicts },
    );
  }
  return c.json(res);
});

/**
 * 指定格子：換掉一年的全部指定格子（排班者和管理員都可以）。
 * `expect` 是畫面載入時的指定格子；跟現在不一樣代表有人同時改過，回 409。
 */
schedulesApi.put('/years/:year/fixed', async (c) => {
  const actor = await requireActor(c);
  const year = parseYear(c.req.param('year'));
  const b = await readBody(c, SaveFixedBodySchema);
  const { form } = await loadForm(c, year);
  if (!form) throw new ApiError(409, '這一年的設定檔讀不懂，請管理員先到「進階」修好');
  const roles = form.roles.map((r) => r.name);
  const { items, expect } = badRequestOnError('指定格子有問題', () => ({
    items: coerceFixed(b.items, year, roles),
    expect: coerceFixed(b.expect ?? [], year, roles),
  }));

  const blocked = noServiceConflicts(form, items);
  if (blocked.length) throw new ApiError(400, noServiceMessage(blocked));

  const res = await saveFixed(c.env.DB, year, items, expect, actor.email, b.summary?.slice(0, 200));
  if (!res.ok) throw new ApiError(409, '指定格子在你編輯的時候被別人改過了，請重新載入再改');
  return c.json(res);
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
  if (!(await getYearRow(c.env.DB, year))) throw new ApiError(404, `沒有 ${year} 年的資料`);
  const rows = await listChanges(c.env.DB, year);
  const who = await displayActors(
    c.env.DB,
    rows.map((r) => r.who),
  );
  return c.json(rows.map((r) => ({ ...r, who: who.get(r.who) ?? r.who })));
});

// --- Schedule Directory (人名 ↔ Email) ---

schedulesApi.get('/directory', async (c) => {
  await requireActor(c);
  const [entries, memberHints] = await Promise.all([
    listDirectory(c.env.DB),
    memberEmailHints(c.env.DB),
  ]);
  return c.json({ entries, memberHints });
});

schedulesApi.put('/directory', async (c) => {
  const actor = await requireActor(c);
  const b = await readBody(c, SaveDirectoryBodySchema, '人員信箱的格式不對');
  try {
    const entries = await saveDirectory(c.env.DB, b.entries, actor.email);
    return c.json({ ok: true, entries });
  } catch (e) {
    throw new ApiError(400, e instanceof Error ? e.message : String(e));
  }
});

// --- Schedule Members ---

schedulesApi.get('/members', async (c) => {
  const actor = await requireActor(c);
  requireAdmin(actor);
  const rows = await listScheduleMembers(c.env.DB);
  return c.json(rows);
});

schedulesApi.post('/members', async (c) => {
  const actor = await requireActor(c);
  requireAdmin(actor);
  const b = await readBody(c, InviteMemberBodySchema, '成員資料或角色不對');
  const email = b.email.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) throw new ApiError(400, 'email 格式不對');
  if (email === actor.email && !actor.isSiteAdmin && b.role !== 'admin') {
    throw new ApiError(400, '不能將自己降級為非管理員');
  }

  await inviteScheduleMember(c.env.DB, { email, name: b.name ?? '', role: b.role }, actor.email);
  return c.json({ ok: true }, 201);
});

schedulesApi.delete('/members/:email', async (c) => {
  const actor = await requireActor(c);
  requireAdmin(actor);
  const email = decodeURIComponent(c.req.param('email')).trim().toLowerCase();
  if (email === actor.email) throw new ApiError(400, '不能移除自己');

  await removeScheduleMember(c.env.DB, email, actor.email);
  return c.json({ ok: true });
});
