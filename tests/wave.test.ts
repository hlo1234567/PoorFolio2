/** 雙標的策略「大波段部位」— 手算案例 */
import { describe, expect, it } from 'vitest';
import type { Candle } from '../src/api';
import { runPairBacktest, waveStates } from '../src/strategy/pair';
import { cond, newStrategy, price, qqqLampWaveStrategy, qqqLow3LampStrategy, value } from '../src/strategy/presets';
import { contentKey, exportStrategies, parseStrategyFile, readStrategy } from '../src/strategy/share';
import type { Strategy, Wave } from '../src/strategy/types';

const flat = (closes: number[]): Candle[] => closes.map((c, i) => ({ time: i * 86400, open: c, high: c, low: c, close: c, volume: 1 }));
const none = { logic: 'and' as const, conditions: [] };
const W: Wave = { pct: 50, lookback: 1, trailPct: 20, reentry: 3 };
const up = (n: number) => flat(Array.from({ length: n }, (_, i) => 100 + i)); // A 每天都比前一天高

/** 主策略: B 收盤 = 10 買, = 20 賣, 用 mainPct% 資金 */
const make = (wave: Wave | null, mainPct: number, extra: Partial<Strategy> = {}): Strategy => ({
  ...newStrategy(),
  feePct: 0, minFee: 0, taxPct: 0, initialCapital: 1000,
  sizing: { mode: 'percent', value: mainPct },
  fillAt: 'close', entry: none, exit: none,
  pair: {
    symbolA: 'QQQ', symbolB: 'SOXL', bUsesA: false,
    entryB: { logic: 'and', conditions: [cond(price('close'), 'lte', value(10))] },
    exitB: { logic: 'and', conditions: [cond(price('close'), 'gte', value(20))] },
    wave,
  },
  ...extra,
});
const brief = (r: ReturnType<typeof runPairBacktest>) => r.trades.map((t) => [t.wave ? 'wave' : 'main', t.entryIdx, t.exitIdx, t.exitReason, t.shares]);

describe('大波段部位', () => {
  it('狀態: 回落超過比例就等, 創 N 日新高買回, 條件中斷後重新計算', () => {
    const t = Array(9).fill(true);
    const f = Array(9).fill(false);
    // 高點 100: 80 剛好回落 20% 不賣, 79 賣; 70、75 沒高過前 3 根; 76 高過前 3 根 (60, 70, 75) 買回, 高點改從 76 算
    expect(waveStates(W, t, f, [90, 100, 80, 79, 60, 70, 75, 76, 60]).map((x) => x.state)).toEqual(['hold', 'hold', 'hold', 'wait', 'wait', 'wait', 'wait', 'hold', 'wait']);
    expect(waveStates(W, [true, true, false, true], f, [100, 50, 50, 50]).map((x) => x.state)).toEqual(['hold', 'wait', 'off', 'hold']);
    expect(waveStates(W, t, [false, true, false], [100, 100, 100]).map((x) => x.state)).toEqual(['hold', 'red', 'hold']);
    expect(waveStates(W, t, f, [90, 100]).at(-1)).toEqual({ state: 'hold', level: 80 });
    expect(waveStates(W, t, f, [100, 70, 60, 50]).at(-1)).toEqual({ state: 'wait', level: 70 });
  });

  it('跟主策略同時持有, 各賣各的; 比例以總資產計算, 現金不夠就用剩下的', () => {
    // 第 1 天: 波段 50% = 500/15 → 33 股 (495). 第 2 天 B=10: 總資產 835, 主策略 100% = 835 但現金只剩 505 → 50 股
    const r = runPairBacktest(make({ ...W, trailPct: 50 }, 100), up(4), flat([15, 15, 10, 20]));
    expect(brief(r)).toEqual([['wave', 1, null, 'open', 33], ['main', 2, 3, 'signal', 50]]);
    expect(r.trades.map((t) => t.no)).toEqual([1, 2]); // 編號照買進順序, 不是賣出順序
    expect(r.stats.finalEquity).toBe(1000 + 50 * 10 + 33 * 5);
    // 主策略先持有 50% (50 股 @10), 之後 B=16: 總資產 1300 的 50% = 650, 但現金只剩 500 → 31 股
    const r2 = runPairBacktest(make(W, 50, { startDate: '1970-01-01' }), flat([100, 100, 101, 102]), flat([10, 10, 16, 20]));
    expect(brief(r2)).toEqual([['main', 0, 3, 'signal', 50], ['wave', 2, null, 'open', 31]]);
  });

  it('下一根開盤成交, 回落賣出記為高點回落', () => {
    const r = runPairBacktest(make(W, 50, { fillAt: 'nextOpen' }), up(5), flat([15, 15, 15, 11.5, 12]));
    expect(brief(r)).toEqual([['wave', 2, 4, 'trail', 33]]);
  });

  it('匯出再匯入內容不變, 檔案標成第 4 版; 原本的紅綠燈策略仍是第 3 版', () => {
    const s = qqqLampWaveStrategy();
    const text = exportStrategies([s]);
    expect(JSON.parse(text).version).toBe(4);
    const back = parseStrategyFile(text).strategies[0];
    expect(contentKey(back)).toBe(contentKey(s));
    expect(back.pair!.wave).toEqual({ pct: 30, lookback: 252, trailPct: 30, reentry: 100 });
    expect(JSON.parse(exportStrategies([qqqLow3LampStrategy()])).version).toBe(3);
    expect('wave' in readStrategy(qqqLow3LampStrategy()).pair!).toBe(false);
  });
});
