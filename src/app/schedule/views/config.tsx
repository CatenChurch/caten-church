/** @jsxImportSource hono/jsx/dom */
// 「設定」頁：分區表單（不能服事、行事曆、指定格子、規則、群組、崗位、特別聚會）、提出新規則、進階 YAML。
import { render, useRef, useState } from 'hono/jsx/dom';
import { splitNames } from '../../../schedule/config';
import {
  type EventRow,
  type ExtraServiceRow,
  type FixedRow,
  type FormConfig,
  type GroupRow,
  type RoleRow,
  type RuleRow,
  type RuleStatus,
  RULE_STATUS_NAME,
  SCHEDULER_SECTIONS,
  type Section,
  type UnavailableRow,
  nextProposalId,
} from '../../../schedule/normalize';
import { prepare } from '../../../schedule/pipeline';
import { type SheetCell, fixedOf } from '../../../schedule/sheet';
import { ApiError, api, errorMessage } from '../api';
import { ask } from '../dialog';
import { onChecked, onValue } from '../dom';
import { fmtTime } from '../time';
import { RuleParams } from './rule-params';

type BaseField = { label: string; hint?: string; wide?: boolean };

type Field<T> =
  | (BaseField & {
      kind: 'text';
      placeholder?: string;
      datalist?: string;
      get: (row: T) => string;
      set: (row: T, v: string) => void;
    })
  | (BaseField & {
      kind: 'textarea';
      placeholder?: string;
      get: (row: T) => string;
      set: (row: T, v: string) => void;
    })
  | (BaseField & {
      kind: 'date';
      get: (row: T) => string;
      set: (row: T, v: string) => void;
    })
  | (BaseField & {
      kind: 'number';
      placeholder?: string;
      get: (row: T) => number | null;
      set: (row: T, v: number | null) => void;
    })
  | (BaseField & {
      kind: 'check';
      get: (row: T) => boolean;
      set: (row: T, v: boolean) => void;
    })
  | (BaseField & {
      kind: 'list';
      placeholder?: string;
      datalist?: string;
      get: (row: T) => string[];
      set: (row: T, v: string[]) => void;
    })
  | (BaseField & {
      kind: 'select';
      options: Array<[string, string]>;
      get: (row: T) => string;
      set: (row: T, v: string) => void;
    })
  | (BaseField & {
      kind: 'rule';
      getRow: (row: T) => RuleRow;
    });

const listOf = (s: string) => splitNames(s).filter((x, i, a) => a.indexOf(x) === i);

function isRuleStatus(v: string): v is RuleStatus {
  return v === 'active' || v === 'pending' || v === 'disabled';
}

function allPeople(c: FormConfig): string[] {
  const names = new Set<string>();
  for (const g of c.groups) g.members.forEach((m) => names.add(m));
  for (const r of c.roles)
    [...r.pool, ...r.manual].forEach((m) => !m.startsWith('group:') && names.add(m));
  return [...names];
}

function ListField(props: {
  initial: string[];
  label: string;
  disabled: boolean;
  placeholder?: string;
  datalist?: string;
  onChange: (xs: string[]) => void;
}) {
  const [text, setText] = useState(props.initial.join('、'));
  return (
    <input
      aria-label={props.label}
      disabled={props.disabled}
      placeholder={props.placeholder ?? '用「、」或逗號分開'}
      list={props.datalist}
      value={text}
      onInput={onValue((s) => {
        setText(s);
        props.onChange(listOf(s));
      })}
    />
  );
}

interface FieldControlProps<T> {
  year: number;
  row: T;
  field: Field<T>;
  roles: string[];
  editable: boolean;
  onBad: (msg: string) => void;
}

