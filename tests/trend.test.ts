/** 雙標的策略「空手時順勢持有」— 手算案例 */
import { describe, expect, it } from 'vitest';
import type { Candle } from '../src/api';
import { strategyIndicators } from '../src/strategy/chartIndicators';
import { runPairBacktest, trendSignal } from '../src/strategy/pair';
import { cond, newStrategy, price, qqqLow3LowVolStrategy, qqqLow3TrendStrategy, value } from '../src/strategy/presets';
import { contentKey, exportStrategies, parseStrategyFile, readStrategy } from '../src/strategy/share';
import type { Strategy, TrendHold } from '../src/strategy/types';

const flat = (closes: number[]): Candle[] => closes.map((c, i) => ({ time: i * 86400, open: c, high: c, low: c, close: c, volume: 1 }));
const none = { logic: 'and' as const, conditions: [] };
const when = (...conditions: TrendHold['when']['conditions']) => ({ logic: 'and' as const, conditions });

/** A 收盤 < 10 買 B, > 20 賣 B; B 收盤 > 100 時順勢持有 50% */
const make = (extra: Partial<Strategy> = {}, trend: Partial<TrendHold> = {}): Strategy => ({
  ...newStrategy(),
  feePct: 0, minFee: 0, taxPct: 0, initialCapital: 10000,
  sizing: { mode: 'percent', value: 100 },
  fillAt: 'close',
  entry: none, exit: none,
  pair: {
    symbolA: 'QQQ', symbolB: 'SOXL', bUsesA: true,
    entryB: when(cond(price('close'), 'lt', value(10))),
    exitB: when(cond(price('close'), 'gt', value(20))),
    trend: { pct: 50, when: when(cond(price('close'), 'gt', value(100))), trailPct: null, ...trend },
  },
  ...extra,
});
const brief = (r: ReturnType<typeof runPairBacktest>) => r.trades.map((t) => [!!t.trend, t.entryPrice, t.exitPrice, t.exitReason, t.shares]);

describe('空手時順勢持有', () => {
  it('回落離場後, 再創新高或趨勢重新成立才回來', () => {
    const c = [10, 20, 15, 13, 19, 21, 30, 5, 6];
    const ok = [false, true, true, true, true, true, true, false, true];
    expect(trendSignal(ok, c, 30)).toEqual([false, true, true, false, false, true, true, false, true]);
    expect(trendSignal(ok, c, null)).toEqual(ok);
  });

  it('主訊號出現就讓位, 主部位賣出後再接回順勢; 金額可以手算', () => {
    const A = flat([15, 9, 15, 25, 15, 15]);
    const B = flat([125, 200, 250, 250, 200, 90]);
    // 5000/125 = 40 股, 讓位 @200 賺 3000 → 13000/200 = 65 股 → @250 賺 3250 → 16250 的一半買 32 股 @250 → @90 賠 5120
    const r = runPairBacktest(make(), A, B);
    expect(brief(r)).toEqual([
      [true, 125, 200, 'switch', 40],
      [false, 200, 250, 'signal', 65],
      [true, 250, 90, 'signal', 32],
    ]);
    expect(r.stats.finalEquity).toBe(11130);
  });

  it('下一根開盤成交: 賣出與買進在同一根開盤', () => {
    const A = flat([15, 9, 15, 25, 15, 15]);
    const B = flat([125, 200, 250, 250, 200, 200]);
    const r = runPairBacktest(make({ fillAt: 'nextOpen' }), A, B);
    expect(r.trades.map((t) => [!!t.trend, t.entryIdx, t.exitIdx, t.exitReason])).toEqual([
      [true, 1, 2, 'switch'],
      [false, 2, 4, 'signal'],
      [true, 4, null, 'open'],
    ]);
  });

  it('從高點回落標示為 trail; 停損只管主部位', () => {
    const A = flat([15, 15, 15, 15]);
    const B = flat([125, 200, 130, 130]);
    expect(brief(runPairBacktest(make({ stopLossPct: 1 }, { trailPct: 30 }), A, B))).toEqual([[true, 125, 130, 'trail', 40]]);
    expect(brief(runPairBacktest(make({ stopLossPct: 1 }), A, flat([125, 110, 105, 105])))).toEqual([[true, 125, 105, 'open', 40]]);
  });

  it('沒設定順勢時, 交易跟原本完全一樣', () => {
    const A = flat([15, 9, 15, 25, 15, 15]);
    const B = flat([125, 200, 250, 250, 200, 90]);
    const s = make();
    s.pair = { ...s.pair!, trend: null };
    expect(brief(runPairBacktest(s, A, B))).toEqual([[false, 200, 250, 'signal', 50]]);
  });

  it('匯出再匯入內容不變; 有用到順勢的檔案標成第 2 版, 其他仍是第 1 版', () => {
    const s = qqqLow3TrendStrategy();
    const text = exportStrategies([s]);
    expect(JSON.parse(text).version).toBe(2);
    const back = parseStrategyFile(text).strategies[0];
    expect(contentKey(back)).toBe(contentKey(s));
    expect(back.pair!.trend).toMatchObject({ pct: 30, trailPct: 30 });
    const old = qqqLow3LowVolStrategy();
    expect(JSON.parse(exportStrategies([old])).version).toBe(1);
    expect('trend' in readStrategy(old).pair!).toBe(false);
    expect(contentKey(old)).not.toBe(contentKey({ ...s, initialCapital: old.initialCapital }));
  });

  it('圖表會列出順勢條件用到的均線', () => {
    expect(strategyIndicators(qqqLow3TrendStrategy()).filter((x) => x.defId === 'sma').map((x) => x.params.length)).toEqual([10, 100]);
  });
});
