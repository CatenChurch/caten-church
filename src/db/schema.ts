import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import { BIBLE_VERSION_KEYS, DEFAULT_BIBLE_VERSION } from '../reading/versions';

/** All timestamps are UTC ISO-8601 text (`2026-11-17T03:00:00.000Z`), so they compare as strings. */
const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;
const timestamps = {
  createdAt: text('created_at').notNull().default(now),
  updatedAt: text('updated_at').notNull().default(now),
};
const bool = (name: string) => integer(name, { mode: 'boolean' });

export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  /** Null when the SSO provider gave no verified email. */
  email: text('email').unique(),
  isAdmin: bool('is_admin').notNull().default(false),
  lastSignInAt: text('last_sign_in_at'),
  ...timestamps,
});

/** One row per SSO identity (google / line / facebook) linked to a user. */
export const oauthAccounts = sqliteTable(
  'oauth_accounts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    providerUserId: text('provider_user_id').notNull(),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [
    uniqueIndex('oauth_accounts_identity').on(t.provider, t.providerUserId),
    index('oauth_accounts_user').on(t.userId),
  ],
);

export const profiles = sqliteTable(
  'profiles',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name'),
    sex: text('sex'),
    /** `YYYY-MM-DD` */
    birth: text('birth'),
    phone: text('phone'),
    cellphone: text('cellphone'),
    address: text('address'),
    education: text('education'),
    idNumber: text('id_number'),
    emergencyContact: text('emergency_contact'),
    ...timestamps,
  },
  (t) => [index('profiles_birth').on(t.birth)],
);

export const weeklies = sqliteTable(
  'weeklies',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    title: text('title').notNull(),
    issue: integer('issue').notNull(),
    publishedAt: text('published_at').notNull(),
    viewedCount: integer('viewed_count').notNull().default(0),
    /** R2 object key (`weeklies/<id>.pdf`); null when no PDF was uploaded. */
    pdfKey: text('pdf_key'),
    pdfFilename: text('pdf_filename'),
    pdfSize: integer('pdf_size'),
    ...timestamps,
  },
  (t) => [index('weeklies_published_at').on(t.publishedAt)],
);

/**
 * Photo albums kept in Google Photos; the site only lists them and links out.
 * An album stays open for members to add photos for a month after the event, then an admin
 * turns off "Collaborate" in Google Photos and records it here (`lockedAt`).
 */
export const albums = sqliteTable(
  'albums',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    title: text('title').notNull(),
    /** `YYYY-MM-DD` (Taipei) */
    eventDate: text('event_date').notNull(),
    /** Google Photos share link (`https://photos.app.goo.gl/...` or `https://photos.google.com/share/...`). */
    url: text('url').notNull(),
    /** The album's preview image, read from the share page; null when it could not be read. */
    coverUrl: text('cover_url'),
    /** When an admin turned off Collaborate; null while members can still add photos. */
    lockedAt: text('locked_at'),
    ...timestamps,
  },
  (t) => [index('albums_event_date').on(t.eventDate)],
);

/** Site settings an admin can change; missing keys fall back to the defaults in src/settings.ts. */
export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: text('updated_at').notNull().default(now),
  updatedBy: integer('updated_by').references(() => users.id, { onDelete: 'set null' }),
});

/** Sign-in sessions; `id` is the SHA-256 of the cookie token, so a database leak reveals no usable token. */
export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: text('expires_at').notNull(),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [index('sessions_user').on(t.userId)],
);

/** Who changed which site setting, and from what to what. */
export const settingChanges = sqliteTable('setting_changes', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  key: text('key').notNull(),
  oldValue: text('old_value').notNull(),
  newValue: text('new_value').notNull(),
  userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: text('created_at').notNull().default(now),
});

// --- Bible reading plan (讀經計畫) ---

/** One row per year's plan. Which one the site shows is the `readingYear` setting. */
export const readingPlans = sqliteTable('reading_plans', {
  year: integer('year').primaryKey(),
  /** JSON array with one `[舊約, 新約]` pair per day of the year, 365 or 366 of them. */
  readings: text('readings').notNull(),
  updatedBy: integer('updated_by').references(() => users.id, { onDelete: 'set null' }),
  ...timestamps,
});

/**
 * Who joined a year's reading plan, and what they have read. `ot` / `nt` hold one character per
 * day of the year (`1` = read), so the page listing everyone reads one row per person.
 */
