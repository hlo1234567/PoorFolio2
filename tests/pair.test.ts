/**
 * 雙標的反手回測 (例: SOXL / SOXS) — 手算案例
 */
import { describe, expect, it } from 'vitest';
import type { Candle } from '../src/api';
import { runPairBacktest } from '../src/strategy/pair';
import { cond, newStrategy, price, value } from '../src/strategy/presets';
import type { Strategy } from '../src/strategy/types';

const DAY = 86400;
const flat = (closes: number[], start = 0): Candle[] => closes.map((c, i) => ({ time: (start + i) * DAY, open: c, high: c, low: c, close: c, volume: 1 }));
const above = (v: number) => cond(price('close'), 'gt', value(v));
const below = (v: number) => cond(price('close'), 'lt', value(v));

function pairStrategy(a: { entry: number; exit: number }, b: { entry?: number; entryBelow?: number; exit?: number }, extra: Partial<Strategy> = {}): Strategy {
  return {
    ...newStrategy(),
    feePct: 0,
    minFee: 0,
    taxPct: 0,
    initialCapital: 1000,
    sizing: { mode: 'percent', value: 100 },
    entry: { logic: 'and', conditions: [above(a.entry)] },
    exit: { logic: 'and', conditions: [below(a.exit)] },
    pair: {
      symbolA: 'SOXL',
      symbolB: 'SOXS',
      entryB: { logic: 'and', conditions: b.entry != null ? [above(b.entry)] : b.entryBelow != null ? [below(b.entryBelow)] : [] },
      exitB: { logic: 'and', conditions: b.exit != null ? [below(b.exit)] : [] },
    },
    ...extra,
  };
}
const brief = (r: ReturnType<typeof runPairBacktest>) => r.trades.map((t) => [t.symbol, t.entryPrice, t.exitPrice, t.exitReason, t.shares]);

