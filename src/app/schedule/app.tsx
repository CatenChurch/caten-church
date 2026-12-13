/** @jsxImportSource hono/jsx/dom */
// 排服事表工作台根元件（Composition Root）：組裝 API Client、主題切換、年度載入與各分頁元件。
import { render, useEffect, useMemo, useState } from 'hono/jsx/dom';
import type { CalendarStatus, Me, YearData, YearSummary } from '../../schedule/api-types';
import type { Table } from '../../schedule/cells';
import { cellKey } from '../../schedule/config';
import { type Prepared, check } from '../../schedule/pipeline';
import {
  type ScopeSelection,
  defaultCheckScope,
  rangeText,
  scopeRange,
} from '../../schedule/range';
import { prepareForm } from '../../schedule/sheet';
import {
  ApiContext,
  ApiError,
  ErrorHandlerContext,
  type ScheduleApi,
  defaultApi,
  errorMessage,
} from './api';
import { tell } from './dialog';
import { onValue } from './dom';
import { type ThemePref, getPref, setPref } from './theme';
import { Changes } from './views/changes';
import { ConfigView } from './views/config';
import { Members } from './views/members';
import { NewYear } from './views/new-year';
import { CheckView } from './views/report';
import {
  type SolveForm,
  type SolveRunner,
  type SolveState,
  SolveView,
  defaultSolveForm,
} from './views/solve';
import { TableView } from './views/table';

type ViewId = 'table' | 'solve' | 'check' | 'config' | 'changes' | 'members' | 'newyear';

const VIEWS: ReadonlyArray<readonly [ViewId, string]> = [
  ['table', '服事表'],
  ['solve', '排班'],
  ['check', '檢查'],
  ['config', '設定'],
  ['changes', '變更紀錄'],
  ['members', '成員'],
  ['newyear', '＋ 新年度'],
];

const ADMIN_VIEWS: ReadonlySet<ViewId> = new Set(['members', 'newyear']);
const ROLE_NAME: Record<Me['role'], string> = { admin: '管理員', scheduler: '排班者' };

function parseView(raw: string): ViewId {
  for (const [id] of VIEWS) if (id === raw) return id;
  return 'table';
}

function isThemePref(v: string): v is ThemePref {
  return v === 'auto' || v === 'light' || v === 'dark';
}

function downloadFile(name: string, content: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 1000);
}

function ThemePicker() {
  const [pref, setLocalPref] = useState<ThemePref>(() => getPref());
  const opts: ReadonlyArray<readonly [ThemePref, string]> = [
    ['auto', '🌓 跟系統設定'],
    ['light', '☀️ 淺色'],
    ['dark', '🌙 深色'],
  ];
  return (
    <label class="theme" title="畫面顏色">
      <select
        aria-label="畫面顏色"
        value={pref}
        onChange={onValue((v) => {
          if (isThemePref(v)) {
            setLocalPref(v);
            setPref(v);
          }
        })}
      >
        {opts.map(([v, t]) => (
          <option key={v} value={v} selected={pref === v}>
            {t}
          </option>
        ))}
      </select>
    </label>
  );
}

function WorkbenchHeader({ me, years, year }: { me: Me; years: YearSummary[]; year: number }) {
  return (
    <header class="wb-header">
      <div class="wb-brand">
        <h1>茄典教會服事表</h1>
        {years.length > 1 ? (
          <select
            aria-label="切換年份"
            value={String(year)}
            onChange={onValue((v) => {
              location.search = `?year=${v}`;
            })}
          >
            {years.map((y) => (
              <option key={y.year} value={y.year} selected={y.year === year}>
                {y.year} 年
              </option>
            ))}
          </select>
        ) : year ? (
          <span class="wb-year-badge">{year} 年</span>
        ) : null}
      </div>
      <div class="wb-controls">
        <a href="/schedules" class="wb-nav-link">
          公開服事表
        </a>
        <a href="/" class="wb-nav-link">
          回官網
        </a>
        <ThemePicker />
        <span class="wb-user">
          {me.name || me.email} · {ROLE_NAME[me.role]}
        </span>
      </div>
    </header>
  );
}

