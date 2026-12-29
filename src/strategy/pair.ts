import type { Candle } from '../api';
import { INDICATOR_MAP, type Series } from '../indicators';
import { clipToEndDate, computeStats, evalGroup, sharesFor, sharesForBudget, type BacktestResult, type EquityPoint, type LampNow, type Trade, type WaveNow } from './engine';
import type { Lamp, Strategy, Wave } from './types';

/** 每一根收盤時的燈號 (規則見 Lamp) */
export function lampStates(lamp: Lamp, c: Candle[]): LampNow[] {
  const sma = (length: number) => INDICATOR_MAP.sma.compute(c, { length }).ma;
  const fast = sma(lamp.fast);
  const slow = sma(lamp.slow);
  return c.map((x, i) => {
    const f = fast[i] ?? null;
    const s = slow[i] ?? null;
    const color = f == null || s == null ? 'red' : f >= s ? 'green' : x.close >= f ? 'yellow' : 'red';
    return { color, time: x.time, close: x.close, fast: f, slow: s };
  });
}

/** 順勢部位每一根收盤時該不該持有 (規則見 TrendHold). 只看趨勢本身, 不受主策略有沒有持股影響 */
export function trendSignal(when: boolean[], closes: number[], trailPct: number | null): boolean[] {
  let on = false;
  let peak: number | null = null; // 這段趨勢的最高收盤價; null = 趨勢不成立
  return when.map((ok, i) => {
    if (!ok) {
      on = false;
      peak = null;
    } else if (peak == null || closes[i] > peak) {
      on = true;
      peak = closes[i];
    } else if (trailPct != null && closes[i] < peak * (1 - trailPct / 100)) on = false;
    return on;
  });
}

/** 大波段部位每一根收盤時的狀態 (規則見 Wave). ok = A 高於 lookback 根之前; closes = B 收盤 */
export function waveStates(w: Wave, ok: boolean[], red: boolean[], closes: number[]): WaveNow[] {
  let peak: number | null = null; // 這一段的最高收盤價; null = 條件不成立
  let waiting = false;
  return closes.map((c, i) => {
    if (!ok[i]) {
      peak = null;
      waiting = false;
      return { state: 'off', level: null };
    }
    if (peak == null || c > peak || (waiting && i >= w.reentry && c >= Math.max(...closes.slice(i - w.reentry, i)))) {
      peak = c;
      waiting = false;
    } else if (c < peak * (1 - w.trailPct / 100)) waiting = true;
    if (waiting) return { state: 'wait', level: Math.min(peak, i + 1 >= w.reentry ? Math.max(...closes.slice(i + 1 - w.reentry, i + 1)) : peak) };
    return { state: red[i] ? 'red' : 'hold', level: peak * (1 - w.trailPct / 100) };
  });
}

