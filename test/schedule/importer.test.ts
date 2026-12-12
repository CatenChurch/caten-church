import { describe, expect, it } from 'vitest';
import { cellKey } from '../../src/schedule/config';
import { prepare } from '../../src/schedule/pipeline';
import { diffImport, parseCellDate, parseCsv } from '../../src/app/schedule/importer';

// 只用假名字
const YAML = `year: 2027
roles:
  - name: 司會
    pool: [王小明, 李小華]
  - name: 司琴
    pool: [陳大文, 林美玲]
  - name: 領唱
    input: true
fixed:
  1/3: {領唱: 張領唱}
extra_services:
  - {date: 12/31, name: 年末禱告會, roles: [司琴]}
rules: []
`;
const prep = prepare(YAML);

describe('parseCellDate', () => {
  it('reads the date formats people type or export', () => {
    expect(parseCellDate('1/3', 2027)).toBe('2027-01-03');
    expect(parseCellDate('2027/1/10', 2026)).toBe('2027-01-10');
    expect(parseCellDate('2027-01-17', 2027)).toBe('2027-01-17');
    expect(parseCellDate('1/3長老封立', 2027)).toBe('2027-01-03');
    expect(parseCellDate(new Date(Date.UTC(2027, 0, 24)), 2027)).toBe('2027-01-24');
    expect(parseCellDate('司會', 2027)).toBeNull();
    expect(parseCellDate('13/40', 2027)).toBeNull();
  });
});

describe('diffImport', () => {
  const table = new Map([
    [cellKey('2027-01-03', '司會'), ['王小明']],
    [cellKey('2027-01-10', '司會'), ['李小華']],
  ]);

  it('reads the exported layout (dates across, roles down) and only lists real changes', () => {
    const grid = [
      ['日期', '1/3', '1/10', '1/17'],
      ['行事曆', '新年主日', '', ''],
      ['司會', '王小明', '', '李小華'],
      ['司琴', '陳大文、林美玲', '林美玲', ''],
    ];
    const d = diffImport([grid], prep, table);
    expect(d.changes).toEqual([
      { date: '2027-01-03', role: '司琴', from: [], to: ['陳大文', '林美玲'] },
      { date: '2027-01-10', role: '司琴', from: [], to: ['林美玲'] },
      { date: '2027-01-17', role: '司會', from: [], to: ['李小華'] },
    ]);
  });

  it('leaves blank cells alone unless asked to clear them', () => {
    const grid = [
      ['日期', '1/10'],
      ['司會', ''],
    ];
    expect(diffImport([grid], prep, table).changes).toEqual([]);
    expect(diffImport([grid], prep, table, { clearBlanks: true }).changes).toEqual([
      { date: '2027-01-10', role: '司會', from: ['李小華'], to: [] },
    ]);
  });

  it('reads the public-page layout (dates down, roles across), including special services', () => {
    const grid = parseCsv('﻿日期,司會,司琴\r\n1/17,王小明,\r\n"12/31年末禱告會",,陳大文\r\n');
    const d = diffImport([grid], prep, table);
    expect(d.changes.map((c) => [c.date, c.role, c.to])).toEqual([
      ['2027-01-17', '司會', ['王小明']],
      ['2027-12-31', '司琴', ['陳大文']],
    ]);
  });

  it('skips and reports what it cannot write', () => {
    const grid = [
      ['日期', '1/3', '12/31', '2026/12/27'],
      ['領唱', '別人', '', ''],
      ['司會', '', '王小明', '李小華'],
      ['招待', '某小組', '', ''],
      ['司琴', '新朋友', '', ''],
    ];
    const d = diffImport([grid], prep, table);
    expect(d.skippedFixed).toEqual(['1/3 領唱']);
    expect(d.notACell).toEqual(['12/31 司會']);
    expect(d.unknownDates).toEqual(['2026/12/27']);
    expect(d.unknownRoles).toEqual(['招待']);
    expect(d.unknownNames).toEqual(['新朋友']);
    expect(d.changes).toEqual([{ date: '2027-01-03', role: '司琴', from: [], to: ['新朋友'] }]);
  });

  it('uses the last value when several sheets touch the same cell', () => {
    const a = [
      ['日期', '1/17'],
      ['司會', '王小明'],
    ];
    const b = [
      ['日期', '1/17'],
      ['司會', '李小華'],
    ];
    expect(diffImport([a, b], prep, table).changes[0]!.to).toEqual(['李小華']);
  });
});

describe('parseCsv', () => {
  it('handles quotes, commas and newlines inside quotes', () => {
    expect(parseCsv('a,"b,c","d""e"\n"f\ng",h')).toEqual([
      ['a', 'b,c', 'd"e'],
      ['f\ng', 'h'],
    ]);
  });
});
