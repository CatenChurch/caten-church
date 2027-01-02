import { BOOKS, type Book } from './books';

/**
 * 經文的唯一解析器與格式化器（Parser / Printer 成對）。
 * 同時接受教會縮寫（`創一 1〜二 25`、`詩七〜十篇`、`猶 1〜25`）與網站標準寫法（`創世記 1:1–2:25`）。
 */

export interface ChapterRange {
  kind: 'chapters';
  book: Book;
  start: number;
  end: number;
}

export interface VerseRange {
  kind: 'verses';
  startBook: Book;
  startChapter: number;
  startVerse: number;
  startHalf: string;
  endBook: Book;
  endChapter: number;
  endVerse: number;
  endHalf: string;
}

export type Passage = ChapterRange | VerseRange;

const BOOK_BY_ANY_NAME: ReadonlyMap<string, Book> = new Map(
  BOOKS.flatMap((book): [string, Book][] => [
    [book.name, book],
    [book.abbr, book],
  ]),
);
const BOOK_PATTERN = [...BOOK_BY_ANY_NAME.keys()].sort((a, b) => b.length - a.length).join('|');
export const STARTS_WITH_BOOK = new RegExp(`^(?:${BOOK_PATTERN})`);
const SIDE = new RegExp(
  `^(${BOOK_PATTERN})?(?:([○〇零一二三四五六七八九十百]+)|(\\d+):)?(\\d+)?(上|下)?$`,
);

const DIGITS = new Map([...'零一二三四五六七八九'].map((char, i) => [char, i]));
DIGITS.set('○', 0).set('〇', 0);

const CN_DIGIT = '[一二三四五六七八九]';
const CN_POSITIONAL = new RegExp(`^${CN_DIGIT}[○〇零一二三四五六七八九]{0,2}$`);
const CN_UNIT = new RegExp(
  `^(?:(${CN_DIGIT})?百(?:[○〇零](${CN_DIGIT})|(?:(${CN_DIGIT})?十(${CN_DIGIT})?))?|(${CN_DIGIT})?十(${CN_DIGIT})?)$`,
);

/** `二一`、`二十一` 都是 21，`一○二`、`一百零二` 都是 102；異常寫法回傳 null。 */
function chineseNumber(text: string): number | null {
  const digit = (char: string) => DIGITS.get(char) ?? 0;
  if (CN_POSITIONAL.test(text)) return Number([...text].map(digit).join(''));
  const match = CN_UNIT.exec(text);
  if (!match) return null;
  const [, hundreds, zeroOnes, hundredTens, hundredOnes, tens, ones] = match;
  const hasHundreds = text.includes('百');
  const hasTens = text.includes('十');
  const tensDigit = hundredTens ?? tens;
  const onesDigit = zeroOnes ?? hundredOnes ?? ones;
  return (
    (hasHundreds ? digit(hundreds || '一') * 100 : 0) +
    (hasTens ? digit(tensDigit || '一') * 10 : 0) +
    (onesDigit ? digit(onesDigit) : 0)
  );
}

interface Side {
  book: Book | undefined;
  chapter: number | undefined;
  /** 單獨的數字：有章時是節，沒有章時看書卷決定是章還是節。 */
  number: number | undefined;
  half: string;
}

function parseSide(text: string): Side | null {
  if (!text) return null;
  const match = SIDE.exec(text);
  if (!match) return null;
  const [, book, chinese, arabic, number, half = ''] = match;
  const chapter = chinese ? chineseNumber(chinese) : arabic ? Number(arabic) : undefined;
  if (chapter === null) return null;
  return {
    book: book === undefined ? undefined : BOOK_BY_ANY_NAME.get(book),
    chapter,
    number: number === undefined ? undefined : Number(number),
    half,
  };
}

