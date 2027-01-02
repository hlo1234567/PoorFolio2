import type { Candle } from '../api';
import { INDICATOR_MAP, type Series } from '../indicators';
import { isIntraday, type Condition, type Operand, type RuleGroup, type Strategy } from './types';

export interface Trade {
  no: number;
  side: 'long' | 'short';
  entryIdx: number;
  entryTime: number;
  entryPrice: number;
  exitIdx: number | null; // null = 仍持有中
  exitTime: number | null;
  exitPrice: number; // 未平倉時為最後收盤價
  exitReason: 'signal' | 'stopLoss' | 'takeProfit' | 'eod' | 'open' | 'trail' | 'switch' | 'red'; // red = 紅燈出場, eod = 當沖收盤平倉, trail = 順勢部位從高點回落, switch = 順勢部位讓位給主訊號
  shares: number;
  costs: number; // 手續費 + 稅
  pnl: number; // 扣除成本後的淨損益
  pnlPct: number; // 相對進場金額
  bars: number;
  runUp: number; // 持有期間最大浮盈
  drawdown: number; // 持有期間最大浮虧 (負數)
  symbol?: string; // 雙標的策略: 這筆交易的標的
  trend?: boolean; // 這筆是「空手時順勢持有」的部位
  lamp?: LampColor; // 有設定紅綠燈時: 買進訊號當天的燈號
  wave?: boolean; // 這筆是大波段部位
}

export type LampColor = 'green' | 'yellow' | 'red';

export interface EquityPoint {
  time: number;
  equity: number;
  buyHold: number;
}

export interface BacktestStats {
  initialCapital: number;
  finalEquity: number;
  netProfit: number;
  netProfitPct: number;
  buyHoldPct: number;
  cagr: number | null;
  totalTrades: number;
  closedTrades: number;
  winners: number;
  losers: number;
  winRate: number;
  grossProfit: number;
  grossLoss: number;
  profitFactor: number | null;
  avgTrade: number;
  avgTradePct: number;
  avgWin: number;
  avgLoss: number;
  payoffRatio: number | null;
  largestWin: number;
  largestLoss: number;
  maxDrawdown: number;
  maxDrawdownPct: number; // 含未實現: 權益曲線 (持股以收盤價計) 從高點的最大跌幅
  maxDrawdownRealized: number; // 已實現: 只看每筆平倉後的資金
  maxDrawdownRealizedPct: number;
  maxConsecLosses: number;
  avgBars: number;
  totalCosts: number;
  exposurePct: number; // 持倉時間佔比
}

export interface BacktestResult {
  trades: Trade[];
  equity: EquityPoint[];
  stats: BacktestStats;
  startIdx: number;
  warnings: string[];
  lamp?: LampNow; // 有設定紅綠燈時: 最後一根 K 棒的燈號
  wave?: WaveNow; // 有設定大波段部位時: 最後一根 K 棒的狀態
}

/** hold = 該持有, red = 紅燈, wait = 回落賣出後等新高, off = A 沒有高於 lookback 根之前 */
export interface WaveNow {
  state: 'hold' | 'red' | 'wait' | 'off';
  level: number | null; // hold: 收盤跌破這個價就賣; wait: 收盤到這個價以上才買回
}

export interface LampNow {
  color: LampColor;
  time: number;
  close: number;
  fast: number | null;
  slow: number | null;
}

// ---------- 運算元求值 ----------

export function operandKey(o: Operand) {
  if (o.kind === 'price') return `p:${o.field}`;
  if (o.kind === 'value') return `v:${o.value}`;
  return `i:${o.defId}:${JSON.stringify(o.params)}:${o.output}`;
}

export function evalOperand(o: Operand, c: Candle[], cache: Map<string, Series>): Series {
  const key = operandKey(o);
  const hit = cache.get(key);
  if (hit) return hit;
  let s: Series;
  if (o.kind === 'price') s = c.map((x) => x[o.field]);
  else if (o.kind === 'value') s = c.map(() => o.value);
  else {
    const def = INDICATOR_MAP[o.defId];
    if (!def) throw new Error(`未知指標 ${o.defId}`);
    const allKey = `i:${o.defId}:${JSON.stringify(o.params)}`;
    let all = cache.get(allKey) as unknown as Record<string, Series> | undefined;
    if (!all) {
      all = def.compute(c, o.params);
      cache.set(allKey, all as unknown as Series);
    }
    s = all[o.output] ?? c.map(() => null);
  }
  cache.set(key, s);
  return s;
}

