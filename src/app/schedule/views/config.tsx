/** @jsxImportSource hono/jsx/dom */
// 「設定」頁：分區表單（不能服事、行事曆、指定格子、規則、群組、崗位、特別聚會）、提出新規則、進階 JSON。
import { useRef, useState } from 'hono/jsx/dom';
import { parseConfigJson } from '../../../schedule/api-types';
import { splitNames } from '../../../schedule/config';
import {
  type FixedRow,
  type FormConfig,
  SCHEDULER_SECTIONS,
  type Section,
  coerceFixed,
  nextProposalId,
  validateForm,
} from '../../../schedule/normalize';
import { type SheetCell, fixedOf, prepareForm } from '../../../schedule/sheet';
import { ApiError, errorMessage, useApi, useErrorHandler, useRunAction } from '../api';
import { ask } from '../dialog';
import { onChecked, onValue } from '../dom';
import { fmtTime } from '../time';
import {
  EVENT_FIELDS,
  EXTRA_SERVICE_FIELDS,
  type Field,
  GROUP_FIELDS,
  ROLE_FIELDS,
  RULE_FIELDS,
  UNAVAILABLE_FIELDS,
  fixedFields,
} from './config-fields';
import { DirectorySection } from './directory';
import { RuleParams } from './rule-params';

const listOf = (s: string) => [...new Set(splitNames(s))];

const allPeople = (c: FormConfig): string[] => [
  ...new Set([
    ...c.groups.flatMap((g) => g.members),
    ...c.roles.flatMap((r) => [...r.pool, ...r.manual]).filter((m) => !m.startsWith('group:')),
  ]),
];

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
}

