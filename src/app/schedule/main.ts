// 排服事表網站的畫面。沒有用框架：一個 state、每次改動整頁重畫。
import { dump as yamlDump, load as yamlLoad } from 'js-yaml';
import readExcelFile from 'read-excel-file/browser';
import writeXlsxFile from 'write-excel-file/browser';
import { type Service, cellKey, label, serviceQuarter, splitNames } from '../../schedule/config';
import { type Grid, type ImportDiff, diffImport, parseCsv } from './importer';
import { fmtTime } from './time';
import { yamlForYear } from './year';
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
import { type LinearModel, W_UNFILLED } from '../../schedule/model';
import { type ThemePref, getPref, setPref } from './theme';
import {
  type Prepared,
  type SolveJob,
  assignmentToTable,
  check,
  finishSolve,
  modelFor,
  type DateRange,
  orphanCells,
  prepare,
  prepareSolve,
  quarterRange,
} from '../../schedule/pipeline';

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

class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public data: Record<string, unknown>,
  ) {
    super(message);
  }
}

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/schedules${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok)
    throw new ApiError(
      res.status,
      (data as { error?: string }).error ?? `出錯了（${res.status}）`,
      data as Record<string, unknown>,
    );
  return data as T;
}

const sameNames = (a: string[] = [], b: string[] = []) =>
  a.length === b.length && a.every((x, i) => x === b[i]);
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
interface SolveState {
  running: boolean;
  phase: string;
  seconds: number;
  best: number | null;
  bound: number | null;
  found: number;
  result?: {
    job: SolveJob;
    report: Report;
    message: string;
    relaxed: boolean;
    proposal: Table; // 只有這次排的格子
    snapshot: Table; // 排班當下的表（寫回時用來偵測別人有沒有改過）
    changes: Array<{ date: string; role: string; names: string[]; expect: string[] }>;
  };
  error?: string;
}

type SolveScope = 'year' | 'q1' | 'q2' | 'q3' | 'q4' | 'custom';
const SCOPE_NAME: Record<SolveScope, string> = {
  year: '全年',
  q1: '第一季',
  q2: '第二季',
  q3: '第三季',
  q4: '第四季',
  custom: '自訂日期',
};

/** 排班表單選的日期範圍 */
function solveRange(): DateRange {
  const f = state.solveForm;
  if (f.scope === 'year') return {};
  if (f.scope === 'custom') return { from: f.from || undefined, to: f.to || undefined };
  return quarterRange(state.year, Number(f.scope.slice(1)));
}

function rangeText(r: DateRange) {
  if (!r.from && !r.to) return '全年';
  return `${r.from ? label(r.from) : '年初'}～${r.to ? label(r.to) : '年底'}`;
}

const state = {
  me: null as null | { email: string; name: string; role: 'admin' | 'scheduler' },
  years: [] as Array<{ year: number }>,
  year: 0,
  data: null as YearData | null,
  prep: null as Prepared | null,
  prepError: '',
  table: new Map() as Table,
  view: (location.hash.slice(1) || 'table') as string,
  quarter: 1,
  editing: '' as string, // 正在編輯的格子 cellKey
  checkReport: null as Report | null,
  solveForm: {
    roles: [] as string[],
    keep: [] as string[],
    time: 60,
    /** 排哪段時間：全年、某一季，或自訂日期 */
    scope: 'year' as SolveScope,
    from: '',
    to: '',
  },
  solve: { running: false, phase: '', seconds: 0, best: null, bound: null, found: 0 } as SolveState,
  stop: null as null | (() => void),
  members: [] as Array<{
    email: string;
    name: string;
    role: string;
    invited_by: string;
    created_at: string;
  }>,
  changes: [] as Array<{
    id: number;
    at: string;
    who: string;
    action: string;
    summary: string;
    detail: string;
  }>,
  flash: '' as string,
  fatal: '' as string,
  /** Google 行事曆邀請狀態；後台沒連結教會帳號時 enabled 是 false */
  calendar: null as null | {
    enabled: boolean;
    account: string | null;
    syncedAt: string | null;
    summary: string | null;
    pending: number;
    missing: string[];
    error: string | null;
  },
  calendarBusy: false,
  /** 匯入 Excel／CSV 的預覽；送出或取消後清掉 */
  importing: null as null | {
    name: string;
    grids: Grid[];
    clearBlanks: boolean;
    diff: ImportDiff;
  },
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
    const roles = [...state.prep.cfg.roles.values()];
    if (!state.solveForm.roles.length)
      state.solveForm.roles = roles.filter((r) => !r.input).map((r) => r.name);
  } catch (e) {
    state.prep = null;
    state.prepError = (e as Error).message;
  }
  state.checkReport = null;
  state.calendar = await api<NonNullable<typeof state.calendar>>(
    'GET',
    `/years/${state.year}/calendar`,
  ).catch(() => null);
}

// ---------- 服事表格子 ----------
function servicesIn(q: number) {
  return state.prep!.services.filter((s) => serviceQuarter(s) === q);
}

/** 表上這格是誰（指定格子也在表上） */
function namesAt(t: Table, date: string, role: string) {
  return t.get(cellKey(date, role)) ?? [];
}

