// 排服事表 API 前後端共用的 Zod Schema 與型別（Single Source of Truth，零 `as`；用 zod/mini 確保可 tree-shake）。
import * as z from 'zod/mini';
import type { FixedRow, FormConfig } from './normalize';

const RuleStatusSchema = z.enum(['active', 'pending', 'disabled']);

const GroupRowSchema = z.object({
  name: z.string(),
  members: z.array(z.string()),
});

const RoleRowSchema = z.object({
  name: z.string(),
  count: z.number(),
  input: z.boolean(),
  weekly: z.boolean(),
  pool: z.array(z.string()),
  manual: z.array(z.string()),
});

const EventRowSchema = z.object({
  date: z.string(),
  name: z.string(),
  noService: z._default(z.boolean(), false),
});

const UnavailableRowSchema = z.object({
  person: z.string(),
  when: z.string(),
  only: z.boolean(),
  note: z.string(),
});

const ExtraServiceRowSchema = z.object({
  date: z.string(),
  name: z.string(),
  tags: z.array(z.string()),
  roles: z.array(z.string()),
  needInput: z.array(z.string()),
  time: z.string(),
});

const RuleRowSchema = z.object({
  id: z.string(),
  text: z.string(),
  type: z.string(),
  hard: z.nullable(z.boolean()),
  weight: z.nullable(z.number()),
  status: RuleStatusSchema,
  params: z.record(z.string(), z.unknown()),
  proposedBy: z.string(),
});

export const FixedRowSchema: z.ZodMiniType<FixedRow> = z.object({
  date: z.string(),
  role: z.string(),
  names: z.array(z.string()),
});

export const FormConfigSchema: z.ZodMiniType<FormConfig> = z.object({
  year: z.number(),
  groups: z.array(GroupRowSchema),
  roles: z.array(RoleRowSchema),
  events: z.array(EventRowSchema),
  unavailable: z.array(UnavailableRowSchema),
  extraServices: z.array(ExtraServiceRowSchema),
  rules: z.array(RuleRowSchema),
});

export const ConfigBundleSchema = z.object({
  year: z.number(),
  groups: z.array(GroupRowSchema),
  roles: z.array(RoleRowSchema),
  events: z.array(EventRowSchema),
  unavailable: z.array(UnavailableRowSchema),
  extraServices: z.array(ExtraServiceRowSchema),
  rules: z.array(RuleRowSchema),
  fixed: z.optional(z.array(FixedRowSchema)),
});

/** 解析匯入用的整份 JSON 設定檔（含可選的 fixed 指定格子）。 */
export function parseConfigJson(text: string): { config: FormConfig; fixed: FixedRow[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('設定檔不是合法的 JSON 格式');
  }
  const res = ConfigBundleSchema.safeParse(raw);
  if (!res.success) throw new Error('設定檔 JSON 欄位格式不對');
  const { fixed, ...config } = res.data;
  return { config, fixed: fixed ?? [] };
}

// ---------- Response Schemas ----------

export const ScheduleRoleSchema = z.enum(['admin', 'scheduler']);
export type ScheduleRole = z.infer<typeof ScheduleRoleSchema>;

export const MeSchema = z.object({
  email: z.string(),
  name: z.catch(z.string(), ''),
  role: z.catch(ScheduleRoleSchema, 'scheduler'),
});
export type Me = z.infer<typeof MeSchema>;

export const YearSummarySchema = z.object({ year: z.number() });
export type YearSummary = z.infer<typeof YearSummarySchema>;

export const CellRowSchema = z.object({
  date: z.string(),
  role: z.string(),
  names: z.pipe(
    z.array(z.unknown()),
    z.transform((xs) => xs.filter((x): x is string => typeof x === 'string')),
  ),
  locked: z.coerce.boolean(),
  updated_at: z.catch(z.string(), ''),
  updated_by: z.catch(z.nullable(z.string()), null),
});
export type CellRow = z.infer<typeof CellRowSchema>;

export const YearDataSchema = z.object({
  year: z.number(),
  config: FormConfigSchema,
  version: z.number(),
  updatedAt: z.string(),
  updatedBy: z.nullable(z.string()),
  cells: z.array(CellRowSchema),
});
export type YearData = z.infer<typeof YearDataSchema>;

