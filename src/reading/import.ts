import { BOOKS, type Book } from './books';
import { dateOfDay, daysInYear, type Reading } from './plan';

/**
 * 把教會的進度表讀成計畫。經文可以照教會的縮寫寫（`創一 1〜二 25`、`詩七〜十篇`、`猶 1〜25`），
 * 也可以用網站顯示的寫法（`創世記 1:1–2:25`），存進資料庫的一律是後者。
 */

const BOOK_BY_ANY_NAME: ReadonlyMap<string, Book> = new Map(
  BOOKS.flatMap((book): [string, Book][] => [
    [book.name, book],
    [book.abbr, book],
  ]),
);
const BOOK_PATTERN = [...BOOK_BY_ANY_NAME.keys()].sort((a, b) => b.length - a.length).join('|');
const STARTS_WITH_BOOK = new RegExp(`^(?:${BOOK_PATTERN})`);
const SIDE = new RegExp(
  `^(${BOOK_PATTERN})?(?:([○〇零一二三四五六七八九十百]+)|(\\d+):)?(\\d+)?(上|下)?$`,
);

const DIGITS = new Map([...'零一二三四五六七八九'].map((char, i) => [char, i]));
DIGITS.set('○', 0).set('〇', 0);

/** `二一`、`二十一` 都是 21，`一○二`、`一百零二` 都是 102。 */
function chineseNumber(text: string) {
  const digit = (char: string) => DIGITS.get(char) ?? 0;
  if (!/[十百]/.test(text)) return Number([...text].map(digit).join(''));
  const [hundreds, rest] = text.includes('百') ? text.split('百') : ['', text];
  const [tens, ones = ''] = rest?.includes('十') ? rest.split('十') : [undefined, rest];
  return (
    (text.includes('百') ? digit(hundreds || '一') * 100 : 0) +
    (tens === undefined ? 0 : digit(tens || '一') * 10) +
    [...ones].reduce((_, char) => digit(char), 0)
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
  const match = SIDE.exec(text);
  if (!match) return null;
  const [, book, chinese, arabic, number, half = ''] = match;
  return {
    book: book === undefined ? undefined : BOOK_BY_ANY_NAME.get(book),
    chapter: chinese ? chineseNumber(chinese) : arabic ? Number(arabic) : undefined,
    number: number === undefined ? undefined : Number(number),
    half,
  };
}

/** 網站用的寫法；看不懂或不合理（沒有這一章、前後顛倒、書卷不在這一約）時是 null。 */
export function normalizeReading(text: string, part: Book['part']): string | null {
  const compact = text
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .replace(/[〜~\-—−–]/g, '–')
    .replace(/[篇章節]$/, '');
  const [left = '', right, extra] = compact.split('–');
  const from = parseSide(left);
  if (!from?.book || extra !== undefined) return null;
  const to = right === undefined ? null : parseSide(right);
  if (right !== undefined && !to) return null;

  const book = from.book;
  const endBook = to?.book ?? book;
  if (book.part !== part || endBook.part !== part) return null;
  const inBook = (b: Book, chapter: number) => chapter >= 1 && chapter <= b.chapters;

  // 只有一章的書卷：數字都是節
  if (book.chapters === 1 && from.number !== undefined) {
    if (!to || to.number === undefined || endBook !== book) return null;
    if ((from.chapter ?? 1) !== 1 || (to.chapter ?? 1) !== 1) return null;
    if (from.number < 1 || to.number < from.number) return null;
    return `${book.name} ${from.number}${from.half}–${to.number}${to.half} 節`;
  }

  // 整章：`詩篇 7–10`、`詩七〜十篇`
  if (from.chapter === undefined || from.number === undefined) {
    const start = from.chapter ?? from.number ?? (book.chapters === 1 ? 1 : 0);
    const end = to ? (to.chapter ?? to.number ?? 0) : start;
    const mixed = to?.chapter !== undefined && to.number !== undefined;
    if (mixed || endBook !== book || !inBook(book, start) || !inBook(book, end) || end < start) {
      return null;
    }
    return start === end ? `${book.name} ${start}` : `${book.name} ${start}–${end}`;
  }

  // 有節：`創世記 1:1–2:25`
  if (!to || to.number === undefined || from.number < 1 || to.number < 1) return null;
  const start = `${book.name} ${from.chapter}:${from.number}${from.half}`;
  const endVerse = `${to.number}${to.half}`;
  if (endBook !== book) {
    const nextBook = BOOKS[BOOKS.indexOf(book) + 1];
    const endChapter = to.chapter ?? 1;
    // 跨書卷只接受從前一卷的最後一章讀到下一卷
    if (endBook !== nextBook || from.chapter !== book.chapters || !inBook(endBook, endChapter)) {
      return null;
    }
    return `${start}–${endBook.name} ${endChapter}:${endVerse}`;
  }
  const endChapter = to.chapter ?? from.chapter;
  if (!inBook(book, from.chapter) || !inBook(book, endChapter) || endChapter < from.chapter) {
    return null;
  }
  if (endChapter > from.chapter) return `${start}–${endChapter}:${endVerse}`;
  return to.number < from.number ? null : `${start}–${endVerse}`;
}

const DATE = /^(\d{4})[年/-](\d{1,2})[月/-](\d{1,2})日?$/;

interface ImportedPlan {
  ok: true;
  readings: Reading[];
}
interface RejectedPlan {
  ok: false;
  errors: string[];
}

/**
 * 從 Word、Excel 或 CSV 貼上的表格：每天一列，欄位用 Tab 或逗號分開。只認經文和日期欄，其他欄位
 * （第幾天、星期、□）會略過；有日期時會核對是不是那一天。
 */
export function parsePlan(text: string, year: number): ImportedPlan | RejectedPlan {
  const rows = text
    .split(/\r?\n/)
    .map((line) => line.split(/[\t,]/).map((cell) => cell.replaceAll('"', '').trim()))
    .filter((cells) => cells.some((cell) => cell !== ''))
    .filter((cells) => !(cells.includes('舊約') && cells.includes('新約')));
  const days = daysInYear(year);
  const errors: string[] = [];
  if (rows.length !== days) errors.push(`${year} 年要有 ${days} 天，貼上的是 ${rows.length} 列`);

  const readings = rows.map((cells, i): Reading => {
    const { month, date } = dateOfDay(year, i + 1);
    const where = `第 ${i + 1} 列（${month}/${date}）`;
    const written = cells.map((cell) => DATE.exec(cell.replace(/\s/g, ''))).find(Boolean);
    if (written && written.slice(1).map(Number).join('/') !== `${year}/${month}/${date}`) {
      errors.push(`${where}：日期寫的是 ${written[0]}`);
    }
    const passages = cells.filter((cell) => STARTS_WITH_BOOK.test(cell.replace(/\s/g, '')));
    const [otText, ntText] = passages;
    if (passages.length !== 2 || otText === undefined || ntText === undefined) {
      errors.push(`${where}：要有舊約、新約兩段經文，找到 ${passages.length} 段`);
      return ['', ''];
    }
    const ot = normalizeReading(otText, 'ot');
    const nt = normalizeReading(ntText, 'nt');
    if (ot === null) errors.push(`${where}：看不懂舊約「${otText}」`);
    if (nt === null) errors.push(`${where}：看不懂新約「${ntText}」`);
    return [ot ?? '', nt ?? ''];
  });
  return errors.length > 0 ? { ok: false, errors } : { ok: true, readings };
}