function EmptyYearView({
  me,
  years,
  view,
  flash,
  onGo,
  onFlash,
}: {
  me: Me;
  years: YearSummary[];
  view: ViewId;
  flash: string;
  onGo: (next: ViewId) => void;
  onFlash: (msg: string) => void;
}) {
  const existingYears = years.map((y) => y.year);
  if (me.role !== 'admin') {
    return <NewYear isAdmin={false} existingYears={existingYears} copyFrom={null} />;
  }
  const activeEmpty = view === 'members' ? 'members' : 'new';
  return (
    <>
      <nav class="tabs main">
        <button
          type="button"
          class={activeEmpty === 'new' ? 'on' : ''}
          onClick={() => onGo('table')}
        >
          建立年度
        </button>
        <button
          type="button"
          class={activeEmpty === 'members' ? 'on' : ''}
          onClick={() => onGo('members')}
        >
          成員
        </button>
      </nav>
      {flash ? <p class="flash">{flash}</p> : null}
      <main>
        {activeEmpty === 'members' ? (
          <Members me={me.email} onFlash={onFlash} />
        ) : (
          <NewYear isAdmin existingYears={existingYears} copyFrom={null} />
        )}
      </main>
    </>
  );
}

interface LoadedYear {
  data: YearData;
  table: Table;
  prep: Prepared | null;
  prepError: string;
}

export interface AppProps {
  api?: ScheduleApi;
  runSolve?: SolveRunner;
}

export function mountApp(el: HTMLElement, props: AppProps = {}) {
  render(<App {...props} />, el);
}

export function App(props: AppProps) {
  const client = props.api ?? defaultApi;
  return (
    <ApiContext.Provider value={client}>
      <Workbench api={client} runSolve={props.runSolve} />
    </ApiContext.Provider>
  );
}

