/**
 * 技術指標 vs TA-Lib 參考值.
 * 參考值由 scripts/gen_talib_reference.py 以真實日線資料 (2330.TW / AAPL, 各 1500 根) 產生.
 *
 * - exact: 演算法與起算點都相同, 從第一個有值的位置起就要一致
 * - converge: 起始值 (seed) 的慣例不同 (例如 KD 初始 50 vs TA-Lib 用 SMA 起算),
 *   誤差會指數衰減, 所以只比對暖機期之後
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Candle } from '../src/api';
import { INDICATOR_MAP, type Series } from '../src/indicators';
import { evalGroup, runBacktest } from '../src/strategy/engine';
import { newStrategy } from '../src/strategy/presets';

const load = (sym: string) => ({
  candles: JSON.parse(readFileSync(`tests/fixtures/${sym}.daily.json`, 'utf8')).candles as Candle[],
  ref: JSON.parse(readFileSync(`tests/fixtures/${sym}.talib.json`, 'utf8')).ref as Record<string, Series>,
});

function compare(mine: Series, ref: Series, opts: { skip?: number; tol?: number; sameStart?: boolean } = {}) {
  const { skip = 0, tol = 1e-6, sameStart = false } = opts;
  expect(mine.length).toBe(ref.length);
  if (sameStart) expect(mine.findIndex((x) => x != null)).toBe(ref.findIndex((x) => x != null));
  let maxErr = 0;
  let checked = 0;
  for (let i = skip; i < ref.length; i++) {
    const r = ref[i];
    if (r == null) continue;
    const m = mine[i];
    expect(m, `index ${i} 應有值`).not.toBeNull();
    const err = Math.abs((m as number) - r) / Math.max(1, Math.abs(r));
    maxErr = Math.max(maxErr, err);
    checked++;
  }
  expect(checked).toBeGreaterThan(500);
  expect(maxErr).toBeLessThan(tol);
}

const run = (c: Candle[], id: string, params: Record<string, number>) => INDICATOR_MAP[id].compute(c, params);

for (const sym of ['2330.TW', 'AAPL']) {
  describe(`${sym} 指標 vs TA-Lib`, () => {
    const { candles: c, ref } = load(sym);
    const WARMUP = 300; // 暖機期: 起始值慣例不同造成的誤差在這之後已 < 1e-6

    it('SMA 20', () => compare(run(c, 'sma', { length: 20 }).ma, ref.sma20, { sameStart: true }));
    // EMA 改用 thinkorswim / TradingView 的起算方式 (第一根起算), 起始值與 TA-Lib 不同, 暖機期後一致
    it('EMA 20 (暖機期後)', () => compare(run(c, 'ema', { length: 20 }).ema, ref.ema20, { skip: WARMUP }));
    it('WMA 20', () => compare(run(c, 'wma', { length: 20 }).wma, ref.wma20, { sameStart: true }));
    it('布林通道 20, 2', () => {
      const r = run(c, 'bb', { length: 20, mult: 2 });
      compare(r.upper, ref.bb_upper, { sameStart: true });
      compare(r.basis, ref.bb_basis, { sameStart: true });
      compare(r.lower, ref.bb_lower, { sameStart: true });
    });
    it('RSI 14 (Wilder)', () => compare(run(c, 'rsi', { length: 14 }).rsi, ref.rsi14, { sameStart: true }));
    it('CCI 20', () => compare(run(c, 'cci', { length: 20 }).cci, ref.cci20, { sameStart: true }));
    it('Williams %R 14', () => compare(run(c, 'willr', { length: 14 }).r, ref.willr14, { sameStart: true }));

    it('MACD 12/26/9', () => {
      const r = run(c, 'macd', { fast: 12, slow: 26, signal: 9 });
      compare(r.macd, ref.macd, { skip: WARMUP });
      compare(r.signal, ref.macd_signal, { skip: WARMUP });
      compare(r.hist, ref.macd_hist, { skip: WARMUP });
    });
    it('KD 9/3/3 (台灣算法 = STOCH + EMA5 平滑)', () => {
      const r = run(c, 'kd', { length: 9, k: 3, d: 3 });
      compare(r.k, ref.kd_k, { skip: WARMUP });
      compare(r.d, ref.kd_d, { skip: WARMUP });
    });
    it('Stochastic (thinkorswim 版) 9/5/5 指數平均 = TA-Lib STOCH(9, EMA5, EMA5)', () => {
      const r = run(c, 'stoch', { length: 9, smoothK: 5, smoothD: 5, avg: 1 });
      compare(r.k, ref.kd_k, { skip: WARMUP });
      compare(r.d, ref.kd_d, { skip: WARMUP });
    });
    it('ATR 14', () => compare(run(c, 'atr', { length: 14 }).atr, ref.atr14, { skip: WARMUP }));
    it('DMI / ADX 14', () => {
      const r = run(c, 'dmi', { length: 14, adx: 14 });
      compare(r.plus, ref.plus_di14, { skip: WARMUP });
      compare(r.minus, ref.minus_di14, { skip: WARMUP });
      compare(r.adx, ref.adx14, { skip: WARMUP });
    });
    it('OBV (每日變化量一致; TA-Lib 以首日成交量起算, 我們以 0 起算)', () => {
      const mine = run(c, 'obv', {}).obv as number[];
      const r = ref.obv as number[];
      for (let i = 1; i < r.length; i++) expect(mine[i] - mine[i - 1]).toBe(r[i] - r[i - 1]);
    });
    it('Parabolic SAR 0.02/0.2', () => compare(run(c, 'sar', { start: 0.02, inc: 0.02, max: 0.2 }).sar, ref.sar, { sameStart: true }));
  });
}

describe('成交量均線', () => {
  it('Vol MA = 成交量的 SMA', () => {
    const { candles: c } = load('2330.TW');
    const r = run(c, 'vol', { ma: 5 });
    const i = 100;
    const expected = c.slice(i - 4, i + 1).reduce((a, x) => a + x.volume, 0) / 5;
    expect(r.ma[i]).toBeCloseTo(expected, 6);
  });
});

describe('寶塔線 (手算)', () => {
  // 每根: 最高 = 收盤 + 1, 最低 = 收盤 - 1
  const mk = (closes: number[]) => closes.map((c, i) => ({ time: i * 86400, open: c, high: c + 1, low: c - 1, close: c, volume: 1 }));
  const c = mk([10, 10, 10, 12, 11, 8, 9, 14]);
  it('比較前 3 根最高/最低價: 12 > 前三根最高 11 翻紅; 11 未跌破前三根最低 9 續紅; 8 < 9 翻黑; 9 續黑; 14 > 前三根最高 12 翻紅', () => {
    expect(INDICATOR_MAP.tower.compute(c, { n: 3, basis: 1 }).dir).toEqual([null, null, null, 1, 1, -1, -1, 1]);
  });
  it('比較前 3 根收盤價時, 同一組資料結果相同', () => {
    expect(INDICATOR_MAP.tower.compute(c, { n: 3, basis: 0 }).dir).toEqual([null, null, null, 1, 1, -1, -1, 1]);
  });
  it('兩種比較方式的差別: 10.5 > 前三根收盤 10 → 翻紅; 但 10.5 < 前三根最高 11 → 還沒有訊號', () => {
    const d = mk([10, 10, 10, 10.5]);
    expect(INDICATOR_MAP.tower.compute(d, { n: 3, basis: 0 }).dir[3]).toBe(1);
    expect(INDICATOR_MAP.tower.compute(d, { n: 3, basis: 1 }).dir[3]).toBeNull();
  });
  it('策略可用「方向 向上穿越 0」抓翻紅、「向下穿越 0」抓翻黑', () => {
    const op = { kind: 'indicator' as const, defId: 'tower', params: { n: 3, basis: 1 }, output: 'dir' };
    const flipRed = evalGroup({ logic: 'and', conditions: [{ id: 'a', left: op, op: 'crossAbove', right: { kind: 'value', value: 0 } }] }, c, new Map());
    const flipBlack = evalGroup({ logic: 'and', conditions: [{ id: 'b', left: op, op: 'crossBelow', right: { kind: 'value', value: 0 } }] }, c, new Map());
    expect(flipRed).toEqual([false, false, false, false, false, false, false, true]);
    expect(flipBlack).toEqual([false, false, false, false, false, true, false, false]);
  });
});

describe('寶塔線: MoneyDJ 範例 (台股加權指數 2006, Yahoo ^TWII)', () => {
  // [日期, 最高, 最低, 收盤]
  const rows: [string, number, number, number][] = [
    ['2006-08-15', 6628.5, 6595.35, 6615.13], ['2006-08-16', 6699.83, 6663.07, 6696.63], ['2006-08-17', 6761.79, 6722.58, 6733.46],
    ['2006-08-18', 6761.4, 6719.75, 6721.08], ['2006-08-21', 6715.72, 6498.18, 6505.92], ['2006-08-22', 6590.2, 6517.28, 6590.2],
    ['2006-08-23', 6587.46, 6454.71, 6556.33], ['2006-08-24', 6570.62, 6525.36, 6550.64], ['2006-08-25', 6600.94, 6526.22, 6526.22],
    ['2006-08-28', 6515.08, 6422.38, 6444.76], ['2006-08-29', 6500.89, 6460.67, 6479.91], ['2006-08-30', 6602.81, 6523.68, 6587.12],
    ['2006-08-31', 6667.62, 6611.77, 6611.77], ['2006-09-01', 6658.13, 6625.23, 6651.46], ['2006-09-04', 6761.65, 6706.51, 6750.78],
    ['2006-09-05', 6766.81, 6725.58, 6734.73], ['2006-09-06', 6747.98, 6661.56, 6688.4], ['2006-09-07', 6689.2, 6630.25, 6685.23],
    ['2006-09-08', 6718.83, 6654.77, 6693.11], ['2006-09-11', 6802.84, 6674.55, 6693.88], ['2006-09-12', 6698.38, 6620.71, 6625.73],
    ['2006-09-13', 6690.29, 6631.97, 6664.87], ['2006-09-14', 6691.51, 6550.03, 6598.87],
  ];
  const c = rows.map(([d, h, l, cl]) => ({ time: Date.parse(d + 'T00:00:00Z') / 1000, open: cl, high: h, low: l, close: cl, volume: 1 }));
  const day = (d: string) => rows.findIndex((r) => r[0] === d);
  const dir = INDICATOR_MAP.tower.compute(c, { n: 3, basis: 1 }).dir;

  it('8/31 收盤 6611.77 > 前三日最高 6602.81 → 翻紅; 9/12 收盤 6625.73 < 前三日最低 6630.25 → 翻綠', () => {
    expect(Math.max(...c.slice(day('2006-08-28'), day('2006-08-31')).map((x) => x.high))).toBe(6602.81);
    expect(Math.min(...c.slice(day('2006-09-07'), day('2006-09-12')).map((x) => x.low))).toBe(6630.25);
    expect([dir[day('2006-08-30')], dir[day('2006-08-31')]]).toEqual([-1, 1]);
    expect([dir[day('2006-09-11')], dir[day('2006-09-12')]]).toEqual([1, -1]);
    // 中間不論漲跌都維持紅
    expect(dir.slice(day('2006-08-31'), day('2006-09-12')).every((x) => x === 1)).toBe(true);
  });

  it('回測: 訊號隔日進出場 → 9/1 買進, 9/13 賣出 (與 MoneyDJ 相同)', () => {
    const op = { kind: 'indicator' as const, defId: 'tower', params: { n: 3, basis: 1 }, output: 'dir' };
    const r = runBacktest(
      {
        ...newStrategy(),
        feePct: 0,
        minFee: 0,
        taxPct: 0,
        sizing: { mode: 'shares', value: 1 },
        entry: { logic: 'and', conditions: [{ id: 'a', left: op, op: 'crossAbove', right: { kind: 'value', value: 0 } }] },
        exit: { logic: 'and', conditions: [{ id: 'b', left: op, op: 'crossBelow', right: { kind: 'value', value: 0 } }] },
      },
      c
    );
    const d = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);
    expect(r.trades.map((t) => [d(t.entryTime), t.exitTime == null ? null : d(t.exitTime)])).toEqual([['2006-09-01', '2006-09-13']]);
  });
});

describe('EMA 起算方式 (與 thinkorswim ExpAverage / TradingView ta.ema 相同)', () => {
  const mk = (closes: number[]) => closes.map((c, i) => ({ time: i * 86400, open: c, high: c, low: c, close: c, volume: 1 }));
  it('第一根就等於收盤價, 之後 EMA = 前值 + 2/(n+1) × (收盤 − 前值)', () => {
    const e = INDICATOR_MAP.ema.compute(mk([10, 13, 7]), { length: 2 }).ema; // alpha = 2/3
    expect(e[0]).toBe(10);
    expect(e[1]).toBeCloseTo(10 + (2 / 3) * (13 - 10), 12); // 12
    expect(e[2]).toBeCloseTo(12 + (2 / 3) * (7 - 12), 12); // 8.666...
  });
  it('MACD 也從第一根起算 (thinkorswim MACD 用 ExpAverage)', () => {
    const r = INDICATOR_MAP.macd.compute(mk([10, 11, 12, 13]), { fast: 2, slow: 3, signal: 2 });
    expect(r.macd[0]).toBe(0);
    expect(r.signal[0]).toBe(0);
    expect(r.hist.every((v) => v != null)).toBe(true);
  });
  it('Wilder 平滑 (RSI / ATR / DMI) 維持 TA-Lib 的起算方式', () => {
    expect(INDICATOR_MAP.rsi.compute(mk([1, 2, 3, 4]), { length: 3 }).rsi[2]).toBeNull();
  });
});