describe('雙標的反手', () => {
  it('B 用 A 的指標: A 跌破就反手買 B, A 站回就賣 B 買回 A (B 自己的價格不影響訊號)', () => {
    // A 收盤: 11 11 9 9 11 11 → 第 2 根收盤 < 10 換 B, 第 4 根收盤 > 10 換回 A
    const A = flat([11, 11, 9, 9, 11, 11]);
    const B = flat([50, 50, 60, 60, 40, 40]); // 若用 B 自己的價格, B 的條件永遠不成立 / 永遠成立
    const s = pairStrategy({ entry: 10, exit: 10 }, { entryBelow: 10 }, { fillAt: 'close' });
    s.pair = { ...s.pair!, exitB: { logic: 'and', conditions: [above(10)] }, bUsesA: true };
    // 1000 → 90 股 @11 (剩 10) → 賣 @9 = 820 → 13 股 SOXS @60 (剩 40) → 賣 @40 = 560 → 50 股 SOXL @11
    expect(brief(runPairBacktest(s, A, B))).toEqual([
      ['SOXL', 11, 9, 'signal', 90],
      ['SOXS', 60, 40, 'signal', 13],
      ['SOXL', 11, 11, 'open', 50],
    ]);
    // 不勾選時用 B 自己的價格: B 收盤一直 > 10, 進場條件 (< 10) 永遠不成立, 不會反手
    expect(runPairBacktest({ ...s, pair: { ...s.pair!, bUsesA: false } }, A, B).trades.map((t) => t.symbol)).toEqual(['SOXL', 'SOXL']);
  });
  it('持有 A 時 B 的買進條件成立 → 隔日開盤賣 A、用所得買 B', () => {
    // A: 第 1 根收盤 > 10 → 第 2 根開盤買; 第 3 根 B 收盤 20 > 10 → 第 4 根開盤賣 A 買 B
    const A = flat([5, 11, 11, 11, 11, 11]);
    const B = flat([5, 5, 5, 20, 20, 20]);
    const r = runPairBacktest(pairStrategy({ entry: 10, exit: 10 }, { entry: 10, exit: 10 }), A, B);
    expect(brief(r)).toEqual([
      ['SOXL', 11, 11, 'signal', 90], // floor(1000 / 11) = 90
      ['SOXS', 20, 20, 'open', 50], // 賣出後資金 1000 → floor(1000 / 20) = 50
    ]);
    expect(r.trades[0].exitTime).toBe(r.trades[1].entryTime); // 同一根賣出又買進
  });

  it('反手時用賣出所得 (含獲利) 買進 → 複利', () => {
    // 收盤成交: 第 1 根 9 買 A (111 股), 第 2 根 A 漲到 18 且 B 收 4 < 4.5 → 18 賣 A (+999) 、4 買 B
    const A = flat([5, 9, 18, 18]);
    const B = flat([5, 5, 4, 4]);
    const r = runPairBacktest(pairStrategy({ entry: 8, exit: 1 }, { entryBelow: 4.5 }, { fillAt: 'close' }), A, B);
    expect(brief(r)).toEqual([
      ['SOXL', 9, 18, 'signal', 111],
      ['SOXS', 4, 4, 'open', 499], // (1000 + 999) / 4 = 499.75 → 499
    ]);
    expect(r.trades[0].pnl).toBe(999);
  });

  it('A 賣出後空手, 之後 B 條件成立就買 B', () => {
    const A = flat([5, 11, 9, 9]);
    const B = flat([5, 5, 5, 11]);
    const r = runPairBacktest(pairStrategy({ entry: 10, exit: 10 }, { entry: 10, exit: 10 }, { fillAt: 'close' }), A, B);
    expect(brief(r).map((x) => x.slice(0, 4))).toEqual([
      ['SOXL', 11, 9, 'signal'],
      ['SOXS', 11, 11, 'open'],
    ]);
  });

  it('B 自己的出場條件成立 → 賣出 B 回到空手', () => {
    const A = flat([5, 5, 5, 5]);
    const B = flat([5, 11, 11, 8]);
    const r = runPairBacktest(pairStrategy({ entry: 10, exit: 10 }, { entry: 10, exit: 10 }, { fillAt: 'close' }), A, B);
    expect(brief(r).map((x) => x.slice(0, 4))).toEqual([['SOXS', 11, 8, 'signal']]);
  });

  it('持有 B 時 A 的買進條件成立 → 反手回 A', () => {
    const A = flat([5, 5, 11, 11]);
    const B = flat([5, 11, 11, 11]);
    const r = runPairBacktest(pairStrategy({ entry: 10, exit: 10 }, { entry: 10, exit: 10 }, { fillAt: 'close' }), A, B);
    expect(brief(r).map((x) => x.slice(0, 4))).toEqual([
      ['SOXS', 11, 11, 'signal'],
      ['SOXL', 11, 11, 'open'],
    ]);
  });

  it('空手時兩檔同時出現買進訊號 → 以 A 為優先並提示', () => {
    const r = runPairBacktest(pairStrategy({ entry: 10, exit: 1 }, { entry: 10 }, { fillAt: 'close' }), flat([5, 11]), flat([5, 11]));
    expect(r.trades[0].symbol).toBe('SOXL');
    expect(r.warnings.join()).toContain('以標的 A 為優先');
  });

  it('兩檔時間對不上的 K 棒不交易, 並提示', () => {
    const A = flat([5, 11, 11, 11]);
    const B = flat([5, 5, 5], 1); // B 少了第 0 根
    const r = runPairBacktest(pairStrategy({ entry: 10, exit: 10 }, {}, { fillAt: 'close' }), A, B);
    expect(r.equity).toHaveLength(3);
    expect(r.warnings.join()).toContain('對不上');
  });

  it('停損作用在持有中的那一檔', () => {
    const A: Candle[] = [
      { time: 0, open: 5, high: 5, low: 5, close: 11, volume: 1 },
      { time: DAY, open: 10, high: 10, low: 8, close: 9, volume: 1 }, // 10 進場, 停損 10% = 9, 最低 8 → 9 停損
      { time: 2 * DAY, open: 9, high: 9, low: 9, close: 9, volume: 1 },
    ];
    const r = runPairBacktest(pairStrategy({ entry: 10, exit: 1 }, {}, { stopLossPct: 10 }), A, flat([5, 5, 5]));
    expect(brief(r)[0].slice(0, 4)).toEqual(['SOXL', 10, 9, 'stopLoss']);
  });

  it('每筆損益加總 = 期末權益 - 初始資金 (含手續費與交易稅)', () => {
    const A = flat([5, 11, 12, 13, 9, 9, 12, 12, 8, 8]);
    const B = flat([20, 18, 17, 16, 25, 26, 20, 19, 30, 31]);
    const s = pairStrategy({ entry: 10, exit: 10 }, { entry: 22, exit: 22 }, { feePct: 0.1425, minFee: 20, taxPct: 0.3, initialCapital: 100000 });
    const r = runPairBacktest(s, A, B);
    expect(r.trades.length).toBeGreaterThan(2);
    const sum = r.trades.reduce((a, t) => a + t.pnl, 0);
    expect(r.stats.finalEquity - r.stats.initialCapital).toBeCloseTo(sum, 6);
    for (let i = 1; i < r.trades.length; i++) expect(r.trades[i].entryTime).toBeGreaterThanOrEqual(r.trades[i - 1].exitTime!);
  });
});

describe('雙標的反手: 不會來回切換', () => {
  it('兩檔的買進條件都持續成立時, 只在訊號剛出現那一根反手一次', () => {
    // A 一直 > 10, B 從第 2 根起一直 > 10: 第 2 根 B 訊號剛出現 → 反手到 B, 之後不再切回 A
    const A = flat([11, 11, 11, 11, 11, 11]);
    const B = flat([5, 5, 11, 11, 11, 11]);
    const r = runPairBacktest(pairStrategy({ entry: 10, exit: 1 }, { entry: 10, exit: 1 }, { fillAt: 'close' }), A, B);
    expect(brief(r).map((x) => [x[0], x[3]])).toEqual([
      ['SOXL', 'signal'],
      ['SOXS', 'open'],
    ]);
  });
});
