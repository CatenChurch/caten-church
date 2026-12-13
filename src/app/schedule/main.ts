// 排服事表網站的畫面。沒有用框架：一個 state、每次改動整頁重畫。
import { dump as yamlDump, load as yamlLoad } from 'js-yaml';
import { cellKey, splitNames } from '../../schedule/config';
import { fmtTime } from './time';
import { ApiError, api, errorMessage } from './api';
import { type ChangeRow, mountChanges } from './views/changes';
import { type Member, mountMembers } from './views/members';
import { mountNewYear } from './views/new-year';
import { mountCheck } from './views/report';
import { mountRuleParams } from './views/rule-params';
import { type SolveForm, type SolveState, defaultSolveForm, mountSolve } from './views/solve';
import { type CalendarStatus, mountTable } from './views/table';
import { ask, tell } from './dialog';
import {
  type EventRow,
  type ExtraServiceRow,
  type FixedRow,
  type FormConfig,
  type GroupRow,
  type RoleRow,
  type RuleRow,
  RULE_STATUS_NAME,
  SCHEDULER_SECTIONS,
  type Section,
  type UnavailableRow,
  nextProposalId,
  toYaml,
} from '../../schedule/normalize';
import type { Table } from '../../schedule/cells';
import { type SheetCell, fixedOf, prepareForm } from '../../schedule/sheet';
import type { Report } from '../../schedule/check';
import { type ThemePref, getPref, setPref } from './theme';
import { type Prepared, check, prepare } from '../../schedule/pipeline';

// ---------- 小工具 ----------
type Child = Node | string | number | null | undefined | false | Child[];
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, unknown> = {},
  ...kids: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function')
      el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (k === 'value') (el as HTMLInputElement).value = String(v);
    else if (k === 'checked') (el as HTMLInputElement).checked = Boolean(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  const add = (c: Child) => {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) c.forEach(add);
    else el.append(c instanceof Node ? c : String(c));
  };
  kids.forEach(add);
  return el;
}

const ROLE_NAME = { admin: '管理員', scheduler: '排班者' } as const;

// ---------- 狀態 ----------
interface CellRow extends SheetCell {
  updated_at: string;
  updated_by: string;
}
interface YearData {
  year: number;
  yaml: string;
  /** 表單格式的設定；舊資料讀不懂時是 null */
  config: FormConfig | null;
  version: number;
  updatedAt: string;
  updatedBy: string;
  cells: CellRow[];
}

interface State {
  me: null | { email: string; name: string; role: 'admin' | 'scheduler' };
  years: Array<{ year: number }>;
  year: number;
  data: YearData | null;
  prep: Prepared | null;
  prepError: string;
  table: Table;
  view: string;
  quarter: number;
  checkReport: Report | null;
  solveForm: SolveForm | null;
  solve: SolveState;
  members: Member[];
  changes: ChangeRow[];
  flash: string;
  fatal: string;
  /** Google 行事曆邀請狀態；後台沒連結教會帳號時 enabled 是 false */
  calendar: CalendarStatus | null;
}

const state: State = {
  me: null,
  years: [],
  year: 0,
  data: null,
  prep: null,
  prepError: '',
  table: new Map(),
  view: location.hash.slice(1) || 'table',
  quarter: 1,
  checkReport: null,
  solveForm: null,
  solve: { status: 'idle' },
  members: [],
  changes: [],
  flash: '',
  fatal: '',
  calendar: null,
};

function setFlash(msg: string) {
  state.flash = msg;
  render();
}

// ---------- 載入 ----------
async function boot() {
  try {
    state.me = await api('GET', '/me');
  } catch (e) {
    state.fatal = (e as Error).message;
    return render();
  }
  state.years = await api('GET', '/years');
  const want = Number(new URLSearchParams(location.search).get('year'));
  state.year = state.years.find((y) => y.year === want)?.year ?? state.years[0]?.year ?? 0;
  if (state.year) await loadYear();
  if (state.view === 'members' && state.me?.role === 'admin')
    state.members = await api('GET', '/members');
  render();
}

