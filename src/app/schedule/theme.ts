// 淺色／深色。頁面 <head> 的小腳本一開始就把 data-theme 設成 light 或 dark（手動選的優先，否則跟系統，
// 系統切換時也會跟著換；見 routes/schedules.tsx），所以 style.css 只需要寫一份深色 token。
// 這裡處理使用者在工作台手動切換，記在這台裝置的瀏覽器裡。
export type ThemePref = 'auto' | 'light' | 'dark';
const KEY = 'service-schedule-theme';

export function getPref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'light' || v === 'dark') return v;
  } catch {
    // 有些瀏覽器（例如無痕模式）不能用 localStorage，就用自動
  }
  return 'auto';
}

export function setPref(p: ThemePref) {
  try {
    if (p === 'auto') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, p);
  } catch {
    // 存不了也沒關係，這次的畫面照樣切換
  }
  const system = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.dataset.theme = p === 'auto' ? system : p;
}
