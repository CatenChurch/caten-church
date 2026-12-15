/** @jsxImportSource hono/jsx/dom */
// 「服事表」頁：按季檢視與點格編輯、匯出 CSV／Excel、整批匯入預覽、發送 Google 行事曆邀請。
import { useState } from 'hono/jsx/dom';
import type { CalendarStatus } from '../../../schedule/api-types';
import type { Table } from '../../../schedule/cells';
import { type Service, cellKey, label } from '../../../schedule/config';
import { type Prepared, orphanCells } from '../../../schedule/pipeline';
import { calendarLabel } from '../../../schedule/sheet';
import { ApiError, errorMessage, useApi, useErrorHandler, useRunAction } from '../api';
import { ask, tell } from '../dialog';
import { type Grid, type ImportDiff, diffImport, parseCsv } from '../importer';
import { fmtTime } from '../time';
import { QuarterTabs, ScheduleGrid, namesAt, servicesIn } from './grid';
import { type SwapTarget, buildSwapPatch } from './swap';

interface ImportState {
  name: string;
  grids: Grid[];
  clearBlanks: boolean;
  diff: ImportDiff;
}

export interface TableViewProps {
  year: number;
  quarter: number;
  prep: Prepared;
  table: Table;
  calendar: CalendarStatus | null;
  onQuarterChange: (q: number) => void;
  onDownload: (name: string, content: BlobPart, type: string) => void;
  onFlash: (msg: string) => void;
  onCalendarChange: (cal: CalendarStatus | null) => void;
  onCellsSaved: (
    updates: Array<{ date: string; role: string; next: string[] }>,
    flash: string,
  ) => void;
  onReloadYear: () => Promise<Table>;
}

function quarterRows(prep: Prepared, table: Table, q: number): string[][] {
  const svcs = servicesIn(prep, q);
  const roles = [...prep.cfg.roles.keys()].filter((r) => svcs.some((s) => s.roles.includes(r)));
  return [
    ['日期', ...svcs.map((s) => label(s.date))],
    ['行事曆', ...svcs.map((s) => calendarLabel(s, prep.cfg.events))],
    ...roles.map((r) => [
      r,
      ...svcs.map((s) => (s.roles.includes(r) ? namesAt(table, s.date, r).join('、') : '')),
    ]),
  ];
}

async function readImportFile(file: File): Promise<Grid[]> {
  if (/\.csv$/i.test(file.name) || file.type === 'text/csv') return [parseCsv(await file.text())];
  const { default: readExcelFile } = await import('read-excel-file/browser');
  const sheets = await readExcelFile(file);
  return sheets.map((x) => x.data.map((row) => [...row]));
}

interface CalendarBarProps {
  year: number;
  calendar: CalendarStatus | null;
  onCalendarChange: (cal: CalendarStatus | null) => void;
  onFlash: (msg: string) => void;
}

