export type PriceField = 'open' | 'high' | 'low' | 'close' | 'volume';

/** 條件式左右兩邊可以放的東西: 價格欄位 / 指標輸出 / 固定數值 */
export type Operand =
  | { kind: 'price'; field: PriceField }
  | { kind: 'indicator'; defId: string; params: Record<string, number>; output: string }
  | { kind: 'value'; value: number };

export type CompareOp = 'gt' | 'lt' | 'gte' | 'lte' | 'crossAbove' | 'crossBelow';

export interface Condition {
  id: string;
  left: Operand;
  op: CompareOp;
  right: Operand;
}

export interface RuleGroup {
  logic: 'and' | 'or';
  conditions: Condition[];
}

import type { Timeframe } from '../api';

export const INTRADAY_TFS: Timeframe[] = ['60m', '5m'];
export const isIntraday = (tf: Timeframe) => INTRADAY_TFS.includes(tf);

/** 盤中 (60分/5分) 策略專用設定 */
export interface IntradaySettings {
  flatAtClose: boolean; // 當沖: 每日最後一根 K 棒收盤強制平倉, 不留倉過夜
  entryStart: string | null; // 'HH:MM' 最早進場時間 (成交時間)
  entryEnd: string | null; // 'HH:MM' 最晚進場時間
}

/**
 * 雙標的反手 (例如 SOXL / SOXS): 共用一筆資金, 同時只持有一檔.
 * 標的 A 用策略原本的 entry / exit, 標的 B 用 entryB / exitB; 條件各自用自己的 K 線與指標計算.
 * A 沒有買進條件時, A 只當訊號來源 (搭配 bUsesA), 買進持有的比較對象改用 B.
 */
export interface PairSettings {
  symbolA: string;
  symbolB: string;
  entryB: RuleGroup;
  exitB: RuleGroup;
  /** true = B 的買賣條件也用 A 的 K 線與指標計算 (例如 SOXS 看 SOXL 的均線) */
  bUsesA?: boolean;
  /** 空手時順勢持有 B (主訊號一出現就讓位) */
  trend?: TrendHold | null;
  /** 紅綠燈: 依 A 的均線決定能不能做、用多少資金 */
  lamp?: Lamp | null;
  /** 大波段部位: 跟主策略同時持有 B, 用閒置的現金 */
  wave?: Wave | null;
}

/**
 * 大波段部位, 每根收盤判斷, 跟主策略的部位各自買賣 (可以同時持有):
 * 買 = A 收盤高於 lookback 根之前, 而且不是紅燈; 進場用總資金的 pct%, 現金不夠就用剩下的.
 * 賣 = 不再高於 lookback 根之前 / 紅燈 / B 收盤從這段的最高收盤價回落超過 trailPct%.
 * 回落賣出後, 等 B 收盤創 reentry 根新高 (或 A 的條件中斷後重新成立) 才買回. 停損 / 停利不套用.
 */
export interface Wave {
  pct: number;
  lookback: number;
  trailPct: number;
  reentry: number;
}

/**
 * 紅綠燈, 每根收盤用標的 A 的 K 線判斷:
 * 綠 = 短均線 ≥ 長均線, 用策略原本的部位大小; 黃 = 短均線 < 長均線但收盤 ≥ 短均線, 改用 yellowPct% 的資金;
 * 紅 = 短均線 < 長均線且收盤 < 短均線, 不買進, 持有中的部位賣出. 均線還算不出來時當作紅燈.
 * 部位大小在買進時決定, 持有期間由綠轉黃不調整.
 */
export interface Lamp {
  fast: number;
  slow: number;
  yellowPct: number;
}

/**
 * 順勢部位: 主策略空手、而且 when 成立時, 用 pct% 的資金持有標的 B.
 * when 一律用 B 自己的 K 線計算. trailPct: 收盤從這段趨勢的最高收盤價回落超過這個比例就離場,
 * 之後要等收盤再創這段的新高, 或趨勢結束後重新成立, 才會再進場. 策略的停損 / 停利不套用在這個部位.
 */
export interface TrendHold {
  pct: number;
  when: RuleGroup;
  trailPct: number | null;
}

export interface Strategy {
  id: string;
  name: string;
  timeframe: Timeframe; // 策略使用的 K 線週期 (與圖表週期無關)
  intraday: IntradaySettings;
  direction: 'long' | 'short';
  entry: RuleGroup;
  exit: RuleGroup;
  stopLossPct: number | null; // 停損 %, null = 不使用
  takeProfitPct: number | null; // 停利 %
  initialCapital: number;
  /** vol = 依波動率: 部位 = min(100%, value% ÷ 該標的近 20 根年化波動率), 進場時決定, 持有期間不調整 */
  sizing: { mode: 'percent' | 'shares' | 'amount' | 'vol'; value: number };
  feePct: number; // 手續費 % (買賣各收一次)
  minFee: number; // 每筆最低手續費
  taxPct: number; // 交易稅 % (僅賣出時收)
  dayTradeTaxPct: number; // 當沖交易稅 % (同一天買賣時取代 taxPct; 台股現股當沖 0.15%)
  fillAt: 'nextOpen' | 'close'; // 訊號成立後的成交價
  startDate: string | null; // 'YYYY-MM-DD', 只回測此日之後
  endDate?: string | null; // 'YYYY-MM-DD', 回測到此日 (含) 為止; 空白 = 到最新
  pair?: PairSettings | null; // 有設定 = 雙標的反手策略 (只做多)
}

export const OP_LABEL: Record<CompareOp, string> = {
  gt: '>',
  lt: '<',
  gte: '≥',
  lte: '≤',
  crossAbove: '向上穿越',
  crossBelow: '向下穿越',
};

export const PRICE_LABEL: Record<PriceField, string> = {
  open: '開盤價',
  high: '最高價',
  low: '最低價',
  close: '收盤價',
  volume: '成交量',
};