function FieldControl<T>({ year, row, field: f, roles, editable, onBad }: FieldControlProps<T>) {
  const disabled = !editable;
  switch (f.kind) {
    case 'rule':
      return (
        <div class="rule-host">
          <RuleParams row={f.getRow(row)} roles={roles} editable={editable} onBad={onBad} />
        </div>
      );
    case 'check':
      return (
        <input
          type="checkbox"
          aria-label={f.label}
          disabled={disabled}
          checked={f.get(row)}
          onChange={onChecked((v) => f.set(row, v))}
        />
      );
    case 'number': {
      const v = f.get(row);
      return (
        <input
          type="number"
          inputmode="decimal"
          aria-label={f.label}
          disabled={disabled}
          placeholder={f.placeholder}
          value={v === null ? '' : String(v)}
          onInput={onValue((s) => f.set(row, s === '' ? null : Number(s)))}
        />
      );
    }
    case 'date':
      return (
        <input
          type="date"
          aria-label={f.label}
          disabled={disabled}
          value={f.get(row)}
          min={`${year}-01-01`}
          max={`${year}-12-31`}
          onInput={onValue((s) => f.set(row, s))}
        />
      );
    case 'select': {
      const cur = f.get(row);
      return (
        <select aria-label={f.label} disabled={disabled} onChange={onValue((s) => f.set(row, s))}>
          {f.options.map(([val, text]) => (
            <option key={val} value={val} selected={cur === val}>
              {text}
            </option>
          ))}
        </select>
      );
    }
    case 'list':
      return (
        <ListField
          initial={f.get(row)}
          label={f.label}
          disabled={disabled}
          placeholder={f.placeholder}
          datalist={f.datalist}
          onChange={(xs) => f.set(row, xs)}
        />
      );
    case 'textarea':
      return (
        <textarea
          rows={2}
          aria-label={f.label}
          disabled={disabled}
          placeholder={f.placeholder}
          value={f.get(row)}
          onInput={onValue((s) => f.set(row, s))}
        />
      );
    case 'text':
      return (
        <input
          aria-label={f.label}
          disabled={disabled}
          placeholder={f.placeholder}
          list={f.datalist}
          value={f.get(row)}
          onInput={onValue((s) => f.set(row, s))}
        />
      );
  }
}

interface SectionEditorProps<T> {
  year: number;
  title: string;
  intro: string;
  fields: Array<Field<T>>;
  blank: () => T;
  addOnTop?: boolean;
  open?: boolean;
  rows: T[];
  roles: string[];
  canEdit: boolean;
  save: (draft: T[]) => Promise<void>;
  onSaved: (flash: string) => Promise<void>;
  onFailWrite: (err: unknown) => Promise<void>;
}

function SectionEditor<T>(props: SectionEditorProps<T>) {
  const { year, title, intro, fields, roles, canEdit } = props;
  const nextUid = useRef(0);
  const wrap = (items: T[]) =>
    structuredClone(items).map((row) => ({ uid: nextUid.current++, row }));

  const [entries, setEntries] = useState(() => wrap(props.rows));
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ text: string; bad: boolean }>({ text: '', bad: false });
  const badMap = useRef(new Map<number, string>());

  const addRow = () => {
    const item = { uid: nextUid.current++, row: props.blank() };
    setEntries((cur) => (props.addOnTop ? [item, ...cur] : [...cur, item]));
  };

  const removeRow = (uid: number) => {
    badMap.current.delete(uid);
    setMsg({ text: '', bad: false });
    setEntries((cur) => cur.filter((x) => x.uid !== uid));
  };

  const discard = () => {
    badMap.current.clear();
    setMsg({ text: '', bad: false });
    setEntries(wrap(props.rows));
  };

  const handleSave = async () => {
    if (badMap.current.size) {
      const first = [...badMap.current.values()][0] ?? '有欄位格式不對';
      setMsg({ text: first, bad: true });
      return;
    }
    setSaving(true);
    setMsg({ text: '儲存中…', bad: false });
    try {
      await props.save(entries.map((x) => x.row));
      await props.onSaved(`「${title}」已存`);
    } catch (e) {
      setSaving(false);
      if (e instanceof ApiError && e.status === 409) {
        await props.onFailWrite(e);
        return;
      }
      setMsg({ text: errorMessage(e), bad: true });
    }
  };

  return (
    <details class="panel cfg-section" open={props.open || undefined}>
      <summary>
        <span class="cfg-title">{title}</span>
        <span class="muted"> {props.rows.length} 筆</span>
        {canEdit ? null : <span class="muted">（只有管理員可以改）</span>}
      </summary>
      <p class="muted">{intro}</p>
      {canEdit ? (
        <div class="toolbar">
          <button class="ghost" type="button" onClick={addRow}>
            ＋ 新增一列
          </button>
        </div>
      ) : null}
      <div class="cfg-rows">
        {entries.length ? (
          entries.map(({ uid, row }) => (
            <div key={uid} class="cfg-row">
              {fields.map((f) => {
                const cls = `cfg-field cfg-${f.kind}${f.wide ? ' wide' : ''}`;
                const control = (
                  <FieldControl
                    year={year}
                    row={row}
                    field={f}
                    roles={roles}
                    editable={canEdit}
                    onBad={(m) => {
                      if (m) badMap.current.set(uid, m);
                      else badMap.current.delete(uid);
                      setMsg({ text: m, bad: Boolean(m) });
                    }}
                  />
                );
                // 規則欄位裡有好幾個輸入框，不能包在 <label> 裡（點空白處會跳到第一個）
                if (f.kind === 'rule') {
                  return (
                    <div key={f.label} class={cls}>
                      {control}
                      {f.hint ? <small class="muted">{f.hint}</small> : null}
                    </div>
                  );
                }
                return (
                  <label key={f.label} class={cls}>
                    <span class="cfg-label">{f.label}</span>
                    {control}
                    {f.hint ? <small class="muted">{f.hint}</small> : null}
                  </label>
                );
              })}
              {canEdit ? (
                <button
                  class="ghost cfg-del"
                  type="button"
                  aria-label="刪除這一列"
                  onClick={() => removeRow(uid)}
                >
                  刪除
                </button>
              ) : null}
            </div>
          ))
        ) : (
          <p class="muted">還沒有資料。</p>
        )}
      </div>
      <p class={`${msg.bad ? 'bad' : 'muted'} cfg-msg`}>{msg.text}</p>
      {canEdit ? (
        <div class="toolbar">
          <button class="primary" type="button" disabled={saving} onClick={() => void handleSave()}>
            儲存「{title}」
          </button>
          <button class="ghost" type="button" onClick={discard}>
            放棄修改
          </button>
        </div>
      ) : null}
    </details>
  );
}

