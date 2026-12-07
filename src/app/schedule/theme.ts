// 淺色／深色。「自動」完全交給瀏覽器：CSS 的 prefers-color-scheme 跟著系統設定（見 style.css）。
// 這裡只處理使用者手動選的淺色或深色，記在這台裝置的瀏覽器裡。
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
  if (p === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = p;
}
