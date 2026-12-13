// 分層：API 路由只管權限、輸入檢查和回應；讀寫資料庫都在 src/data/。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('服事表的分層', () => {
  it('API 路由裡沒有 SQL', () => {
    const code = readFileSync(
      new URL('../../src/routes/schedules-api.ts', import.meta.url),
      'utf8',
    );
    expect(code).not.toMatch(/\.prepare\(|drizzle\(/);
  });
});
