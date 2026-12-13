/** @jsxImportSource hono/jsx/dom */
// 「變更紀錄」頁：列出該年度的設定、服事表與指定格子修改紀錄。
import { render, useEffect, useState } from 'hono/jsx/dom';
import { label } from '../../../schedule/config';
import { api, errorMessage } from '../api';
import { tell } from '../dialog';
import { fmtTime } from '../time';

export interface ChangeRow {
  id: number;
  at: string;
  who: string;
  action: string;
  summary: string;
  detail: string;
}

interface Props {
  year: number | null;
  initial: ChangeRow[];
}

interface CellDiff {
  date: string;
  role: string;
  from: string[];
  to: string[];
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string');
}

function isCellDiff(v: unknown): v is CellDiff {
  if (typeof v !== 'object' || v === null) return false;
  return (
    'date' in v &&
    typeof v.date === 'string' &&
    'role' in v &&
    typeof v.role === 'string' &&
    'from' in v &&
    isStringArray(v.from) &&
    'to' in v &&
    isStringArray(v.to)
  );
}

export function prettyDetail(c: { action: string; detail: string }): string {
  if (c.action !== 'cells') return c.detail;
  try {
    const parsed: unknown = JSON.parse(c.detail);
    if (!Array.isArray(parsed) || !parsed.every(isCellDiff)) return c.detail;
    return parsed
      .map(
        (x) =>
          `${label(x.date)} ${x.role}：${x.from.join('、') || '空白'} → ${x.to.join('、') || '空白'}`,
      )
      .join('\n');
  } catch {
    return c.detail;
  }
}

/** 掛到舊的工作台畫面裡（其他頁還沒改成元件之前用）。 */
export function mountChanges(el: HTMLElement, props: Props) {
  render(<Changes {...props} />, el);
}

export function Changes(props: Props) {
  const [rows, setRows] = useState(props.initial);
  useEffect(() => {
    if (!props.initial.length && props.year) {
      api<ChangeRow[]>('GET', `/years/${props.year}/changes`)
        .then(setRows)
        .catch((e) => tell(errorMessage(e)));
    }
  }, [props.year]);

  return (
    <div class="table-wrap">
      <table class="list">
        <tr>
          <th>時間</th>
          <th>誰</th>
          <th>做了什麼</th>
        </tr>
        {rows.map((c) => (
          <tr key={c.id}>
            <td class="nowrap">{fmtTime(c.at)}</td>
            <td>{c.who}</td>
            <td>
              {c.detail ? (
                <details>
                  <summary>{c.summary}</summary>
                  <pre>{prettyDetail(c)}</pre>
                </details>
              ) : (
                c.summary
              )}
            </td>
          </tr>
        ))}
      </table>
    </div>
  );
}