export const readingMembers = sqliteTable(
  'reading_members',
  {
    year: integer('year')
      .notNull()
      .references(() => readingPlans.year),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Shown to the other readers; may be a nickname. */
    displayName: text('display_name').notNull(),
    /** What they set out to read: the whole Bible or one testament. */
    goal: text('goal', { enum: ['all', 'ot', 'nt'] })
      .notNull()
      .default('all'),
    /** Which translation the chapter links open in YouVersion. */
    bibleVersion: text('bible_version', { enum: BIBLE_VERSION_KEYS })
      .notNull()
      .default(DEFAULT_BIBLE_VERSION),
    /** Off = hidden from the other readers; admins still see it, to certify the year's readers. */
    isPublic: bool('is_public').notNull().default(true),
    ot: text('ot').notNull(),
    nt: text('nt').notNull(),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.year, t.userId] }), index('reading_members_user').on(t.userId)],
);

// --- Service schedule (服事表) ---

/**
 * Who may manage or edit the service schedule besides site admins (`users.isAdmin`).
 * Keyed by lowercase email so people can be invited before their first sign-in.
 */
export const scheduleMembers = sqliteTable('schedule_members', {
  email: text('email').primaryKey(),
  name: text('name').notNull().default(''),
  /** `'admin'` (maintainer: config + members + schedule) or `'scheduler'` (schedule + cells). */
  role: text('role').notNull(),
  invitedBy: text('invited_by'),
  createdAt: text('created_at').notNull().default(now),
});

/**
 * 服事人員信箱對照表（跨年度共用）：服事表上的人名 → 接收行事曆邀請與比對「我的服事」的 Email。
 * 獨立於全站會員表（profiles + users），避免同名誤寄或強迫每位同工都註冊官網。
 */
export const scheduleDirectory = sqliteTable('schedule_directory', {
  name: text('name').primaryKey(),
  email: text('email').notNull().default(''),
  updatedAt: text('updated_at').notNull().default(now),
  updatedBy: text('updated_by'),
});

/**
 * One row per year; `version` guards concurrent config edits.
 * The `schedule_*` tables below are the single source of truth for schedule configuration.
 */
export const scheduleYears = sqliteTable('schedule_years', {
  year: integer('year').primaryKey(),
  version: integer('version').notNull().default(1),
  updatedAt: text('updated_at').notNull().default(now),
  updatedBy: text('updated_by'),
  normalizedAt: text('normalized_at'),
});

const yearRef = () =>
  integer('year')
    .notNull()
    .references(() => scheduleYears.year, { onDelete: 'cascade' });

/** 群組（執事、長老…），`sort` keeps the order people typed them in. */
export const scheduleGroups = sqliteTable(
  'schedule_groups',
  { year: yearRef(), name: text('name').notNull(), sort: integer('sort').notNull() },
  (t) => [primaryKey({ columns: [t.year, t.name] })],
);

export const scheduleGroupMembers = sqliteTable(
  'schedule_group_members',
  {
    year: yearRef(),
    groupName: text('group_name').notNull(),
    person: text('person').notNull(),
    sort: integer('sort').notNull(),
  },
  (t) => [primaryKey({ columns: [t.year, t.groupName, t.person] })],
);

/** 崗位；`input` = filled by hand (主禮、領唱), `weekly` = 0 for special-service-only roles. */
export const scheduleRoles = sqliteTable(
  'schedule_roles',
  {
    year: yearRef(),
    name: text('name').notNull(),
    sort: integer('sort').notNull(),
    count: integer('count').notNull().default(1),
    input: integer('input', { mode: 'boolean' }).notNull().default(false),
    weekly: integer('weekly', { mode: 'boolean' }).notNull().default(true),
  },
  (t) => [primaryKey({ columns: [t.year, t.name] })],
);

/** Who may fill a role: `kind` is `'pool'` (scheduled) or `'manual'` (hand-filled only); `member` may be `group:執事`. */
export const scheduleRolePeople = sqliteTable(
  'schedule_role_people',
  {
    year: yearRef(),
    role: text('role').notNull(),
    kind: text('kind').notNull(),
    member: text('member').notNull(),
    sort: integer('sort').notNull(),
  },
  (t) => [primaryKey({ columns: [t.year, t.role, t.kind, t.member] })],
);

/** 行事曆：`name` may hold several tags joined by `/` (`復活節/聖餐`). */
export const scheduleEvents = sqliteTable(
  'schedule_events',
  {
    year: yearRef(),
    date: text('date').notNull(),
    name: text('name').notNull(),
    /** 1：這個主日停止聚會（不排班、不檢查），name 可以是原因或空字串 */
    noService: integer('no_service', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.year, t.date] })],
);

/**
 * 不能服事：`when` is `Q2`, `3/7` or `2027-07-01~2027-08-15`.
 * `only` = 1 flips it: the person can serve only then (YAML `available_only`).
 */
export const scheduleUnavailable = sqliteTable(
  'schedule_unavailable',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    year: yearRef(),
    person: text('person').notNull(),
    when: text('when').notNull(),
    only: integer('only', { mode: 'boolean' }).notNull().default(false),
    note: text('note').notNull().default(''),
  },
  (t) => [index('schedule_unavailable_year').on(t.year)],
);