function evalCondition(cond: Condition, c: Candle[], cache: Map<string, Series>): boolean[] {
  const L = evalOperand(cond.left, c, cache);
  const R = evalOperand(cond.right, c, cache);
  return L.map((l, i) => {
    const r = R[i];
    if (l == null || r == null) return false;
    switch (cond.op) {
      case 'gt': return l > r;
      case 'lt': return l < r;
      case 'gte': return l >= r;
      case 'lte': return l <= r;
      case 'crossAbove':
      case 'crossBelow': {
        if (i === 0) return false;
        const pl = L[i - 1];
        const pr = R[i - 1];
        if (pl == null || pr == null) return false;
        return cond.op === 'crossAbove' ? pl <= pr && l > r : pl >= pr && l < r;
      }
    }
  });
}

export function evalGroup(g: RuleGroup, c: Candle[], cache: Map<string, Series>): boolean[] {
  if (g.conditions.length === 0) return c.map(() => false);
  const parts = g.conditions.map((cond) => evalCondition(cond, c, cache));
  return c.map((_, i) => (g.logic === 'and' ? parts.every((p) => p[i]) : parts.some((p) => p[i])));
}

// ---------- 回測主程式 ----------

/**
 * 每筆交易結束後的累計資產 (起始資金 + 到這筆為止的淨損益) 與相對起始資金的累計報酬率, 以交易編號查詢.
 * 照賣出順序累加, 持有中的排最後: 大波段會跟其他交易重疊, 買進順序不等於賣出順序.
 */
export function tradeLedger(trades: Trade[], initialCapital: number): Map<number, { assets: number; pct: number }> {
  let assets = initialCapital;
  const sorted = [...trades].sort((a, b) => (a.exitTime ?? Infinity) - (b.exitTime ?? Infinity) || a.no - b.no);
  return new Map(sorted.map((t) => [t.no, { assets: (assets += t.pnl), pct: (assets / initialCapital - 1) * 100 }]));
}

/**
 * 在預算內最多能買幾股: 股價 x 股數 + 手續費 (含最低手續費) 不可超過預算.
 * 只用費率估算會在小額交易時超支 (例: 本金 1 萬買低價股, 最低手續費 20 元讓現金變成負數).
 */
export function sharesForBudget(budget: number, price: number, feeRate: number, minFee: number): number {
  if (!(budget > 0) || !(price > 0)) return 0;
  let shares = Math.floor(budget / (price * (1 + feeRate)));
  const cost = (n: number) => price * n + (n > 0 ? Math.max(price * n * feeRate, minFee) : 0);
  while (shares > 0 && cost(shares) > budget + 1e-9) shares--;
  return shares;
}

export const VOL_LOOKBACK = 20;
// ponytail: 盤中根數以美股每日 6.5 小時計; 台股盤中會高估波動率 (部位偏小), 需要時再依市場區分
const BARS_PER_YEAR: Record<Strategy['timeframe'], number> = { '1M': 12, '1W': 52, '1D': 252, '60m': 252 * 7, '5m': 252 * 78 };

/** 依波動率決定的資金比例 (0~1); 只用到第 i 根 (訊號那根) 為止的收盤價. 資料不足回傳 null */
export function volWeight(c: Candle[], i: number, targetPct: number, tf: Strategy['timeframe'] = '1D'): number | null {
  if (i < VOL_LOOKBACK) return null;
  const r: number[] = [];
  for (let k = i - VOL_LOOKBACK + 1; k <= i; k++) r.push(Math.log(c[k].close / c[k - 1].close));
  const mean = r.reduce((a, b) => a + b, 0) / r.length;
  const vol = Math.sqrt(r.reduce((a, b) => a + (b - mean) ** 2, 0) / r.length) * Math.sqrt(BARS_PER_YEAR[tf]);
  if (!isFinite(vol)) return null;
  return vol > 0 ? Math.min(1, targetPct / 100 / vol) : 1;
}

/** 依策略的「每次下單」設定算股數; sigIdx = 訊號成立的那根 K 棒 */
export function sharesFor(s: Strategy, cash: number, price: number, c: Candle[], sigIdx: number): number {
  const { mode, value } = s.sizing;
  if (mode === 'shares') return Math.max(0, Math.floor(value));
  const pct = mode === 'vol' ? (volWeight(c, sigIdx, value, s.timeframe) ?? 0) : Math.min(value, 100) / 100;
  return sharesForBudget(mode === 'amount' ? value : cash * pct, price, s.feePct / 100, s.minFee);
}

