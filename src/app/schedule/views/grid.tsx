/** @jsxImportSource hono/jsx/dom */
// 服事表格子與季度分頁元件（「服事表」與「排班」預覽共用）。
import { useEffect, useRef, useState } from 'hono/jsx/dom';
import type { Table } from '../../../schedule/cells';
import { type Service, cellKey, label, serviceQuarter, splitNames } from '../../../schedule/config';
import type { Prepared } from '../../../schedule/pipeline';
import { calendarLabel } from '../../../schedule/sheet';
import { type SwapTarget, sameNames } from './swap';

export type CellDiffMap = Map<string, { from: string[]; to: string[] }>;

export function servicesIn(prep: Prepared, q: number): Service[] {
  return prep.services.filter((s) => serviceQuarter(s) === q);
}

/** 表上這格是誰（指定格子也在表上） */
export function namesAt(t: Table, date: string, role: string): string[] {
  return t.get(cellKey(date, role)) ?? [];
}

interface QuarterTabsProps {
  quarter: number;
  onChange: (q: number) => void;
}

export function QuarterTabs({ quarter, onChange }: QuarterTabsProps) {
  return (
    <div class="tabs">
      {[1, 2, 3, 4].map((q) => (
        <button key={q} type="button" class={q === quarter ? 'on' : ''} onClick={() => onChange(q)}>
          Q{q}
        </button>
      ))}
    </div>
  );
}

interface CellEditorProps {
  service: Service;
  role: string;
  names: string[];
  suggestions: string[];
  onSave: (next: string[]) => Promise<void>;
  onCancel: () => void;
}

function CellEditor({ service, role, names, suggestions, onSave, onCancel }: CellEditorProps) {
  const [value, setValue] = useState(names.join('、'));
  const inputRef = useRef<HTMLInputElement>(null);
  const doneRef = useRef(false); // Enter 存檔後重畫會觸發 blur，不要存兩次

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const commit = async () => {
    if (doneRef.current) return;
    doneRef.current = true;
    const next = splitNames(inputRef.current?.value ?? value);
    if (sameNames(next, names)) {
      onCancel();
      return;
    }
    await onSave(next);
  };

  const listId = `dl-${role}`;
  return (
    <>
      <input
        ref={inputRef}
        value={value}
        list={listId}
        placeholder="名字，用、分隔"
        aria-label={`${label(service.date)} ${role}`}
        onInput={(e) => {
          if (e.currentTarget instanceof HTMLInputElement) setValue(e.currentTarget.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void commit();
          if (e.key === 'Escape') {
            doneRef.current = true;
            onCancel();
          }
        }}
        onBlur={() => void commit()}
      />
      <datalist id={listId}>
        {suggestions.map((p) => (
          <option key={p} value={p} />
        ))}
      </datalist>
    </>
  );
}

export interface GridProps {
  prep: Prepared;
  q: number;
  table: Table;
  editable?: boolean;
  diff?: CellDiffMap;
  swapMode?: boolean;
  swapFirst?: SwapTarget | null;
  onSaveCell?: (service: Service, role: string, from: string[], next: string[]) => Promise<void>;
  onPickSwap?: (service: Service, role: string, names: string[]) => void;
}

export function ScheduleGrid({
  prep,
  q,
  table,
  editable,
  diff,
  swapMode,
  swapFirst,
  onSaveCell,
  onPickSwap,
}: GridProps) {
  const [editing, setEditing] = useState('');
  const svcs = servicesIn(prep, q);
  const roles = [...prep.cfg.roles.keys()].filter((r) => svcs.some((s) => s.roles.includes(r)));

  return (
    <div class="grid-wrap">
      <table class="grid">
        <thead>
          <tr>
            <th class="sticky">崗位</th>
            {svcs.map((s) => (
              <th key={s.date} class={s.extra ? 'extra' : ''}>
                {label(s.date)}
                {s.extra ? <div class="tag">{s.name}</div> : null}
              </th>
            ))}
          </tr>
          <tr class="tags">
            <th class="sticky">行事曆</th>
            {svcs.map((s) => (
              <td key={s.date}>{calendarLabel(s, prep.cfg.events)}</td>
            ))}
          </tr>
        </thead>
        <tbody>
          {roles.map((role) => {
            const roleCfg = prep.cfg.roles.get(role);
            if (!roleCfg) return null;
            const suggestions = [...roleCfg.pool, ...roleCfg.manual];
            return (
              <tr key={role}>
                <th class="sticky">
                  {role}
                  {roleCfg.input ? <span class="muted"> 手填</span> : null}
                </th>
                {svcs.map((s) => {
                  if (!s.roles.includes(role)) return <td key={s.date} class="na" />;
                  const k = cellKey(s.date, role);
                  const fixed = prep.cfg.fixed.has(k);
                  const names = namesAt(table, s.date, role);
                  const d = diff?.get(k);
                  if (editable && !swapMode && editing === k) {
                    return (
                      <td key={s.date} class="editing">
                        <CellEditor
                          service={s}
                          role={role}
                          names={names}
                          suggestions={suggestions}
                          onCancel={() => setEditing('')}
                          onSave={async (next) => {
                            setEditing('');
                            if (onSaveCell) await onSaveCell(s, role, names, next);
                          }}
                        />
                      </td>
                    );
                  }
                  const isSwapFirst = Boolean(
                    swapMode && swapFirst && swapFirst.date === s.date && swapFirst.role === role,
                  );
                  const isSwapWrongRole = Boolean(swapMode && swapFirst && swapFirst.role !== role);
                  const canPickSwap = Boolean(swapMode && !fixed && !isSwapWrongRole);
                  const cls = [
                    fixed ? 'fixed' : '',
                    d ? 'changed' : '',
                    isSwapFirst ? 'swap-selected' : '',
                    isSwapWrongRole && !fixed ? 'swap-dim' : '',
                    canPickSwap || (editable && !swapMode && !fixed) ? 'editable' : '',
                  ]
                    .filter(Boolean)
                    .join(' ');
                  const title = fixed
                    ? swapMode
                      ? '指定格子，不能對調（要改請到「設定 → 指定格子」）'
                      : '指定格子，要改請到「設定 → 指定格子」'
                    : isSwapFirst
                      ? '已選為第一格，再點一次取消選取'
                      : isSwapWrongRole
                        ? `請選同崗位（${swapFirst?.role ?? ''}）的格子`
                        : swapMode
                          ? swapFirst
                            ? `點一下跟 ${label(swapFirst.date)} 對調`
                            : '點一下選為要對調的第一格'
                          : d
                            ? `原本：${d.from.join('、') || '空白'}`
                            : '';
                  const onClick = canPickSwap
                    ? () => onPickSwap?.(s, role, names)
                    : editable && !swapMode && !fixed
                      ? () => setEditing(k)
                      : undefined;
                  return (
                    <td key={s.date} class={cls} title={title} onClick={onClick}>
                      {d ? (
                        <>
                          <s class="muted">{d.from.join('、')}</s>
                          {d.from.length ? <br /> : null}
                          {d.to.join('、') || '（空）'}
                        </>
                      ) : (
                        names.join('、')
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
