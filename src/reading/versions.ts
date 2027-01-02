import type { Book } from './books';

export interface BibleVersionInfo {
  readonly name: string;
  readonly id: number;
  readonly slug: string;
}

/** 章節連結可以打開的 YouVersion 譯本鍵名；也是選單順序與資料庫欄位的唯一來源。 */
export const BIBLE_VERSION_KEYS = [
  'cunp-shangdi',
  'cunp-shen',
  'cnv',
  'csbt',
  'ccb',
  'ttvh',
] as const;

export type BibleVersion = (typeof BIBLE_VERSION_KEYS)[number];

/**
 * 各譯本在 bible.com 的代碼與網址後綴（皆為繁體或台語漢字，非簡體版）。
 * 日後若要下架某個譯本，請先遷移 `reading_members.bible_version`；讀取端仍會以
 * `resolveBibleVersion` 退回預設值，避免舊資料造成頁面錯誤。
 */
export const BIBLE_VERSIONS: Readonly<Record<BibleVersion, BibleVersionInfo>> = {
  'cunp-shangdi': { name: '新標點和合本（上帝版）', id: 414, slug: 'CUNP-上帝' }, // 繁體（簡體為 47）
  'cunp-shen': { name: '新標點和合本（神版）', id: 46, slug: 'CUNP-神' }, // 繁體（簡體為 48）
  cnv: { name: '新譯本', id: 40, slug: 'CNV' }, // 繁體（簡體 CNVS 為 41）
  csbt: { name: '中文標準譯本', id: 312, slug: 'CSBT' }, // 繁體（簡體 CSBS 為 43）
  ccb: { name: '當代譯本', id: 1392, slug: 'CCB' }, // 繁體修訂版（簡體 CCB 為 36）
  ttvh: { name: '現代台語譯本（漢字版）', id: 3620, slug: 'TTVH' }, // 羅馬字版 TTVR 為 3619
};

/** 還沒選、或還沒登入的人看到的譯本。 */
export const DEFAULT_BIBLE_VERSION: BibleVersion = 'cunp-shangdi';

export const isBibleVersion = (value: unknown): value is BibleVersion =>
  BIBLE_VERSION_KEYS.some((key) => key === value);

/** 將來自資料庫或外部輸入的譯本代碼收斂到合法譯本。 */
export const resolveBibleVersion = (value: unknown): BibleVersion =>
  isBibleVersion(value) ? value : DEFAULT_BIBLE_VERSION;

export function bibleUrl(version: BibleVersion, book: Book, chapter: number) {
  const { id, slug } = BIBLE_VERSIONS[version];
  return `https://www.bible.com/bible/${id}/${book.code}.${chapter}.${encodeURIComponent(slug)}`;
}
