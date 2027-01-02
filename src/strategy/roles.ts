import type { Strategy } from './types';

/** 兩檔股票的策略裡, 各檔是會買賣還是只用來看訊號 */
export function pairRoles(s: Strategy) {
  const p = s.pair;
  if (!p) return null;
  return {
    aTrades: s.entry.conditions.length > 0,
    bTrades: p.entryB.conditions.length > 0 || !!p.trend || !!p.wave,
    aSignals: !!p.bUsesA || !!p.lamp || !!p.wave, // B 的買賣有參考 A
  };
}

/** 這個策略實際買賣的股票, 給人看的寫法. 單一股票的策略就是圖上那一檔 */
export function targetText(s: Strategy, chartSymbol: string) {
  const r = pairRoles(s);
  if (!r) return chartSymbol;
  const { symbolA: a, symbolB: b } = s.pair!;
  if (r.aTrades === r.bTrades) return `${a} / ${b}`;
  if (r.aTrades) return a;
  return r.aSignals ? `${b} (看 ${a} 訊號)` : b;
}

/** 「買進持有」拿來比較的那一檔 (規則與 pair.ts 相同: A 不買賣時改用 B) */
export const holdSymbol = (s: Strategy, chartSymbol: string) => (s.pair ? (pairRoles(s)!.aTrades ? s.pair.symbolA : s.pair.symbolB) : chartSymbol);
