/** @jsxImportSource hono/jsx/dom */
// 日期範圍選擇元件（全年、第一～四季、自訂日期），由「排班」頁與「檢查」頁共用。
import { DATE_SCOPES, DATE_SCOPE_NAME, type ScopeSelection } from '../../../schedule/range';
import { onValue } from '../dom';

export interface ScopePickerProps {
  year: number;
  name: string;
  value: ScopeSelection;
  disabled?: boolean;
  onChange: (patch: Partial<ScopeSelection>) => void;
}

export function ScopePicker({ year, name, value, disabled, onChange }: ScopePickerProps) {
  return (
    <>
      <div class="checks">
        {DATE_SCOPES.map((k) => (
          <label key={k}>
            <input
              type="radio"
              name={name}
              checked={value.scope === k}
              disabled={disabled}
              onChange={() => onChange({ scope: k })}
            />
            {DATE_SCOPE_NAME[k]}
          </label>
        ))}
      </div>
      {value.scope === 'custom' ? (
        <div class="checks">
          <label>
            從{' '}
            <input
              type="date"
              value={value.from}
              min={`${year}-01-01`}
              max={`${year}-12-31`}
              disabled={disabled}
              onChange={onValue((from) => onChange({ from }))}
            />
          </label>
          <label>
            到{' '}
            <input
              type="date"
              value={value.to}
              min={`${year}-01-01`}
              max={`${year}-12-31`}
              disabled={disabled}
              onChange={onValue((to) => onChange({ to }))}
            />
          </label>
        </div>
      ) : null}
    </>
  );
}
