/** @jsxImportSource hono/jsx/dom */
// 一條規則的「種類＋寫法」：照 src/schedule/rule-form.ts 的欄位表畫表單，不用再手寫 YAML。
// 表單沒照顧到的欄位放在「其他寫法」，原樣保留。改動直接寫回 row（工作台的草稿）。
import { dump as yamlDump, load as yamlLoad } from 'js-yaml';
import { render, useState } from 'hono/jsx/dom';
import type { RuleRow } from '../../../schedule/normalize';
import {
  COND_FIELDS,
  PER_NAME,
  RULE_FORMS,
  asStrings,
  changeType,
  extraParams,
  formKeys,
  getParam,
  isEmpty,
  setParam,
  type ParamField,
} from '../../../schedule/rule-form';
import { splitNames } from '../../../schedule/config';

type Params = Record<string, unknown>;

export const RULE_TYPE_NAME: Record<string, string> = {
  note: '備註（不影響排班）',
  when: '某些時候一定要／不能排誰',
  count: '次數上下限',
  pair_count: '兩組搭配的次數',
  same_week_once: '同一週不兼兩個崗位',
  no_consecutive: '不連續兩週同崗位',
  balance_role: '同崗位的人次數平均',
  balance_person: '每人各期次數平均',
  max_load: '服事不集中在少數人',
};

interface Props {
  row: RuleRow;
  roles: string[];
  editable: boolean;
  onBad: (msg: string) => void;
}

export function mountRuleParams(el: HTMLElement, props: Props) {
  render(<RuleParams {...props} />, el);
}

const listText = (v: unknown) => asStrings(v).join('、');
const listOf = (s: string) => [...new Set(splitNames(s))];
/** 每月第幾週要存成數字，跟設定檔原本的寫法一樣 */
const numbersIfAll = (xs: string[]) => (xs.every((x) => /^\d+$/.test(x)) ? xs.map(Number) : xs);

export function RuleParams(props: Props) {
  const { row, editable } = props;
  const [type, setTypeState] = useState(row.type);
  const [params, setParamsState] = useState<Params>(row.params);
  const [extraText, setExtraText] = useState(yamlText(extraParams(row.type, row.params)));

  const write = (next: Params) => {
    row.params = next;
    setParamsState(next);
  };
  const changeTo = (to: string) => {
    const next = changeType(params, type, to);
    row.type = to;
    setTypeState(to);
    write(next);
    setExtraText(yamlText(extraParams(to, next)));
  };
  const setExtra = (text: string) => {
    setExtraText(text);
    try {
      const parsed = text.trim() ? yamlLoad(text) : {};
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new Error('要寫成「欄位: 值」的格式');
      const keys = formKeys(type);
      const kept: Params = {};
      for (const [k, v] of Object.entries(params)) if (keys.has(k)) kept[k] = v;
      write({ ...kept, ...(parsed as Params) });
      props.onBad('');
    } catch (err) {
      props.onBad(`其他寫法看不懂：${(err as Error).message.split('\n')[0]}`);
    }
  };

  const fields = RULE_FORMS[type];
  return (
    <div class="rule-form">
      <label class="cfg-field">
        <span class="cfg-label">種類</span>
        <select
          aria-label="種類"
          disabled={!editable}
          onChange={(e: Event) => changeTo((e.target as HTMLSelectElement).value)}
        >
          {Object.entries(RULE_TYPE_NAME).map(([v, t]) => (
            <option value={v} selected={v === type}>
              {t}
            </option>
          ))}
          {fields ? null : (
            <option value={type} selected>
              {type}
            </option>
          )}
        </select>
      </label>
      <datalist id="role-list">
        {['*', ...props.roles].map((r) => (
          <option value={r} />
        ))}
      </datalist>
      {(fields ?? []).map((f) => (
        <ParamInput
          key={`${type}:${f.key}`}
          field={f}
          value={getParam(params, f)}
          editable={editable}
          onChange={(v) => write(setParam(params, f, v))}
        />
      ))}
      <label class="cfg-field wide">
        <span class="cfg-label">其他寫法（進階，可不填）</span>
        <textarea
          class="code"
          rows={2}
          spellcheck={false}
          disabled={!editable}
          aria-label="其他寫法"
          value={extraText}
          onInput={(e: Event) => setExtra((e.target as HTMLTextAreaElement).value)}
        />
      </label>
    </div>
  );
}

const yamlText = (v: Params) =>
  Object.keys(v).length ? yamlDump(v, { flowLevel: 2, lineWidth: -1 }) : '';

interface InputProps {
  field: ParamField;
  value: unknown;
  editable: boolean;
  onChange: (v: unknown) => void;
}

