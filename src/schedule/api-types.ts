// 排服事表 API 前後端共用的 Zod Schema 與型別（Single Source of Truth，零 `as`）。
import { z } from 'zod';
import type { FormConfig } from './normalize';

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
  hard: z.boolean().nullable(),
  weight: z.number().nullable(),
  status: RuleStatusSchema,
  params: z.record(z.string(), z.unknown()),
  proposedBy: z.string(),
});

export const FormConfigSchema: z.ZodType<FormConfig> = z.object({
  year: z.number(),
  groups: z.array(GroupRowSchema),
  roles: z.array(RoleRowSchema),
  events: z.array(EventRowSchema),
  unavailable: z.array(UnavailableRowSchema),
  extraServices: z.array(ExtraServiceRowSchema),
  rules: z.array(RuleRowSchema),
});

// ---------- Response Schemas ----------

export const ScheduleRoleSchema = z.enum(['admin', 'scheduler']);
export type ScheduleRole = z.infer<typeof ScheduleRoleSchema>;

export const MeSchema = z.object({
  email: z.string(),
  name: z.string().catch(''),
  role: ScheduleRoleSchema.catch('scheduler'),
});
export type Me = z.infer<typeof MeSchema>;

export const YearSummarySchema = z.object({ year: z.number() });
export type YearSummary = z.infer<typeof YearSummarySchema>;

export const CellRowSchema = z.object({
  date: z.string(),
  role: z.string(),
  names: z
    .array(z.unknown())
    .transform((xs) => xs.filter((x): x is string => typeof x === 'string')),
  locked: z.coerce.boolean(),
  updated_at: z.string().catch(''),
  updated_by: z.string().nullable().catch(null),
});
export type CellRow = z.infer<typeof CellRowSchema>;

export const YearDataSchema = z.object({
  year: z.number(),
  yaml: z.string(),
  /** 表單格式的設定；舊資料讀不懂時是 null */
  config: FormConfigSchema.nullable().catch(null),
  version: z.number(),
  updatedAt: z.string(),
  updatedBy: z.string().nullable(),
  cells: z.array(CellRowSchema),
});
export type YearData = z.infer<typeof YearDataSchema>;

export const MemberSchema = z.object({
  email: z.string(),
  name: z.string().catch(''),
  role: z.string(),
  invited_by: z.string().nullable().catch(null),
  created_at: z.string().catch(''),
});
export type Member = z.infer<typeof MemberSchema>;

export const ChangeRowSchema = z.object({
  id: z.number(),
  at: z.string(),
  who: z.string(),
  action: z.string(),
  summary: z.string(),
  detail: z.string().catch(''),
});
export type ChangeRow = z.infer<typeof ChangeRowSchema>;

export const CalendarStatusSchema = z.object({
  enabled: z.boolean(),
  account: z.string().nullable(),
  syncedAt: z.string().nullable(),
  summary: z.string().nullable(),
  pending: z.number().catch(0),
  missing: z.array(z.string()).catch([]),
  error: z.string().nullable(),
});
export type CalendarStatus = z.infer<typeof CalendarStatusSchema>;

export const RuleCreatedSchema = z.object({ id: z.string() });

// ---------- Request Schemas ----------

export const CellPatchSchema = z.object({
  date: z.string(),
  role: z.string(),
  names: z.array(z.string()),
  expect: z.array(z.string()),
});
export type CellPatch = z.infer<typeof CellPatchSchema>;

export const CreateYearBodySchema = z.object({
  year: z.coerce.number().int(),
  yaml: z.string(),
});

export const ImportConfigBodySchema = z.object({
  yaml: z.string(),
  version: z.coerce.number().int(),
  summary: z.string().optional(),
});

export const SaveSectionBodySchema = z.object({
  items: z.unknown(),
  version: z.coerce.number().int(),
  summary: z.string().optional(),
});

export const ProposeRuleBodySchema = z.object({
  text: z.string(),
});

export const PatchCellsBodySchema = z.object({
  changes: z.array(CellPatchSchema),
  summary: z.string().optional(),
  action: z.enum(['cells', 'solve']).optional(),
  report: z.string().optional(),
});

export const SaveFixedBodySchema = z.object({
  items: z.unknown(),
  expect: z.unknown().optional(),
  summary: z.string().optional(),
});

export const InviteMemberBodySchema = z.object({
  email: z.string(),
  name: z.string().optional(),
  role: ScheduleRoleSchema,
});

// ---------- Boundary Parsers ----------

export function parseWith<S extends z.ZodType>(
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