function CalendarBar({ year, calendar, onCalendarChange, onFlash }: CalendarBarProps) {
  const api = useApi();
  const run = useRunAction();
  const [busy, setBusy] = useState(false);
  if (!calendar?.enabled) return null;

  const status = calendar.error
    ? `上次發送失敗：${calendar.error}`
    : calendar.syncedAt
      ? `上次發送 ${fmtTime(calendar.syncedAt)}（${calendar.summary}${calendar.pending ? `，還有 ${calendar.pending} 場沒送完，請再按一次` : ''}）`
      : '還沒發送過';

  const syncNow = async () => {
    const msg =
      '要用教會帳號把今天以後的服事送到 Google 行事曆嗎？\n' +
      '新排到的同工會收到邀請，有改動的會收到更新通知，被拿掉的會收到取消通知；沒改的不會再寄。';
    if (!(await ask(msg))) return;
    setBusy(true);
    try {
      const next = await run(() => api.syncCalendar(year));
      if (!next) return;
      onCalendarChange(next);
      onFlash(
        next.error ? `發送失敗：${next.error}` : `已發送到 Google 行事曆：${next.summary ?? ''}`,
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <p class={calendar.error || calendar.pending ? 'warn' : 'muted'}>
        {`服事邀請（${calendar.account}）：排好後按一次就會寄給同工。${status} `}
        <button class="ghost" type="button" disabled={busy} onClick={() => void syncNow()}>
          {busy ? '發送中…' : '發送到行事曆'}
        </button>
      </p>
      {calendar.missing.length ? (
        <p class="warn">
          這些名字在「設定 → 人員信箱」還沒有填 Email，不會收到邀請：{calendar.missing.join('、')}
        </p>
      ) : null}
    </div>
  );
}

interface ImportPanelProps {
  imp: ImportState;
  onToggleClearBlanks: (checked: boolean) => void;
  onSubmit: () => Promise<void>;
  onCancel: () => void;
}

function ImportPanel({ imp, onToggleClearBlanks, onSubmit, onCancel }: ImportPanelProps) {
  const d = imp.diff;
  const shown = d.changes.slice(0, 300);
  const notes: Array<[string, string[]]> = [
    ['設定檔指定的格子（灰色）不會被匯入蓋掉，要改請到「設定」', d.skippedFixed],
    ['不是這一年的聚會日期，略過', d.unknownDates],
    ['設定裡沒有這些崗位，略過', d.unknownRoles],
    ['那天沒有這個崗位，略過', d.notACell],
    ['不在任何崗位的人員名單裡（照樣寫入，請確認沒打錯）', d.unknownNames],
  ];

  return (
    <div class="panel">
      <h3>匯入預覽：{imp.name}</h3>
      <p class={d.changes.length ? '' : 'muted'}>
        {d.changes.length
          ? `會改 ${d.changes.length} 格。確認後才會寫入，並記一筆變更紀錄。`
          : '檔案裡的內容跟目前的服事表一樣，沒有要改的格子。'}
      </p>
      <label>
        <input
          type="checkbox"
          checked={imp.clearBlanks}
          onChange={(e) => {
            if (e.currentTarget instanceof HTMLInputElement)
              onToggleClearBlanks(e.currentTarget.checked);
          }}
        />{' '}
        檔案裡空白的格子也清空（預設不動）
      </label>
      {notes
        .filter(([, list]) => list.length)
        .map(([title, list]) => (
          <p key={title} class="warn">
            {`${title}：${list.slice(0, 10).join('、')}${list.length > 10 ? ` 等 ${list.length} 項` : ''}`}
          </p>
        ))}
      {shown.length ? (
        <div class="table-wrap">
          <table class="list">
            <tr>
              <th>日期</th>
              <th>崗位</th>
              <th>原本</th>
              <th>改成</th>
            </tr>
            {shown.map((c) => (
              <tr key={`${c.date}|${c.role}`}>
                <td class="nowrap">{label(c.date)}</td>
                <td class="nowrap">{c.role}</td>
                <td>{c.from.join('、') || '空白'}</td>
                <td>{c.to.join('、') || '空白'}</td>
              </tr>
            ))}
          </table>
        </div>
      ) : null}
      {d.changes.length > shown.length ? <p class="muted">只列出前 {shown.length} 格。</p> : null}
      <div class="form-actions">
        <button
          class="primary"
          type="button"
          disabled={!d.changes.length}
          onClick={() => void onSubmit()}
        >
          寫入 {d.changes.length} 格
        </button>
        <button type="button" onClick={onCancel}>
          取消
        </button>
      </div>
    </div>
  );
}

export function TableView(props: TableViewProps) {
  const api = useApi();
  const run = useRunAction();
  const onError = useErrorHandler();
  const { year, prep, table } = props;
  const [quarter, setQuarter] = useState(props.quarter);
  const [calendar, setCalendar] = useState(props.calendar);
  const [imp, setImp] = useState<ImportState | null>(null);
  const [swapMode, setSwapMode] = useState(false);
  const [swapFirst, setSwapFirst] = useState<SwapTarget | null>(null);
  const [, setVersion] = useState(0);

  const toggleSwapMode = () => {
    setSwapMode((on) => {
      if (on) setSwapFirst(null);
      return !on;
    });
  };

  const exitSwapMode = () => {
    setSwapMode(false);
    setSwapFirst(null);
  };

  const changeQuarter = (q: number) => {
    setQuarter(q);
    props.onQuarterChange(q);
  };

  const exportCsv = () => {
    const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
    const text = quarterRows(prep, table, quarter)
      .map((r) => r.map(esc).join(','))
      .join('\r\n');
    props.onDownload(`${year}服事表_Q${quarter}.csv`, '﻿' + text, 'text/csv'); // BOM：Excel 才認得中文
  };

  const exportXlsx = async () => {
    await run(async () => {
      const { default: writeXlsxFile } = await import('write-excel-file/browser');
      const bold: 'bold' = 'bold';
      const sheets = [1, 2, 3, 4].map((q) => {
        const rows = quarterRows(prep, table, q);
        return {
          sheet: `Q${q}`,
          data: rows.map((r, i) =>
            r.map((v, j) => ({
              value: v,
              fontWeight: i < 2 || j === 0 ? bold : undefined,
              wrap: true,
            })),
          ),
          columns: [{ width: 10 }, ...(rows[0]?.slice(1) ?? []).map(() => ({ width: 9 }))],
          stickyRowsCount: 2,
          stickyColumnsCount: 1,
        };
      });
      const blob = await writeXlsxFile(sheets).toBlob();
      props.onDownload(`${year}服事表.xlsx`, blob, blob.type);
    });
  };

  const pickImportFile = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept =
      '.xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const grids = await readImportFile(file);
        setImp({
          name: file.name,
          grids,
          clearBlanks: false,
          diff: diffImport(grids, prep, table),
        });
      } catch (e) {
        await tell(`讀不懂這個檔案：${errorMessage(e)}`);
        setImp(null);
      }
    });
    input.click();
  };

  const submitImport = async () => {
    if (!imp) return;
    const { changes } = imp.diff;
    if (!changes.length) return;
    if (changes.length > 2000) {
      await tell('一次最多匯入 2000 格，請分季匯入。');
      return;
    }
    try {
      await api.patchCells(year, {
        changes: changes.map((c) => ({ date: c.date, role: c.role, names: c.to, expect: c.from })),
        summary: `匯入 ${changes.length} 格（${imp.name}）`.slice(0, 200),
      });
      setImp(null);
      await props.onReloadYear();
      props.onFlash(`已匯入 ${changes.length} 格`);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409)) {
        await onError(e);
        return;
      }
      await tell(`${e.message}\n\n已經重新載入，請再確認一次預覽。`);
      const latestTable = await props.onReloadYear();
      setImp((cur) =>
        cur
          ? {
              ...cur,
              diff: diffImport(cur.grids, prep, latestTable, { clearBlanks: cur.clearBlanks }),
            }
          : null,
      );
    }
  };

  const saveCell = async (s: Service, role: string, from: string[], next: string[]) => {
    const ok = await run(async () => {
      await api.patchCells(year, {
        changes: [
          { date: s.date, role, names: next, expect: table.get(cellKey(s.date, role)) ?? [] },
        ],
        summary: `${label(s.date)} ${role}：${from.join('、') || '空白'} → ${next.join('、') || '空白'}`,
      });
      return true;
    });
    if (!ok) return;
    props.onCellsSaved([{ date: s.date, role, next }], `已存：${label(s.date)} ${role}`);
    setVersion((v) => v + 1);
  };

  const pickSwap = async (s: Service, role: string, names: string[]) => {
    if (!swapFirst) {
      setSwapFirst({ date: s.date, role, names });
      return;
    }
    if (swapFirst.date === s.date && swapFirst.role === role) {
      setSwapFirst(null);
      return;
    }
    const plan = buildSwapPatch(swapFirst, { date: s.date, role, names });
    if (!plan) {
      await tell('這兩格目前的人一樣，不用對調');
      setSwapFirst(null);
      return;
    }
    if (!(await ask(plan.confirmMessage, { ok: '對調' }))) return;
    const ok = await run(async () => {
      await api.patchCells(year, {
        changes: plan.changes,
        summary: plan.summary,
      });
      return true;
    });
    if (!ok) return;
    props.onCellsSaved(
      plan.changes.map((c) => ({ date: c.date, role: c.role, next: c.names })),
      plan.flash,
    );
    exitSwapMode();
    setVersion((v) => v + 1);
  };

  const orphan = orphanCells(prep, table);

  return (
    <div>
      <div class="toolbar">
        <QuarterTabs quarter={quarter} onChange={changeQuarter} />
        <span class="spacer" />
        <button class={swapMode ? 'primary' : 'ghost'} type="button" onClick={toggleSwapMode}>
          {swapMode ? '取消對調' : '對調兩格'}
        </button>
        <button class="ghost" type="button" onClick={exportCsv}>
          匯出 CSV（Q{quarter}）
        </button>
        <button class="ghost" type="button" onClick={() => void exportXlsx()}>
          匯出 Excel（全年）
        </button>
        <button class="ghost" type="button" onClick={pickImportFile}>
          匯入 Excel／CSV
        </button>
      </div>
      <CalendarBar
        year={year}
        calendar={calendar}
        onCalendarChange={(next) => {
          setCalendar(next);
          props.onCalendarChange(next);
        }}
        onFlash={props.onFlash}
      />
      {imp ? (
        <ImportPanel
          imp={imp}
          onToggleClearBlanks={(checked) =>
            setImp({
              ...imp,
              clearBlanks: checked,
              diff: diffImport(imp.grids, prep, table, { clearBlanks: checked }),
            })
          }
          onSubmit={submitImport}
          onCancel={() => setImp(null)}
        />
      ) : null}
      {swapMode ? (
        <div class="swap-bar">
          <span>
            {swapFirst
              ? `已選第一格：${label(swapFirst.date)} ${swapFirst.role}（${swapFirst.names.join('、') || '空白'}）— 請點選同崗位的第二格（可切換季度）`
              : '對調模式：請點選第一個要對調的格子（灰色指定格子不能對調）。'}
          </span>
          <button class="ghost" type="button" onClick={exitSwapMode}>
            取消
          </button>
        </div>
      ) : (
        <p class="muted">
          點格子可以直接改，存檔後記在變更紀錄；要跟別人換班可以按右上角「對調兩格」。灰色是指定格子（例如領唱），要改請到「設定
          → 指定格子」。要整批改，可以先匯出 Excel，改好再匯入。
        </p>
      )}
      <ScheduleGrid
        prep={prep}
        q={quarter}
        table={table}
        editable
        swapMode={swapMode}
        swapFirst={swapFirst}
        onSaveCell={saveCell}
        onPickSwap={(s, role, names) => void pickSwap(s, role, names)}
      />
      {orphan.length ? (
        <p class="warn">
          表上有 {orphan.length} 格的日期或崗位已經不在設定裡：{orphan.slice(0, 5).join('、')}…
        </p>
      ) : null}
    </div>
  );
}
