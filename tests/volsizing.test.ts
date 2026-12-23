/** 依波動率調整部位 / N 日最低收盤 / A 只當訊號的雙標的策略 — 手算案例 */
import { describe, expect, it } from 'vitest';
import type { Candle } from '../src/api';
import { INDICATOR_MAP } from '../src/indicators';
import { runBacktest, volWeight } from '../src/strategy/engine';
import { runPairBacktest } from '../src/strategy/pair';
import { cond, newStrategy, price, qqqDipSoxlStrategy, value } from '../src/strategy/presets';

const DAY = 86400;
const flat = (closes: number[]): Candle[] => closes.map((c, i) => ({ time: i * DAY, open: c, high: c, low: c, close: c, volume: 1 }));
// 每天在 100 / 102 來回: 報酬 = ±ln(1.02), 20 根的母體標準差剛好 = ln(1.02)
const zigzag = (n: number) => Array.from({ length: n }, (_, i) => (i % 2 ? 102 : 100));
const VOL = Math.log(1.02) * Math.sqrt(252); // 約 31.4%

describe('依波動率調整部位', () => {
  it('目標 ÷ 年化波動率, 上限 100%, 資料不足為 null', () => {
    const c = flat(zigzag(30));
    expect(volWeight(c, 25, 10)).toBeCloseTo(0.1 / VOL, 10);
    expect(volWeight(c, 25, 80)).toBe(1);
    expect(volWeight(c, 19, 10)).toBeNull();
    expect(volWeight(c, 20, 10)).not.toBeNull();
  });

  it('只用到訊號那根為止: 進場當天才大跌, 不影響部位', () => {
    const base = { ...newStrategy(), feePct: 0, minFee: 0, taxPct: 0, initialCapital: 100_000, sizing: { mode: 'vol' as const, value: 10 },
      entry: { logic: 'and' as const, conditions: [cond(price('close'), 'gt', value(105))] } };
    const c = flat([...zigzag(25), 106, 50, 50]); // 第 25 根出現訊號, 第 26 根開盤 50 成交
    const w = volWeight(c, 25, 10)!;
    expect(runBacktest(base, c).trades[0].shares).toBe(Math.floor((100_000 * w) / 50));
    expect(volWeight(c, 26, 10)!).toBeLessThan(w / 2); // 若偷看進場當天, 部位會小很多
  });
});

it('N 日最低 / 最高收盤: 含當根, 前 n-1 根沒有值', () => {
  const r = INDICATOR_MAP.closeRange.compute(flat([5, 3, 4, 6, 2]), { length: 3 });
  expect(r.low).toEqual([null, null, 3, 3, 2]);
  expect(r.high).toEqual([null, null, 5, 6, 6]);
});

it('QQQ 急跌買 SOXL: 只交易 SOXL, 隔天開盤成交, 買進持有以 SOXL 計算', () => {
  // QQQ: 前 24 根平盤附近, 第 25 根創新低 → 第 26 根買; 第 27 根站上 5 日均線 → 第 28 根賣
  const Q = flat([...zigzag(25), 90, 90, 110, 110]);
  const S = flat([...Array(26).fill(10), 11, 12, 13]).map((x, i) => (i === 5 ? { ...x, close: 10.1 } : x));
  // sizing 固定 100% 以便手算 (zigzag 的 100 也算「平」新低, 所以限定起始日)
  const s = { ...qqqDipSoxlStrategy(), feePct: 0, startDate: '1970-01-26', sizing: { mode: 'percent' as const, value: 100 } };
  const r = runPairBacktest(s, Q, S);
  expect(r.trades.map((t) => [t.symbol, t.entryPrice, t.exitPrice, t.shares])).toEqual([['SOXL', 11, 13, 90]]);
  expect(r.stats.buyHoldPct).toBeCloseTo(30, 10); // SOXL 10 → 13, 不是 QQQ
  expect(r.warnings).toEqual([]);
});
