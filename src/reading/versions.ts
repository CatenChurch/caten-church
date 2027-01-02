import type { Book } from './books';

/** 章節連結可以打開的 YouVersion 譯本。`id` 和 `slug` 是 bible.com 網址裡的代碼。 */
export const BIBLE_VERSIONS = {
  'cunp-shangdi': { name: '新標點和合本（上帝版）', id: 414, slug: 'CUNP-上帝' },
  'cunp-shen': { name: '新標點和合本（神版）', id: 46, slug: 'CUNP-神' },
  cnv: { name: '新譯本', id: 40, slug: 'CNV' },
  csbt: { name: '中文標準譯本', id: 312, slug: 'CSBT' },
  ccb: { name: '當代譯本', id: 1392, slug: 'CCB' },
  ttvh: { name: '現代台語譯本（漢字版）', id: 3620, slug: 'TTVH' },
} as const;

export const BIBLE_VERSION_KEYS = [
  'cunp-shangdi',
  'cunp-shen',
  'cnv',
  'csbt',
  'ccb',
  'ttvh',
] as const satisfies readonly (keyof typeof BIBLE_VERSIONS)[];
export type BibleVersion = (typeof BIBLE_VERSION_KEYS)[number];

/** 還沒選、或還沒登入的人看到的譯本。 */
export const DEFAULT_BIBLE_VERSION: BibleVersion = 'cunp-shangdi';

export const isBibleVersion = (value: unknown): value is BibleVersion =>
  BIBLE_VERSION_KEYS.some((key) => key === value);

export function bibleUrl(version: BibleVersion, book: Book, chapter: number) {
  const { id, slug } = BIBLE_VERSIONS[version];
  return `https://www.bible.com/bible/${id}/${book.code}.${chapter}.${encodeURIComponent(slug)}`;
}