async function loadYear() {
  state.data = await api<YearData>('GET', `/years/${state.year}`);
  state.table = new Map(state.data.cells.map((c) => [cellKey(c.date, c.role), c.names]));
  try {
    // 設定讀得懂就從表單格式組；讀不懂的舊資料用 YAML 讀，讓錯誤訊息顯示出來
    state.prep = state.data.config
      ? prepareForm(state.data.config, state.data.cells)
      : prepare(state.data.yaml);
    state.prepError = '';
    if (!state.solveForm) state.solveForm = defaultSolveForm(state.prep);
  } catch (e) {
    state.prep = null;
    state.prepError = errorMessage(e);
  }
  state.checkReport = null;
  state.calendar = await api<NonNullable<typeof state.calendar>>(
    'GET',
    `/years/${state.year}/calendar`,
  ).catch(() => null);
}

async function failWrite(e: unknown) {
  if (e instanceof ApiError && e.status === 409) {
    await tell(e.message);
    await loadYear();
  } else await tell(errorMessage(e));
  render();
}

function download(name: string, content: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 1000);
}

// ---------- 各頁 ----------
function viewTable() {
  const el = h('div');
  mountTable(el, {
    year: state.year,
    quarter: state.quarter,
    prep: state.prep!,
    table: state.table,
    calendar: state.calendar,
    onQuarterChange: (q) => {
      state.quarter = q;
    },
    onDownload: download,
    onFlash: setFlash,
    onCalendarChange: (cal) => {
      state.calendar = cal;
    },
    onCellSaved: (date, role, next, flash) => {
      if (next.length) state.table.set(cellKey(date, role), next);
      else state.table.delete(cellKey(date, role));
      state.checkReport = null;
      setFlash(flash);
    },
    onReloadYear: async () => {
      await loadYear();
      state.checkReport = null;
      return state.table;
    },
    onFailWrite: failWrite,
  });
  return el;
}

function viewSolve() {
  const prep = state.prep!;
  const el = h('div');
  mountSolve(el, {
    year: state.year,
    quarter: state.quarter,
    prep,
    table: state.table,
    initialForm: state.solveForm ?? defaultSolveForm(prep),
    initialSolve: state.solve,
    onQuarterChange: (q) => {
      state.quarter = q;
    },
    onFormChange: (form) => {
      state.solveForm = form;
    },
    onSolveChange: (solve) => {
      state.solve = solve;
    },
    onDownload: download,
    onWriteDone: async (count) => {
      await loadYear();
      state.solve = { status: 'idle' };
      state.view = 'table';
      location.hash = 'table';
      setFlash(`已寫回 ${count} 格`);
    },
    onFailWrite: failWrite,
  });
  return el;
}

function viewCheck() {
  if (!state.checkReport)
    state.checkReport = check(
      state.prep!,
      state.table,
      `# ${state.year} 服事表檢查（表上現在的內容）\n`,
    );
  const el = h('div');
  mountCheck(el, { year: state.year!, report: state.checkReport, onDownload: download });
  return el;
}

// ---------- 設定（表單） ----------
// 每一區各自一份草稿：改欄位不重畫整頁，新增／刪除列只重畫這一區，按「儲存」才送出。
type FieldKind =
  | 'text'
  | 'list'
  | 'date'
  | 'number'
  | 'check'
  | 'select'
  | 'textarea'
  | 'yaml'
  /** 規則的種類＋寫法（views/rule-params.tsx） */
  | 'rule';
interface Field<T> {
  key: keyof T & string;
  label: string;
  kind: FieldKind;
  placeholder?: string;
  options?: () => Array<[string, string]>;
  hint?: string;
  wide?: boolean;
}
interface SectionSpec<T> {
  /** 草稿的鍵（同一年同一區一份草稿） */
  key: string;
  title: string;
  intro: string;
  fields: Array<Field<T>>;
  blank: () => T;
  /** 新增的列放最上面（例如不能服事），還是最下面 */
  addOnTop?: boolean;
  open?: boolean;
  /** 目前存著的資料 */
  rows: () => T[];
  canEdit: boolean;
  /** 送出草稿；丟 ApiError 409 代表別人同時改過 */
  save: (draft: T[]) => Promise<void>;
}

