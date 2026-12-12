import { describe, expect, it } from 'vitest';
import { fmtTime } from '../../src/app/schedule/time';

const shown = (iso: string) => new Date(iso).toLocaleString('zh-TW', { hour12: false });

describe('fmtTime', () => {
  it('formats ISO timestamps that already end in Z (schedule_changes.at)', () => {
    expect(fmtTime('2026-12-12T05:26:23.123Z')).toBe(shown('2026-12-12T05:26:23.123Z'));
  });

  it('treats SQLite datetime() text as UTC', () => {
    expect(fmtTime('2026-12-12 05:26:23')).toBe(shown('2026-12-12T05:26:23Z'));
  });

  it('keeps explicit offsets', () => {
    expect(fmtTime('2026-12-12T13:26:23+08:00')).toBe(shown('2026-12-12T05:26:23Z'));
  });

  it('never shows Invalid Date', () => {
    expect(fmtTime('')).toBe('');
    expect(fmtTime('not a date')).toBe('not a date');
  });
});
