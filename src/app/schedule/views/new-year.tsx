/** @jsxImportSource hono/jsx/dom */
// 「＋ 新年度」頁：建立新年度設定，可從目前年度複製 YAML 並替換年份。
import { render, useState } from 'hono/jsx/dom';
import { api, errorMessage } from '../api';
import { tell } from '../dialog';
import { yamlForYear } from '../year';

interface Props {
  isAdmin: boolean;
  existingYears: number[];
  /** 若目前有載入年度，可一鍵複製其 YAML（不含指定格子） */
  copyFrom: { year: number; yaml: string } | null;
}

/** 建立年度時預設的年份：明年；明年已經有了就用今年（例如年底補排今年的年末禱告會）；都有了就接在最後一年後面。 */
export function defaultNewYear(existingYears: number[]): number {
  const have = new Set(existingYears);
  const thisYear = new Date().getFullYear();
  if (!have.has(thisYear + 1)) return thisYear + 1;
  if (!have.has(thisYear)) return thisYear;
  return Math.max(...have) + 1;
}

/** 掛到舊的工作台畫面裡（其他頁還沒改成元件之前用）。 */
export function mountNewYear(el: HTMLElement, props: Props) {
  render(<NewYear {...props} />, el);
}

export function NewYear({ isAdmin, existingYears, copyFrom }: Props) {
  const [year, setYear] = useState(String(defaultNewYear(existingYears)));
  const [yaml, setYaml] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    setSaving(true);
    try {
      await api('POST', '/years', { year: Number(year), yaml });
      location.search = `?year=${year}`;
    } catch (e) {
      await tell(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div class="panel">
      <h2>建立新的一年</h2>
      {!isAdmin ? (
        <p class="muted">還沒有任何一年的資料，請教會管理員建立。</p>
      ) : (
        <div class="form-stack">
          <div class="field-group">
            <label class="field-label" for="new-year-input">
              年份
            </label>
            <input
              id="new-year-input"
              class="field-year"
              type="number"
              value={year}
              onInput={(e) => {
                if (e.currentTarget instanceof HTMLInputElement) setYear(e.currentTarget.value);
              }}
            />
          </div>
          <div class="field-group">
            <label class="field-label" for="new-year-yaml">
              設定檔（YAML）
            </label>
            <p class="muted">
              貼上包含人員、崗位、規則與聚會日期的 YAML 設定檔，建立後就能開始排班與編輯。
            </p>
            {copyFrom ? (
              <button
                type="button"
                onClick={() => setYaml(yamlForYear(copyFrom.yaml, Number(year)))}
              >
                複製 {copyFrom.year} 年的設定
              </button>
            ) : null}
            <textarea
              id="new-year-yaml"
              rows={14}
              placeholder="貼上該年度的設定檔（YAML）"
              spellcheck={false}
              value={yaml}
              onInput={(e) => {
                if (e.currentTarget instanceof HTMLTextAreaElement) setYaml(e.currentTarget.value);
              }}
            />
          </div>
          <div class="form-actions">
            <button class="primary" type="button" disabled={saving} onClick={submit}>
              建立年度
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