/** 設定的某一區：資料在表單格式裡，存到 PUT /config/:section。 */
function configSection<T>(
  section: Section,
  spec: Omit<SectionSpec<T>, 'key' | 'rows' | 'canEdit' | 'save'>,
): HTMLElement {
  return sectionEditor<T>({
    ...spec,
    key: section,
    rows: () => state.data!.config![section] as T[],
    canEdit:
      state.me?.role === 'admin' || (SCHEDULER_SECTIONS as readonly string[]).includes(section),
    save: async (draft) => {
      await api('PUT', `/years/${state.year}/config/${section}`, {
        items: draft,
        version: state.data!.version,
      });
    },
  });
}

const configDrafts = new Map<string, unknown[]>();
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const listText = (v: unknown) => (Array.isArray(v) ? v.join('、') : '');
const listOf = (s: string) => splitNames(s).filter((x, i, a) => a.indexOf(x) === i);
const yamlText = (v: unknown) =>
  v && typeof v === 'object' && Object.keys(v).length
    ? yamlDump(v, { flowLevel: 2, lineWidth: -1 })
    : '';

function allPeople(): string[] {
  const c = state.data!.config!;
  const names = new Set<string>();
  for (const g of c.groups) g.members.forEach((m) => names.add(m));
  for (const r of c.roles)
    [...r.pool, ...r.manual].forEach((m) => !m.startsWith('group:') && names.add(m));
  return [...names];
}

function fieldInput<T>(row: T, f: Field<T>, editable: boolean, onBad: (msg: string) => void) {
  const v = (row as Record<string, unknown>)[f.key];
  const set = (x: unknown) => ((row as Record<string, unknown>)[f.key] = x);
  const common = { 'aria-label': f.label, disabled: !editable || undefined };
  switch (f.kind) {
    case 'rule': {
      const el = h('div', { class: 'rule-host' });
      mountRuleParams(el, {
        row: row as unknown as RuleRow,
        roles: (state.data!.config?.roles ?? []).map((r) => r.name),
        editable,
        onBad,
      });
      return el;
    }
    case 'check':
      return h('input', {
        ...common,
        type: 'checkbox',
        checked: Boolean(v),
        onchange: (e: Event) => set((e.target as HTMLInputElement).checked),
      });
    case 'number':
      return h('input', {
        ...common,
        type: 'number',
        inputmode: 'decimal',
        value: v ?? '',
        placeholder: f.placeholder,
        oninput: (e: Event) => {
          const s = (e.target as HTMLInputElement).value;
          set(s === '' ? null : Number(s));
        },
      });
    case 'date':
      return h('input', {
        ...common,
        type: 'date',
        value: v ?? '',
        min: `${state.year}-01-01`,
        max: `${state.year}-12-31`,
        oninput: (e: Event) => set((e.target as HTMLInputElement).value),
      });
    case 'select':
      return h(
        'select',
        {
          ...common,
          onchange: (e: Event) => set(parseSelect((e.target as HTMLSelectElement).value)),
        },
        (f.options?.() ?? []).map(([val, text]) =>
          h('option', { value: val, selected: String(v ?? '') === val || undefined }, text),
        ),
      );
    case 'list':
      return h('input', {
        ...common,
        value: listText(v),
        placeholder: f.placeholder ?? '用「、」或逗號分開',
        list: f.key === 'names' || f.key === 'members' ? 'people-list' : undefined,
        oninput: (e: Event) => set(listOf((e.target as HTMLInputElement).value)),
      });
    case 'textarea':
      return h('textarea', {
        ...common,
        rows: 2,
        value: v ?? '',
        placeholder: f.placeholder,
        oninput: (e: Event) => set((e.target as HTMLTextAreaElement).value),
      });
    case 'yaml':
      return h('textarea', {
        ...common,
        rows: 4,
        spellcheck: 'false',
        class: 'code',
        value: yamlText(v),
        placeholder: f.placeholder,
        oninput: (e: Event) => {
          const s = (e.target as HTMLTextAreaElement).value;
          try {
            const parsed = s.trim() ? yamlLoad(s) : {};
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
              throw new Error('要寫成「欄位: 值」的格式');
            set(parsed);
            onBad('');
          } catch (err) {
            onBad(`${f.label}看不懂：${(err as Error).message.split('\n')[0]}`);
          }
        },
      });
    default:
      return h('input', {
        ...common,
        value: v ?? '',
        placeholder: f.placeholder,
        list: f.key === 'person' ? 'people-list' : undefined,
        oninput: (e: Event) => set((e.target as HTMLInputElement).value),
      });
  }
}
const parseSelect = (s: string): unknown =>
  s === 'true' ? true : s === 'false' ? false : s === 'null' ? null : s;