/**
 * 雙標的反手回測 (只做多, 共用一筆資金, 主策略同時只持有一檔):
 * - 持有 X 時: X 的出場條件成立 → 賣出 X; 另一檔 Y 的買進訊號剛出現 (上一根還不成立) → 賣出 X 並用賣出所得買進 Y (反手)
 * - 空手時: 哪一檔的進場條件成立就買哪一檔 (同一根兩檔都成立時以 A 為優先)
 * - 空手且沒有買進訊號時: 有設定 pair.trend 就依趨勢用部分資金持有 B; 主訊號出現時先賣掉再照常買進
 * - 有設定 pair.lamp 時: 紅燈不買進且賣出持股, 黃燈改用較小的部位
 * - 有設定 pair.wave 時: 另外用閒置的現金持有 B 的大波段部位, 跟主策略各自買賣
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
  const trend = pair.trend ?? null;
  const trendWhen = trend ? evalGroup(trend.when, candlesB, new Map()) : [];
  const trendOn = trend ? trendSignal(trendWhen, candlesB.map((c) => c.close), trend.trailPct) : [];
  const lamps = pair.lamp ? lampStates(pair.lamp, candlesA) : null;
  const wave = pair.wave ?? null;
  if (!s.entry.conditions.length && !pair.entryB.conditions.length && !wave) warnings.push('兩檔都尚未設定進場條件');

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

  const waves = wave
    ? waveStates(
        wave,
        steps.map(({ ia }) => ia >= wave.lookback && candlesA[ia].close > candlesA[ia - wave.lookback].close),
        steps.map(({ ia }) => lamps?.[ia].color === 'red'),
        steps.map(({ ib }) => candlesB[ib].close)
      )
    : null;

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

  interface Pos { leg: Leg; trend: boolean; wave: boolean; k: number; entryPrice: number; shares: number; entryFee: number; runUp: number; drawdown: number; lamp?: LampNow['color'] }
  let cash = s.initialCapital;
  let pos: Pos | null = null;
  let wavePos: Pos | null = null;
  let pendingWave: { exit: Trade['exitReason'] | null; enter: boolean } = { exit: null, enter: false };
  type Plan = { exit: Trade['exitReason'] | null; enter: Leg | null; trend: boolean };
  const nothing: Plan = { exit: null, enter: null, trend: false };
  let pending = nothing;
  const trades: Trade[] = [];
  const equity: EquityPoint[] = [];
  let barsInMarket = 0;
  // A 沒有買進條件 = 只當訊號來源, 買進持有改以實際交易的 B 計算
  const bhLeg: Leg = s.entry.conditions.length ? 'A' : 'B';
  const bhBase = n > startK ? bar(bhLeg, startK).close : 0;

  /** sigK = 訊號成立的時間點 */
  const open = (leg: Leg, k: number, price: number, sigK: number, asTrend: boolean, asWave = false) => {
    const lamp = lamps?.[steps[sigK].ia].color;
    const pct = asWave ? wave!.pct : asTrend ? trend!.pct : lamp === 'yellow' ? pair.lamp!.yellowPct : null;
    if (pct === 0) return; // 黃燈設 0% = 黃燈也不做
    // 另一個部位還在時: 比例以目前總資金 (含浮動損益) 計算, 但最多只能用掉剩下的現金
    const o = (asWave ? pos : wavePos) as Pos | null;
    const total = o ? cash + (bar(o.leg, k)[s.fillAt === 'close' ? 'close' : 'open'] - o.entryPrice) * o.shares - o.entryFee : cash;
    let shares = pct != null ? sharesForBudget((total * Math.min(pct, 100)) / 100, price, fee, s.minFee) : sharesFor(s, total, price, legs[leg].candles, at(leg, sigK));
    if (o) shares = Math.min(shares, sharesForBudget(cash - o.entryPrice * o.shares - o.entryFee, price, fee, s.minFee));
    if (shares <= 0) {
      if (!warnings.includes('資金不足以買進 1 股, 部分訊號被略過')) warnings.push('資金不足以買進 1 股, 部分訊號被略過');
      return;
    }
    const opened: Pos = { leg, trend: asTrend, wave: asWave, k, entryPrice: price, shares, entryFee: feeOf(price, shares), runUp: 0, drawdown: 0, lamp };
    if (asWave) wavePos = opened;
    else pos = opened;
  };

  const close = (k: number, price: number, reason: Trade['exitReason'], p: Pos = pos!) => {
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
      ...(p.trend ? { trend: true } : {}),
      ...(p.lamp ? { lamp: p.lamp } : {}),
      ...(p.wave ? { wave: true } : {}),
    });
    if (p.wave) wavePos = null;
    else pos = null;
  };

  for (let k = startK; k < n; k++) {
    // 1) 上一根收盤的訊號在本根開盤成交: 先賣後買 (反手時用賣出所得買進)
    if (pending.exit && pos) close(k, bar((pos as Pos).leg, k).open, pending.exit);
    if (pendingWave.exit && wavePos) close(k, bar('B', k).open, pendingWave.exit, wavePos);
    if (pending.enter && !pos) open(pending.enter, k, bar(pending.enter, k).open, k - 1, pending.trend);
    if (pendingWave.enter && !wavePos) open('B', k, bar('B', k).open, k - 1, false, true);
    pending = nothing;
    pendingWave = { exit: null, enter: false };

    // 2) 持有中的那檔: 盤中停損 / 停利 (同一根都觸及時保守假設先停損)
    if (pos && !(pos as Pos).trend) {
      const p = pos as Pos;
      const b = bar(p.leg, k);
      const sl = s.stopLossPct != null ? p.entryPrice * (1 - s.stopLossPct / 100) : null;
      const tp = s.takeProfitPct != null ? p.entryPrice * (1 + s.takeProfitPct / 100) : null;
      if (sl != null && b.low <= sl) close(k, b.open <= sl ? b.open : sl, 'stopLoss');
      else if (tp != null && b.high >= tp) close(k, b.open >= tp ? b.open : tp, 'takeProfit');
    }
    for (const p of [pos, wavePos] as (Pos | null)[]) {
      if (!p) continue;
      const b = bar(p.leg, k);
      p.runUp = Math.max(p.runUp, (b.high - p.entryPrice) * p.shares);
      p.drawdown = Math.min(p.drawdown, (b.low - p.entryPrice) * p.shares);
    }

    // 3) 收盤判斷訊號
    const want = (l: Leg, kind: 'entry' | 'exit') => sig[l][kind][si(l, k)];
    // 另一檔的買進訊號「剛出現」(這一根成立、上一根不成立); 用條件持續成立來反手會每根來回切換
    const fresh = (l: Leg) => want(l, 'entry') && !(si(l, k) > 0 && sig[l].entry[si(l, k) - 1]);
    let doExit: Plan['exit'] = null;
    let enter: Leg | null = null;
    const held = pos as Pos | null;
    if (held && !held.trend) {
      const x = held.leg;
      const y = other(x);
      const switchToY = fresh(y) && !want(y, 'exit');
      if (want(x, 'exit') || switchToY) doExit = 'signal';
      if (switchToY) enter = y;
    } else {
      const okA = want('A', 'entry') && !want('A', 'exit');
      const okB = want('B', 'entry') && !want('B', 'exit');
      if (okA && okB && !warnings.some((w) => w.startsWith('同一根兩檔')))
        warnings.push('同一根兩檔都出現買進訊號時, 以標的 A 為優先');
      enter = okA ? 'A' : okB ? 'B' : null;
      if (held && enter) doExit = 'switch';
    }
    // 順勢部位: 只在主策略沒有持股也沒有要買時才輪到它
    const ib = steps[k].ib;
    let asTrend = false;
    if (trend && !enter) {
      if (held?.trend) {
        if (!trendOn[ib]) doExit = trendWhen[ib] ? 'trail' : 'signal';
      } else if ((!held || doExit) && trendOn[ib]) {
        enter = 'B';
        asTrend = true;
      }
    }
    // 紅燈: 不買進; 有持股就賣 (原本就有賣出訊號時照原本的原因記錄)
    if (lamps?.[steps[k].ia].color === 'red') {
      enter = null;
      asTrend = false;
      if (held && doExit !== 'signal') doExit = 'red';
    }
    // 大波段部位: 狀態是 hold 就持有, 其他就賣出; 跟主策略互不影響
    const ws = waves?.[k].state;
    const waveEnter = ws === 'hold' && !wavePos;
    const waveExit: Trade['exitReason'] | null = wavePos && ws !== 'hold' ? (ws === 'wait' ? 'trail' : ws === 'red' ? 'red' : 'signal') : null;
    if (s.fillAt === 'close') {
      if (doExit && pos) close(k, bar((pos as Pos).leg, k).close, doExit);
      if (waveExit) close(k, bar('B', k).close, waveExit, wavePos!);
      if (enter && !pos) open(enter, k, bar(enter, k).close, k, asTrend);
      if (waveEnter) open('B', k, bar('B', k).close, k, false, true);
    } else if (k + 1 < n) {
      pending = { exit: doExit, enter, trend: asTrend };
      pendingWave = { exit: waveExit, enter: waveEnter };
    }

    if (pos || wavePos) barsInMarket++;
    const unreal = ([pos, wavePos] as (Pos | null)[]).reduce((a, p) => a + (p ? (bar(p.leg, k).close - p.entryPrice) * p.shares - p.entryFee : 0), 0);
    equity.push({
      time: bar('A', k).time,
      equity: cash + unreal,
      buyHold: bhBase ? (s.initialCapital * bar(bhLeg, k).close) / bhBase : s.initialCapital,
    });
  }
  if (pos) close(n - 1, bar((pos as Pos).leg, n - 1).close, 'open');
  if (wavePos) close(n - 1, bar('B', n - 1).close, 'open', wavePos);

  const alignedA = steps.map((x) => candlesA[x.ia]);
  const stats = computeStats(s, trades, equity, alignedA, startK, barsInMarket); // 連續虧損照賣出順序算, 所以在重新編號之前
  if (wave) trades.sort((a, b) => a.entryTime - b.entryTime).forEach((t, i) => (t.no = i + 1)); // 兩個部位會重疊: 編號照買進順序
  return { trades, equity, stats, startIdx: startK, warnings, ...(lamps?.length ? { lamp: lamps[lamps.length - 1] } : {}), ...(waves?.length ? { wave: waves[waves.length - 1] } : {}) };
}