interface Position {
  entryIdx: number;
  entryPrice: number;
  shares: number;
  entryFee: number;
  entryTax: number; // 放空時進場那一腳是賣出, 要收交易稅
  entryCost: number;
  runUp: number;
  drawdown: number;
}

/** 截止日: 只保留該日 (含) 以前的 K 棒, 之後的資料當作不存在 (持倉在最後一根以「持有中」結算) */
export function clipToEndDate(s: Strategy, candles: Candle[]): Candle[] {
  if (!s.endDate) return candles;
  const end = Date.parse(s.endDate + 'T00:00:00Z') / 1000 + 86400;
  if (!Number.isFinite(end)) return candles;
  let k = candles.length;
  while (k > 0 && candles[k - 1].time >= end) k--;
  return k === candles.length ? candles : candles.slice(0, k);
}

export function runBacktest(strategy: Strategy, allCandles: Candle[]): BacktestResult {
  const s = strategy;
  const candles = clipToEndDate(s, allCandles);
  const n = candles.length;
  const warnings: string[] = [];
  const cache = new Map<string, Series>();
  const entrySig = evalGroup(s.entry, candles, cache);
  const exitSig = evalGroup(s.exit, candles, cache);
  if (s.entry.conditions.length === 0) warnings.push(`尚未設定${s.direction === 'long' ? '買進' : '放空'}條件`);
  if (s.exit.conditions.length === 0 && s.stopLossPct == null && s.takeProfitPct == null)
    warnings.push(`沒有${s.direction === 'long' ? '賣出' : '回補'}條件、停損或停利, 會一直持有到最後`);

  const dir = s.direction === 'long' ? 1 : -1;
  const fee = s.feePct / 100;
  const feeOf = (price: number, shares: number) => (price * shares === 0 ? 0 : Math.max(price * shares * fee, s.minFee));
  // 同一天買賣 (當沖) 適用當沖交易稅率
  const DAY = 86400;
  const dayOf = (i: number) => Math.floor(candles[i].time / DAY);
  const taxRate = (dayTrade: boolean) => (dayTrade ? s.dayTradeTaxPct ?? s.taxPct : s.taxPct) / 100;

  // ---------- 盤中設定 ----------
  const intraday = isIntraday(s.timeframe ?? '1D');
  const flat = intraday && !!s.intraday?.flatAtClose;
  const barSeconds = s.timeframe === '5m' ? 300 : s.timeframe === '60m' ? 3600 : DAY;
  const lastOfDay = (i: number) => i === n - 1 || dayOf(i + 1) !== dayOf(i);
  const hhmm = (v: string | null | undefined) => {
    if (!v) return null;
    const [h, m] = v.split(':').map(Number);
    return isFinite(h) && isFinite(m) ? h * 60 + m : null;
  };
  const winStart = intraday ? hhmm(s.intraday?.entryStart) : null;
  const winEnd = intraday ? hhmm(s.intraday?.entryEnd) : null;
  /** 訊號在第 i 根收盤成立時, 是否允許進場 (以實際成交時間判斷進場時段) */
  const entryAllowed = (i: number) => {
    if (flat && lastOfDay(i)) return false; // 當沖: 收盤那根不再進場, 訊號也不留到隔天
    if (winStart == null && winEnd == null) return true;
    const fillTime = s.fillAt === 'close' ? candles[i].time + barSeconds : i + 1 < n ? candles[i + 1].time : candles[i].time + barSeconds;
    const minute = Math.floor((fillTime % DAY) / 60);
    return (winStart == null || minute >= winStart) && (winEnd == null || minute <= winEnd);
  };

  let startIdx = 0;
  if (s.startDate) {
    const t = Date.parse(s.startDate + 'T00:00:00Z') / 1000;
    startIdx = candles.findIndex((x) => x.time >= t);
    if (startIdx < 0) startIdx = n;
  }

  let cash = s.initialCapital; // 已實現權益
  let pos: Position | null = null;
  let pendingEntry = false;
  let pendingExit = false;
  const trades: Trade[] = [];
  const equity: EquityPoint[] = [];
  let barsInMarket = 0;
  const bhBase = candles[startIdx]?.close;

  const open = (i: number, price: number, sigIdx: number) => {
    const shares = sharesFor(s, cash, price, candles, sigIdx);
    if (shares <= 0) {
      if (!warnings.includes('資金不足以買進 1 股, 部分訊號被略過')) warnings.push('資金不足以買進 1 股, 部分訊號被略過');
      return;
    }
    const entryFee = feeOf(price, shares);
    const entryTax = dir === -1 ? price * shares * taxRate(false) : 0;
    pos = { entryIdx: i, entryPrice: price, shares, entryFee, entryTax, entryCost: entryFee + entryTax, runUp: 0, drawdown: 0 };
  };

  const close = (i: number, price: number, reason: Trade['exitReason']) => {
    const p = pos!;
    const dayTrade = reason !== 'open' && dayOf(p.entryIdx) === dayOf(i);
    // 賣出那一腳收稅: 做多是出場, 做空是進場 (當沖時改用當沖稅率)
    const entryTax = dir === -1 ? p.entryPrice * p.shares * taxRate(dayTrade) : 0;
    const exitCost = reason === 'open' ? 0 : feeOf(price, p.shares) + (dir === 1 ? price * p.shares * taxRate(dayTrade) : 0);
    const gross = (price - p.entryPrice) * p.shares * dir;
    const costs = p.entryFee + entryTax + exitCost;
    const pnl = gross - costs;
    if (reason !== 'open') cash += pnl;
    trades.push({
      no: trades.length + 1,
      side: s.direction,
      entryIdx: p.entryIdx,
      entryTime: candles[p.entryIdx].time,
      entryPrice: p.entryPrice,
      exitIdx: reason === 'open' ? null : i,
      exitTime: reason === 'open' ? null : candles[i].time,
      exitPrice: price,
      exitReason: reason,
      shares: p.shares,
      costs,
      pnl,
      pnlPct: (pnl / (p.entryPrice * p.shares)) * 100,
      bars: i - p.entryIdx + (reason === 'open' ? 1 : 0),
      runUp: p.runUp,
      drawdown: p.drawdown,
    });
    pos = null;
  };

  for (let i = startIdx; i < n; i++) {
    const bar = candles[i];

    // 1) 上一根收盤產生的訊號, 在本根開盤成交
    if (pendingExit && pos) close(i, bar.open, 'signal');
    if (pendingEntry && !pos) open(i, bar.open, i - 1);
    pendingExit = pendingEntry = false;

    // 2) 盤中停損 / 停利 (同一根同時觸及時保守假設先停損)
    if (pos) {
      const p: Position = pos;
      const sl = s.stopLossPct != null ? p.entryPrice * (1 - (dir * s.stopLossPct) / 100) : null;
      const tp = s.takeProfitPct != null ? p.entryPrice * (1 + (dir * s.takeProfitPct) / 100) : null;
      const adverse = dir === 1 ? bar.low : bar.high;
      const favorable = dir === 1 ? bar.high : bar.low;
      const gapPast = (level: number, against: boolean) => (against ? (dir === 1 ? bar.open <= level : bar.open >= level) : dir === 1 ? bar.open >= level : bar.open <= level);
      if (sl != null && (dir === 1 ? adverse <= sl : adverse >= sl)) {
        close(i, gapPast(sl, true) ? bar.open : sl, 'stopLoss');
      } else if (tp != null && (dir === 1 ? favorable >= tp : favorable <= tp)) {
        close(i, gapPast(tp, false) ? bar.open : tp, 'takeProfit');
      }
    }

    // 持倉期間最大浮盈/浮虧
    if (pos) {
      const p: Position = pos;
      const best = ((dir === 1 ? bar.high : bar.low) - p.entryPrice) * p.shares * dir;
      const worst = ((dir === 1 ? bar.low : bar.high) - p.entryPrice) * p.shares * dir;
      p.runUp = Math.max(p.runUp, best);
      p.drawdown = Math.min(p.drawdown, worst);
    }

    // 3) 收盤判斷訊號
    if (pos && exitSig[i]) {
      if (s.fillAt === 'close') close(i, bar.close, 'signal');
      else if (i + 1 < n) pendingExit = true;
    }
    if (!pos && entrySig[i] && !(exitSig[i] && s.exit.conditions.length > 0) && entryAllowed(i)) {
      if (s.fillAt === 'close') open(i, bar.close, i);
      else if (i + 1 < n) pendingEntry = true;
    }

    // 4) 當沖: 每日最後一根收盤強制平倉
    if (flat && lastOfDay(i)) {
      if (pos) close(i, bar.close, 'eod');
      pendingExit = false;
    }

    if (pos) barsInMarket++;
    const posNow = pos as Position | null;
    const unreal = posNow ? (bar.close - posNow.entryPrice) * posNow.shares * dir - posNow.entryCost : 0;
    equity.push({
      time: bar.time,
      equity: cash + unreal,
      buyHold: bhBase ? (s.initialCapital * bar.close) / bhBase : s.initialCapital,
    });
  }

  // 未平倉部位以最後收盤價計算浮動損益
  if (pos) close(n - 1, candles[n - 1].close, 'open');

  return { trades, equity, stats: computeStats(s, trades, equity, candles, startIdx, barsInMarket), startIdx, warnings };
}