function ParamInput({ field: f, value, editable, onChange }: InputProps) {
  const wide = ['cond', 'slots', 'pair', 'pool', 'rolePairs'].includes(f.kind);
  return (
    <div class={`cfg-field rule-param rule-${f.kind}${wide ? ' wide' : ''}`}>
      <span class="cfg-label">{f.label}</span>
      <Widget field={f} value={value} editable={editable} onChange={onChange} />
      {f.hint ? <small class="muted">{f.hint}</small> : null}
    </div>
  );
}

function Widget({ field: f, value, editable, onChange }: InputProps) {
  const disabled = !editable;
  switch (f.kind) {
    case 'roles':
    case 'people':
      return (
        <ListInput
          value={value}
          label={f.label}
          disabled={disabled}
          list={f.kind === 'roles' ? 'role-list' : 'people-list'}
          onChange={(xs) => onChange(f.key === 'week_of_month' ? numbersIfAll(xs) : xs)}
        />
      );
    case 'per':
      return (
        <select
          aria-label={f.label}
          disabled={disabled}
          onChange={(e: Event) => onChange((e.target as HTMLSelectElement).value)}
        >
          <option value="" selected={!value}>
            預設（{PER_NAME[f.fallback ?? 'year']}）
          </option>
          {Object.entries(PER_NAME).map(([v, t]) => (
            <option value={v} selected={value === v}>
              {t}
            </option>
          ))}
        </select>
      );
    case 'int':
      return (
        <input
          type="number"
          inputmode="numeric"
          min="0"
          aria-label={f.label}
          disabled={disabled}
          placeholder={f.fallback ? `預設 ${f.fallback}` : '可不填'}
          value={value === undefined || value === null ? '' : String(value)}
          onInput={(e: Event) => {
            const s = (e.target as HTMLInputElement).value;
            onChange(s === '' ? null : parseInt(s, 10));
          }}
        />
      );
    case 'bool':
      return (
        <select
          aria-label={f.label}
          disabled={disabled}
          onChange={(e: Event) => {
            const s = (e.target as HTMLSelectElement).value;
            onChange(s === '' ? null : s === 'true');
          }}
        >
          <option value="" selected={value === undefined || value === null}>
            {f.fallback ? `預設（${f.fallback === 'true' ? '是' : '否'}）` : '不限'}
          </option>
          <option value="true" selected={value === true}>
            是
          </option>
          <option value="false" selected={value === false}>
            否
          </option>
        </select>
      );
    case 'cond':
      return <CondInput value={value} disabled={disabled} onChange={onChange} />;
    case 'slots':
      return <SlotsInput value={value} disabled={disabled} onChange={onChange} />;
    case 'pair':
      return <SlotsInput value={value} disabled={disabled} onChange={onChange} fixed={2} />;
    case 'pool':
      return <PoolInput value={value} disabled={disabled} onChange={onChange} />;
    case 'rolePairs':
      return <RolePairsInput value={value} disabled={disabled} onChange={onChange} />;
  }
}

function ListInput(props: {
  value: unknown;
  label: string;
  disabled: boolean;
  list: string;
  onChange: (xs: string[]) => void;
}) {
  // 打字中不要把「、」吃掉，所以畫面上的字自己存一份
  const [text, setText] = useState(listText(props.value));
  return (
    <input
      aria-label={props.label}
      disabled={props.disabled}
      list={props.list}
      placeholder="用「、」分開"
      value={text}
      onInput={(e: Event) => {
        const s = (e.target as HTMLInputElement).value;
        setText(s);
        props.onChange(listOf(s));
      }}
    />
  );
}

interface SubProps {
  value: unknown;
  disabled: boolean;
  onChange: (v: unknown) => void;
}

function CondInput({ value, disabled, onChange }: SubProps) {
  const cond = (value && typeof value === 'object' ? value : {}) as Params;
  return (
    <div class="rule-sub rule-cond">
      {COND_FIELDS.map((f) => (
        <ParamInput
          key={f.key}
          field={f}
          value={cond[f.key]}
          editable={!disabled}
          onChange={(v) => onChange(setParam(cond, f, v))}
        />
      ))}
    </div>
  );
}

interface Slot {
  role: string[];
  people: string[];
}
const slotOf = (x: unknown): Slot => {
  const o = (x && typeof x === 'object' ? x : {}) as Params;
  return {
    role: asStrings(o.role).filter((r) => r !== '*'),
    people: asStrings('person' in o ? o.person : o.people),
  };
};
/** 跟設定檔一樣的寫法：{role, person}；沒填崗位＝全部崗位（不寫 role） */
const slotRaw = (s: Slot): Params => {
  const o: Params = {};
  if (s.role.length) o.role = s.role.length === 1 ? s.role[0] : s.role;
  if (s.people.length) o.person = s.people.length === 1 ? s.people[0] : s.people;
  return o;
};

