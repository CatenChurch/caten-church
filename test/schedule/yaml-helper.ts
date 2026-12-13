// 測試用 YAML 輔助模組（僅供迴歸／golden 測試讀寫範例 YAML，產品程式碼已全面改為純 JSON）。
import { dump as yamlDump, load as yamlLoad } from 'js-yaml';
import { type Config, buildServices, fromDict } from '../../src/schedule/config';
import {
  type FixedRow,
  type FormConfig,
  fixedFromRaw,
  fromRaw,
  sortForm,
  toRaw,
} from '../../src/schedule/normalize';
import type { Prepared } from '../../src/schedule/pipeline';

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseYamlObject(text: string): Record<string, unknown> {
  // JSON_SCHEMA 以外的型別（例如日期）也接受，跟 PyYAML safe_load 一樣
  const raw: unknown = yamlLoad(text);
  if (!isRecord(raw)) throw new Error('設定檔是空的或格式不對');
  return raw;
}

export function loadYaml(text: string): Config {
  return fromDict(parseYamlObject(text));
}

export function prepare(yamlText: string): Prepared {
  const cfg = loadYaml(yamlText);
  const services = buildServices(cfg);
  return { cfg, services };
}

/** 讀 YAML 設定檔（plugin 用的格式）轉成表單格式。 */
export function fromYaml(text: string): FormConfig {
  return fromRaw(parseYamlObject(text));
}

/** 讀 YAML 設定檔裡的 `fixed:`（指定格子）。 */
export function fixedFromYaml(text: string): FixedRow[] {
  return fixedFromRaw(parseYamlObject(text));
}

/** 表單格式轉成 YAML 設定檔文字（排班程式、plugin 和「進階」匯出都用這份）。 */
export function toYaml(f: FormConfig, fixed: FixedRow[] = []): string {
  const head =
    `# 茄典教會 ${f.year} 年服事表設定\n` +
    '# 這份是從網站「設定」的表單產生的；要改請到網站改，或在「進階」整份匯入。\n\n';
  return head + yamlDump(toRaw(sortForm(f), fixed), { lineWidth: -1, noRefs: true, flowLevel: 2 });
}

export function dumpYamlFragment(v: Record<string, unknown>): string {
  return Object.keys(v).length ? yamlDump(v, { flowLevel: 2, lineWidth: -1 }) : '';
}

export function loadYamlFragment(text: string): unknown {
  return text.trim() ? yamlLoad(text) : {};
}