function grid(opts: {
  q: number;
  table: Table;
  editable?: boolean;
  diff?: Map<string, { from: string[]; to: string[] }>;
}) {
  const prep = state.prep!;
  const svcs = servicesIn(opts.q);
  const roles = [...prep.cfg.roles.keys()].filter((r) => svcs.some((s) => s.roles.includes(r)));
  const head = h(
    'tr',
    {},
    h('th', { class: 'sticky' }, '崗位'),
    svcs.map((s) =>
      h(
        'th',
        { class: s.extra ? 'extra' : '' },
        label(s.date),
        s.extra ? h('div', { class: 'tag' }, s.name) : null,
      ),
    ),
  );
  const tags = h(
    'tr',
    { class: 'tags' },
    h('th', { class: 'sticky' }, '行事曆'),
    svcs.map((s) => h('td', {}, s.extra ? '' : s.tags.join('／'))),
  );
  const rows = roles.map((role) => {
    const r = prep.cfg.roles.get(role)!;
    return h(
      'tr',
      {},
      h('th', { class: 'sticky' }, role, r.input ? h('span', { class: 'muted' }, ' 手填') : null),
      svcs.map((s) => {
        if (!s.roles.includes(role)) return h('td', { class: 'na' }, '');
        const k = cellKey(s.date, role);
        const fixed = prep.cfg.fixed.has(k);
        const names = namesAt(opts.table, s.date, role);
        const d = opts.diff?.get(k);
        const cls = [
          fixed ? 'fixed' : '',
          d ? 'changed' : '',
          opts.editable && !fixed ? 'editable' : '',
        ].join(' ');
        if (opts.editable && state.editing === k)
          return h('td', { class: 'editing' }, editor(s, role, names));
        return h(
          'td',
          {
            class: cls,
            title: fixed
              ? '指定格子，要改請到「設定 → 指定格子」'
              : d
                ? `原本：${d.from.join('、') || '空白'}`
                : '',
            onclick:
              opts.editable && !fixed
                ? () => {
                    state.editing = k;
                    render();
                  }
                : undefined,
          },
          d
            ? [
                h('s', { class: 'muted' }, d.from.join('、')),
                d.from.length ? h('br') : null,
                d.to.join('、') || '（空）',
              ]
            : names.join('、'),
        );
      }),
    );
  });
  return h(
    'div',
    { class: 'grid-wrap' },
    h('table', { class: 'grid' }, h('thead', {}, head, tags), h('tbody', {}, rows)),
  );
}

function editor(s: Service, role: string, names: string[]) {
  const r = state.prep!.cfg.roles.get(role)!;
  const id = `dl-${role}`;
  const input = h('input', {
    value: names.join('、'),
    list: id,
    placeholder: '名字，用、分隔',
    'aria-label': `${label(s.date)} ${role}`,
  }) as HTMLInputElement;
  let saved = false; // Enter 存檔後重畫會觸發 blur，不要存兩次
  const save = async () => {
    if (saved) return;
    saved = true;
    const next = splitNames(input.value);
    state.editing = '';
    if (sameNames(next, names)) return render();
    try {
      await api('PATCH', `/years/${state.year}/cells`, {
        changes: [
          { date: s.date, role, names: next, expect: state.table.get(cellKey(s.date, role)) ?? [] },
        ],
        summary: `${label(s.date)} ${role}：${names.join('、') || '空白'} → ${next.join('、') || '空白'}`,
      });
      if (next.length) state.table.set(cellKey(s.date, role), next);
      else state.table.delete(cellKey(s.date, role));
      state.checkReport = null;
      setFlash(`已存：${label(s.date)} ${role}`);
    } catch (e) {
      await failWrite(e);
    }
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') save();
    if (e.key === 'Escape') {
      saved = true;
      state.editing = '';
      render();
    }
  });
  input.addEventListener('blur', save, { once: true });
  setTimeout(() => input.focus(), 0);
  return [
    input,
    h(
      'datalist',
      { id },
      [...r.pool, ...r.manual].map((p) => h('option', { value: p })),
    ),
  ];
}

async function failWrite(e: unknown) {
  if (e instanceof ApiError && e.status === 409) {
    await tell(e.message);
    await loadYear();
  } else await tell((e as Error).message);
  render();
}

