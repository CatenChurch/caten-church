import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// 排班工作台的色彩 token（public/schedules/style.css）在淺色、深色兩種模式下的對比度。
// 只列「真的會疊在一起」的組合；改 token 或新增用法時順手補一行，避免某個模式字看不見。
const css = readFileSync(new URL('../../public/schedules/style.css', import.meta.url), 'utf8');

function tokens(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`style.css 找不到 ${selector}`);
  const body = css.slice(start, css.indexOf('}', start));
  return Object.fromEntries(
    [...body.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})\s*;/gi)].map((m) => [
      m[1]!,
      m[2]!.toLowerCase(),
    ]),
  );
}

const light = tokens(':root');
const themes = { light, dark: { ...light, ...tokens("[data-theme='dark']") } };

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
function contrast(a: string, b: string) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const TEXT = 4.5; // WCAG AA 內文
const UI = 3; // WCAG 1.4.11 元件邊界、色條
const PAIRS: Array<[fg: string, bg: string, min: number]> = [
  ['fg', 'bg', TEXT],
  ['fg', 'panel', TEXT],
  ['fg', 'surface', TEXT],
  ['fg', 'head', TEXT], // 表頭日期、左側崗位名稱
  ['fg', 'changed', TEXT],
  ['fg', 'accent-soft', TEXT], // 特別聚會欄的表頭
  ['muted', 'bg', TEXT],
  ['muted', 'panel', TEXT],
  ['muted', 'surface', TEXT],
  ['muted', 'head', TEXT], // 「手填」
  ['muted', 'recessed', TEXT], // 設定檔指定的灰格
  ['accent-text', 'panel', TEXT],
  ['accent-text', 'head', TEXT],
  ['accent-text', 'accent-soft', TEXT],
  ['accent-ink', 'accent', TEXT],
  ['accent-ink', 'accent-strong', TEXT],
  ['good', 'panel', TEXT],
  ['good', 'flash', TEXT],
  ['bad', 'panel', TEXT],
  ['warn-text', 'panel', TEXT],
  ['warn-text', 'bg', TEXT],
  ['line-strong', 'panel', UI],
  ['line-strong', 'surface', UI],
  ['accent', 'panel', UI], // 焦點框
  ['warn', 'changed', UI], // 改過的格子左邊的色條
];

describe.each(Object.entries(themes))('%s 模式的色彩 token', (_name, t) => {
  it.each(PAIRS)('%s 疊在 %s 上至少 %s:1', (fg, bg, min) => {
    expect(t[fg], `缺 --${fg}`).toBeDefined();
    expect(t[bg], `缺 --${bg}`).toBeDefined();
    expect(contrast(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(min);
  });

  // 底色要分得出層次：表頭、灰格、斜線各自和一般格子不同
  it.each([
    ['head', 'panel'],
    ['recessed', 'panel'],
    ['recessed', 'head'],
    ['hatch', 'panel'],
  ])('--%s 和 --%s 看得出差別', (a, b) => {
    expect(contrast(t[a]!, t[b]!)).toBeGreaterThanOrEqual(1.1);
  });
});
