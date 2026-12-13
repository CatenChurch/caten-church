// 打包排服事表前端（app.js + lazy chunks）、瀏覽器排班 Web Worker（solver.js、highs.wasm）與 Node CLI（dist/cli.mjs）。
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';

rmSync('public/schedules/assets', { recursive: true, force: true });
mkdirSync('public/schedules/assets', { recursive: true });
copyFileSync('node_modules/highs/build/highs.wasm', 'public/schedules/assets/highs.wasm');
const common = { bundle: true, sourcemap: true, target: 'es2022', logLevel: 'warning' };
// 工作台的前端壓縮並開啟 code splitting，讓 Excel 讀寫等重型套件按需載入。求解器裡有 Emscripten 產生的程式，先不動
const browser = { ...common, minify: true };
await build({
  ...browser,
  entryPoints: { app: 'src/app/schedule/main.ts' },
  outdir: 'public/schedules/assets',
  format: 'esm',
  splitting: true,
  chunkNames: 'chunks/[name]-[hash]',
});
await build({
  ...common,
  entryPoints: ['src/solver/worker.ts'],
  outfile: 'public/schedules/assets/solver.js',
  format: 'esm',
  external: ['node:*', 'fs', 'path', 'crypto', 'module', 'url', 'worker_threads'],
});
await build({
  ...common,
  entryPoints: ['scripts/cli.ts'],
  outfile: 'dist/cli.mjs',
  format: 'esm',
  platform: 'node',
  packages: 'external',
});