function ProposeRulePanel(props: { year: number; onProposed: (flash: string) => Promise<void> }) {
  const [text, setText] = useState('');
  const [err, setErr] = useState('');

  const submit = async () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    try {
      const r = await api<{ id: string }>('POST', `/years/${props.year}/rules`, { text: trimmed });
      setText('');
      setErr('');
      await props.onProposed(`已提出規則 ${r.id}，等管理員處理`);
    } catch (e) {
      setErr(errorMessage(e));
    }
  };

  return (
    <div class="panel">
      <h2>提出新規則</h2>
      <p class="muted">
        任何人都可以用中文提出。提出後會先列為「待處理」，不影響排班；管理員或排班者在「規則」選好種類、填好欄位、改成「生效」後才會用在排班。
      </p>
      <textarea
        rows={2}
        placeholder="用一句中文寫，例如：王小明每月第一週不排司琴"
        aria-label="新規則"
        value={text}
        onInput={onValue(setText)}
      />
      <p class={`${err ? 'bad' : 'muted'} cfg-msg`}>{err}</p>
      <div class="toolbar">
        <button class="primary" type="button" onClick={() => void submit()}>
          提出
        </button>
      </div>
    </div>
  );
}

function AdvancedYamlPanel(props: {
  year: number;
  version: number;
  yaml: string;
  hasConfig: boolean;
  prepError: string;
  isAdmin: boolean;
  onDownload: (name: string, content: BlobPart, type: string) => void;
  onImported: (flash: string) => Promise<void>;
  onFailWrite: (err: unknown) => Promise<void>;
}) {
  const [yaml, setYaml] = useState(props.yaml);
  const [msg, setMsg] = useState<{ text: string; tone: 'muted' | 'good' | 'bad' }>({
    text: props.prepError ? `目前的設定有問題：${props.prepError}` : '',
    tone: 'muted',
  });

  const validate = (): boolean => {
    try {
      const p = prepare(yaml);
      setMsg({
        text: `格式沒問題：${p.cfg.roles.size} 個崗位、${p.cfg.rules.length} 條生效的規則、${p.services.length} 次聚會`,
        tone: 'good',
      });
      return true;
    } catch (e) {
      setMsg({ text: errorMessage(e), tone: 'bad' });
      return false;
    }
  };

  const save = async () => {
    if (!validate()) return;
    if (!(await ask('整份匯入會換掉上面各區的全部設定和指定格子，確定嗎？'))) return;
    try {
      await api('PUT', `/years/${props.year}/config`, {
        yaml,
        version: props.version,
        summary: '匯入整份設定檔',
      });
      await props.onImported('設定已匯入');
    } catch (e) {
      await props.onFailWrite(e);
    }
  };

  return (
    <details class="panel cfg-section" open={!props.hasConfig || undefined}>
      <summary>
        <span class="cfg-title">進階：YAML 設定檔</span>
      </summary>
      <p class="muted">
        上面各區存檔時會自動產生這份 YAML（含指定格子），格式跟排服事表 plugin 一樣，可以下載給 AI
        或 plugin 用。
        {props.isAdmin ? '管理員也可以貼上整份 YAML 匯入（會換掉上面全部的設定和指定格子）。' : ''}
      </p>
      <textarea
        spellcheck={false}
        readonly={!props.isAdmin}
        rows={24}
        class="code"
        value={yaml}
        onInput={onValue(setYaml)}
      />
      <p class={msg.tone}>{msg.text}</p>
      <div class="toolbar">
        <button
          class="ghost"
          type="button"
          onClick={() => props.onDownload(`服事表設定_${props.year}.yaml`, props.yaml, 'text/yaml')}
        >
          下載 YAML
        </button>
        <button class="ghost" type="button" onClick={validate}>
          檢查格式
        </button>
        {props.isAdmin ? (
          <button class="primary" type="button" onClick={() => void save()}>
            整份匯入
          </button>
        ) : null}
      </div>
    </details>
  );
}

