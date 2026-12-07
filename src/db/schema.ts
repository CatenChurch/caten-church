import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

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

/** One YAML configuration per year; `version` guards concurrent config edits. */
export const scheduleYears = sqliteTable('schedule_years', {
  year: integer('year').primaryKey(),
  configYaml: text('config_yaml').notNull(),
  version: integer('version').notNull().default(1),
  updatedAt: text('updated_at').notNull().default(now),
  updatedBy: text('updated_by'),
});

/** One row per filled (year, date, role) cell; `names` is a JSON string array. */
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