/** 特別聚會 (e.g. 12/31 年末禱告會); list columns are JSON string arrays. */
export const scheduleExtraServices = sqliteTable(
  'schedule_extra_services',
  {
    year: yearRef(),
    date: text('date').notNull(),
    name: text('name').notNull().default(''),
    tags: text('tags').notNull().default('[]'),
    roles: text('roles').notNull(),
    needInput: text('need_input').notNull().default('[]'),
    /** `19:30-21:00`；空字串＝整天 */
    time: text('time').notNull().default(''),
  },
  (t) => [primaryKey({ columns: [t.year, t.date] })],
);

/**
 * 排班規則. The common fields are columns; each rule type's own fields (`if`, `require`, `per`, `min`…)
 * live in `params` (JSON). `status`: `'active'`, `'pending'` (proposed in plain Chinese, not yet
 * written as a rule) or `'disabled'`; only active rules reach the solver.
 */
export const scheduleRules = sqliteTable(
  'schedule_rules',
  {
    year: yearRef(),
    id: text('id').notNull(),
    sort: integer('sort').notNull(),
    text: text('text').notNull().default(''),
    type: text('type').notNull(),
    hard: integer('hard', { mode: 'boolean' }),
    weight: real('weight'),
    status: text('status').notNull().default('active'),
    params: text('params').notNull().default('{}'),
    proposedBy: text('proposed_by').notNull().default(''),
  },
  (t) => [primaryKey({ columns: [t.year, t.id] })],
);

/**
 * One row per filled (year, date, role) cell; `names` is a JSON string array.
 * The only place a cell's people are stored. `locked` cells are 指定格子 (hand-assigned):
 * the solver keeps them and they change only through the 指定格子 form (`PUT /fixed`).
 */
export const scheduleCells = sqliteTable(
  'schedule_cells',
  {
    year: integer('year')
      .notNull()
      .references(() => scheduleYears.year, { onDelete: 'cascade' }),
    /** `YYYY-MM-DD` */
    date: text('date').notNull(),
    role: text('role').notNull(),
    names: text('names').notNull(),
    locked: integer('locked', { mode: 'boolean' }).notNull().default(false),
    updatedAt: text('updated_at').notNull().default(now),
    updatedBy: text('updated_by'),
  },
  (t) => [
    primaryKey({ columns: [t.year, t.date, t.role] }),
    index('schedule_cells_date').on(t.date),
  ],
);

/** Audit log of schedule edits, solver write-backs, config changes, and member changes. */
export const scheduleChanges = sqliteTable(
  'schedule_changes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    year: integer('year'),
    at: text('at').notNull().default(now),
    who: text('who').notNull(),
    /** `'config'`, `'cells'`, `'solve'`, or `'member'` */
    action: text('action').notNull(),
    summary: text('summary').notNull(),
    detail: text('detail'),
  },
  (t) => [index('schedule_changes_year').on(t.year, t.id)],
);

/** 服事表同步到 Google 行事曆：每場聚會對應的活動，`hash` 沒變就不再呼叫 API。 */
export const scheduleCalendarEvents = sqliteTable(
  'schedule_calendar_events',
  {
    year: yearRef(),
    date: text('date').notNull(),
    eventId: text('event_id').notNull(),
    hash: text('hash').notNull(),
    syncedAt: text('synced_at').notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.year, t.date] })],
);

/** 每一年最後一次同步的結果，工作台顯示用。 */
export const scheduleCalendarSync = sqliteTable('schedule_calendar_sync', {
  year: yearRef().primaryKey(),
  syncedAt: text('synced_at').notNull().default(now),
  /** 例如「新增 3、更新 1、刪除 0」 */
  summary: text('summary').notNull(),
  /** 這次沒做完的筆數（每次最多呼叫 40 次 API） */
  pending: integer('pending').notNull().default(0),
  /** 找不到 email、沒寄到邀請的名字（JSON 陣列） */
  missing: text('missing'),
  error: text('error'),
});

/**
 * 教會 Google 帳號（catenforjesus）授權官網寫入行事曆並寄邀請。只有一列（id = 1）。
 * refresh token 只有後台「連結 Google 行事曆」寫入，畫面上不會顯示。
 */
export const googleCalendarAuth = sqliteTable('google_calendar_auth', {
  id: integer('id').primaryKey(),
  email: text('email').notNull(),
  refreshToken: text('refresh_token').notNull(),
  connectedAt: text('connected_at').notNull().default(now),
  connectedBy: integer('connected_by').references(() => users.id, { onDelete: 'set null' }),
});