// ---------- 報告 ----------
function reportView(rep: Report) {
  return h(
    'div',
    { class: 'report' },
    h(
      'p',
      { class: rep.hardFails ? 'bad' : 'good' },
      rep.hardFails
        ? `❌ 有 ${rep.hardFails} 條「一定要」的規則沒做到`
        : '✅「一定要」的規則全部做到',
      rep.softFails ? `；⚠️ 有 ${rep.softFails} 條「盡量」的沒做到` : '；「盡量」的也都做到',
      rep.general.length ? `；另外有 ${rep.general.length} 個要注意的地方` : '',
    ),
    h(
      'ul',
      { class: 'rules' },
      rep.results.map((r) =>
        h(
          'li',
          { class: r.icon === '❌' ? 'bad' : r.icon === '⚠️' ? 'warn' : '' },
          h(
            'details',
            { open: r.icon === '❌' ? true : undefined },
            h(
              'summary',
              {},
              `${r.icon} 【${r.rule.id}】${r.hard ? '' : '（盡量）'}${r.rule.text || r.rule.type}`,
            ),
            r.problems.length || r.info.length
              ? h(
                  'ul',
                  {},
                  r.problems.map((p) => h('li', {}, p)),
                  r.info.map((i) => h('li', { class: 'muted' }, i)),
                )
              : null,
          ),
        ),
      ),
    ),
    rep.general.length || rep.warnings.length
      ? [
          h('h3', {}, '其他要注意的'),
          h(
            'ul',
            {},
            [...rep.warnings, ...rep.general].map((g) => h('li', {}, g)),
          ),
        ]
      : null,
    h(
      'details',
      {},
      h('summary', {}, '每人每季服事次數'),
      h(
        'div',
        { class: 'grid-wrap' },
        h(
          'table',
          { class: 'stats' },
          h(
            'tr',
            {},
            h('th', {}, '姓名'),
            rep.quarters.map((q) => h('th', {}, q)),
            h('th', {}, '合計'),
          ),
          rep.stats.map((s) =>
            h(
              'tr',
              {},
              h('td', {}, s.name),
              rep.quarters.map((q) => h('td', {}, s.byQuarter[q])),
              h('td', {}, s.total),
            ),
          ),
        ),
      ),
    ),
    h(
      'button',
      {
        class: 'ghost',
        onclick: () => download(`${state.year}服事表報告.md`, rep.markdown, 'text/markdown'),
      },
      '下載報告（Markdown）',
    ),
  );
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

// ---------- 匯出 ----------
function quarterRows(q: number): string[][] {
  const prep = state.prep!;
  const svcs = servicesIn(q);
  const roles = [...prep.cfg.roles.keys()].filter((r) => svcs.some((s) => s.roles.includes(r)));
  return [
    ['日期', ...svcs.map((s) => label(s.date))],
    ['行事曆', ...svcs.map((s) => (s.extra ? s.name : s.tags.join('／')))],
    ...roles.map((r) => [
      r,
      ...svcs.map((s) => (s.roles.includes(r) ? namesAt(state.table, s.date, r).join('、') : '')),
    ]),
  ];
}

function exportCsv(q: number) {
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
  const text = quarterRows(q)
    .map((r) => r.map(esc).join(','))
    .join('\r\n');
  download(`${state.year}服事表_Q${q}.csv`, '﻿' + text, 'text/csv'); // BOM：Excel 才認得中文
}

async function exportXlsx() {
  const sheets = [1, 2, 3, 4].map((q) => {
    const rows = quarterRows(q);
    return {
      sheet: `Q${q}`,
      data: rows.map((r, i) =>
        r.map((v, j) => ({
          value: v,
          fontWeight: i < 2 || j === 0 ? ('bold' as const) : undefined,
          wrap: true,
        })),
      ),
      columns: [{ width: 10 }, ...rows[0].slice(1).map(() => ({ width: 9 }))],
      stickyRowsCount: 2,
      stickyColumnsCount: 1,
    };
  });
  const blob = await writeXlsxFile(sheets).toBlob();
  download(`${state.year}服事表.xlsx`, blob, blob.type);
}

// ---------- Google 行事曆 ----------
async function syncCalendarNow() {
  const msg =
    '要用教會帳號把今天以後的服事送到 Google 行事曆嗎？\n' +
    '新排到的同工會收到邀請，有改動的會收到更新通知，被拿掉的會收到取消通知；沒改的不會再寄。';
  if (!(await ask(msg))) return;
  state.calendarBusy = true;
  render();
  try {
    state.calendar = await api('POST', `/years/${state.year}/calendar/sync`);
    setFlash(
      state.calendar?.error
        ? `發送失敗：${state.calendar.error}`
        : `已發送到 Google 行事曆：${state.calendar?.summary ?? ''}`,
    );
  } catch (e) {
    tell((e as Error).message);
  }
  state.calendarBusy = false;
  render();
}

function calendarBar() {
  const cal = state.calendar;
  if (!cal?.enabled) return null;
  const status = cal.error
    ? `上次發送失敗：${cal.error}`
    : cal.syncedAt
      ? `上次發送 ${fmtTime(cal.syncedAt)}（${cal.summary}${cal.pending ? `，還有 ${cal.pending} 場沒送完，請再按一次` : ''}）`
      : '還沒發送過';
  return h(
    'div',
    {},
    h(
      'p',
      { class: cal.error || cal.pending ? 'warn' : 'muted' },
      `服事邀請（${cal.account}）：排好後按一次就會寄給同工。${status} `,
      h(
        'button',
        { class: 'ghost', onclick: syncCalendarNow, disabled: state.calendarBusy || undefined },
        state.calendarBusy ? '發送中…' : '發送到行事曆',
      ),
    ),
    cal.missing.length
      ? h(
          'p',
          { class: 'warn' },
          `這些名字對不到會員 email，不會收到邀請：${cal.missing.join('、')}`,
        )
      : null,
  );
}

// ---------- 匯入 ----------
async function readImportFile(file: File): Promise<Grid[]> {
  if (/\.csv$/i.test(file.name) || file.type === 'text/csv') return [parseCsv(await file.text())];
  const sheets = await readExcelFile(file);
  return sheets.map((x) => x.data as Grid);
}

function pickImportFile() {
  const input = h('input', {
    type: 'file',
    accept: '.xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  }) as HTMLInputElement;
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const grids = await readImportFile(file);
      state.importing = {
        name: file.name,
        grids,
        clearBlanks: false,
        diff: diffImport(grids, state.prep!, state.table),
      };
    } catch (e) {
      tell(`讀不懂這個檔案：${(e as Error).message}`);
      state.importing = null;
    }
    render();
  });
  input.click();
}