/** 解析一段經文成結構化模型；看不懂或不合理（沒有這一章、前後顛倒、跨約）時是 null。 */
export function parsePassage(text: string, part?: Book['part']): Passage | null {
  const cleaned = text
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .replace(/[〜~\-—−–]/g, '–');
  const unit = /([篇章節])$/.exec(cleaned)?.[1];
  const compact = unit ? cleaned.slice(0, -1) : cleaned;
  const [left = '', right, extra] = compact.split('–');
  const from = parseSide(left);
  if (!from?.book || extra !== undefined) return null;
  const to = right === undefined ? null : parseSide(right);
  if (right !== undefined && !to) return null;

  const book = from.book;
  const endBook = to?.book ?? book;
  if (part !== undefined && (book.part !== part || endBook.part !== part)) return null;
  if (book.part !== endBook.part) return null;
  const inBook = (b: Book, chapter: number) => chapter >= 1 && chapter <= b.chapters;

  // 只有一章的書卷：有範圍或標「節」時，數字都是節（例如「猶 1〜25」「猶大書 1–25 節」）
  if (book.chapters === 1 && from.number !== undefined && (to !== null || unit === '節')) {
    if (!to || to.number === undefined || endBook !== book || unit === '章' || unit === '篇') {
      return null;
    }
    if ((from.chapter ?? 1) !== 1 || (to.chapter ?? 1) !== 1) return null;
    if (from.number < 1 || to.number < from.number) return null;
    return {
      kind: 'verses',
      startBook: book,
      startChapter: 1,
      startVerse: from.number,
      startHalf: from.half,
      endBook: book,
      endChapter: 1,
      endVerse: to.number,
      endHalf: to.half,
    };
  }

  // 整章：`詩篇 7–10`、`詩七〜十篇`、`猶大書 1`
  if (from.chapter === undefined || from.number === undefined) {
    if (unit === '節' || from.half || to?.half) return null;
    const start = from.chapter ?? from.number ?? (book.chapters === 1 ? 1 : 0);
    const end = to ? (to.chapter ?? to.number ?? 0) : start;
    const mixed = to?.chapter !== undefined && to.number !== undefined;
    if (mixed || endBook !== book || !inBook(book, start) || !inBook(book, end) || end < start) {
      return null;
    }
    return { kind: 'chapters', book, start, end };
  }

  // 有節：`創世記 1:1–2:25`
  if (unit === '章' || unit === '篇') return null;
  if (!to || to.number === undefined || from.number < 1 || to.number < 1) return null;
  if (endBook !== book) {
    const nextBook = BOOKS[BOOKS.indexOf(book) + 1];
    const endChapter = to.chapter ?? 1;
    // 跨書卷只接受從前一卷的最後一章讀到下一卷
    if (endBook !== nextBook || from.chapter !== book.chapters || !inBook(endBook, endChapter)) {
      return null;
    }
    return {
      kind: 'verses',
      startBook: book,
      startChapter: from.chapter,
      startVerse: from.number,
      startHalf: from.half,
      endBook,
      endChapter,
      endVerse: to.number,
      endHalf: to.half,
    };
  }
  const endChapter = to.chapter ?? from.chapter;
  if (!inBook(book, from.chapter) || !inBook(book, endChapter) || endChapter < from.chapter) {
    return null;
  }
  if (endChapter === from.chapter && to.number < from.number) return null;
  return {
    kind: 'verses',
    startBook: book,
    startChapter: from.chapter,
    startVerse: from.number,
    startHalf: from.half,
    endBook: book,
    endChapter,
    endVerse: to.number,
    endHalf: to.half,
  };
}

/** 網站用的標準寫法，與 parsePassage 成對。 */
export function formatPassage(passage: Passage): string {
  if (passage.kind === 'chapters') {
    return passage.start === passage.end
      ? `${passage.book.name} ${passage.start}`
      : `${passage.book.name} ${passage.start}–${passage.end}`;
  }
  if (passage.startBook.chapters === 1 && passage.endBook === passage.startBook) {
    return `${passage.startBook.name} ${passage.startVerse}${passage.startHalf}–${passage.endVerse}${passage.endHalf} 節`;
  }
  const start = `${passage.startBook.name} ${passage.startChapter}:${passage.startVerse}${passage.startHalf}`;
  const endVerse = `${passage.endVerse}${passage.endHalf}`;
  if (passage.endBook !== passage.startBook) {
    return `${start}–${passage.endBook.name} ${passage.endChapter}:${endVerse}`;
  }
  if (passage.endChapter > passage.startChapter)
    return `${start}–${passage.endChapter}:${endVerse}`;
  return `${start}–${endVerse}`;
}

/** 網站用的寫法；看不懂或不合理（沒有這一章、前後顛倒、書卷不在這一約）時是 null。 */
export function normalizeReading(text: string, part: Book['part']): string | null {
  const passage = parsePassage(text, part);
  return passage ? formatPassage(passage) : null;
}
