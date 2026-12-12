import { asc, desc, eq, gte, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { CurrentUser } from '../auth/users';
import {
  profiles,
  scheduleCells,
  scheduleChanges,
  scheduleMembers,
  scheduleYears,
  users,
} from '../db/schema';
import {
  cellKey,
  label as formatScheduleDate,
  serviceQuarter,
  type Service,
} from '../schedule/config';
import { prepare, type Prepared } from '../schedule/pipeline';

export type ScheduleRole = 'admin' | 'scheduler';

export interface ScheduleActor {
  email: string;
  name: string;
  role: ScheduleRole;
  isSiteAdmin: boolean;
}

const PLACEHOLDER_RE = /^user-(\d+)@local$/;

/**
 * Stand-in recorded as `who` / `updated_by` for a site admin whose account has no email
 * (e.g. signed up with LINE). Shown to people through {@link displayActors}.
 */
export const placeholderEmail = (userId: number) => `user-${userId}@local`;

/**
 * Maps each `who` value to the text shown in the workbench. Real emails stay as they are;
 * a placeholder becomes the member's profile name, or their email if one has been filled in
 * since, or `會員 #id` when neither exists.
 */
export async function displayActors(
  d1: D1Database,
  whos: Array<string | null | undefined>,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = new Map<number, string>();
  for (const who of whos) {
    if (!who || out.has(who)) continue;
    out.set(who, who);
    const m = PLACEHOLDER_RE.exec(who);
    if (m) ids.set(Number(m[1]), who);
  }
  if (!ids.size) return out;
  const rows = await drizzle(d1)
    .select({ id: users.id, email: users.email, name: profiles.name })
    .from(users)
    .leftJoin(profiles, eq(profiles.userId, users.id))
    .where(inArray(users.id, [...ids.keys()]));
  const found = new Map(rows.map((r) => [r.id, r.name?.trim() || r.email || '']));
  for (const [id, who] of ids) out.set(who, found.get(id) || `會員 #${id}`);
  return out;
}

/**
 * Resolves the signed-in user's schedule permission.
 * Site admins (`users.isAdmin`) automatically have schedule `'admin'` permission;
 * other users must be invited in `schedule_members` by lowercase email.
 */
export async function resolveScheduleActor(
  d1: D1Database,
  user: CurrentUser | null,
): Promise<ScheduleActor | null> {
  if (!user) return null;
  const email = user.email?.trim().toLowerCase() ?? '';
  if (user.isAdmin) {
    return {
      email: email || placeholderEmail(user.id),
      name: user.name ?? '',
      role: 'admin',
      isSiteAdmin: true,
    };
  }
  if (!email) return null;
  const [row] = await drizzle(d1)
    .select({
      email: scheduleMembers.email,
      name: scheduleMembers.name,
      role: scheduleMembers.role,
    })
    .from(scheduleMembers)
    .where(eq(scheduleMembers.email, email))
    .limit(1);
  if (!row || (row.role !== 'admin' && row.role !== 'scheduler')) return null;
  return {
    email: row.email.toLowerCase(),
    name: user.name || row.name,
    role: row.role,
    isSiteAdmin: false,
  };
}

/** Today's `YYYY-MM-DD` in Asia/Taipei (UTC+8). */
export function taipeiTodayYmd(now = new Date()): string {
  const shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

export interface PublicScheduleData {
  years: number[];
  year: number;
  roles: string[];
  services: Array<{
    date: string;
    label: string;
    name: string;
    quarter: number;
    cells: Record<string, string[]>;
  }>;
  updatedAt: string;
}

/** Loads the public-facing service schedule for the selected (or default) year. */
export async function loadPublicSchedule(
  d1: D1Database,
  requestedYear?: number,
  now = new Date(),
): Promise<PublicScheduleData | null> {
  const db = drizzle(d1);
  const yearRows = await db
    .select({ year: scheduleYears.year })
    .from(scheduleYears)
    .orderBy(desc(scheduleYears.year));
  if (yearRows.length === 0) return null;

  const years = yearRows.map((r) => r.year);
  const currentYear = Number(taipeiTodayYmd(now).slice(0, 4));
  const year =
    (requestedYear && years.includes(requestedYear) ? requestedYear : undefined) ??
    (years.includes(currentYear) ? currentYear : years[0]!);

  const [yearRow] = await db
    .select({
      year: scheduleYears.year,
      configYaml: scheduleYears.configYaml,
      updatedAt: scheduleYears.updatedAt,
    })
    .from(scheduleYears)
    .where(eq(scheduleYears.year, year))
    .limit(1);
  if (!yearRow) return null;

  const cellRows = await db
    .select({
      date: scheduleCells.date,
      role: scheduleCells.role,
      names: scheduleCells.names,
    })
    .from(scheduleCells)
    .where(eq(scheduleCells.year, year))
    .orderBy(asc(scheduleCells.date), asc(scheduleCells.role));

  const cellMap = new Map<string, string[]>();
  for (const r of cellRows) {
    try {
      const parsed = JSON.parse(r.names);
      if (Array.isArray(parsed)) cellMap.set(cellKey(r.date, r.role), parsed.map(String));
    } catch {
      // Ignore malformed JSON rows rather than breaking the public page.
    }
  }

  let prepared: Prepared | null = null;
  try {
    prepared = prepare(yearRow.configYaml);
  } catch {
    prepared = null;
  }

  if (prepared) {
    const roles = [...prepared.cfg.roles.keys()];
    const services = prepared.services.map((s: Service) => {
      const cells: Record<string, string[]> = {};
      for (const role of roles) {
        const names = cellMap.get(cellKey(s.date, role));
        if (names?.length) cells[role] = names;
      }
      return {
        date: s.date,
        label: formatScheduleDate(s.date),
        name: s.name,
        quarter: serviceQuarter(s),
        cells,
      };
    });
    return { years, year, roles, services, updatedAt: yearRow.updatedAt };
  }

  // Fallback if YAML cannot be parsed: derive roles and dates directly from stored cells.
  const rolesSet = new Set<string>();
  const byDate = new Map<string, Record<string, string[]>>();
  for (const r of cellRows) {
    rolesSet.add(r.role);
    const entry = byDate.get(r.date) ?? {};
    const names = cellMap.get(cellKey(r.date, r.role));
    if (names?.length) entry[r.role] = names;
    byDate.set(r.date, entry);
  }
  const services = [...byDate.entries()].map(([date, cells]) => {
    const month = Number(date.slice(5, 7));
    return {
      date,
      label: formatScheduleDate(date),
      name: '',
      quarter: Math.floor((month - 1) / 3) + 1,
      cells,
    };
  });
  return { years, year, roles: [...rolesSet], services, updatedAt: yearRow.updatedAt };
}

export interface MemberDuty {
  year: number;
  date: string;
  label: string;
  role: string;
  names: string[];
}

/** Finds upcoming service duties matching a member's profile display name. */
export async function findMemberUpcomingDuties(
  d1: D1Database,
  memberName: string,
  todayYmd = taipeiTodayYmd(),
  limit = 20,
): Promise<MemberDuty[]> {
  const target = memberName.trim();
  if (!target) return [];
  const rows = await drizzle(d1)
    .select({
      year: scheduleCells.year,
      date: scheduleCells.date,
      role: scheduleCells.role,
      names: scheduleCells.names,
    })
    .from(scheduleCells)
    .where(gte(scheduleCells.date, todayYmd))
    .orderBy(asc(scheduleCells.date), asc(scheduleCells.role));

  const duties: MemberDuty[] = [];
  for (const row of rows) {
    let names: string[];
    try {
      const parsed = JSON.parse(row.names);
      if (!Array.isArray(parsed)) continue;
      names = parsed.map(String);
    } catch {
      continue;
    }
    if (names.some((n) => n.trim() === target)) {
      duties.push({
        year: row.year,
        date: row.date,
        label: formatScheduleDate(row.date),
        role: row.role,
        names,
      });
      if (duties.length >= limit) break;
    }
  }
  return duties;
}

export { scheduleChanges };