function sectionEditor<T>(spec: SectionSpec<T>) {
  const editable = spec.canEdit;
  const key = `${state.year}:${spec.key}`;
  if (!configDrafts.has(key)) configDrafts.set(key, clone(spec.rows()) as unknown[]);
  const draft = configDrafts.get(key) as T[];
  const body = h('div', { class: 'cfg-rows' });
  const msg = h('p', { class: 'muted cfg-msg' });
  const bad = new Map<number, string>();

  const paint = () => {
    body.replaceChildren(
      ...(draft.length
        ? draft.map((row, i) =>
            h(
              'div',
              { class: 'cfg-row' },
              spec.fields.map((f) =>
                h(
                  // 規則欄位裡有好幾個輸入框，不能包在 <label> 裡（點空白處會跳到第一個）
                  f.kind === 'rule' ? 'div' : 'label',
                  { class: `cfg-field cfg-${f.kind}${f.wide ? ' wide' : ''}` },
                  f.kind === 'rule' ? null : h('span', { class: 'cfg-label' }, f.label),
                  fieldInput(row, f, editable, (m) => {
                    if (m) bad.set(i, m);
                    else bad.delete(i);
                    msg.className = m ? 'bad cfg-msg' : 'muted cfg-msg';
                    msg.textContent = m;
                  }),
                  f.hint ? h('small', { class: 'muted' }, f.hint) : null,
                ),
              ),
              editable
                ? h(
                    'button',
                    {
                      class: 'ghost cfg-del',
                      type: 'button',
                      'aria-label': '刪除這一列',
                      onclick: () => {
                        draft.splice(i, 1);
                        bad.clear();
                        msg.textContent = '';
                        paint();
                      },
                    },
                    '刪除',
                  )
                : null,
            ),
          )
        : [h('p', { class: 'muted' }, '還沒有資料。')]),
    );
  };
  paint();

  const save = async (btn: HTMLButtonElement) => {
    if (bad.size) {
      msg.className = 'bad cfg-msg';
      msg.textContent = [...bad.values()][0]!;
      return;
    }
    btn.disabled = true;
    msg.className = 'muted cfg-msg';
    msg.textContent = '儲存中…';
    try {
      await spec.save(draft);
      configDrafts.clear();
      await loadYear();
      setFlash(`「${spec.title}」已存`);
    } catch (e) {
      btn.disabled = false;
      if (e instanceof ApiError && e.status === 409) {
        configDrafts.clear();
        await failWrite(e);
        return;
      }
      msg.className = 'bad cfg-msg';
      msg.textContent = (e as Error).message;
    }
  };

  const count = spec.rows().length;
  return h(
    'details',
    { class: 'panel cfg-section', open: spec.open || undefined },
    h(
      'summary',
      {},
      h('span', { class: 'cfg-title' }, spec.title),
      h('span', { class: 'muted' }, ` ${count} 筆`),
      editable ? null : h('span', { class: 'muted' }, '（只有管理員可以改）'),
    ),
    h('p', { class: 'muted' }, spec.intro),
    editable
      ? h(
          'div',
          { class: 'toolbar' },
          h(
            'button',
            {
              class: 'ghost',
              type: 'button',
              onclick: () => {
                if (spec.addOnTop) draft.unshift(spec.blank());
                else draft.push(spec.blank());
                paint();
              },
            },
            '＋ 新增一列',
          ),
        )
      : null,
    body,
    msg,
    editable
      ? h(
          'div',
          { class: 'toolbar' },
          h(
            'button',
            {
              class: 'primary',
              type: 'button',
              onclick: (e: Event) => save(e.currentTarget as HTMLButtonElement),
            },
            `儲存「${spec.title}」`,
          ),
          h(
            'button',
            {
              class: 'ghost',
              type: 'button',
              onclick: () => {
                configDrafts.delete(key);
                render();
              },
            },
            '放棄修改',
          ),
        )
      : null,
  );
}

