// 工作台不用瀏覽器原生的 confirm()／alert()／prompt()：有些瀏覽器會自動取消，按了沒反應。
// 一律用 src/app/schedule/dialog.ts 的 ask()／tell()。
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const dir = new URL('../../src/app/schedule/', import.meta.url);

describe('工作台的確認框', () => {
  it('不呼叫瀏覽器原生的 confirm、alert、prompt', () => {
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.ts'))) {
      const code = readFileSync(new URL(f, dir), 'utf8')
        .split('\n')
        .filter((l) => !l.trim().startsWith('//'))
        .join('\n');
      expect(code, f).not.toMatch(/(?<![\w.])(confirm|alert|prompt)\(/);
    }
  });
});