function SectionEditor<T>(props: SectionEditorProps<T>) {
  const onError = useErrorHandler();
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
        await onError(e);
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
  const api = useApi();
  const [text, setText] = useState('');
  const [err, setErr] = useState('');

  const submit = async () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    try {
      const r = await api.proposeRule(props.year, trimmed);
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

function AdvancedJsonPanel(props: {
  year: number;
  version: number;
  config: FormConfig;
  cells: SheetCell[];
  prepError: string;
  isAdmin: boolean;
  onDownload: (name: string, content: BlobPart, type: string) => void;
  onImported: (flash: string) => Promise<void>;
}) {
  const api = useApi();
  const run = useRunAction();
  const currentJson = JSON.stringify({ ...props.config, fixed: fixedOf(props.cells) }, null, 2);
  const [jsonText, setJsonText] = useState(currentJson);
  const [msg, setMsg] = useState<{ text: string; tone: 'muted' | 'good' | 'bad' }>({
    text: props.prepError ? `目前的設定有問題：${props.prepError}` : '',
    tone: 'muted',
  });

  const validate = (): { config: FormConfig; fixed: FixedRow[] } | null => {
    try {
      const parsed = parseConfigJson(jsonText);
      if (parsed.config.year !== props.year)
        throw new Error(`設定檔的 year 是 ${parsed.config.year}，不是 ${props.year}`);
      validateForm(parsed.config);
      const fixed = coerceFixed(
        parsed.fixed,
        props.year,
        parsed.config.roles.map((r) => r.name),
      );
      const p = prepareForm(
        parsed.config,
        fixed.map((f) => ({ ...f, locked: true })),
      );
      setMsg({
        text: `格式沒問題：${p.cfg.roles.size} 個崗位、${p.cfg.rules.length} 條生效的規則、${p.services.length} 次聚會`,
        tone: 'good',
      });
      return { config: parsed.config, fixed };
    } catch (e) {
      setMsg({ text: errorMessage(e), tone: 'bad' });
      return null;
    }
  };

  const save = async () => {
    const parsed = validate();
    if (!parsed) return;
    if (!(await ask('整份匯入會換掉上面各區的全部設定和指定格子，確定嗎？'))) return;
    await run(async () => {
      await api.importConfig(
        props.year,
        parsed.config,
        props.version,
        '匯入整份設定檔',
        parsed.fixed,
      );
      await props.onImported('設定已匯入');
    });
  };

  return (
    <details class="panel cfg-section">
      <summary>
        <span class="cfg-title">進階：JSON 設定檔</span>
      </summary>
      <p class="muted">
        這份 JSON 包含上面各區設定與指定格子，可下載備份或交給 AI 協助修改。
        {props.isAdmin ? '管理員也可以貼上整份 JSON 匯入（會換掉上面全部的設定和指定格子）。' : ''}
      </p>
      <textarea
        spellcheck={false}
        readonly={!props.isAdmin}
        rows={24}
        class="code"
        value={jsonText}
        onInput={onValue(setJsonText)}
      />
      <p class={msg.tone}>{msg.text}</p>
      <div class="toolbar">
        <button
          class="ghost"
          type="button"
          onClick={() =>
            props.onDownload(`服事表設定_${props.year}.json`, currentJson, 'application/json')
          }
        >
          下載 JSON
        </button>
        <button class="ghost" type="button" onClick={() => void validate()}>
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
  config: FormConfig;
  cells: SheetCell[];
  updatedAt: string;
  updatedBy: string | null;
  prepError: string;
  meEmail: string;
  isAdmin: boolean;
  onDownload: (name: string, content: BlobPart, type: string) => void;
  onSaved: (flash: string) => Promise<void>;
}

export function ConfigView(props: ConfigViewProps) {
  const api = useApi();
  const { year, version, config: cfg, cells, isAdmin } = props;
  const advanced = (
    <AdvancedJsonPanel
      year={year}
      version={version}
      config={cfg}
      cells={cells}
      prepError={props.prepError}
      isAdmin={isAdmin}
      onDownload={props.onDownload}
      onImported={props.onSaved}
    />
  );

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
          await api.saveSection(year, section, draft, version);
        }}
        onSaved={props.onSaved}
      />
    );
  }

  const fixedRows = fixedOf(cells);

  return (
    <div>
      <datalist id="people-list">
        {allPeople(cfg).map((p) => (
          <option key={p} value={p} />
        ))}
      </datalist>
      <p class="muted">
        設定分成下面幾區，每區改完按該區的「儲存」。排班者可以改「不能服事」「行事曆」「指定格子」「規則」「人員信箱」；其他區只有管理員可以改。
      </p>
      {pending ? <p class="flash">有 {pending} 條提出的規則待處理，見「規則」。</p> : null}

      {renderSection('unavailable', {
        title: '不能服事',
        intro:
          '誰哪些時候不能服事。時間可以寫 Q2（整季）、3月、3/7（某一天）、或 2027-07-01~2027-08-15（一段期間）。只知道哪些時候可以的同工，選「只可以」，其他日子就都不排；同一個人寫好幾筆「只可以」，每一筆的時間都可以。',
        addOnTop: true,
        open: true,
        fields: UNAVAILABLE_FIELDS,
        blank: () => ({ person: '', when: '', only: false, note: '' }),
      })}

      {renderSection('events', {
        title: '行事曆',
        intro:
          '有節日的主日。規則會照節日名稱判斷，例如名稱裡有「聖餐」就套用聖餐的規則；同一天有兩個節日用「/」分開。主日停止聚會（例如改到週六合併聚會）就勾「不聚會」：服事表不會有那一欄，排班不排、檢查也不算；那天如果已經有人，要先把格子清掉。',
        fields: EVENT_FIELDS,
        blank: () => ({ date: '', name: '', noService: false }),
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
          await api.saveFixed(year, draft, fixedRows);
        }}
        onSaved={props.onSaved}
        fields={fixedFields(roleOptions)}
        blank={() => ({
          date: '',
          role: cfg.roles.find((r) => r.input)?.name ?? cfg.roles[0]?.name ?? '',
          names: [],
        })}
      />

      <ProposeRulePanel year={year} onProposed={props.onSaved} />

      {renderSection('rules', {
        title: '規則',
        intro:
          '「中文說明」是給人看的；排班程式只看「種類」和下面的欄位。待處理的規則選好種類、填好欄位，把狀態改成「生效」再儲存。管理員和排班者都可以改。',
        fields: RULE_FIELDS,
        blank: () => ({
          id: nextProposalId(cfg.rules),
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
        fields: GROUP_FIELDS,
        blank: () => ({ name: '', members: [] }),
      })}

      {renderSection('roles', {
        title: '崗位',
        intro:
          '「可以排的人」可以寫名字或 group:群組。勾「人手填」的崗位排班不會動，只讀「指定格子」。',
        fields: ROLE_FIELDS,
        blank: () => ({ name: '', count: 1, input: false, weekly: true, pool: [], manual: [] }),
      })}

      {renderSection('extraServices', {
        title: '特別聚會',
        intro: '主日以外要排的聚會，例如 12/31 年末禱告會。',
        fields: EXTRA_SERVICE_FIELDS,
        blank: () => ({ date: '', name: '', tags: [], roles: [], needInput: [], time: '' }),
      })}

      <DirectorySection knownPeople={allPeople(cfg)} onSaved={props.onSaved} />

      {advanced}
      <p class="muted">
        最後修改：{fmtTime(props.updatedAt)} {props.updatedBy ?? ''}
      </p>
    </div>
  );
}
