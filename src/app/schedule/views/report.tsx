/** @jsxImportSource hono/jsx/dom */
// 檢查報告元件（「檢查」頁與「排班」結果共用）。
import type { Report } from '../../../schedule/check';
import type { ScopeSelection } from '../../../schedule/range';
import { ScopePicker } from './scope';

interface ReportProps {
  year: number;
  report: Report;
  onDownload: (name: string, content: BlobPart, type: string) => void;
}

export function ReportView({ year, report: rep, onDownload }: ReportProps) {
  return (
    <div class="report">
      <p class={rep.hardFails ? 'bad' : 'good'}>
        {rep.hardFails
          ? `❌ 有 ${rep.hardFails} 條「一定要」的規則沒做到`
          : '✅「一定要」的規則全部做到'}
        {rep.softFails ? `；⚠️ 有 ${rep.softFails} 條「盡量」的沒做到` : '；「盡量」的也都做到'}
        {rep.general.length ? `；另外有 ${rep.general.length} 個要注意的地方` : ''}
      </p>
      <ul class="rules">
        {rep.results.map((r) => (
          <li class={r.icon === '❌' ? 'bad' : r.icon === '⚠️' ? 'warn' : ''}>
            <details open={r.icon === '❌' ? true : undefined}>
              <summary>
                {`${r.icon} 【${r.rule.id}】${r.hard ? '' : '（盡量）'}${r.rule.text || r.rule.type}`}
              </summary>
              {r.problems.length || r.info.length ? (
                <ul>
                  {r.problems.map((p) => (
                    <li>{p}</li>
                  ))}
                  {r.info.map((i) => (
                    <li class="muted">{i}</li>
                  ))}
                </ul>
              ) : null}
            </details>
          </li>
        ))}
      </ul>
      {rep.general.length || rep.warnings.length ? (
        <>
          <h3>其他要注意的</h3>
          <ul>
            {[...rep.warnings, ...rep.general].map((g) => (
              <li>{g}</li>
            ))}
          </ul>
        </>
      ) : null}
      <details>
        <summary>每人每季服事次數</summary>
        <div class="grid-wrap">
          <table class="stats">
            <tr>
              <th>姓名</th>
              {rep.quarters.map((q) => (
                <th>{q}</th>
              ))}
              <th>合計</th>
            </tr>
            {rep.stats.map((s) => (
              <tr>
                <td>{s.name}</td>
                {rep.quarters.map((q) => (
                  <td>{s.byQuarter[q]}</td>
                ))}
                <td>{s.total}</td>
              </tr>
            ))}
          </table>
        </div>
      </details>
      <button
        class="ghost"
        type="button"
        onClick={() => onDownload(`${year}服事表報告.md`, rep.markdown, 'text/markdown')}
      >
        下載報告（Markdown）
      </button>
    </div>
  );
}

export interface CheckViewProps {
  year: number;
  scope: ScopeSelection;
  report: Report | null;
  rangeError?: string;
  onScopeChange: (next: ScopeSelection) => void;
  onDownload: (name: string, content: BlobPart, type: string) => void;
}

export function CheckView({
  year,
  scope,
  report: rep,
  rangeError,
  onScopeChange,
  onDownload,
}: CheckViewProps) {
  return (
    <div>
      <p class="muted">
        逐條檢查表上現在的內容（不管是程式排的還是人手改的）。檢查的程式跟排班的程式是分開寫的，才抓得到排班的錯。
      </p>
      <div class="panel">
        <h3>檢查哪段時間</h3>
        <ScopePicker
          year={year}
          name="check-scope"
          value={scope}
          onChange={(patch) => onScopeChange({ ...scope, ...patch })}
        />
        <p class="muted">
          「每季」規則只檢查選到的範圍，「每年」規則照樣看全年；範圍外（還沒排的季）不會列成沒做到，也不會算進要注意的地方。
        </p>
      </div>
      {rangeError ? (
        <p class="bad">{rangeError}</p>
      ) : rep ? (
        <ReportView year={year} report={rep} onDownload={onDownload} />
      ) : null}
    </div>
  );
}
