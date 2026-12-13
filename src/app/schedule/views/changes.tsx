/** @jsxImportSource hono/jsx/dom */
// 「變更紀錄」頁：列出該年度的設定、服事表與指定格子修改紀錄。
import { render, useEffect, useState } from 'hono/jsx/dom';
import { label } from '../../../schedule/config';
import { api } from '../api';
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

export function prettyDetail(c: { action: string; detail: string }): string {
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
        .catch((e) => tell((e as Error).message));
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