function proposeRule() {
  const ta = h('textarea', {
    rows: 2,
    placeholder: '用一句中文寫，例如：王小明每月第一週不排司琴',
    'aria-label': '新規則',
  }) as HTMLTextAreaElement;
  const msg = h('p', { class: 'muted cfg-msg' });
  return h(
    'div',
    { class: 'panel' },
    h('h2', {}, '提出新規則'),
    h(
      'p',
      { class: 'muted' },
      '任何人都可以用中文提出。提出後會先列為「待處理」，不影響排班；管理員或排班者在「規則」選好種類、填好欄位、改成「生效」後才會用在排班。',
    ),
    ta,
    msg,
    h(
      'div',
      { class: 'toolbar' },
      h(
        'button',
        {
          class: 'primary',
          type: 'button',
          onclick: async () => {
            const text = ta.value.trim();
            if (!text) return;
            try {
              const r = await api<{ id: string }>('POST', `/years/${state.year}/rules`, { text });
              configDrafts.clear();
              await loadYear();
              setFlash(`已提出規則 ${r.id}，等管理員處理`);
            } catch (e) {
              msg.className = 'bad cfg-msg';
              msg.textContent = (e as Error).message;
            }
          },
        },
        '提出',
      ),
    ),
  );
}

function advancedYaml() {
  const admin = state.me?.role === 'admin';
  const ta = h(
    'textarea',
    { spellcheck: 'false', readonly: !admin || undefined, rows: 24, class: 'code' },
    state.data!.yaml,
  ) as HTMLTextAreaElement;
  const msg = h(
    'p',
    { class: 'muted' },
    state.prepError ? `目前的設定有問題：${state.prepError}` : '',
  );
  const validate = () => {
    try {
      const p = prepare(ta.value);
      msg.className = 'good';
      msg.textContent = `格式沒問題：${p.cfg.roles.size} 個崗位、${p.cfg.rules.length} 條生效的規則、${p.services.length} 次聚會`;
      return true;
    } catch (e) {
      msg.className = 'bad';
      msg.textContent = (e as Error).message;
      return false;
    }
  };
  const save = async () => {
    if (!validate()) return;
    if (!(await ask('整份匯入會換掉上面各區的全部設定和指定格子，確定嗎？'))) return;
    try {
      await api('PUT', `/years/${state.year}/config`, {
        yaml: ta.value,
        version: state.data!.version,
        summary: '匯入整份設定檔',
      });
      configDrafts.clear();
      await loadYear();
      setFlash('設定已匯入');
    } catch (e) {
      await failWrite(e);
    }
  };
  const download = () => {
    const a = h('a', {
      href: URL.createObjectURL(new Blob([state.data!.yaml], { type: 'text/yaml' })),
      download: `服事表設定_${state.year}.yaml`,
    });
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return h(
    'details',
    { class: 'panel cfg-section', open: !state.data!.config || undefined },
    h('summary', {}, h('span', { class: 'cfg-title' }, '進階：YAML 設定檔')),
    h(
      'p',
      { class: 'muted' },
      '上面各區存檔時會自動產生這份 YAML（含指定格子），格式跟排服事表 plugin 一樣，可以下載給 AI 或 plugin 用。',
      admin ? '管理員也可以貼上整份 YAML 匯入（會換掉上面全部的設定和指定格子）。' : '',
    ),
    ta,
    msg,
    h(
      'div',
      { class: 'toolbar' },
      h('button', { class: 'ghost', type: 'button', onclick: download }, '下載 YAML'),
      h('button', { class: 'ghost', type: 'button', onclick: validate }, '檢查格式'),
      admin ? h('button', { class: 'primary', type: 'button', onclick: save }, '整份匯入') : null,
    ),
  );
}

function viewConfig() {
  const c = state.data!.config;
  const admin = state.me?.role === 'admin';
  const roleOptions = (): Array<[string, string]> => (c?.roles ?? []).map((r) => [r.name, r.name]);
  const people = h(
    'datalist',
    { id: 'people-list' },
    c ? allPeople().map((p) => h('option', { value: p })) : null,
  );
  const meta = h(
    'p',
    { class: 'muted' },
    `最後修改：${fmtTime(state.data!.updatedAt)} ${state.data!.updatedBy ?? ''}`,
  );
  if (!c)
    return [
      h(
        'p',
        { class: 'bad' },
        '這一年的設定檔讀不懂，沒辦法用表單編輯。請管理員在「進階」修好後整份匯入。',
      ),
      advancedYaml(),
    ];

  const pending = c.rules.filter((r) => r.status === 'pending').length;
  return [
    people,
    h(
      'p',
      { class: 'muted' },
      '設定分成下面幾區，每區改完按該區的「儲存」。排班者可以改「不能服事」「行事曆」「指定格子」「規則」；其他區只有管理員可以改。',
    ),
    pending ? h('p', { class: 'flash' }, `有 ${pending} 條提出的規則待處理，見「規則」。`) : null,
    configSection<UnavailableRow>('unavailable', {
      title: '不能服事',
      intro:
        '誰哪些時候不能服事。時間可以寫 Q2（整季）、3月、3/7（某一天）、或 2027-07-01~2027-08-15（一段期間）。只知道哪些時候可以的同工，選「只可以」，其他日子就都不排；同一個人寫好幾筆「只可以」，每一筆的時間都可以。',
      addOnTop: true,
      open: true,
      fields: [
        { key: 'person', label: '誰', kind: 'text', placeholder: '名字' },
        {
          key: 'only',
          label: '不能／只可以',
          kind: 'select',
          options: () => [
            ['false', '不能'],
            ['true', '只可以'],
          ],
        },
        {
          key: 'when',
          label: '什麼時候',
          kind: 'text',
          placeholder: 'Q2、3/7、2027-07-01~2027-08-15',
        },
        { key: 'note', label: '備註', kind: 'text', placeholder: '可不填' },
      ],
      blank: () => ({ person: '', when: '', only: false, note: '' }),
    }),
    configSection<EventRow>('events', {
      title: '行事曆',
      intro:
        '有節日的主日。規則會照節日名稱判斷，例如名稱裡有「聖餐」就套用聖餐的規則；同一天有兩個節日用「/」分開。',
      fields: [
        { key: 'date', label: '日期', kind: 'date' },
        { key: 'name', label: '節日', kind: 'text', placeholder: '例如：復活節/聖餐', wide: true },
      ],
      blank: () => ({ date: '', name: '' }),
    }),
    sectionEditor<FixedRow>({
      key: 'fixed',
      title: '指定格子',
      intro:
        '人手決定、排班不會動的格子，例如主禮、領唱、招待，也可以指定平常由程式排的崗位（例如某週的司會）。在服事表上這些格子是灰色的；刪掉一列，那一格就會清空。',
      rows: () => fixedOf(state.data!.cells),
      canEdit: true,
      save: async (draft) => {
        await api('PUT', `/years/${state.year}/fixed`, {
          items: draft,
          expect: fixedOf(state.data!.cells),
        });
      },
      fields: [
        { key: 'date', label: '日期', kind: 'date' },
        { key: 'role', label: '崗位', kind: 'select', options: roleOptions },
        { key: 'names', label: '誰', kind: 'list', placeholder: '多個人用「、」分開' },
      ],
      blank: () => ({
        date: '',
        role: c.roles.find((r) => r.input)?.name ?? c.roles[0]?.name ?? '',
        names: [],
      }),
    }),
    proposeRule(),
    configSection<RuleRow>('rules', {
      title: '規則',
      intro:
        '「中文說明」是給人看的；排班程式只看「種類」和下面的欄位。待處理的規則選好種類、填好欄位，把狀態改成「生效」再儲存。管理員和排班者都可以改。',
      fields: [
        { key: 'id', label: '編號', kind: 'text' },
        {
          key: 'status',
          label: '狀態',
          kind: 'select',
          options: () => Object.entries(RULE_STATUS_NAME) as Array<[string, string]>,
        },
        { key: 'text', label: '中文說明', kind: 'textarea', wide: true },
        {
          key: 'hard',
          label: '一定要／盡量',
          kind: 'select',
          options: () => [
            ['null', '照種類預設'],
            ['true', '一定要'],
            ['false', '盡量'],
          ],
        },
        { key: 'weight', label: '權重', kind: 'number', placeholder: '可不填' },
        { key: 'params', label: '寫法', kind: 'rule', wide: true },
      ],
      blank: () => ({
        id: nextProposalId(c.rules),
        text: '',
        type: 'note',
        hard: null,
        weight: null,
        status: 'pending',
        params: {},
        proposedBy: state.me?.email ?? '',
      }),
    }),
    configSection<GroupRow>('groups', {
      title: '群組',
      intro: '崗位的名單可以寫「group:執事」代表整個群組。',
      fields: [
        { key: 'name', label: '群組', kind: 'text' },
        { key: 'members', label: '成員', kind: 'list', wide: true },
      ],
      blank: () => ({ name: '', members: [] }),
    }),
    configSection<RoleRow>('roles', {
      title: '崗位',
      intro:
        '「可以排的人」可以寫名字或 group:群組。勾「人手填」的崗位排班不會動，只讀「指定格子」。',
      fields: [
        { key: 'name', label: '崗位', kind: 'text' },
        { key: 'count', label: '每週幾人', kind: 'number' },
        { key: 'input', label: '人手填', kind: 'check' },
        { key: 'weekly', label: '每週都有', kind: 'check' },
        { key: 'pool', label: '可以排的人', kind: 'list', wide: true },
        { key: 'manual', label: '只能人手填的人', kind: 'list', wide: true, placeholder: '可不填' },
      ],
      blank: () => ({ name: '', count: 1, input: false, weekly: true, pool: [], manual: [] }),
    }),
    configSection<ExtraServiceRow>('extraServices', {
      title: '特別聚會',
      intro: '主日以外要排的聚會，例如 12/31 年末禱告會。',
      fields: [
        { key: 'date', label: '日期', kind: 'date' },
        { key: 'name', label: '名稱', kind: 'text' },
        { key: 'time', label: '時間', kind: 'text', placeholder: '19:30-21:00，不填＝整天' },
        { key: 'roles', label: '要排的崗位', kind: 'list', wide: true },
        { key: 'needInput', label: '要人手填的崗位', kind: 'list', placeholder: '例如：領唱' },
      ],
      blank: () => ({ date: '', name: '', tags: [], roles: [], needInput: [], time: '' }),
    }),
    advancedYaml(),
    meta,
  ];
}

function viewMembers() {
  // 成員頁已經是元件（views/members.tsx）：掛在這個節點上，自己管資料和重畫
  const el = h('div');
  mountMembers(el, { me: state.me!.email, initial: state.members, onFlash: setFlash });
  return el;
}

function viewChanges() {
  const el = h('div');
  mountChanges(el, { year: state.year, initial: state.changes });
  return el;
}

function viewNewYear() {
  const el = h('div');
  const d = state.data;
  // 指定格子是那一年的日期，不帶到新的一年
  const copyFrom =
    d?.yaml && state.year ? { year: state.year, yaml: d.config ? toYaml(d.config) : d.yaml } : null;
  mountNewYear(el, {
    isAdmin: state.me?.role === 'admin',
    existingYears: state.years.map((y) => y.year),
    copyFrom,
  });
  return el;
}

const VIEWS: Array<[string, string, () => Child]> = [
  ['table', '服事表', viewTable],
  ['solve', '排班', viewSolve],
  ['check', '檢查', viewCheck],
  ['config', '設定', viewConfig],
  ['changes', '變更紀錄', viewChanges],
  ['members', '成員', viewMembers],
  ['newyear', '＋ 新年度', viewNewYear],
];

/** 只有管理員看得到的分頁 */
const ADMIN_VIEWS = new Set(['members', 'newyear']);

async function go(view: string) {
  state.view = view;
  location.hash = view;
  state.flash = '';
  if (view === 'members' && state.me?.role === 'admin')
    state.members = await api('GET', '/members');
  if (view === 'changes' && state.year)
    state.changes = await api('GET', `/years/${state.year}/changes`);
  render();
}

// ---------- 畫面 ----------
function themePicker() {
  const opts: Array<[ThemePref, string]> = [
    ['auto', '🌓 跟系統設定'],
    ['light', '☀️ 淺色'],
    ['dark', '🌙 深色'],
  ];
  return h(
    'label',
    { class: 'theme', title: '畫面顏色' },
    h(
      'select',
      {
        'aria-label': '畫面顏色',
        onchange: (e: Event) => setPref((e.target as HTMLSelectElement).value as ThemePref),
      },
      opts.map(([v, t]) => h('option', { value: v, selected: getPref() === v || undefined }, t)),
    ),
  );
}

function render() {
  const root = document.getElementById('app')!;
  const scroll = (document.querySelector('.grid-wrap') as HTMLElement | null)?.scrollLeft ?? 0;
  root.replaceChildren();
  if (state.fatal) {
    root.append(
      h(
        'div',
        { class: 'panel' },
        h('h1', {}, '茄典教會服事表'),
        h('p', { class: 'bad' }, state.fatal),
      ),
    );
    return;
  }
  if (!state.me) return;
  const views = VIEWS.filter(([k]) => !ADMIN_VIEWS.has(k) || state.me!.role === 'admin');
  root.append(
    h(
      'header',
      { class: 'wb-header' },
      h(
        'div',
        { class: 'wb-brand' },
        h('h1', {}, '茄典教會服事表'),
        state.years.length > 1
          ? h(
              'select',
              {
                'aria-label': '切換年份',
                onchange: (e: Event) => {
                  location.search = `?year=${(e.target as HTMLSelectElement).value}`;
                },
              },
              state.years.map((y) =>
                h(
                  'option',
                  { value: y.year, selected: y.year === state.year || undefined },
                  `${y.year} 年`,
                ),
              ),
            )
          : state.year
            ? h('span', { class: 'wb-year-badge' }, `${state.year} 年`)
            : null,
      ),
      h(
        'div',
        { class: 'wb-controls' },
        h('a', { href: '/schedules', class: 'wb-nav-link' }, '公開服事表'),
        h('a', { href: '/', class: 'wb-nav-link' }, '回官網'),
        themePicker(),
        h(
          'span',
          { class: 'wb-user' },
          `${state.me.name || state.me.email} · ${ROLE_NAME[state.me.role]}`,
        ),
      ),
    ),
  );
  if (!state.year) {
    if (state.me.role === 'admin') {
      const activeEmpty = state.view === 'members' ? 'members' : 'new';
      root.append(
        h(
          'nav',
          { class: 'tabs main' },
          h(
            'button',
            { class: activeEmpty === 'new' ? 'on' : '', onclick: () => go('table') },
            '建立年度',
          ),
          h(
            'button',
            { class: activeEmpty === 'members' ? 'on' : '', onclick: () => go('members') },
            '成員',
          ),
        ),
      );
      if (state.flash) root.append(h('p', { class: 'flash' }, state.flash));
      root.append(h('main', {}, activeEmpty === 'members' ? viewMembers() : viewNewYear()));
      return;
    }
    root.append(viewNewYear());
    return;
  }
  root.append(
    h(
      'nav',
      { class: 'tabs main' },
      views.map(([k, name]) =>
        h('button', { class: state.view === k ? 'on' : '', onclick: () => go(k) }, name),
      ),
    ),
  );
  if (state.flash) root.append(h('p', { class: 'flash' }, state.flash));
  const v = views.find(([k]) => k === state.view) ?? views[0];
  if (!state.prep && !['config', 'changes', 'newyear'].includes(v[0])) {
    root.append(h('p', { class: 'bad' }, `設定檔有問題，先到「設定」修好：${state.prepError}`));
    return;
  }
  const main = h('main', {}, v[2]());
  root.append(main);
  const g = document.querySelector('.grid-wrap') as HTMLElement | null;
  if (g) g.scrollLeft = scroll;
}

window.addEventListener('hashchange', () => {
  const v = location.hash.slice(1);
  if (v && v !== state.view) go(v);
});
boot();
