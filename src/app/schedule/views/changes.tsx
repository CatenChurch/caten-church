/** @jsxImportSource hono/jsx/dom */
// 「變更紀錄」頁：列出該年度的設定、服事表與指定格子修改紀錄。
import { useEffect, useState } from 'hono/jsx/dom';
import type { ChangeRow } from '../../../schedule/api-types';
import { label } from '../../../schedule/config';
import { errorMessage, useApi } from '../api';
import { tell } from '../dialog';
import { fmtTime } from '../time';

interface Props {
  year: number | null;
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

export function Changes(props: Props) {
  const api = useApi();
  const [rows, setRows] = useState<ChangeRow[]>([]);
  useEffect(() => {
    if (props.year) {
      api
        .listChanges(props.year)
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
