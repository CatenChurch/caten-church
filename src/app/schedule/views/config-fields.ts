// 「設定」頁各分區的表單欄位型別與宣告式欄位表（純 TypeScript，無 JSX）。
import {
  type EventRow,
  type ExtraServiceRow,
  type FixedRow,
  type GroupRow,
  type RoleRow,
  type RuleRow,
  type RuleStatus,
  RULE_STATUS_NAME,
  type UnavailableRow,
} from '../../../schedule/normalize';

export interface BaseField {
  label: string;
  hint?: string;
  wide?: boolean;
}

export interface ValueField<T, K extends string, V> extends BaseField {
  kind: K;
  get: (row: T) => V;
  set: (row: T, v: V) => void;
}

export interface TextField<T> extends ValueField<T, 'text', string> {
  placeholder?: string;
  datalist?: string;
}

export interface TextareaField<T> extends ValueField<T, 'textarea', string> {
  placeholder?: string;
}

export type DateField<T> = ValueField<T, 'date', string>;

export interface NumberField<T> extends ValueField<T, 'number', number | null> {
  placeholder?: string;
}

export type CheckField<T> = ValueField<T, 'check', boolean>;

export interface ListFieldSpec<T> extends ValueField<T, 'list', string[]> {
  placeholder?: string;
  datalist?: string;
}

export interface SelectField<T> extends ValueField<T, 'select', string> {
  options: Array<[string, string]>;
}

export interface RuleField<T> extends BaseField {
  kind: 'rule';
  getRow: (row: T) => RuleRow;
}

export type Field<T> =
  | TextField<T>
  | TextareaField<T>
  | DateField<T>
  | NumberField<T>
  | CheckField<T>
  | ListFieldSpec<T>
  | SelectField<T>
  | RuleField<T>;

function isRuleStatus(v: string): v is RuleStatus {
  return v === 'active' || v === 'pending' || v === 'disabled';
}

export const UNAVAILABLE_FIELDS: Array<Field<UnavailableRow>> = [
  {
    kind: 'text',
    label: '誰',
    placeholder: '名字',
    datalist: 'people-list',
    get: (r) => r.person,
    set: (r, v) => {
      r.person = v;
    },
  },
  {
    kind: 'select',
    label: '不能／只可以',
    options: [
      ['false', '不能'],
      ['true', '只可以'],
    ],
    get: (r) => String(r.only),
    set: (r, v) => {
      r.only = v === 'true';
    },
  },
  {
    kind: 'text',
    label: '什麼時候',
    placeholder: 'Q2、3/7、2027-07-01~2027-08-15',
    get: (r) => r.when,
    set: (r, v) => {
      r.when = v;
    },
  },
  {
    kind: 'text',
    label: '備註',
    placeholder: '可不填',
    get: (r) => r.note,
    set: (r, v) => {
      r.note = v;
    },
  },
];

export const EVENT_FIELDS: Array<Field<EventRow>> = [
  {
    kind: 'date',
    label: '日期',
    get: (r) => r.date,
    set: (r, v) => {
      r.date = v;
    },
  },
  {
    kind: 'text',
    label: '節日',
    placeholder: '例如：復活節/聖餐；不聚會可寫原因',
    wide: true,
    get: (r) => r.name,
    set: (r, v) => {
      r.name = v;
    },
  },
  {
    kind: 'check',
    label: '不聚會',
    get: (r) => r.noService,
    set: (r, v) => {
      r.noService = v;
    },
  },
];