function rediffImport() {
  const imp = state.importing!;
  imp.diff = diffImport(imp.grids, state.prep!, state.table, { clearBlanks: imp.clearBlanks });
}

async function submitImport() {
  const imp = state.importing!;
  const { changes } = imp.diff;
  if (!changes.length) return;
  if (changes.length > 2000) return tell('一次最多匯入 2000 格，請分季匯入。');
  try {
    await api('PATCH', `/years/${state.year}/cells`, {
      changes: changes.map((c) => ({ date: c.date, role: c.role, names: c.to, expect: c.from })),
      summary: `匯入 ${changes.length} 格（${imp.name}）`.slice(0, 200),
    });
    state.importing = null;
    await loadYear();
    state.checkReport = null;
    setFlash(`已匯入 ${changes.length} 格`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) {
      tell(`${e.message}\n\n已經重新載入，請再確認一次預覽。`);
      await loadYear();
      rediffImport();
      render();
    } else await failWrite(e);
  }
}

function importPanel() {
  const imp = state.importing;
  if (!imp) return null;
  const d = imp.diff;
  const shown = d.changes.slice(0, 300);
  const notes: Array<[string, string[]]> = [
    ['設定檔指定的格子（灰色）不會被匯入蓋掉，要改請到「設定」', d.skippedFixed],
    ['不是這一年的聚會日期，略過', d.unknownDates],
    ['設定裡沒有這些崗位，略過', d.unknownRoles],
    ['那天沒有這個崗位，略過', d.notACell],
    ['不在任何崗位的人員名單裡（照樣寫入，請確認沒打錯）', d.unknownNames],
  ];
  return h(
    'div',
    { class: 'panel' },
    h('h3', {}, `匯入預覽：${imp.name}`),
    h(
      'p',
      { class: d.changes.length ? '' : 'muted' },
      d.changes.length
        ? `會改 ${d.changes.length} 格。確認後才會寫入，並記一筆變更紀錄。`
        : '檔案裡的內容跟目前的服事表一樣，沒有要改的格子。',
    ),
    h(
      'label',
      {},
      h('input', {
        type: 'checkbox',
        checked: imp.clearBlanks || undefined,
        onchange: (e: Event) => {
          imp.clearBlanks = (e.target as HTMLInputElement).checked;
          rediffImport();
          render();
        },
      }),
      ' 檔案裡空白的格子也清空（預設不動）',
    ),
    notes
      .filter(([, list]) => list.length)
      .map(([title, list]) =>
        h(
          'p',
          { class: 'warn' },
          `${title}：${list.slice(0, 10).join('、')}${list.length > 10 ? ` 等 ${list.length} 項` : ''}`,
        ),
      ),
    shown.length
      ? h(
          'div',
          { class: 'table-wrap' },
          h(
            'table',
            { class: 'list' },
            h(
              'tr',
              {},
              h('th', {}, '日期'),
              h('th', {}, '崗位'),
              h('th', {}, '原本'),
              h('th', {}, '改成'),
            ),
            shown.map((c) =>
              h(
                'tr',
                {},
                h('td', { class: 'nowrap' }, label(c.date)),
                h('td', { class: 'nowrap' }, c.role),
                h('td', {}, c.from.join('、') || '空白'),
                h('td', {}, c.to.join('、') || '空白'),
              ),
            ),
          ),
        )
      : null,
    d.changes.length > shown.length
      ? h('p', { class: 'muted' }, `只列出前 ${shown.length} 格。`)
      : null,
    h(
      'div',
      { class: 'form-actions' },
      h(
        'button',
        { class: 'primary', onclick: submitImport, disabled: !d.changes.length || undefined },
        `寫入 ${d.changes.length} 格`,
      ),
      h(
        'button',
        {
          onclick: () => {
            state.importing = null;
            render();
          },
        },
        '取消',
      ),
    ),
  );
}

// ---------- 排班 ----------
function runWorker(
  model: LinearModel,
  timeLimit: number,
  onUpdate: () => void,
): Promise<{
  status: string;
  values: Float64Array | null;
  objective: number | null;
  stopped: boolean;
}> {
  return new Promise((resolve) => {
    const w = new Worker('/schedules/assets/solver.js', { type: 'module' });
    let last: Float64Array | null = null;
    let lastObj: number | null = null;
    const t0 = performance.now();
    const tick = setInterval(() => {
      state.solve.seconds = (performance.now() - t0) / 1000;
      onUpdate();
    }, 500);
    const done = (r: {
      status: string;
      values: Float64Array | null;
      objective: number | null;
      stopped: boolean;
    }) => {
      clearInterval(tick);
      w.terminate();
      state.stop = null;
      resolve(r);
    };
    state.stop = () =>
      done({ status: last ? 'feasible' : 'none', values: last, objective: lastObj, stopped: true });
    w.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'improving') {
        last = m.values;
        lastObj = m.objective;
        state.solve.found++;
        state.solve.best = m.objective;
        if (m.progress.bound !== null) state.solve.bound = Math.round(m.progress.bound);
      } else if (m.type === 'progress') {
        if (m.progress.bound !== null) state.solve.bound = Math.round(m.progress.bound);
        if (m.progress.best !== null) state.solve.best = Math.round(m.progress.best);
      } else if (m.type === 'done') {
        done({ ...m.outcome, stopped: false });
      } else if (m.type === 'error') {
        state.solve.error = `求解器出錯：${m.message}`;
        done({ status: 'none', values: null, objective: null, stopped: false });
      }
      onUpdate();
    };
    w.onerror = (e) => {
      state.solve.error = `求解器載入失敗：${e.message}`;
      done({ status: 'none', values: null, objective: null, stopped: false });
    };
    w.postMessage({ model, timeLimit });
  });
}

