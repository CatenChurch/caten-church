// 表單事件與物件檢查的小工具，避開散落各處的 `as` 型別斷言。

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 讀取 input／select／textarea 的 value 並交給 callback。 */
export function onValue(fn: (value: string) => void): (e: Event) => void {
  return (e) => {
    const el = e.currentTarget;
    if (
      el instanceof HTMLInputElement ||
      el instanceof HTMLSelectElement ||
      el instanceof HTMLTextAreaElement
    ) {
      fn(el.value);
    }
  };
}

/** 讀取 checkbox 的 checked 並交給 callback。 */
export function onChecked(fn: (checked: boolean) => void): (e: Event) => void {
  return (e) => {
    if (e.currentTarget instanceof HTMLInputElement) fn(e.currentTarget.checked);
  };
}
