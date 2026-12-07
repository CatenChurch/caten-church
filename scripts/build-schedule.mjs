// 打包排服事表前端（app.js）、瀏覽器排班 Web Worker（solver.js、highs.wasm）與 Node CLI（dist/cli.mjs）。
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';

mkdirSync('public/schedules/assets', { recursive: true });
copyFileSync('node_modules/highs/build/highs.wasm', 'public/schedules/assets/highs.wasm');
const common = { bundle: true, sourcemap: true, target: 'es2022', logLevel: 'warning' };
await build({
  ...common,
  entryPoints: ['src/app/schedule/main.ts'],
  outfile: 'public/schedules/assets/app.js',
  format: 'esm',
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