async function startSolve() {
  const prep = state.prep!;
  const f = state.solveForm;
  let job: SolveJob;
  try {
    const range = solveRange();
    if (range.from && range.to && range.from > range.to)
      throw new Error('開始日期要在結束日期之前');
    job = prepareSolve(prep, state.table, { roles: f.roles, keep: f.keep, range });
  } catch (e) {
    return tell((e as Error).message);
  }
  const snapshot: Table = new Map(state.table);
  state.solve = { running: true, phase: '排班中', seconds: 0, best: null, bound: null, found: 0 };
  render();
  const update = () => updateSolvePanel();
  let why = '';
  for (const relaxed of [false, true]) {
    state.solve.phase = relaxed ? '「一定要」的規則互相衝突，改成盡量做到，重新排班中' : '排班中';
    state.solve.best = null;
    state.solve.bound = null;
    const model = modelFor(prep, job, relaxed);
    const r = await runWorker(model, f.time, update);
    if (state.solve.error) break;
    if (r.values) {
      const quality =
        r.status === 'optimal'
          ? '最佳解'
          : r.stopped
            ? `按停止時最好的解（${state.solve.seconds.toFixed(0)} 秒）`
            : `${f.time} 秒內找到的可行解`;
      const message = why + quality;
      const header =
        `# ${state.year} 服事表排班結果\n\n- 這次排的崗位：${job.solveRoles.join('、')}\n- 這次排的日期：${rangeText(job.range)}（範圍外的格子照表上保留）\n- 保留表上已填的：${job.keepRoles.join('、')}\n- 結果：${message}` +
        (relaxed ? '；**有「一定要」的規則做不到，見下方 ❌**' : '') +
        '\n';
      const { assignment, report } = finishSolve(prep, job, model, r.values, header);
      const proposal = assignmentToTable(prep, assignment);
      const changes = [];
      for (const [, cell] of job.cells) {
        if (cell.locked !== null) continue;
        const k = cellKey(cell.service.date, cell.role);
        const to = proposal.get(k) ?? [];
        const from = snapshot.get(k) ?? [];
        if (!sameNames(to, from))
          changes.push({ date: cell.service.date, role: cell.role, names: to, expect: from });
      }
      state.solve = {
        ...state.solve,
        running: false,
        result: { job, report, message, relaxed, proposal, snapshot, changes },
      };
      return render();
    }
    if (r.stopped) {
      state.solve = {
        ...state.solve,
        running: false,
        error: '還沒找到任何解就停止了，請給它多一點時間',
      };
      return render();
    }
    if (r.status !== 'infeasible') {
      why = `${f.time} 秒內找不到全部做到的排法，改成盡量做到；`;
    } else why = '「一定要」的規則互相衝突，改成盡量做到；';
  }
  state.solve = {
    ...state.solve,
    running: false,
    error: state.solve.error ?? '排不出來，請看設定和警告訊息',
  };
  render();
}

async function writeBack() {
  const r = state.solve.result!;
  if (!r.changes.length) return tell('跟表上一樣，沒有要寫的');
  const hard = r.report.hardFails;
  if (
    !(await ask(
      `要把 ${r.changes.length} 格寫進 ${state.year} 年的服事表嗎？${hard ? `\n\n注意：還有 ${hard} 條「一定要」的規則沒做到。` : ''}`,
      { ok: '寫進服事表' },
    ))
  )
    return;
  try {
    await api('PATCH', `/years/${state.year}/cells`, {
      changes: r.changes,
      action: 'solve',
      report: r.report.markdown,
      summary: `排班寫回 ${r.changes.length} 格（${rangeText(r.job.range)}；${r.job.solveRoles.join('、')}）：${r.message}`,
    });
    await loadYear();
    state.solve = { running: false, phase: '', seconds: 0, best: null, bound: null, found: 0 };
    state.view = 'table';
    location.hash = 'table';
    setFlash(`已寫回 ${r.changes.length} 格`);
  } catch (e) {
    await failWrite(e);
  }
}

function updateSolvePanel() {
  const el = document.getElementById('solve-progress');
  if (el) el.replaceWith(solveProgress());
}

/** 分數裡每一格空著扣 100,000，比「盡量」的規則重很多；先講還有幾格空著，比較好懂 */
function scoreText(s: SolveState) {
  if (!s.found || s.best === null) return '還在找第一個排法…';
  const empty = Math.floor(s.best / W_UNFILLED);
  const rest = s.best % W_UNFILLED;
  const head = `已找到 ${s.found} 個越來越好的排法。`;
  if (empty > 0) return head + `目前還有 ${empty} 格沒排到人，繼續找。`;
  return (
    head +
    `每一格都排到人了；「盡量」的規則扣分 ${rest}` +
    (s.bound !== null ? `（理論上最少 ${Math.max(0, s.bound)}）` : '') +
    '，越低越好。'
  );
}