export const RULE_FIELDS: Array<Field<RuleRow>> = [
  {
    kind: 'text',
    label: '編號',
    get: (r) => r.id,
    set: (r, v) => {
      r.id = v;
    },
  },
  {
    kind: 'select',
    label: '狀態',
    options: Object.entries(RULE_STATUS_NAME),
    get: (r) => r.status,
    set: (r, v) => {
      if (isRuleStatus(v)) r.status = v;
    },
  },
  {
    kind: 'textarea',
    label: '中文說明',
    wide: true,
    get: (r) => r.text,
    set: (r, v) => {
      r.text = v;
    },
  },
  {
    kind: 'select',
    label: '一定要／盡量',
    options: [
      ['null', '照種類預設'],
      ['true', '一定要'],
      ['false', '盡量'],
    ],
    get: (r) => String(r.hard),
    set: (r, v) => {
      r.hard = v === 'true' ? true : v === 'false' ? false : null;
    },
  },
  {
    kind: 'number',
    label: '權重',
    placeholder: '可不填',
    get: (r) => r.weight,
    set: (r, v) => {
      r.weight = v;
    },
  },
  {
    kind: 'rule',
    label: '寫法',
    wide: true,
    getRow: (r) => r,
  },
];

export const GROUP_FIELDS: Array<Field<GroupRow>> = [
  {
    kind: 'text',
    label: '群組',
    get: (r) => r.name,
    set: (r, v) => {
      r.name = v;
    },
  },
  {
    kind: 'list',
    label: '成員',
    wide: true,
    datalist: 'people-list',
    get: (r) => r.members,
    set: (r, v) => {
      r.members = v;
    },
  },
];

export const ROLE_FIELDS: Array<Field<RoleRow>> = [
  {
    kind: 'text',
    label: '崗位',
    get: (r) => r.name,
    set: (r, v) => {
      r.name = v;
    },
  },
  {
    kind: 'number',
    label: '每週幾人',
    get: (r) => r.count,
    set: (r, v) => {
      r.count = v ?? 1;
    },
  },
  {
    kind: 'check',
    label: '人手填',
    get: (r) => r.input,
    set: (r, v) => {
      r.input = v;
    },
  },
  {
    kind: 'check',
    label: '每週都有',
    get: (r) => r.weekly,
    set: (r, v) => {
      r.weekly = v;
    },
  },
  {
    kind: 'list',
    label: '可以排的人',
    wide: true,
    get: (r) => r.pool,
    set: (r, v) => {
      r.pool = v;
    },
  },
  {
    kind: 'list',
    label: '只能人手填的人',
    wide: true,
    placeholder: '可不填',
    get: (r) => r.manual,
    set: (r, v) => {
      r.manual = v;
    },
  },
];

export const EXTRA_SERVICE_FIELDS: Array<Field<ExtraServiceRow>> = [
  {
    kind: 'date',
    label: '日期',
    get: (r) => r.date,
    set: (r, v) => {
      r.date = v;
    },
  },
  {
    kind: 'text',
    label: '名稱',
    get: (r) => r.name,
    set: (r, v) => {
      r.name = v;
    },
  },
  {
    kind: 'text',
    label: '時間',
    placeholder: '19:30-21:00，不填＝整天',
    get: (r) => r.time,
    set: (r, v) => {
      r.time = v;
    },
  },
  {
    kind: 'list',
    label: '要排的崗位',
    wide: true,
    get: (r) => r.roles,
    set: (r, v) => {
      r.roles = v;
    },
  },
  {
    kind: 'list',
    label: '要人手填的崗位',
    placeholder: '例如：領唱',
    get: (r) => r.needInput,
    set: (r, v) => {
      r.needInput = v;
    },
  },
];

export function fixedFields(roleOptions: Array<[string, string]>): Array<Field<FixedRow>> {
  return [
    {
      kind: 'date',
      label: '日期',
      get: (r) => r.date,
      set: (r, v) => {
        r.date = v;
      },
    },
    {
      kind: 'select',
      label: '崗位',
      options: roleOptions,
      get: (r) => r.role,
      set: (r, v) => {
        r.role = v;
      },
    },
    {
      kind: 'list',
      label: '誰',
      placeholder: '多個人用「、」分開',
      datalist: 'people-list',
      get: (r) => r.names,
      set: (r, v) => {
        r.names = v;
      },
    },
  ];
}