function SlotsInput({ value, disabled, onChange, fixed }: SubProps & { fixed?: number }) {
  const initial = (Array.isArray(value) ? value : []).map(slotOf);
  while (fixed && initial.length < fixed) initial.push({ role: [], people: [] });
  const [rows, setRows] = useState<Slot[]>(initial);
  const save = (next: Slot[]) => {
    setRows(next);
    const raw = next.filter((s) => s.role.length || s.people.length).map(slotRaw);
    onChange(fixed ? (raw.length === fixed ? next.map(slotRaw) : null) : raw);
  };
  const edit = (i: number, patch: Partial<Slot>) =>
    save(rows.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  return (
    <div class="rule-sub">
      {rows.map((s, i) => (
        <div class="rule-line">
          <ListInput
            value={s.role}
            label="崗位"
            disabled={disabled}
            list="role-list"
            onChange={(role) => edit(i, { role: role.filter((r) => r !== '*') })}
          />
          <ListInput
            value={s.people}
            label="誰"
            disabled={disabled}
            list="people-list"
            onChange={(people) => edit(i, { people })}
          />
          {fixed || disabled ? null : (
            <button
              type="button"
              class="cfg-del"
              aria-label="刪掉這一組"
              onClick={() => save(rows.filter((_, j) => j !== i))}
            >
              ✕
            </button>
          )}
        </div>
      ))}
      {fixed || disabled ? null : (
        <button type="button" onClick={() => save([...rows, { role: [], people: [] }])}>
          ＋ 加一組
        </button>
      )}
      <small class="muted">左邊崗位（空的＝任何崗位）、右邊人</small>
    </div>
  );
}

function PoolInput({ value, disabled, onChange }: SubProps) {
  const obj = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Params;
  const [rows, setRows] = useState(
    Object.entries(obj).map(([role, ps]) => ({ role, people: asStrings(ps) })),
  );
  const save = (next: typeof rows) => {
    setRows(next);
    const out: Params = {};
    for (const r of next) if (r.role && r.people.length) out[r.role] = r.people;
    onChange(isEmpty(out) ? null : out);
  };
  return (
    <div class="rule-sub">
      {rows.map((r, i) => (
        <div class="rule-line">
          <input
            aria-label="崗位"
            list="role-list"
            disabled={disabled}
            value={r.role}
            onInput={(e: Event) =>
              save(
                rows.map((x, j) =>
                  j === i ? { ...x, role: (e.target as HTMLInputElement).value.trim() } : x,
                ),
              )
            }
          />
          <ListInput
            value={r.people}
            label="只能排"
            disabled={disabled}
            list="people-list"
            onChange={(people) => save(rows.map((x, j) => (j === i ? { ...x, people } : x)))}
          />
          {disabled ? null : (
            <button
              type="button"
              class="cfg-del"
              aria-label="刪掉這一組"
              onClick={() => save(rows.filter((_, j) => j !== i))}
            >
              ✕
            </button>
          )}
        </div>
      ))}
      {disabled ? null : (
        <button type="button" onClick={() => save([...rows, { role: '', people: [] }])}>
          ＋ 加一個崗位
        </button>
      )}
    </div>
  );
}

function RolePairsInput({ value, disabled, onChange }: SubProps) {
  const [rows, setRows] = useState<string[][]>(
    (Array.isArray(value) ? value : []).map((p) => {
      const xs = asStrings(p);
      return [xs[0] ?? '', xs[1] ?? ''];
    }),
  );
  const save = (next: string[][]) => {
    setRows(next);
    onChange(next.filter((p) => p[0] && p[1]));
  };
  const edit = (i: number, k: 0 | 1, v: string) =>
    save(rows.map((p, j) => (j === i ? (k === 0 ? [v, p[1]!] : [p[0]!, v]) : p)));
  return (
    <div class="rule-sub">
      {rows.map((p, i) => (
        <div class="rule-line">
          {([0, 1] as const).map((k) => (
            <input
              aria-label={k === 0 ? '崗位' : '可以兼的崗位'}
              list="role-list"
              disabled={disabled}
              value={p[k]}
              onInput={(e: Event) => edit(i, k, (e.target as HTMLInputElement).value.trim())}
            />
          ))}
          {disabled ? null : (
            <button
              type="button"
              class="cfg-del"
              aria-label="刪掉這一組"
              onClick={() => save(rows.filter((_, j) => j !== i))}
            >
              ✕
            </button>
          )}
        </div>
      ))}
      {disabled ? null : (
        <button type="button" onClick={() => save([...rows, ['', '']])}>
          ＋ 加一組
        </button>
      )}
    </div>
  );
}