export interface ConfigViewProps {
  year: number;
  version: number;
  yaml: string;
  config: FormConfig | null;
  cells: SheetCell[];
  updatedAt: string;
  updatedBy: string;
  prepError: string;
  meEmail: string;
  isAdmin: boolean;
  onDownload: (name: string, content: BlobPart, type: string) => void;
  onSaved: (flash: string) => Promise<void>;
  onFailWrite: (err: unknown) => Promise<void>;
}

/** 掛到舊的工作台畫面裡（外殼還沒改成元件之前用）。 */
export function mountConfig(el: HTMLElement, props: ConfigViewProps) {
  render(<ConfigView {...props} />, el);
}

export function ConfigView(props: ConfigViewProps) {
  const { year, version, yaml, config: c, cells, isAdmin } = props;
  const advanced = (
    <AdvancedYamlPanel
      year={year}
      version={version}
      yaml={yaml}
      hasConfig={Boolean(c)}
      prepError={props.prepError}
      isAdmin={isAdmin}
      onDownload={props.onDownload}
      onImported={props.onSaved}
      onFailWrite={props.onFailWrite}
    />
  );

  if (!c) {
    return (
      <div>
        <p class="bad">
          這一年的設定檔讀不懂，沒辦法用表單編輯。請管理員在「進階」修好後整份匯入。
        </p>
        {advanced}
      </div>
    );
  }

  const cfg = c;
  const roleNames = cfg.roles.map((r) => r.name);
  const roleOptions: Array<[string, string]> = roleNames.map((name) => [name, name]);
  const pending = cfg.rules.filter((r) => r.status === 'pending').length;

  function renderSection<K extends Section>(
    section: K,
    spec: {
      title: string;
      intro: string;
      fields: Array<Field<FormConfig[K][number]>>;
      blank: () => FormConfig[K][number];
      addOnTop?: boolean;
      open?: boolean;
    },
  ) {
    const canEdit = isAdmin || SCHEDULER_SECTIONS.some((s) => s === section);
    return (
      <SectionEditor
        key={`${year}:${section}:${version}`}
        year={year}
        title={spec.title}
        intro={spec.intro}
        fields={spec.fields}
        blank={spec.blank}
        addOnTop={spec.addOnTop}
        open={spec.open}
        rows={cfg[section]}
        roles={roleNames}
        canEdit={canEdit}
        save={async (draft) => {
          await api('PUT', `/years/${year}/config/${section}`, { items: draft, version });
        }}
        onSaved={props.onSaved}
        onFailWrite={props.onFailWrite}
      />
    );
  }

  const fixedRows = fixedOf(cells);

  return (
    <div>
      <datalist id="people-list">
        {allPeople(c).map((p) => (
          <option key={p} value={p} />
        ))}
      </datalist>
      <p class="muted">
        設定分成下面幾區，每區改完按該區的「儲存」。排班者可以改「不能服事」「行事曆」「指定格子」「規則」；其他區只有管理員可以改。
      </p>
      {pending ? <p class="flash">有 {pending} 條提出的規則待處理，見「規則」。</p> : null}

      {renderSection('unavailable', {
        title: '不能服事',
        intro:
          '誰哪些時候不能服事。時間可以寫 Q2（整季）、3月、3/7（某一天）、或 2027-07-01~2027-08-15（一段期間）。只知道哪些時候可以的同工，選「只可以」，其他日子就都不排；同一個人寫好幾筆「只可以」，每一筆的時間都可以。',
        addOnTop: true,
        open: true,
        fields: [
          {
            kind: 'text',
            label: '誰',
            placeholder: '名字',
            datalist: 'people-list',
            get: (r: UnavailableRow) => r.person,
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
        ],
        blank: () => ({ person: '', when: '', only: false, note: '' }),
      })}

      {renderSection('events', {
        title: '行事曆',
        intro:
          '有節日的主日。規則會照節日名稱判斷，例如名稱裡有「聖餐」就套用聖餐的規則；同一天有兩個節日用「/」分開。',
        fields: [
          {
            kind: 'date',
            label: '日期',
            get: (r: EventRow) => r.date,
            set: (r, v) => {
              r.date = v;
            },
          },
          {
            kind: 'text',
            label: '節日',
            placeholder: '例如：復活節/聖餐',
            wide: true,
            get: (r) => r.name,
            set: (r, v) => {
              r.name = v;
            },
          },
        ],
        blank: () => ({ date: '', name: '' }),
      })}

      <SectionEditor<FixedRow>
        key={`${year}:fixed:${fixedRows.length}`}
        year={year}
        title="指定格子"
        intro="人手決定、排班不會動的格子，例如主禮、領唱、招待，也可以指定平常由程式排的崗位（例如某週的司會）。在服事表上這些格子是灰色的；刪掉一列，那一格就會清空。"
        rows={fixedRows}
        roles={roleNames}
        canEdit
        save={async (draft) => {
          await api('PUT', `/years/${year}/fixed`, { items: draft, expect: fixedRows });
        }}
        onSaved={props.onSaved}
        onFailWrite={props.onFailWrite}
        fields={[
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
        ]}
        blank={() => ({
          date: '',
          role: c.roles.find((r) => r.input)?.name ?? c.roles[0]?.name ?? '',
          names: [],
        })}
      />

      <ProposeRulePanel year={year} onProposed={props.onSaved} />

      {renderSection('rules', {
        title: '規則',
        intro:
          '「中文說明」是給人看的；排班程式只看「種類」和下面的欄位。待處理的規則選好種類、填好欄位，把狀態改成「生效」再儲存。管理員和排班者都可以改。',
        fields: [
          {
            kind: 'text',
            label: '編號',
            get: (r: RuleRow) => r.id,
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
        ],
        blank: () => ({
          id: nextProposalId(c.rules),
          text: '',
          type: 'note',
          hard: null,
          weight: null,
          status: 'pending',
          params: {},
          proposedBy: props.meEmail,
        }),
      })}

      {renderSection('groups', {
        title: '群組',
        intro: '崗位的名單可以寫「group:執事」代表整個群組。',
        fields: [
          {
            kind: 'text',
            label: '群組',
            get: (r: GroupRow) => r.name,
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
        ],
        blank: () => ({ name: '', members: [] }),
      })}

      {renderSection('roles', {
        title: '崗位',
        intro:
          '「可以排的人」可以寫名字或 group:群組。勾「人手填」的崗位排班不會動，只讀「指定格子」。',
        fields: [
          {
            kind: 'text',
            label: '崗位',
            get: (r: RoleRow) => r.name,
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
        ],
        blank: () => ({ name: '', count: 1, input: false, weekly: true, pool: [], manual: [] }),
      })}

      {renderSection('extraServices', {
        title: '特別聚會',
        intro: '主日以外要排的聚會，例如 12/31 年末禱告會。',
        fields: [
          {
            kind: 'date',
            label: '日期',
            get: (r: ExtraServiceRow) => r.date,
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
        ],
        blank: () => ({ date: '', name: '', tags: [], roles: [], needInput: [], time: '' }),
      })}

      {advanced}
      <p class="muted">
        最後修改：{fmtTime(props.updatedAt)} {props.updatedBy ?? ''}
      </p>
    </div>
  );
}
