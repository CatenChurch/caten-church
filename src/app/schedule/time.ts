/**
 * 資料庫的時間有兩種：新的是 ISO（`2026-12-12T05:26:23.000Z`），舊的是 SQLite 的
 * `2026-12-12 05:26:23`（UTC、沒有時區）。已經帶時區的不能再補 `Z`，不然會變 Invalid Date。
 */
export const fmtTime = (s: string) => {
  if (!s) return '';
  const iso = s.trim().replace(' ', 'T');
  const d = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : iso + 'Z');
  return Number.isNaN(d.getTime()) ? s : d.toLocaleString('zh-TW', { hour12: false });
};
