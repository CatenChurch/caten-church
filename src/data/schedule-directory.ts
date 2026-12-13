// 服事人員信箱對照表（schedule_directory）：人名 ↔ Email 的單一來源。
// 發送 Google 行事曆邀請只認這張表，不再靠名字反查全站會員；官網會員資料僅作為工作台填寫提示。
import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { profiles, scheduleDirectory, users } from '../db/schema';
import type { DirectoryEntry } from '../schedule/api-types';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function listDirectory(d1: D1Database): Promise<DirectoryEntry[]> {
  const rows = await drizzle(d1)
    .select({ name: scheduleDirectory.name, email: scheduleDirectory.email })
    .from(scheduleDirectory)
    .orderBy(asc(scheduleDirectory.name));
  return rows.map((r) => ({ name: r.name, email: r.email }));
}

/** 服事人員信箱對照表（只含有填 email 的人），供發送 Google 行事曆邀請使用。 */
export async function directoryEmails(d1: D1Database): Promise<Map<string, string>> {
  const rows = await listDirectory(d1);
  const map = new Map<string, string>();
  for (const r of rows) {
    const name = r.name.trim();
    const email = r.email.trim().toLowerCase();
    if (name && email) map.set(name, email);
  }
  return map;
}

/** 依登入帳號 email 反查服事表人名（供「我的服事」頁使用）。 */
export async function directoryNamesForEmail(d1: D1Database, email: string): Promise<string[]> {
  const target = email.trim().toLowerCase();
  if (!target) return [];
  const rows = await drizzle(d1)
    .select({ name: scheduleDirectory.name })
    .from(scheduleDirectory)
    .where(eq(scheduleDirectory.email, target));
  return rows.map((r) => r.name.trim()).filter(Boolean);
}

/** 官網會員的姓名 → Email 提示（同名不同信箱略過），僅供工作台「人員信箱」輔助帶入。 */
export async function memberEmailHints(d1: D1Database): Promise<Record<string, string>> {
  const rows = await drizzle(d1)
    .select({ name: profiles.name, email: users.email })
    .from(profiles)
    .innerJoin(users, eq(users.id, profiles.userId))
    .where(and(isNotNull(profiles.name), isNotNull(users.email)));
  const map = new Map<string, string>();
  const dup = new Set<string>();
  for (const r of rows) {
    const name = r.name?.trim() ?? '';
    const email = r.email?.trim().toLowerCase() ?? '';
    if (!name || !email || email.endsWith('@local')) continue;
    if (map.has(name) && map.get(name) !== email) dup.add(name);
    map.set(name, email);
  }
  for (const n of dup) map.delete(n);
  return Object.fromEntries(map);
}

/** 驗證並正規化待儲存的人員信箱清單（純函式，方便單元測試）。 */
export function normalizeDirectoryEntries(entries: readonly DirectoryEntry[]): DirectoryEntry[] {
  const seen = new Set<string>();
  const out: DirectoryEntry[] = [];
  for (const raw of entries) {
    const name = raw.name.trim();
    const email = raw.email.trim().toLowerCase();
    if (!name && !email) continue;
    if (!name) throw new Error(`「${email}」沒有填姓名`);
    if (seen.has(name)) throw new Error(`「${name}」重複出現`);
    if (email && !EMAIL_RE.test(email)) throw new Error(`「${name}」的 Email 格式不對：${email}`);
    seen.add(name);
    out.push({ name, email });
  }
  return out;
}

export async function saveDirectory(
  d1: D1Database,
  entries: readonly DirectoryEntry[],
  actorEmail: string,
): Promise<DirectoryEntry[]> {
  const clean = normalizeDirectoryEntries(entries);
  const now = new Date().toISOString();
  const filled = clean.filter((e) => e.email).length;
  const stmts: D1PreparedStatement[] = [d1.prepare('DELETE FROM schedule_directory')];
  for (const e of clean) {
    stmts.push(
      d1
        .prepare(
          'INSERT INTO schedule_directory (name, email, updated_at, updated_by) VALUES (?, ?, ?, ?)',
        )
        .bind(e.name, e.email, now, actorEmail),
    );
  }
  stmts.push(
    d1
      .prepare(
        `INSERT INTO schedule_changes (year, who, action, summary) VALUES (NULL, ?, 'config', ?)`,
      )
      .bind(actorEmail, `更新人員信箱（共 ${clean.length} 人，${filled} 筆有信箱）`),
  );
  await d1.batch(stmts);
  return clean;
}
