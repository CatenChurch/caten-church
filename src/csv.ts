export type CsvValue = string | number | null;

function csvCell(value: CsvValue) {
  let text = value === null ? '' : String(value);
  // A leading = + - @ would run as a formula when the file is opened in a spreadsheet
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

/** CSV with a byte-order mark so Excel reads the Chinese text as UTF-8. */
export function toCsv(header: string[], rows: CsvValue[][]) {
  return `\uFEFF${[header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