function solveProgress() {
  const s = state.solve;
  return h(
    'div',
    { id: 'solve-progress', class: 'panel' },
    h(
      'p',
      {},
      h('span', { class: 'spinner' }),
      ` ${s.phase}…已經 ${s.seconds.toFixed(0)} 秒（最多 ${state.solveForm.time} 秒）`,
    ),
    h('progress', { max: state.solveForm.time, value: Math.min(s.seconds, state.solveForm.time) }),
    h('p', { class: 'muted' }, scoreText(s)),
    h(
      'button',
      { onclick: () => state.stop?.(), disabled: !s.found || undefined },
      '停止，用目前最好的結果',
    ),
  );
}

// ---------- 各頁 ----------
function viewTable() {
  const q = state.quarter;
  const orphan = orphanCells(state.prep!, state.table);
  return [
    h(
      'div',
      { class: 'toolbar' },
      quarterTabs(),
      h('span', { class: 'spacer' }),
      h('button', { class: 'ghost', onclick: () => exportCsv(q) }, `匯出 CSV（Q${q}）`),
      h('button', { class: 'ghost', onclick: () => exportXlsx() }, '匯出 Excel（全年）'),
      h('button', { class: 'ghost', onclick: pickImportFile }, '匯入 Excel／CSV'),
    ),
    calendarBar(),
    importPanel(),
    h(
      'p',
      { class: 'muted' },
      '點格子可以直接改，存檔後記在變更紀錄。灰色是指定格子（例如領唱），要改請到「設定 → 指定格子」。要整批改，可以先匯出 Excel，改好再匯入。',
    ),
    grid({ q, table: state.table, editable: true }),
    orphan.length
      ? h(
          'p',
          { class: 'warn' },
          `表上有 ${orphan.length} 格的日期或崗位已經不在設定裡：${orphan.slice(0, 5).join('、')}…`,
        )
      : null,
  ];
}

function quarterTabs(onChange?: () => void) {
  return h(
    'div',
    { class: 'tabs' },
    [1, 2, 3, 4].map((q) =>
      h(
        'button',
        {
          class: q === state.quarter ? 'on' : '',
          onclick: () => {
            state.quarter = q;
            onChange?.();
            render();
          },
        },
        `Q${q}`,
      ),
    ),
  );
}

function viewSolve() {
  const prep = state.prep!;
  const f = state.solveForm;
  const s = state.solve;
  const roles = [...prep.cfg.roles.values()].filter((r) => !r.input);
  const toggle = (list: string[], v: string) =>
    list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
  const form = h(
    'div',
    { class: 'panel' },
    h('h3', {}, '這次要排哪些崗位'),
    h(
      'div',
      { class: 'checks' },
      roles.map((r) =>
        h(
          'label',
          {},
          h('input', {
            type: 'checkbox',
            checked: f.roles.includes(r.name),
            disabled: s.running || undefined,
            onchange: () => {
              f.roles = toggle(f.roles, r.name);
              render();
            },
          }),
          r.name,
        ),
      ),
    ),
    h('h3', {}, '排哪段時間'),
    h(
      'div',
      { class: 'checks' },
      (Object.keys(SCOPE_NAME) as SolveScope[]).map((k) =>
        h(
          'label',
          {},
          h('input', {
            type: 'radio',
            name: 'solve-scope',
            checked: f.scope === k,
            disabled: s.running || undefined,
            onchange: () => {
              f.scope = k;
              render();
            },
          }),
          SCOPE_NAME[k],
        ),
      ),
    ),
    f.scope === 'custom'
      ? h(
          'div',
          { class: 'checks' },
          h(
            'label',
            {},
            '從 ',
            h('input', {
              type: 'date',
              value: f.from,
              min: `${state.year}-01-01`,
              max: `${state.year}-12-31`,
              disabled: s.running || undefined,
              onchange: (e: Event) => {
                f.from = (e.target as HTMLInputElement).value;
              },
            }),
          ),
          h(
            'label',
            {},
            '到 ',
            h('input', {
              type: 'date',
              value: f.to,
              min: `${state.year}-01-01`,
              max: `${state.year}-12-31`,
              disabled: s.running || undefined,
              onchange: (e: Event) => {
                f.to = (e.target as HTMLInputElement).value;
              },
            }),
          ),
        )
      : null,
    h(
      'p',
      { class: 'muted' },
      '範圍外的格子不會動，而且照樣算進每季次數、不連續等規則。例如只排第一季，第二到四季維持原樣。',
    ),
    h('h3', {}, '範圍內表上已經填好的要不要保留'),
    h(
      'p',
      { class: 'muted' },
      '勾了就不動範圍內已填的格子，只排空格；沒勾的會在範圍內重排。手填崗位（領唱等）和這次不排的崗位一定保留。',
    ),
    h(
      'div',
      { class: 'checks' },
      f.roles.map((r) =>
        h(
          'label',
          {},
          h('input', {
            type: 'checkbox',
            checked: f.keep.includes(r),
            disabled: s.running || undefined,
            onchange: () => {
              f.keep = toggle(f.keep, r);
              render();
            },
          }),
          r,
        ),
      ),
    ),
    h('h3', {}, '最多算多久'),
    h(
      'select',
      {
        disabled: s.running || undefined,
        onchange: (e: Event) => {
          f.time = Number((e.target as HTMLSelectElement).value);
        },
      },
      [30, 60, 120, 300].map((t) =>
        h('option', { value: t, selected: f.time === t || undefined }, `${t} 秒`),
      ),
    ),
    h(
      'p',
      { class: 'muted' },
      '排班在你的瀏覽器裡算，不會上傳。一整年大約一分鐘；比較舊的電腦或手機會慢一點，可以隨時按停止。',
    ),
    h(
      'button',
      {
        class: 'primary',
        disabled: s.running || !f.roles.length || undefined,
        onclick: startSolve,
      },
      s.running ? '排班中…' : '開始排班',
    ),
  );
  const out: Child[] = [form];
  if (s.running) out.push(solveProgress());
  if (s.error) out.push(h('p', { class: 'bad' }, s.error));
  if (s.result) {
    const r = s.result;
    const diff = new Map(
      r.changes.map((c) => [cellKey(c.date, c.role), { from: c.expect, to: c.names }]),
    );
    const merged: Table = new Map(r.snapshot);
    for (const c of r.changes) merged.set(cellKey(c.date, c.role), c.names);
    out.push(
      h(
        'div',
        { class: 'panel' },
        h('h2', {}, '排班結果（還沒寫進服事表）'),
        h(
          'p',
          {},
          r.message,
          r.relaxed ? h('strong', { class: 'bad' }, '；有「一定要」的規則做不到，見下方 ❌') : null,
        ),
        h('p', {}, `跟表上比，有 ${r.changes.length} 格不一樣（黃色）。`),
        h(
          'div',
          { class: 'toolbar' },
          quarterTabs(),
          h('span', { class: 'spacer' }),
          h(
            'button',
            { class: 'primary', disabled: !r.changes.length || undefined, onclick: writeBack },
            `寫進服事表（${r.changes.length} 格）`,
          ),
          h(
            'button',
            {
              class: 'ghost',
              onclick: () => {
                state.solve = {
                  running: false,
                  phase: '',
                  seconds: 0,
                  best: null,
                  bound: null,
                  found: 0,
                };
                render();
              },
            },
            '不要這個結果',
          ),
        ),
        grid({ q: state.quarter, table: merged, diff }),
        h('h3', {}, '逐條檢查'),
        reportView(r.report),
      ),
    );
  }
  return out;
}

