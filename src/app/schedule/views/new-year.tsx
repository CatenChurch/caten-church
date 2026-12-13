/** @jsxImportSource hono/jsx/dom */
// 「＋ 新年度」頁：建立新年度設定，可從目前年度複製 JSON 設定並替換年份。
import { useState } from 'hono/jsx/dom';
import { parseConfigJson } from '../../../schedule/api-types';
import type { FormConfig } from '../../../schedule/normalize';
import { useApi, useRunAction } from '../api';
import { copyFormForYear, emptyFormForYear } from '../year';

interface Props {
  isAdmin: boolean;
  existingYears: number[];
  /** 若目前有載入年度，可一鍵複製其設定（不含指定格子） */
  copyFrom: { year: number; config: FormConfig } | null;
}

/** 建立年度時預設的年份：明年；明年已經有了就用今年（例如年底補排今年的年末禱告會）；都有了就接在最後一年後面。 */
export function defaultNewYear(existingYears: number[]): number {
  const have = new Set(existingYears);
  const thisYear = new Date().getFullYear();
  if (!have.has(thisYear + 1)) return thisYear + 1;
  if (!have.has(thisYear)) return thisYear;
  return Math.max(...have) + 1;
}

export function NewYear({ isAdmin, existingYears, copyFrom }: Props) {
  const api = useApi();
  const run = useRunAction();
  const [year, setYear] = useState(String(defaultNewYear(existingYears)));
  const [jsonText, setJsonText] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    setSaving(true);
    try {
      const ok = await run(async () => {
        const targetYear = Number(year);
        const { config, fixed } = parseConfigJson(jsonText);
        await api.createYear(targetYear, config, fixed);
        return true;
      });
      if (ok) location.search = `?year=${year}`;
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
            <label class="field-label" for="new-year-json">
              設定檔（JSON）
            </label>
            <p class="muted">
              可一鍵複製現有年度的設定，或貼上包含人員、崗位、規則與聚會日期的 JSON 設定檔。
            </p>
            <div class="toolbar">
              {copyFrom ? (
                <button
                  type="button"
                  onClick={() =>
                    setJsonText(
                      JSON.stringify(copyFormForYear(copyFrom.config, Number(year)), null, 2),
                    )
                  }
                >
                  複製 {copyFrom.year} 年的設定
                </button>
              ) : null}
              <button
                class="ghost"
                type="button"
                onClick={() => setJsonText(JSON.stringify(emptyFormForYear(Number(year)), null, 2))}
              >
                填入空白範本
              </button>
            </div>
            <textarea
              id="new-year-json"
              rows={14}
              class="code"
              placeholder="貼上該年度的設定檔（JSON）"
              spellcheck={false}
              value={jsonText}
              onInput={(e) => {
                if (e.currentTarget instanceof HTMLTextAreaElement)
                  setJsonText(e.currentTarget.value);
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
