/** 交易明細的「累計資產」與「累計報酬率」 */
import { describe, expect, it } from 'vitest';
import type { Candle } from '../src/api';
import { runBacktest, tradeLedger, type Trade } from '../src/strategy/engine';
import { cond, newStrategy, price, value } from '../src/strategy/presets';

const flat = (closes: number[]): Candle[] => closes.map((c, i) => ({ time: i * 86400, open: c, high: c, low: c, close: c, volume: 1 }));
const strat = (costs: { feePct: number; minFee: number; taxPct: number }) => ({
  ...newStrategy(),
  ...costs,
  initialCapital: 1000,
  sizing: { mode: 'percent' as const, value: 100 },
  fillAt: 'close' as const,
  entry: { logic: 'and' as const, conditions: [cond(price('close'), 'lte', value(10))] },
  exit: { logic: 'and' as const, conditions: [cond(price('close'), 'gte', value(20))] },
});

describe('累計資產', () => {
  it('從起始資金開始, 一筆接一筆滾上去', () => {
    // 10 買 100 股, 20 賣 = 2000; 再 10 買 200 股, 25 賣 = 5000
    const r = runBacktest(strat({ feePct: 0, minFee: 0, taxPct: 0 }), flat([15, 10, 20, 15, 10, 25, 15]));
    expect([...tradeLedger(r.trades, 1000).values()]).toEqual([{ assets: 2000, pct: 100 }, { assets: 5000, pct: 400 }]);
  });
  it('扣掉手續費與稅, 最後一筆等於期末權益', () => {
    const r = runBacktest(strat({ feePct: 0.1425, minFee: 20, taxPct: 0.3 }), flat([15, 10, 20, 15, 10, 25, 15]));
    const last = [...tradeLedger(r.trades, 1000).values()].at(-1)!;
    expect(r.stats.totalCosts).toBeGreaterThan(0);
    expect(last.assets).toBeCloseTo(r.stats.finalEquity, 6);
    expect(last.pct).toBeCloseTo(r.stats.netProfitPct, 6);
  });
  it('持有中的部位也算進去', () => {
    const r = runBacktest(strat({ feePct: 0, minFee: 0, taxPct: 0 }), flat([15, 10, 12]));
    expect(r.trades.at(-1)!.exitReason).toBe('open');
    expect(tradeLedger(r.trades, 1000).get(1)!.assets).toBe(1200);
  });
  it('交易重疊時照賣出順序累加', () => {
    const t = (no: number, exitTime: number | null, pnl: number) => ({ no, exitTime, pnl }) as Trade;
    const m = tradeLedger([t(1, 300, 100), t(2, 200, -50), t(3, null, 10)], 1000);
    expect([1, 2, 3].map((n) => m.get(n)!.assets)).toEqual([1050, 950, 1060]);
  });
});
