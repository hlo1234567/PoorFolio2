/** 雙標的策略「紅綠燈」— 手算案例 */
import { describe, expect, it } from 'vitest';
import type { Candle } from '../src/api';
import { strategyIndicators } from '../src/strategy/chartIndicators';
import { lampStates, runPairBacktest } from '../src/strategy/pair';
import { cond, newStrategy, price, qqqLow3LampStrategy, qqqLow3LowVolStrategy, value } from '../src/strategy/presets';
import { contentKey, exportStrategies, parseStrategyFile, readStrategy } from '../src/strategy/share';
import type { Lamp, Strategy } from '../src/strategy/types';

const flat = (closes: number[]): Candle[] => closes.map((c, i) => ({ time: i * 86400, open: c, high: c, low: c, close: c, volume: 1 }));
const none = { logic: 'and' as const, conditions: [] };
const LAMP: Lamp = { fast: 1, slow: 2, yellowPct: 20 };

/** B 收盤 = 10 買, = 20 賣 (B 用自己的 K 線); 燈號看 A. 綠燈用 50% 資金 */
const make = (lamp: Lamp | null, extra: Partial<Strategy> = {}): Strategy => ({
  ...newStrategy(),
  feePct: 0, minFee: 0, taxPct: 0, initialCapital: 1000,
  sizing: { mode: 'percent', value: 50 },
  fillAt: 'close', entry: none, exit: none,
  pair: {
    symbolA: 'QQQ', symbolB: 'SOXL', bUsesA: false,
    entryB: { logic: 'and', conditions: [cond(price('close'), 'lte', value(10))] },
    exitB: { logic: 'and', conditions: [cond(price('close'), 'gte', value(20))] },
    lamp,
  },
  ...extra,
});
const brief = (r: ReturnType<typeof runPairBacktest>) => r.trades.map((t) => [t.lamp, t.entryIdx, t.exitIdx, t.exitReason, t.shares]);

describe('紅綠燈', () => {
  it('三種燈號與邊界: 均線相等是綠燈, 收盤等於短均線是黃燈, 均線不足是紅燈', () => {
    // MA2 / MA3:  -  -  綠(10=10)  綠  綠(16>14)  紅(9.5<13.7, 收 9)  黃(9.5<9.7, 收 10)  綠(9.75>9.5)
    const c = flat([10, 10, 10, 20, 10, 11]);
    const s = lampStates({ fast: 2, slow: 3, yellowPct: 0 }, flat([10, 10, 10, 22, 10, 9, 10, 9.5]));
    expect(s.map((x) => x.color)).toEqual(['red', 'red', 'green', 'green', 'green', 'red', 'yellow', 'green']);
    expect(lampStates({ fast: 1, slow: 2, yellowPct: 0 }, c).at(-1)).toMatchObject({ color: 'green', close: 11, fast: 11, slow: 10.5 });
  });

  it('綠燈用原部位, 黃燈用較小部位, 紅燈不買', () => {
    const at = (closes: number[], lamp: Lamp) => brief(runPairBacktest(make(lamp), flat(closes), flat(closes.map((_, i) => (i === closes.length - 1 ? 10 : 15)))));
    const L = { fast: 2, slow: 3, yellowPct: 20 };
    expect(at([10, 10, 10], L)).toEqual([['green', 2, null, 'open', 50]]);
    expect(at([10, 10, 10, 22, 10, 9, 10], L)).toEqual([['yellow', 6, null, 'open', 20]]);
    expect(at([10, 10, 10, 22, 10, 9, 10], { ...L, yellowPct: 0 })).toEqual([]);
    expect(at([10, 10, 10, 22, 10, 9], L)).toEqual([]);
  });

  it('持有中轉紅燈: 隔天開盤賣出; 本來就有賣出訊號時仍記為訊號', () => {
    const A = flat([10, 10, 10, 22, 10, 9, 9]);
    const nextOpen = { fillAt: 'nextOpen' as const };
    const L = { fast: 2, slow: 3, yellowPct: 20 };
    expect(brief(runPairBacktest(make(L, nextOpen), A, flat([15, 15, 10, 10, 12, 12, 13])))).toEqual([['green', 3, 6, 'red', 50]]);
    expect(brief(runPairBacktest(make(L, nextOpen), A, flat([15, 15, 10, 10, 12, 20, 20])))).toEqual([['green', 3, 6, 'signal', 50]]);
  });

  it('沒設定紅綠燈時, 結果跟原本完全一樣', () => {
    const A = flat([10, 9, 8, 7]);
    const r = runPairBacktest(make(null), A, flat([15, 10, 12, 20]));
    expect(brief(r)).toEqual([[undefined, 1, 3, 'signal', 50]]);
    expect('lamp' in r).toBe(false);
  });

  it('匯出再匯入內容不變, 檔案標成第 3 版; 沒用到的策略不受影響', () => {
    const s = qqqLow3LampStrategy();
    const text = exportStrategies([s]);
    expect(JSON.parse(text).version).toBe(3);
    const back = parseStrategyFile(text).strategies[0];
    expect(contentKey(back)).toBe(contentKey(s));
    expect(back.pair!.lamp).toEqual({ fast: 50, slow: 200, yellowPct: 25 });
    expect(back.sizing).toEqual({ mode: 'percent', value: 50 });
    expect('lamp' in readStrategy(qqqLow3LowVolStrategy()).pair!).toBe(false);
  });

  it('圖表會列出燈號用到的兩條均線', () => {
    expect(strategyIndicators(qqqLow3LampStrategy()).filter((x) => x.defId === 'sma').map((x) => x.params.length)).toEqual([50, 200]);
  });
});
