// 「對調兩格」的純資料與變更計算（與 UI 元件分離，方便單元測試）。
import type { CellPatch } from '../../../schedule/api-types';
import { label } from '../../../schedule/config';

export interface SwapTarget {
  date: string;
  role: string;
  names: string[];
}

export interface SwapPlan {
  changes: CellPatch[];
  summary: string;
  confirmMessage: string;
  flash: string;
}

export const sameNames = (a: readonly string[] = [], b: readonly string[] = []): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

const formatNames = (names: readonly string[]): string => names.join('、') || '空白';

/**
 * 產生同崗位兩格對調的 patch 與說明文字。
 * 兩格目前的人完全一樣時回傳 null（不需要對調）。
 */
export function buildSwapPatch(first: SwapTarget, second: SwapTarget): SwapPlan | null {
  if (first.role !== second.role) {
    throw new Error(`只能對調同一個崗位（${first.role} 與 ${second.role} 不同）`);
  }
  if (first.date === second.date) {
    throw new Error('不能跟同一格對調');
  }
  if (sameNames(first.names, second.names)) {
    return null;
  }

  // 依日期先後排序，讓變更紀錄與確認訊息順序一致、好讀
  const [a, b] = first.date <= second.date ? [first, second] : [second, first];
  const aLabel = label(a.date);
  const bLabel = label(b.date);
  const aNames = formatNames(a.names);
  const bNames = formatNames(b.names);

  return {
    changes: [
      { date: a.date, role: a.role, names: [...b.names], expect: [...a.names] },
      { date: b.date, role: b.role, names: [...a.names], expect: [...b.names] },
    ],
    summary: `對調 ${a.role}：${aLabel}（${aNames}）↔ ${bLabel}（${bNames}）`,
    confirmMessage:
      `要對調這兩格的「${a.role}」嗎？\n\n` +
      `${aLabel}：${aNames} → ${bNames}\n` +
      `${bLabel}：${bNames} → ${aNames}`,
    flash: `已對調 ${a.role}：${aLabel} ↔ ${bLabel}`,
  };
}