function viewCheck() {
  if (!state.checkReport)
    state.checkReport = check(
      state.prep!,
      state.table,
      `# ${state.year} 服事表檢查（表上現在的內容）\n`,
    );
  return [
    h(
      'p',
      { class: 'muted' },
      '逐條檢查表上現在的內容（不管是程式排的還是人手改的）。檢查的程式跟排班的程式是分開寫的，才抓得到排班的錯。',
    ),
    reportView(state.checkReport),
  ];
}

// ---------- 設定（表單） ----------
// 每一區各自一份草稿：改欄位不重畫整頁，新增／刪除列只重畫這一區，按「儲存」才送出。
type FieldKind = 'text' | 'list' | 'date' | 'number' | 'check' | 'select' | 'textarea' | 'yaml';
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
                  'label',
                  { class: `cfg-field cfg-${f.kind}${f.wide ? ' wide' : ''}` },
                  h('span', { class: 'cfg-label' }, f.label),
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
      '任何人都可以用中文提出。提出後會先列為「待處理」，不影響排班；管理員（或請 AI）把它寫成程式看得懂的寫法、改成「生效」後才會用在排班。',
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

const RULE_TYPE_NAME: Record<string, string> = {
  note: '備註（不影響排班）',
  when: 'when：某條件時一定要／不能排誰',
  count: 'count：某人／群組的次數上下限',
  pair_count: 'pair_count：兩人搭配的次數',
  same_week_once: 'same_week_once：同一週不重複服事',
  no_consecutive: 'no_consecutive：不連續兩週同崗位',
  balance_role: 'balance_role：同崗位次數平均',
  balance_person: 'balance_person：每人各季次數平均',
  max_load: 'max_load：服事不集中在少數人',
};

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
      '設定分成下面幾區，每區改完按該區的「儲存」。排班者可以改「不能服事」「行事曆」「指定格子」；其他區只有管理員可以改。',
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
      intro: admin
        ? '「中文說明」是給人看的；排班程式只看「種類」和「寫法」。待處理的規則請寫好寫法、把狀態改成「生效」再儲存。看不懂寫法可以把中文說明交給 AI 翻。'
        : '排班會照「生效」的規則排。想新增規則，請用上面的「提出新規則」。',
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
          key: 'type',
          label: '種類',
          kind: 'select',
          options: () => Object.entries(RULE_TYPE_NAME),
        },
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
        {
          key: 'params',
          label: '寫法',
          kind: 'yaml',
          wide: true,
          placeholder: '例如：\nif: {event: 聖餐}\nforbid: [{role: "*", person: 胡庭瑞}]',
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
  const email = h('input', {
    type: 'email',
    placeholder: 'Google 帳號的 email',
    required: true,
  }) as HTMLInputElement;
  const name = h('input', { placeholder: '名字（可不填）' }) as HTMLInputElement;
  const role = h(
    'select',
    {},
    h('option', { value: 'scheduler' }, '排班者'),
    h('option', { value: 'admin' }, '管理員'),
  ) as HTMLSelectElement;
  const invite = async (e: Event) => {
    e.preventDefault();
    try {
      await api('POST', '/members', { email: email.value, name: name.value, role: role.value });
      state.members = await api('GET', '/members');
      setFlash(`已邀請 ${email.value}`);
    } catch (err) {
      tell((err as Error).message);
    }
  };
  return [
    h(
      'p',
      { class: 'muted' },
      '這裡管理排服事表的權限（網站最高管理員自動具備管理員權限）。排班者可以改服事表、寫回排班結果；管理員另外可以改設定和管理成員。被邀請的人用教會官網的 Google 或 LINE 帳號登入就能使用。',
    ),
    h(
      'form',
      { class: 'toolbar', onsubmit: invite },
      email,
      name,
      role,
      h('button', { class: 'primary', type: 'submit' }, '邀請'),
    ),
    h(
      'div',
      { class: 'table-wrap' },
      h(
        'table',
        { class: 'list' },
        h(
          'tr',
          {},
          h('th', {}, 'email'),
          h('th', {}, '名字'),
          h('th', {}, '角色'),
          h('th', {}, '邀請人'),
          h('th', {}, ''),
        ),
        state.members.map((m) =>
          h(
            'tr',
            {},
            h('td', {}, m.email),
            h('td', {}, m.name),
            h('td', {}, ROLE_NAME[m.role as 'admin'] ?? m.role),
            h('td', {}, m.invited_by ?? ''),
            h(
              'td',
              {},
              m.email === state.me!.email
                ? h('span', { class: 'muted' }, '你')
                : h(
                    'button',
                    {
                      class: 'ghost',
                      onclick: async () => {
                        if (!(await ask(`要移除 ${m.email} 嗎？`, { ok: '移除' }))) return;
                        try {
                          await api('DELETE', `/members/${encodeURIComponent(m.email)}`);
                          state.members = await api('GET', '/members');
                          render();
                        } catch (err) {
                          tell((err as Error).message);
                        }
                      },
                    },
                    '移除',
                  ),
            ),
          ),
        ),
      ),
    ),
  ];
}