function Workbench({ api, runSolve }: { api: ScheduleApi; runSolve?: SolveRunner }) {
  const [fatal, setFatal] = useState('');
  const [me, setMe] = useState<Me | null>(null);
  const [years, setYears] = useState<YearSummary[]>([]);
  const [year, setYear] = useState(0);
  const [loaded, setLoaded] = useState<LoadedYear | null>(null);
  const [calendar, setCalendar] = useState<CalendarStatus | null>(null);
  const [view, setView] = useState<ViewId>(() => parseView(location.hash.slice(1)));
  const [quarter, setQuarter] = useState(1);
  const [flash, setFlash] = useState('');
  const [solveForm, setSolveForm] = useState<SolveForm | null>(null);
  const [solve, setSolve] = useState<SolveState>({ status: 'idle' });
  const [checkScope, setCheckScope] = useState<ScopeSelection | null>(null);

  const activeCheckScope = checkScope ?? defaultCheckScope(year || new Date().getFullYear());
  const checkState = useMemo(() => {
    if (view !== 'check' || !loaded?.prep) return { report: null, error: '' };
    const range = scopeRange(year, activeCheckScope);
    if (range.from && range.to && range.from > range.to) {
      return { report: null, error: '開始日期要在結束日期之前' };
    }
    return {
      report: check(
        loaded.prep,
        loaded.table,
        `# ${year} 服事表檢查（${rangeText(range)}）\n`,
        range,
      ),
      error: '',
    };
  }, [view, loaded, year, activeCheckScope]);

  const loadYearData = async (targetYear: number): Promise<Table> => {
    const data = await api.getYear(targetYear);
    const table: Table = new Map(data.cells.map((c) => [cellKey(c.date, c.role), c.names]));
    let prep: Prepared | null = null;
    let prepError = '';
    try {
      const nextPrep = prepareForm(data.config, data.cells);
      prep = nextPrep;
      setSolveForm((cur) => cur ?? defaultSolveForm(nextPrep));
      setCheckScope((cur) => cur ?? defaultCheckScope(targetYear));
    } catch (e) {
      prepError = errorMessage(e);
    }
    setLoaded({ data, table, prep, prepError });
    const cal = await api.getCalendar(targetYear).catch(() => null);
    setCalendar(cal);
    return table;
  };

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const actor = await api.getMe();
        if (!active) return;
        setMe(actor);
        const list = await api.listYears();
        if (!active) return;
        setYears(list);
        const want = Number(new URLSearchParams(location.search).get('year'));
        const picked = list.find((y) => y.year === want)?.year ?? list[0]?.year ?? 0;
        setYear(picked);
        if (picked) await loadYearData(picked);
      } catch (e) {
        if (active) setFatal(errorMessage(e));
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const onHash = () => {
      const next = parseView(location.hash.slice(1));
      setView(next);
      setFlash('');
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const go = (next: ViewId) => {
    setView(next);
    location.hash = next;
    setFlash('');
  };

  const failWrite = async (e: unknown) => {
    if (e instanceof ApiError && e.status === 409) {
      await tell(e.message);
      if (year) await loadYearData(year);
    } else {
      await tell(errorMessage(e));
    }
  };

  if (fatal) {
    return (
      <div class="panel">
        <h1>茄典教會服事表</h1>
        <p class="bad">{fatal}</p>
      </div>
    );
  }
  if (!me) return null;

  const isAdmin = me.role === 'admin';
  const visibleViews = VIEWS.filter(([id]) => !ADMIN_VIEWS.has(id) || isAdmin);
  const copyFrom =
    loaded && year
      ? {
          year,
          config: loaded.data.config,
        }
      : null;

  const header = <WorkbenchHeader me={me} years={years} year={year} />;

  if (!year) {
    return (
      <>
        {header}
        <EmptyYearView
          me={me}
          years={years}
          view={view}
          flash={flash}
          onGo={go}
          onFlash={setFlash}
        />
      </>
    );
  }

  const activeView: ViewId = visibleViews.find(([id]) => id === view)?.[0] ?? 'table';

  const renderMain = () => {
    if (!loaded) return null;
    if (activeView === 'members') return <Members me={me.email} onFlash={setFlash} />;
    if (activeView === 'changes') return <Changes year={year} />;
    if (activeView === 'newyear') {
      return (
        <NewYear isAdmin={isAdmin} existingYears={years.map((y) => y.year)} copyFrom={copyFrom} />
      );
    }
    if (activeView === 'config') {
      return (
        <ConfigView
          year={year}
          version={loaded.data.version}
          config={loaded.data.config}
          cells={loaded.data.cells}
          updatedAt={loaded.data.updatedAt}
          updatedBy={loaded.data.updatedBy}
          prepError={loaded.prepError}
          meEmail={me.email}
          isAdmin={isAdmin}
          onDownload={downloadFile}
          onSaved={async (msg) => {
            await loadYearData(year);
            setFlash(msg);
          }}
        />
      );
    }
    if (!loaded.prep) {
      return <p class="bad">設定檔有問題，先到「設定」修好：{loaded.prepError}</p>;
    }
    if (activeView === 'table') {
      return (
        <TableView
          year={year}
          quarter={quarter}
          prep={loaded.prep}
          table={loaded.table}
          calendar={calendar}
          onQuarterChange={setQuarter}
          onDownload={downloadFile}
          onFlash={setFlash}
          onCalendarChange={setCalendar}
          onCellsSaved={(updates, msg) => {
            const updated: Table = new Map(loaded.table);
            for (const u of updates) {
              if (u.next.length) updated.set(cellKey(u.date, u.role), u.next);
              else updated.delete(cellKey(u.date, u.role));
            }
            setLoaded({ ...loaded, table: updated });
            setFlash(msg);
          }}
          onReloadYear={() => loadYearData(year)}
        />
      );
    }
    if (activeView === 'solve') {
      return (
        <SolveView
          year={year}
          quarter={quarter}
          prep={loaded.prep}
          table={loaded.table}
          initialForm={solveForm ?? defaultSolveForm(loaded.prep)}
          initialSolve={solve}
          runSolve={runSolve}
          onQuarterChange={setQuarter}
          onFormChange={setSolveForm}
          onSolveChange={setSolve}
          onDownload={downloadFile}
          onWriteDone={async (count) => {
            await loadYearData(year);
            setSolve({ status: 'idle' });
            go('table');
            setFlash(`已寫回 ${count} 格`);
          }}
        />
      );
    }
    return (
      <CheckView
        year={year}
        scope={activeCheckScope}
        report={checkState.report}
        rangeError={checkState.error}
        onScopeChange={setCheckScope}
        onDownload={downloadFile}
      />
    );
  };

  return (
    <ErrorHandlerContext.Provider value={failWrite}>
      {header}
      <nav class="tabs main">
        {visibleViews.map(([id, name]) => (
          <button
            key={id}
            type="button"
            class={activeView === id ? 'on' : ''}
            onClick={() => go(id)}
          >
            {name}
          </button>
        ))}
      </nav>
      {flash ? <p class="flash">{flash}</p> : null}
      <main>{renderMain()}</main>
    </ErrorHandlerContext.Provider>
  );
}
