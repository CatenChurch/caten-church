/** @jsxImportSource hono/jsx/dom */
// 「設定 → 人員信箱」區塊：跨年度維護「服事表人名 ↔ Email」對照表（排班者與管理員皆可編輯）。
import { useEffect, useState } from 'hono/jsx/dom';
import type { DirectoryEntry } from '../../../schedule/api-types';
import { errorMessage, useApi } from '../api';
import { onValue } from '../dom';

interface DirectoryRow extends DirectoryEntry {
  key: number;
}

export interface DirectorySectionProps {
  /** 本年度設定中出現的所有服事人名，自動列在表上方便排班者補齊信箱。 */
  knownPeople: string[];
  onSaved: (msg: string) => Promise<void>;
}

/** 合併已儲存的對照表與本年度設定出現的人名，缺信箱的人也會顯示出來方便補填。 */
export function mergeDirectoryRows(
  entries: readonly DirectoryEntry[],
  knownPeople: readonly string[],
): DirectoryEntry[] {
  const byName = new Map(entries.map((e) => [e.name, e.email]));
  const out: DirectoryEntry[] = [];
  const seen = new Set<string>();
  for (const name of knownPeople) {
    const trimmed = name.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push({ name: trimmed, email: byName.get(trimmed) ?? '' });
  }
  for (const e of entries) {
    const trimmed = e.name.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push({ name: trimmed, email: e.email });
  }
  return out;
}

export function DirectorySection({ knownPeople, onSaved }: DirectorySectionProps) {
  const api = useApi();
  const [rows, setRows] = useState<DirectoryRow[] | null>(null);
  const [hints, setHints] = useState<Record<string, string>>({});
  const [nextKey, setNextKey] = useState(1);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await api.getDirectory();
        if (!active) return;
        const merged = mergeDirectoryRows(res.entries, knownPeople);
        setRows(merged.map((e, i) => ({ ...e, key: i + 1 })));
        setNextKey(merged.length + 1);
        setHints(res.memberHints);
      } catch (e) {
        if (active) setErr(errorMessage(e));
      }
    })();
    return () => {
      active = false;
    };
  }, [api, knownPeople.join('|')]);

  const updateRow = (key: number, patch: Partial<DirectoryEntry>) => {
    setRows((cur) => (cur ? cur.map((r) => (r.key === key ? { ...r, ...patch } : r)) : cur));
  };

  const addRow = () => {
    const key = nextKey;
    setNextKey(key + 1);
    setRows((cur) => [...(cur ?? []), { key, name: '', email: '' }]);
  };

  const removeRow = (key: number) => {
    setRows((cur) => (cur ? cur.filter((r) => r.key !== key) : cur));
  };

  const save = async () => {
    if (!rows) return;
    setBusy(true);
    setErr('');
    try {
      const payload = rows
        .map((r) => ({ name: r.name.trim(), email: r.email.trim() }))
        .filter((r) => r.name || r.email);
      await api.saveDirectory(payload);
      await onSaved('已儲存「人員信箱」');
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const total = rows?.length ?? 0;
  const filled = rows?.filter((r) => r.email.trim()).length ?? 0;

  return (
    <details class="panel cfg-section">
      <summary>
        <span class="cfg-title">人員信箱</span>
        <span class="muted">
          {rows ? `（${filled}／${total} 人已填，跨年度共用）` : '（載入中…）'}
        </span>
      </summary>
      <p class="muted">
        發送 Google
        行事曆邀請與「我的服事」只認這張對照表，不再靠姓名猜全站會員。留空表示不寄行事曆邀請；跨年度共用，設一次每年沿用。排班者也可以改。
      </p>
      {rows ? (
        <>
          <div class="cfg-rows">
            {rows.map((r) => {
              const hint = hints[r.name.trim()];
              const showHint = Boolean(hint && hint !== r.email.trim().toLowerCase());
              return (
                <div key={r.key} class="cfg-row">
                  <label class="cfg-field">
                    <span class="cfg-label">姓名</span>
                    <input
                      aria-label="姓名"
                      value={r.name}
                      placeholder="服事表上的姓名"
                      list="people-list"
                      onInput={onValue((name) => updateRow(r.key, { name }))}
                    />
                  </label>
                  <label class="cfg-field wide">
                    <span class="cfg-label">Email</span>
                    <input
                      type="email"
                      aria-label="Email"
                      value={r.email}
                      placeholder="留空＝不寄行事曆邀請"
                      onInput={onValue((email) => updateRow(r.key, { email }))}
                    />
                  </label>
                  {showHint && hint ? (
                    <button
                      type="button"
                      class="ghost"
                      onClick={() => updateRow(r.key, { email: hint })}
                    >
                      帶入會員信箱（{hint}）
                    </button>
                  ) : null}
                  <button type="button" class="ghost cfg-del" onClick={() => removeRow(r.key)}>
                    刪除
                  </button>
                </div>
              );
            })}
          </div>
          {err ? <p class="bad cfg-msg">{err}</p> : null}
          <div class="form-actions">
            <button type="button" onClick={addRow}>
              ＋ 新增一列
            </button>
            <button type="button" class="primary" disabled={busy} onClick={() => void save()}>
              {busy ? '儲存中…' : '儲存'}
            </button>
          </div>
        </>
      ) : err ? (
        <p class="bad">{err}</p>
      ) : null}
    </details>
  );
}
