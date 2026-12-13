// 排服事表網站的畫面。沒有用框架：一個 state、每次改動整頁重畫。
import { cellKey } from '../../schedule/config';
import { ApiError, api, errorMessage } from './api';
import { type ChangeRow, mountChanges } from './views/changes';
import { mountConfig } from './views/config';
import { type Member, mountMembers } from './views/members';
import { mountNewYear } from './views/new-year';
import { mountCheck } from './views/report';
import { type SolveForm, type SolveState, defaultSolveForm, mountSolve } from './views/solve';
import { type CalendarStatus, mountTable } from './views/table';
import { tell } from './dialog';
import { type FormConfig, toYaml } from '../../schedule/normalize';
import type { Table } from '../../schedule/cells';
import { type SheetCell, prepareForm } from '../../schedule/sheet';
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

function viewConfig() {
  const d = state.data!;
  const el = h('div');
  mountConfig(el, {
    year: state.year,
    version: d.version,
    yaml: d.yaml,
    config: d.config,
    cells: d.cells,
    updatedAt: d.updatedAt,
    updatedBy: d.updatedBy,
    prepError: state.prepError,
    meEmail: state.me?.email ?? '',
    isAdmin: state.me?.role === 'admin',
    onDownload: download,
    onSaved: async (flash) => {
      await loadYear();
      setFlash(flash);
    },
    onFailWrite: failWrite,
  });
  return el;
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