export function computeStats(
  s: Strategy,
  trades: Trade[],
  equity: EquityPoint[],
  candles: Candle[],
  startIdx: number,
  barsInMarket: number
): BacktestStats {
  const closed = trades.filter((t) => t.exitReason !== 'open');
  const wins = closed.filter((t) => t.pnl > 0);
  const losses = closed.filter((t) => t.pnl <= 0);
  const grossProfit = wins.reduce((a, t) => a + t.pnl, 0);
  const grossLoss = losses.reduce((a, t) => a + t.pnl, 0);
  const finalEquity = equity.length ? equity[equity.length - 1].equity : s.initialCapital;
  const netProfit = finalEquity - s.initialCapital;

  let peak = s.initialCapital;
  let maxDD = 0;
  let maxDDPct = 0;
  for (const e of equity) {
    peak = Math.max(peak, e.equity);
    maxDD = Math.max(maxDD, peak - e.equity);
    if (peak > 0) maxDDPct = Math.max(maxDDPct, ((peak - e.equity) / peak) * 100);
  }

  // 已實現回撤: 資金只在平倉時變動, 持有中的漲跌不計
  let rCash = s.initialCapital;
  let rPeak = rCash;
  let maxDDR = 0;
  let maxDDRPct = 0;
  for (const t of [...closed].sort((a, b) => (a.exitTime ?? 0) - (b.exitTime ?? 0))) {
    rCash += t.pnl;
    rPeak = Math.max(rPeak, rCash);
    maxDDR = Math.max(maxDDR, rPeak - rCash);
    if (rPeak > 0) maxDDRPct = Math.max(maxDDRPct, ((rPeak - rCash) / rPeak) * 100);
  }

  let consec = 0;
  let maxConsec = 0;
  for (const t of closed) {
    consec = t.pnl <= 0 ? consec + 1 : 0;
    maxConsec = Math.max(maxConsec, consec);
  }

  const first = candles[startIdx];
  const last = candles[candles.length - 1];
  const years = first && last ? (last.time - first.time) / (365.25 * 86400) : 0;
  const avgWin = wins.length ? grossProfit / wins.length : 0;
  const avgLoss = losses.length ? grossLoss / losses.length : 0;
  const bhLast = equity.length ? equity[equity.length - 1].buyHold : s.initialCapital;

  return {
    initialCapital: s.initialCapital,
    finalEquity,
    netProfit,
    netProfitPct: (netProfit / s.initialCapital) * 100,
    buyHoldPct: ((bhLast - s.initialCapital) / s.initialCapital) * 100,
    cagr: years >= 0.25 && finalEquity > 0 ? ((finalEquity / s.initialCapital) ** (1 / years) - 1) * 100 : null,
    totalTrades: trades.length,
    closedTrades: closed.length,
    winners: wins.length,
    losers: losses.length,
    winRate: closed.length ? (wins.length / closed.length) * 100 : 0,
    grossProfit,
    grossLoss,
    profitFactor: grossLoss < 0 ? grossProfit / -grossLoss : null,
    avgTrade: closed.length ? (grossProfit + grossLoss) / closed.length : 0,
    avgTradePct: closed.length ? closed.reduce((a, t) => a + t.pnlPct, 0) / closed.length : 0,
    avgWin,
    avgLoss,
    payoffRatio: avgLoss < 0 ? avgWin / -avgLoss : null,
    largestWin: wins.reduce((a, t) => Math.max(a, t.pnl), 0),
    largestLoss: losses.reduce((a, t) => Math.min(a, t.pnl), 0),
    maxDrawdown: maxDD,
    maxDrawdownPct: maxDDPct,
    maxDrawdownRealized: maxDDR,
    maxDrawdownRealizedPct: maxDDRPct,
    maxConsecLosses: maxConsec,
    avgBars: closed.length ? closed.reduce((a, t) => a + t.bars, 0) / closed.length : 0,
    totalCosts: trades.reduce((a, t) => a + t.costs, 0),
    exposurePct: equity.length ? (barsInMarket / equity.length) * 100 : 0,
  };
}