function viewChanges() {
  return h(
    'div',
    { class: 'table-wrap' },
    h(
      'table',
      { class: 'list' },
      h('tr', {}, h('th', {}, '時間'), h('th', {}, '誰'), h('th', {}, '做了什麼')),
      state.changes.map((c) =>
        h(
          'tr',
          {},
          h('td', { class: 'nowrap' }, fmtTime(c.at)),
          h('td', {}, c.who),
          h(
            'td',
            {},
            c.detail
              ? h('details', {}, h('summary', {}, c.summary), h('pre', {}, prettyDetail(c)))
              : c.summary,
          ),
        ),
      ),
    ),
  );
}

function prettyDetail(c: { action: string; detail: string }) {
  if (c.action !== 'cells') return c.detail;
  try {
    return (
      JSON.parse(c.detail) as Array<{ date: string; role: string; from: string[]; to: string[] }>
    )
      .map(
        (x) =>
          `${label(x.date)} ${x.role}：${x.from.join('、') || '空白'} → ${x.to.join('、') || '空白'}`,
      )
      .join('\n');
  } catch {
    return c.detail;
  }
}

/** 建立年度時預設的年份：明年；明年已經有了就用今年（例如年底補排今年的年末禱告會）；都有了就接在最後一年後面。 */
function defaultNewYear() {
  const have = new Set(state.years.map((y) => y.year));
  const thisYear = new Date().getFullYear();
  if (!have.has(thisYear + 1)) return thisYear + 1;
  if (!have.has(thisYear)) return thisYear;
  return Math.max(...have) + 1;
}

function viewNewYear() {
  const year = h('input', {
    id: 'new-year-input',
    class: 'field-year',
    type: 'number',
    value: defaultNewYear(),
  }) as HTMLInputElement;
  const ta = h('textarea', {
    id: 'new-year-yaml',
    rows: 14,
    placeholder: '貼上該年度的設定檔（YAML）',
    spellcheck: 'false',
  }) as HTMLTextAreaElement;
  return h(
    'div',
    { class: 'panel' },
    h('h2', {}, '建立新的一年'),
    state.me?.role !== 'admin'
      ? h('p', { class: 'muted' }, '還沒有任何一年的資料，請教會管理員建立。')
      : h(
          'div',
          { class: 'form-stack' },
          h(
            'div',
            { class: 'field-group' },
            h('label', { class: 'field-label', for: 'new-year-input' }, '年份'),
            year,
          ),
          h(
            'div',
            { class: 'field-group' },
            h('label', { class: 'field-label', for: 'new-year-yaml' }, '設定檔（YAML）'),
            h(
              'p',
              { class: 'muted' },
              '貼上包含人員、崗位、規則與聚會日期的 YAML 設定檔，建立後就能開始排班與編輯。',
            ),
            state.data?.yaml
              ? h(
                  'button',
                  {
                    type: 'button',
                    onclick: () => {
                      // 指定格子是那一年的日期，不帶到新的一年
                      const c = state.data!.config;
                      ta.value = yamlForYear(c ? toYaml(c) : state.data!.yaml, Number(year.value));
                    },
                  },
                  `複製 ${state.year} 年的設定`,
                )
              : null,
            ta,
          ),
          h(
            'div',
            { class: 'form-actions' },
            h(
              'button',
              {
                class: 'primary',
                onclick: async () => {
                  try {
                    await api('POST', '/years', { year: Number(year.value), yaml: ta.value });
                    location.search = `?year=${year.value}`;
                  } catch (e) {
                    tell((e as Error).message);
                  }
                },
              },
              '建立年度',
            ),
          ),
        ),
  );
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
