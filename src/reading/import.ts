import { normalizeReading, STARTS_WITH_BOOK } from './passage';
import { dateOfDay, daysInYear, type Reading } from './plan';

export { normalizeReading };

const DATE = /^(\d{4})[年/-](\d{1,2})[月/-](\d{1,2})日?$/;

interface ImportedPlan {
  ok: true;
  readings: Reading[];
}
interface RejectedPlan {
  ok: false;
  errors: string[];
}

interface ParsedRow {
  reading: Reading | null;
  errors: string[];
}

function parseRow(cells: readonly string[], year: number, day: number): ParsedRow {
  const { month, date } = dateOfDay(year, day);
  const where = `第 ${day} 列（${month}/${date}）`;
  const written = cells.map((cell) => DATE.exec(cell.replace(/\s/g, ''))).find(Boolean);
  const dateError =
    written && written.slice(1).map(Number).join('/') !== `${year}/${month}/${date}`
      ? [`${where}：日期寫的是 ${written[0]}`]
      : [];

  const passages = cells.filter((cell) => STARTS_WITH_BOOK.test(cell.replace(/\s/g, '')));
  const [otText, ntText] = passages;
  if (passages.length !== 2 || otText === undefined || ntText === undefined) {
    return {
      reading: null,
      errors: [...dateError, `${where}：要有舊約、新約兩段經文，找到 ${passages.length} 段`],
    };
  }
  const ot = normalizeReading(otText, 'ot');
  const nt = normalizeReading(ntText, 'nt');
  const errors = [
    ...dateError,
    ...(ot === null ? [`${where}：看不懂舊約「${otText}」`] : []),
    ...(nt === null ? [`${where}：看不懂新約「${ntText}」`] : []),
  ];
  return { reading: ot !== null && nt !== null ? [ot, nt] : null, errors };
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
  const countError =
    rows.length !== days ? [`${year} 年要有 ${days} 天，貼上的是 ${rows.length} 列`] : [];

  const parsed = rows.map((cells, i) => parseRow(cells, year, i + 1));
  const errors = [...countError, ...parsed.flatMap((row) => row.errors)];
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    readings: parsed.flatMap((row) => (row.reading ? [row.reading] : [])),
  };
}
