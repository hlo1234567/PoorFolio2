import type { Candle } from '../api';
import type { Series } from '../indicators';
import { clipToEndDate, computeStats, evalGroup, sharesForBudget, type BacktestResult, type EquityPoint, type Trade } from './engine';
import type { Strategy } from './types';

/**
 * 雙標的反手回測 (只做多, 共用一筆資金, 同時只持有一檔):
 * - 持有 X 時: X 的出場條件成立 → 賣出 X; 另一檔 Y 的買進訊號剛出現 (上一根還不成立) → 賣出 X 並用賣出所得買進 Y (反手)
 * - 空手時: 哪一檔的進場條件成立就買哪一檔 (同一根兩檔都成立時以 A 為優先)
 * - 停損 / 停利、手續費、交易稅、部位大小沿用策略設定
 * 兩檔只在「都有 K 棒」的時間點交易; 條件各自用自己的完整 K 線計算.
 */
export function runPairBacktest(s: Strategy, allA: Candle[], allB: Candle[]): BacktestResult {
  const candlesA = clipToEndDate(s, allA);
  const candlesB = clipToEndDate(s, allB);
  const pair = s.pair!;
  const warnings: string[] = [];
  const legs = {
    A: { symbol: pair.symbolA, candles: candlesA, entry: s.entry, exit: s.exit },
    B: { symbol: pair.symbolB, candles: candlesB, entry: pair.entryB, exit: pair.exitB },
  };
  type Leg = keyof typeof legs;
  const other = (l: Leg): Leg => (l === 'A' ? 'B' : 'A');

  // 各自計算訊號
  const sig = {} as Record<Leg, { entry: boolean[]; exit: boolean[] }>;
  const cacheA = new Map<string, Series>();
  for (const l of ['A', 'B'] as Leg[]) {
    const src = l === 'B' && pair.bUsesA ? candlesA : legs[l].candles;
    const cache = src === candlesA ? cacheA : new Map<string, Series>();
    sig[l] = { entry: evalGroup(legs[l].entry, src, cache), exit: evalGroup(legs[l].exit, src, cache) };
  }
  if (!s.entry.conditions.length && !pair.entryB.conditions.length) warnings.push('兩檔都尚未設定進場條件');

  // 對齊兩檔共同的時間點
  const idxB = new Map(candlesB.map((c, i) => [c.time, i]));
  const steps: { ia: number; ib: number }[] = [];
  candlesA.forEach((c, ia) => {
    const ib = idxB.get(c.time);
    if (ib != null) steps.push({ ia, ib });
  });
  const missing = candlesA.length + candlesB.length - 2 * steps.length;
  if (missing > 0) warnings.push(`兩檔有 ${missing} 根 K 棒時間對不上, 這些時間點不交易`);
  const n = steps.length;
  const bar = (l: Leg, k: number) => legs[l].candles[l === 'A' ? steps[k].ia : steps[k].ib];
  const at = (l: Leg, k: number) => (l === 'A' ? steps[k].ia : steps[k].ib);
  /** 訊號陣列的索引: B 用 A 的指標時, 對應到 A 的 K 棒 */
  const si = (l: Leg, k: number) => (l === 'B' && pair.bUsesA ? steps[k].ia : at(l, k));

  let startK = 0;
  if (s.startDate) {
    const t = Date.parse(s.startDate + 'T00:00:00Z') / 1000;
    startK = steps.findIndex((x) => candlesA[x.ia].time >= t);
    if (startK < 0) startK = n;
  }

  const fee = s.feePct / 100;
  const feeOf = (price: number, shares: number) => (price * shares === 0 ? 0 : Math.max(price * shares * fee, s.minFee));
  const DAY = 86400;
  const taxRate = (dayTrade: boolean) => (dayTrade ? s.dayTradeTaxPct ?? s.taxPct : s.taxPct) / 100;

  interface Pos { leg: Leg; k: number; entryPrice: number; shares: number; entryFee: number; runUp: number; drawdown: number }
  let cash = s.initialCapital;
  let pos: Pos | null = null;
  let pending: { exit: boolean; enter: Leg | null } = { exit: false, enter: null };
  const trades: Trade[] = [];
  const equity: EquityPoint[] = [];
  let barsInMarket = 0;
  const bhBase = n > startK ? bar('A', startK).close : 0;

  const sizeFor = (price: number) => {
    if (s.sizing.mode === 'shares') return Math.max(0, Math.floor(s.sizing.value));
    const budget = s.sizing.mode === 'amount' ? s.sizing.value : (cash * Math.min(s.sizing.value, 100)) / 100;
    return sharesForBudget(budget, price, fee, s.minFee);
  };

  const open = (leg: Leg, k: number, price: number) => {
    const shares = sizeFor(price);
    if (shares <= 0) {
      if (!warnings.includes('資金不足以買進 1 股, 部分訊號被略過')) warnings.push('資金不足以買進 1 股, 部分訊號被略過');
      return;
    }
    pos = { leg, k, entryPrice: price, shares, entryFee: feeOf(price, shares), runUp: 0, drawdown: 0 };
  };

  const close = (k: number, price: number, reason: Trade['exitReason']) => {
    const p = pos!;
    const entryBar = bar(p.leg, p.k);
    const exitBar = bar(p.leg, k);
    const dayTrade = reason !== 'open' && Math.floor(entryBar.time / DAY) === Math.floor(exitBar.time / DAY);
    const exitCost = reason === 'open' ? 0 : feeOf(price, p.shares) + price * p.shares * taxRate(dayTrade);
    const costs = p.entryFee + exitCost;
    const pnl = (price - p.entryPrice) * p.shares - costs;
    if (reason !== 'open') cash += pnl;
    trades.push({
      no: trades.length + 1,
      side: 'long',
      symbol: legs[p.leg].symbol,
      entryIdx: at(p.leg, p.k),
      entryTime: entryBar.time,
      entryPrice: p.entryPrice,
      exitIdx: reason === 'open' ? null : at(p.leg, k),
      exitTime: reason === 'open' ? null : exitBar.time,
      exitPrice: price,
      exitReason: reason,
      shares: p.shares,
      costs,
      pnl,
      pnlPct: (pnl / (p.entryPrice * p.shares)) * 100,
      bars: k - p.k + (reason === 'open' ? 1 : 0),
      runUp: p.runUp,
      drawdown: p.drawdown,
    });
    pos = null;
  };

  for (let k = startK; k < n; k++) {
    // 1) 上一根收盤的訊號在本根開盤成交: 先賣後買 (反手時用賣出所得買進)
    if (pending.exit && pos) close(k, bar((pos as Pos).leg, k).open, 'signal');
    if (pending.enter && !pos) open(pending.enter, k, bar(pending.enter, k).open);
    pending = { exit: false, enter: null };

    // 2) 持有中的那檔: 盤中停損 / 停利 (同一根都觸及時保守假設先停損)
    if (pos) {
      const p = pos as Pos;
      const b = bar(p.leg, k);
      const sl = s.stopLossPct != null ? p.entryPrice * (1 - s.stopLossPct / 100) : null;
      const tp = s.takeProfitPct != null ? p.entryPrice * (1 + s.takeProfitPct / 100) : null;
      if (sl != null && b.low <= sl) close(k, b.open <= sl ? b.open : sl, 'stopLoss');
      else if (tp != null && b.high >= tp) close(k, b.open >= tp ? b.open : tp, 'takeProfit');
    }
    if (pos) {
      const p = pos as Pos;
      const b = bar(p.leg, k);
      p.runUp = Math.max(p.runUp, (b.high - p.entryPrice) * p.shares);
      p.drawdown = Math.min(p.drawdown, (b.low - p.entryPrice) * p.shares);
    }

    // 3) 收盤判斷訊號
    const want = (l: Leg, kind: 'entry' | 'exit') => sig[l][kind][si(l, k)];
    // 另一檔的買進訊號「剛出現」(這一根成立、上一根不成立); 用條件持續成立來反手會每根來回切換
    const fresh = (l: Leg) => want(l, 'entry') && !(si(l, k) > 0 && sig[l].entry[si(l, k) - 1]);
    let doExit = false;
    let enter: Leg | null = null;
    if (pos) {
      const x = (pos as Pos).leg;
      const y = other(x);
      const switchToY = fresh(y) && !want(y, 'exit');
      if (want(x, 'exit') || switchToY) doExit = true;
      if (switchToY) enter = y;
    } else {
      const okA = want('A', 'entry') && !want('A', 'exit');
      const okB = want('B', 'entry') && !want('B', 'exit');
      if (okA && okB && !warnings.some((w) => w.startsWith('同一根兩檔')))
        warnings.push('同一根兩檔都出現買進訊號時, 以標的 A 為優先');
      enter = okA ? 'A' : okB ? 'B' : null;
    }
    if (s.fillAt === 'close') {
      if (doExit && pos) close(k, bar((pos as Pos).leg, k).close, 'signal');
      if (enter && !pos) open(enter, k, bar(enter, k).close);
    } else if (k + 1 < n) {
      pending = { exit: doExit, enter };
    }

    if (pos) barsInMarket++;
    const p = pos as Pos | null;
    const unreal = p ? (bar(p.leg, k).close - p.entryPrice) * p.shares - p.entryFee : 0;
    equity.push({
      time: bar('A', k).time,
      equity: cash + unreal,
      buyHold: bhBase ? (s.initialCapital * bar('A', k).close) / bhBase : s.initialCapital,
    });
  }
  if (pos) close(n - 1, bar((pos as Pos).leg, n - 1).close, 'open');

  const alignedA = steps.map((x) => candlesA[x.ia]);
  return { trades, equity, stats: computeStats(s, trades, equity, alignedA, startK, barsInMarket), startIdx: startK, warnings };
}