export const MemberSchema = z.object({
  email: z.string(),
  name: z.catch(z.string(), ''),
  role: z.string(),
  invited_by: z.catch(z.nullable(z.string()), null),
  created_at: z.catch(z.string(), ''),
});
export type Member = z.infer<typeof MemberSchema>;

export const ChangeRowSchema = z.object({
  id: z.number(),
  at: z.string(),
  who: z.string(),
  action: z.string(),
  summary: z.string(),
  detail: z.catch(z.string(), ''),
});
export type ChangeRow = z.infer<typeof ChangeRowSchema>;

export const CalendarStatusSchema = z.object({
  enabled: z.boolean(),
  account: z.nullable(z.string()),
  syncedAt: z.nullable(z.string()),
  summary: z.nullable(z.string()),
  pending: z.catch(z.number(), 0),
  missing: z.catch(z.array(z.string()), []),
  error: z.nullable(z.string()),
});
export type CalendarStatus = z.infer<typeof CalendarStatusSchema>;

export const RuleCreatedSchema = z.object({ id: z.string() });

export const DirectoryEntrySchema = z.object({
  name: z.string(),
  email: z.string(),
});
export type DirectoryEntry = z.infer<typeof DirectoryEntrySchema>;

export const DirectoryResponseSchema = z.object({
  entries: z.array(DirectoryEntrySchema),
  memberHints: z.catch(z.record(z.string(), z.string()), {}),
});
export type DirectoryResponse = z.infer<typeof DirectoryResponseSchema>;

// ---------- Request Schemas ----------

export const CellPatchSchema = z.object({
  date: z.string(),
  role: z.string(),
  names: z.array(z.string()),
  expect: z.array(z.string()),
});
export type CellPatch = z.infer<typeof CellPatchSchema>;

const CoercedInt = z.pipe(z.coerce.number(), z.int());

export const CreateYearBodySchema = z.object({
  year: CoercedInt,
  config: FormConfigSchema,
  fixed: z.optional(z.array(FixedRowSchema)),
});

export const ImportConfigBodySchema = z.object({
  config: FormConfigSchema,
  fixed: z.optional(z.array(FixedRowSchema)),
  version: CoercedInt,
  summary: z.optional(z.string()),
});

export const SaveSectionBodySchema = z.object({
  items: z.unknown(),
  version: CoercedInt,
  summary: z.optional(z.string()),
});

export const ProposeRuleBodySchema = z.object({
  text: z.string(),
});

export const PatchCellsBodySchema = z.object({
  changes: z.array(CellPatchSchema),
  summary: z.optional(z.string()),
  action: z.optional(z.enum(['cells', 'solve'])),
  report: z.optional(z.string()),
});

export const SaveFixedBodySchema = z.object({
  items: z.unknown(),
  expect: z.optional(z.unknown()),
  summary: z.optional(z.string()),
});

export const InviteMemberBodySchema = z.object({
  email: z.string(),
  name: z.optional(z.string()),
  role: ScheduleRoleSchema,
});

export const SaveDirectoryBodySchema = z.object({
  entries: z.array(DirectoryEntrySchema),
});

// ---------- Boundary Parsers ----------

export function parseWith<S extends z.ZodMiniType>(
  schema: S,
  raw: unknown,
  label: string,
): z.output<S> {
  const res = schema.safeParse(raw);
  if (!res.success) throw new Error(`API 回傳格式不對：${label}`);
  return res.data;
}

export const parseMe = (raw: unknown): Me => parseWith(MeSchema, raw, '/me');
export const parseYears = (raw: unknown): YearSummary[] =>
  parseWith(z.array(YearSummarySchema), raw, '/years');
export const parseYearData = (raw: unknown): YearData =>
  parseWith(YearDataSchema, raw, '/years/:year');
export const parseMembers = (raw: unknown): Member[] =>
  parseWith(z.array(MemberSchema), raw, '/members');
export const parseChanges = (raw: unknown): ChangeRow[] =>
  parseWith(z.array(ChangeRowSchema), raw, '/changes');
export const parseCalendarStatus = (raw: unknown): CalendarStatus =>
  parseWith(CalendarStatusSchema, raw, '/calendar');
export const parseRuleCreated = (raw: unknown): { id: string } =>
  parseWith(RuleCreatedSchema, raw, '/rules');
export const parseDirectory = (raw: unknown): DirectoryResponse =>
  parseWith(DirectoryResponseSchema, raw, '/directory');
