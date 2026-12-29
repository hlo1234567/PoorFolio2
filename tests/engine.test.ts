/**
 * 回測引擎測試: 每個案例都用手算的小資料, 預期值直接寫在註解裡.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { Candle } from '../src/api';
import { evalGroup, runBacktest, sharesForBudget } from '../src/strategy/engine';
import { INDICATOR_MAP } from '../src/indicators';
import { bitxEmaStrategy, cond, ma20DmiStrategy, ma20MacdStrategy, macdHistStrategy, markSeeded, newStrategy, newestSeedId, seedStrategies, presetStrategies, price, value, SOXL_TOP, missingBuiltins, cleanupStrategies } from '../src/strategy/presets';
import type { Condition, Strategy } from '../src/strategy/types';

const DAY = 86400;
/** rows: [open, high, low, close] */
const bars = (rows: number[][], volume = 1000): Candle[] =>
  rows.map(([o, h, l, c], i) => ({ time: i * DAY, open: o, high: h, low: l, close: c, volume }));
const flat = (closes: number[]) => bars(closes.map((c) => [c, c, c, c]));

const NO_COST = { feePct: 0, minFee: 0, taxPct: 0 };
function strat(entry: Condition[], exit: Condition[], extra: Partial<Strategy> = {}): Strategy {
  return {
    ...newStrategy(),
    ...NO_COST,
    sizing: { mode: 'shares', value: 100 },
    entry: { logic: 'and', conditions: entry },
    exit: { logic: 'and', conditions: exit },
    ...extra,
  };
}
const closeAbove = (v: number) => cond(price('close'), 'gt', value(v));
const closeBelow = (v: number) => cond(price('close'), 'lt', value(v));

describe('條件判斷', () => {
  const c = flat([1, 2, 3, 2, 1, 2]);
  const run = (cs: Condition[], logic: 'and' | 'or' = 'and') => evalGroup({ logic, conditions: cs }, c, new Map());

  it('向上穿越: 前一根 <= 門檻 且 這一根 > 門檻', () => {
    expect(run([cond(price('close'), 'crossAbove', value(1.5))])).toEqual([false, true, false, false, false, true]);
  });
  it('向下穿越', () => {
    expect(run([cond(price('close'), 'crossBelow', value(2.5))])).toEqual([false, false, false, true, false, false]);
  });
  it('剛好碰到不算穿越, 從等於往上才算', () => {
    const t = flat([2, 2, 3]);
    expect(evalGroup({ logic: 'and', conditions: [cond(price('close'), 'crossAbove', value(2))] }, t, new Map())).toEqual([false, false, true]);
  });
  it('AND / OR', () => {
    const a = closeAbove(1.5); // [F,T,T,T,F,T]
    const b = closeBelow(2.5); // [T,T,F,T,T,T]
    expect(run([a, b], 'and')).toEqual([false, true, false, true, false, true]);
    expect(run([a, b], 'or')).toEqual([true, true, true, true, true, true]);
  });
  it('沒有條件 = 永遠不成立', () => {
    expect(run([])).toEqual([false, false, false, false, false, false]);
  });
  it('指標還在暖機 (null) 時條件不成立', () => {
    const r = evalGroup({ logic: 'and', conditions: [cond({ kind: 'indicator', defId: 'sma', params: { length: 3 }, output: 'ma' }, 'gt', value(0))] }, c, new Map());
    expect(r).toEqual([false, false, true, true, true, true]);
  });
});

describe('成交時點 (不可偷看未來)', () => {
  // 收盤 > 10 進場, 收盤 < 10 出場
  const c = bars([[9,9,9,9],[10,11,10,11],[12,12,12,12],[13,13,13,13],[9,9,8,8],[7,7,7,7],[7,7,7,7]]);

  it('下一根開盤成交: 第 1 根收盤訊號 → 第 2 根開盤 12 買; 第 4 根收盤訊號 → 第 5 根開盤 7 賣', () => {
    const r = runBacktest(strat([closeAbove(10)], [closeBelow(10)]), c);
    expect(r.trades).toHaveLength(1);
    expect(r.trades[0]).toMatchObject({ entryIdx: 2, entryPrice: 12, exitIdx: 5, exitPrice: 7, pnl: -500, exitReason: 'signal' });
    expect(r.stats.finalEquity).toBe(1_000_000 - 500);
  });
  it('當根收盤成交: 11 買, 8 賣', () => {
    const r = runBacktest(strat([closeAbove(10)], [closeBelow(10)], { fillAt: 'close' }), c);
    expect(r.trades[0]).toMatchObject({ entryIdx: 1, entryPrice: 11, exitIdx: 4, exitPrice: 8, pnl: -300 });
  });
  it('最後一根的訊號沒有下一根可成交, 不應產生交易', () => {
    const r = runBacktest(strat([closeAbove(10)], []), flat([5, 5, 5, 11]));
    expect(r.trades).toHaveLength(0);
  });
  it('進場與出場訊號同時成立時不進場 (避免一進一出)', () => {
    const r = runBacktest(strat([closeAbove(10)], [closeAbove(10)]), flat([5, 11, 12, 13]));
    expect(r.trades).toHaveLength(0);
  });
  it('出場後下一根若又有進場訊號可再進場', () => {
    // (flat: 開=收) 收盤 > 10 進, 收盤 > 12 出:
    // 1 收 11 → 2 開 13 進; 2 收 13 → 3 開 11 出; 3 收 11 → 4 開 11 再進, 持有到最後
    const r = runBacktest(strat([closeAbove(10)], [closeAbove(12)]), flat([5, 11, 13, 11, 11]));
    expect(r.trades.map((t) => [t.entryIdx, t.entryPrice, t.exitPrice, t.exitReason])).toEqual([
      [2, 13, 11, 'signal'],
      [4, 11, 11, 'open'],
    ]);
  });
  it('回測起始日之前的訊號不交易, 但指標仍用之前的資料計算', () => {
    const c2 = flat([11, 11, 11, 11, 11, 11]);
    const r = runBacktest(strat([closeAbove(10)], [], { startDate: new Date(3 * DAY * 1000).toISOString().slice(0, 10) }), c2);
    expect(r.trades[0].entryIdx).toBe(4); // 第 3 根收盤訊號 → 第 4 根開盤
    expect(r.equity[0].time).toBe(3 * DAY);
  });
});

describe('停損 / 停利', () => {
  const base = { stopLossPct: 10 } as Partial<Strategy>;
  it('盤中觸及停損價 (12 × 0.9 = 10.8) 以停損價成交', () => {
    const c = bars([[9,9,9,11],[12,12,12,12],[12,12,10,11],[11,11,11,11]]);
    const r = runBacktest(strat([closeAbove(10)], [], base), c);
    expect(r.trades[0]).toMatchObject({ exitReason: 'stopLoss', exitIdx: 2 });
    expect(r.trades[0].exitPrice).toBeCloseTo(10.8, 10);
  });
  it('跳空開低於停損價, 以開盤價成交 (比停損價更差)', () => {
    const c = bars([[9,9,9,11],[12,12,12,12],[9,9,8,8]]);
    const r = runBacktest(strat([closeAbove(10)], [], base), c);
    expect(r.trades[0]).toMatchObject({ exitReason: 'stopLoss', exitPrice: 9 });
  });
  it('停利: 12 × 1.2 = 14.4', () => {
    const c = bars([[9,9,9,11],[12,12,12,12],[13,15,13,14],[14,14,14,14]]);
    const r = runBacktest(strat([closeAbove(10)], [], { takeProfitPct: 20 }), c);
    expect(r.trades[0].exitReason).toBe('takeProfit');
    expect(r.trades[0].exitPrice).toBeCloseTo(14.4, 10);
  });
  it('同一根同時觸及停損與停利時, 保守假設先停損', () => {
    const c = bars([[9,9,9,11],[12,12,12,12],[12,20,5,12],[12,12,12,12]]);
    const r = runBacktest(strat([closeAbove(10)], [], { stopLossPct: 10, takeProfitPct: 20 }), c);
    expect(r.trades[0].exitReason).toBe('stopLoss');
  });
  it('進場當根 (開盤進場) 就跌破停損也要出場', () => {
    const c = bars([[9,9,9,11],[12,12,10,11],[11,11,11,11]]);
    const r = runBacktest(strat([closeAbove(10)], [], base), c);
    expect(r.trades[0]).toMatchObject({ entryIdx: 1, exitIdx: 1, exitReason: 'stopLoss' });
  });
});

describe('做空', () => {
  it('放空 12 → 停利 10% 於 10.8 回補, 獲利 (12 - 10.8) × 1', () => {
    const c = bars([[9,9,9,11],[12,12,12,12],[12,12,10,11],[11,11,11,11]]);
    const r = runBacktest(strat([closeAbove(10)], [], { direction: 'short', takeProfitPct: 10, sizing: { mode: 'shares', value: 1 } }), c);
    expect(r.trades[0].exitReason).toBe('takeProfit');
    expect(r.trades[0].pnl).toBeCloseTo(1.2, 10);
  });
  it('放空的停損在上方: 12 × 1.1 = 13.2', () => {
    const c = bars([[9,9,9,11],[12,12,12,12],[12,14,12,13],[13,13,13,13]]);
    const r = runBacktest(strat([closeAbove(10)], [], { direction: 'short', stopLossPct: 10, sizing: { mode: 'shares', value: 1 } }), c);
    expect(r.trades[0].exitReason).toBe('stopLoss');
    expect(r.trades[0].pnl).toBeCloseTo(-1.2, 10);
  });
  it('交易稅收在賣出那一腳: 放空是進場時收', () => {
    const c = flat([5, 11, 100, 100]);
    const s = strat([closeAbove(10)], [closeAbove(50)], { direction: 'short', feePct: 0, minFee: 0, taxPct: 1, fillAt: 'close', sizing: { mode: 'shares', value: 10 } });
    const t = runBacktest(s, c).trades[0];
    // 進場 11 × 10 = 110 收稅 1.1; 回補 100 不收稅
    expect(t.costs).toBeCloseTo(1.1, 10);
    expect(t.pnl).toBeCloseTo((11 - 100) * 10 - 1.1, 10);
  });
});

describe('交易成本 (台股)', () => {
  const tw = { feePct: 0.1425, minFee: 20, taxPct: 0.3, fillAt: 'close' as const };
  it('手續費未達最低 20 元時收 20 元, 賣出另收 0.3% 交易稅', () => {
    const c = flat([5, 11, 8, 8]);
    const t = runBacktest(strat([closeAbove(10)], [closeBelow(10)], { ...tw, sizing: { mode: 'shares', value: 100 } }), c).trades[0];
    // 買 1100: 手續費 1.5675 → 20; 賣 800: 手續費 1.14 → 20, 稅 2.4
    expect(t.costs).toBeCloseTo(20 + 20 + 2.4, 10);
    expect(t.pnl).toBeCloseTo(-300 - 42.4, 10);
  });
  it('大額交易照比例收: 買賣各 1,000 股 @ 600', () => {
    const c = flat([5, 600, 600, 9]);
    const t = runBacktest(strat([closeAbove(10)], [closeBelow(10)], { ...tw, sizing: { mode: 'shares', value: 1000 } }), c).trades[0];
    // 買 600,000 × 0.1425% = 855; 賣 9,000 × 0.1425% = 12.825 → 20; 稅 27
    expect(t.costs).toBeCloseTo(855 + 20 + 27, 6);
  });
});

describe('部位大小', () => {
  const c = flat([5, 12, 12, 12]);
  it('資金比例 100%: floor(1,000,000 / 12) = 83,333 股', () => {
    const r = runBacktest(strat([closeAbove(10)], [], { sizing: { mode: 'percent', value: 100 } }), c);
    expect(r.trades[0].shares).toBe(83333);
  });
  it('資金比例含手續費時, 買進成本不超過可用資金', () => {
    const s = strat([closeAbove(10)], [], { sizing: { mode: 'percent', value: 100 }, feePct: 0.1425, minFee: 20, taxPct: 0.3 });
    const t = runBacktest(s, c).trades[0];
    expect(t.entryPrice * t.shares + t.costs).toBeLessThanOrEqual(1_000_000);
  });
  it('固定金額 100,000: floor(100,000 / 12) = 8,333 股', () => {
    const r = runBacktest(strat([closeAbove(10)], [], { sizing: { mode: 'amount', value: 100_000 } }), c);
    expect(r.trades[0].shares).toBe(8333);
  });
  it('資金不足 1 股時略過並提示', () => {
    const r = runBacktest(strat([closeAbove(10)], [], { initialCapital: 5, sizing: { mode: 'percent', value: 100 } }), c);
    expect(r.trades).toHaveLength(0);
    expect(r.warnings.join()).toContain('資金不足');
  });
  it('複利: 第二筆用第一筆結束後的資金計算股數', () => {
    // 10 買 → 20 賣 (資金翻倍) → 10 再買, 股數應翻倍
    const c2 = flat([5, 10, 20, 5, 10, 10]);
    const s = strat([cond(price('close'), 'crossAbove', value(8))], [closeAbove(15)], { sizing: { mode: 'percent', value: 100 }, fillAt: 'close', initialCapital: 1000 });
    const r = runBacktest(s, c2);
    expect(r.trades.map((t) => t.shares)).toEqual([100, 200]);
  });
});

describe('績效統計', () => {
  // 三筆交易 (收盤成交, 每次 1 股, 無成本): +10, -5, +20  → 期末 1,025
  const c = flat([0, 10, 20, 0, 20, 15, 0, 10, 30, 30]);
  const s = strat([cond(price('close'), 'crossAbove', value(5))], [cond(price('close'), 'crossAbove', value(25)), cond(price('close'), 'lt', value(5))], {
    fillAt: 'close',
    sizing: { mode: 'shares', value: 1 },
    initialCapital: 1000,
  });
  s.exit.logic = 'or';
  s.entry.conditions = [cond(price('close'), 'crossAbove', value(5))];

  it('交易明細與統計', () => {
    // 1 收 10 進 → 3 收 0 出 (-10); 4 收 20 進 → 6 收 0 出 (-20); 7 收 10 進 → 8 收 30 出 (+20)
    const r = runBacktest(s, c);
    expect(r.trades.map((t) => t.pnl)).toEqual([-10, -20, 20]);
    const st = r.stats;
    expect(st.netProfit).toBe(-10);
    expect(st.winRate).toBeCloseTo(100 / 3, 10);
    expect(st.grossProfit).toBe(20);
    expect(st.grossLoss).toBe(-30);
    expect(st.profitFactor).toBeCloseTo(20 / 30, 10);
    expect(st.avgTrade).toBeCloseTo(-10 / 3, 10);
    expect(st.maxConsecLosses).toBe(2);
    expect(st.largestWin).toBe(20);
    expect(st.largestLoss).toBe(-20);
  });
  it('最大回撤: 權益曲線從高點的最大跌幅', () => {
    const r = runBacktest(s, c);
    // 權益: 1000,1000,1010,990,990,985,970,970,990,990  → 高點 1010 跌到 970 = 40 (3.96%)
    expect(r.equity.map((e) => e.equity)).toEqual([1000, 1000, 1010, 990, 990, 985, 970, 970, 990, 990]);
    expect(r.stats.maxDrawdown).toBe(40);
    expect(r.stats.maxDrawdownPct).toBeCloseTo((40 / 1010) * 100, 10);
  });
  it('已實現最大回撤: 只看平倉後資金, 持有中的帳面漲跌不算', () => {
    const r = runBacktest(s, c);
    let cash = r.stats.initialCapital, peak = cash, dd = 0;
    for (const t of r.trades.filter((x) => x.exitReason !== 'open')) { cash += t.pnl; peak = Math.max(peak, cash); dd = Math.max(dd, peak - cash); }
    expect(r.stats.maxDrawdownRealized).toBeCloseTo(dd, 10);
    expect(r.stats.maxDrawdownRealizedPct).toBeLessThanOrEqual(r.stats.maxDrawdownPct + 1e-9);
  });
  it('已實現最大回撤: 漲到高點再跌回才賣, 帳面回撤不計入', () => {
    // 10 買進 → 漲到 30 → 跌回 15 賣出: 含未實現回撤 50%, 已實現只有獲利, 回撤 0
    const st = strat([cond(price('close'), 'gt', value(0))], [cond(price('close'), 'crossBelow', value(16))]);
    const r = runBacktest({ ...st, fillAt: 'close', initialCapital: 1000, sizing: { mode: 'percent', value: 100 } }, flat([10, 20, 30, 15, 15]));
    expect(r.stats.maxDrawdownPct).toBeCloseTo(50, 6);
    expect(r.stats.maxDrawdownRealizedPct).toBe(0);
  });
  it('回測截止日: 之後的 K 棒不算, 未賣出的部位在截止日收盤以持有中結算', () => {
    const st = { ...strat([cond(price('close'), 'gt', value(0))], [cond(price('close'), 'lt', value(0))]), fillAt: 'close' as const, initialCapital: 1000, sizing: { mode: 'percent' as const, value: 100 } };
    const c5 = flat([10, 15, 20, 25, 30]);
    const r = runBacktest({ ...st, endDate: '1970-01-03' }, c5); // 第 0~2 根
    expect(r.equity.at(-1)!.time).toBe(2 * DAY);
    expect(r.stats.buyHoldPct).toBeCloseTo(100, 10);
    expect(r.trades.at(-1)!.exitReason).toBe('open');
    expect(r.trades.at(-1)!.exitPrice).toBe(20);
    expect(runBacktest({ ...st, endDate: null }, c5).stats.buyHoldPct).toBeCloseTo(200, 10);
    expect(runBacktest({ ...st, startDate: '1970-01-02', endDate: '1970-01-04' }, c5).stats.buyHoldPct).toBeCloseTo((25 / 15 - 1) * 100, 10);
  });
  it('買進持有以起始收盤價為基準', () => {
    const r = runBacktest(strat([], []), flat([10, 15, 20]));
    expect(r.stats.buyHoldPct).toBeCloseTo(100, 10);
  });
});

describe('一致性 (真實資料 + 內建範本策略)', () => {
  for (const sym of ['2330.TW', 'AAPL']) {
    const candles = JSON.parse(readFileSync(`tests/fixtures/${sym}.daily.json`, 'utf8')).candles as Candle[];
    for (const preset of presetStrategies()) {
      for (const direction of ['long', 'short'] as const) {
        it(`${sym} ${preset.name} ${direction === 'long' ? '做多' : '做空'}: 每筆損益加總 = 期末權益 - 初始資金`, () => {
          const r = runBacktest({ ...preset, direction }, candles);
          const sum = r.trades.reduce((a, t) => a + t.pnl, 0);
          expect(r.stats.finalEquity - r.stats.initialCapital).toBeCloseTo(sum, 4);
          for (const t of r.trades) {
            const exitIdx = t.exitIdx ?? candles.length - 1;
            expect(exitIdx).toBeGreaterThanOrEqual(t.entryIdx);
            // 成交價必須落在該根 K 棒的高低範圍內
            expect(t.entryPrice).toBeGreaterThanOrEqual(candles[t.entryIdx].low - 1e-9);
            expect(t.entryPrice).toBeLessThanOrEqual(candles[t.entryIdx].high + 1e-9);
            expect(t.exitPrice).toBeGreaterThanOrEqual(candles[exitIdx].low - 1e-9);
            expect(t.exitPrice).toBeLessThanOrEqual(candles[exitIdx].high + 1e-9);
          }
          // 交易不重疊
          for (let i = 1; i < r.trades.length; i++) expect(r.trades[i].entryIdx).toBeGreaterThanOrEqual(r.trades[i - 1].exitIdx!);
        });
      }
    }
  }
});

describe('MACD 柱狀體 + 零軸 策略', () => {
  it('條件內容: 買 = 柱 > 0 且 MACD > 0; 賣 = 柱 < 0 且 MACD < 0, 兩邊都是 AND', () => {
    const s = macdHistStrategy();
    const fmt = (g: Strategy['entry']) => [g.logic, ...g.conditions.map((c) => `${(c.left as { output: string }).output} ${c.op} ${(c.right as { value: number }).value}`)];
    expect(fmt(s.entry)).toEqual(['and', 'hist gt 0', 'macd gt 0']);
    expect(fmt(s.exit)).toEqual(['and', 'hist lt 0', 'macd lt 0']);
  });
  it('訊號與 MACD 數值逐根一致 (真實資料)', () => {
    const c = JSON.parse(readFileSync('tests/fixtures/2330.TW.daily.json', 'utf8')).candles as Candle[];
    const s = macdHistStrategy();
    const m = INDICATOR_MAP.macd.compute(c, { fast: 12, slow: 26, signal: 9 });
    const entry = evalGroup(s.entry, c, new Map());
    const exit = evalGroup(s.exit, c, new Map());
    c.forEach((_, i) => {
      const h = m.hist[i], l = m.macd[i];
      expect(entry[i]).toBe(h != null && l != null && h > 0 && l > 0);
      expect(exit[i]).toBe(h != null && l != null && h < 0 && l < 0);
    });
  });
});

describe('MA20 + MACD 柱狀體 策略', () => {
  it('訊號與 MA20、柱狀體逐根一致 (真實資料)', () => {
    const c = JSON.parse(readFileSync('tests/fixtures/2330.TW.daily.json', 'utf8')).candles as Candle[];
    const s = ma20MacdStrategy();
    const ma = INDICATOR_MAP.sma.compute(c, { length: 20 }).ma;
    const hist = INDICATOR_MAP.macd.compute(c, { fast: 12, slow: 26, signal: 9 }).hist;
    const entry = evalGroup(s.entry, c, new Map());
    const exit = evalGroup(s.exit, c, new Map());
    expect([s.entry.logic, s.exit.logic]).toEqual(['and', 'and']);
    c.forEach((x, i) => {
      const m = ma[i], h = hist[i];
      expect(entry[i]).toBe(m != null && h != null && x.close > m && h > 0);
      expect(exit[i]).toBe(m != null && h != null && x.close < m && h < 0);
    });
  });
});

describe('補新策略給已有存檔的使用者', () => {
  const stubStorage = () => {
    const m = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => m.set(k, v) });
  };
  it('初始化重複執行 (StrictMode) 結果相同, 掛載後才記錄', () => {
    stubStorage();
    const saved = [newStrategy('我的策略')];
    const first = seedStrategies(saved);
    const second = seedStrategies(saved);
    expect(second.map((s) => s.name)).toEqual(['我的策略', 'MACD 柱狀體 + 零軸', 'MA20 + MACD 柱狀體', 'MA20 + DMI', 'SOXL / SOXS 反手 (範例)', 'BITX EMA20 / EMA60 交叉', 'MACD DIF 穿越 0 軸', 'MACD DIF 在 DEA 上 或 0 軸上', ...SOXL_TOP.map(([n]) => n), 'EMA20 + MACD 0 軸', 'EMA10 + Stoch (thinkorswim)', 'SOXL EMA20 / EMA60 交叉 (2025 起)', 'EMA2 + Stoch (thinkorswim)', 'EMA2 + MACD DIF / DEA', 'DMI + MACD DIF / DEA (2025 起)', 'DMI + MACD DIF 0 軸 (2025 起)', '60分 SOXL SMA10/100 反手 SOXS', '60分 只做 SOXS (看 SOXL SMA10/100)', '60分 SOXS SMA10/100 (2026/7 起)', '60分 SOXS MACD (0 軸上不賣, 2026/7 起)', 'QQQ 急跌買 SOXL (依波動率)', 'MACD 綠買 / 紅賣 (DI+ 在上不賣)', 'SOXL KD 弱 + 量縮', 'SOXL 雙量縮', 'QQQ 三日新低 + 量縮買 SOXL', 'QQQ 三日新低 + 空手時順勢 SOXL', 'QQQ 紅綠燈 + 三日新低買 SOXL', 'QQQ 紅綠燈 + 三日新低 + 大波段 SOXL']);
    expect(second.map((s) => s.id)).toEqual(first.map((s) => s.id));
    expect(newestSeedId(second)).toBe('seed-qqqLampWave');
    markSeeded(second);
    expect(seedStrategies(saved)).toBe(saved); // 使用者之後刪掉也不會再補回
    expect(newestSeedId(second)).toBeNull();
    vi.unstubAllGlobals();
  });
  it('熱更新: 清單裡還沒有的策略不會被標記, 重新整理後仍會補上', () => {
    stubStorage();
    const saved = [newStrategy('我的策略')];
    markSeeded(saved);
    expect(seedStrategies(saved)).toHaveLength(37);
    vi.unstubAllGlobals();
  });
  it('內建策略都用下一根開盤成交; 指定美股標的的不收手續費', () => {
    const all = missingBuiltins([]);
    expect(all.filter((s) => s.fillAt !== 'nextOpen').map((s) => s.name)).toEqual([]);
    const us = all.filter((s) => /SOXL|SOXS|BITX|QQQ|DMI \+ MACD|DI\+/.test(s.name));
    expect(us.length).toBeGreaterThan(15);
    expect(us.filter((s) => s.feePct || s.minFee || s.taxPct || s.dayTradeTaxPct).map((s) => s.name)).toEqual([]);
  });
  it('還原內建策略: 只加回清單沒有的, 不受已補過的旗標影響', () => {
    const all = missingBuiltins([]);
    expect(new Set(all.map((x) => x.name)).size).toBe(all.length);
    const kept = all.filter((x) => x.name !== 'SOXL #3 SMA100 濾網 + RSI3 (停損 10%)');
    expect(missingBuiltins(kept).map((x) => x.name)).toEqual(['SOXL #3 SMA100 濾網 + RSI3 (停損 10%)']);
    expect(missingBuiltins(all)).toEqual([]);
  });
  it('整理清單: 刪掉空策略與規則相同的重複策略, 保留第一個', () => {
    const a = macdHistStrategy();
    const copy = { ...structuredClone(a), id: 'c', name: a.name + ' (複製)' };
    const rebuilt = { ...macdHistStrategy(), name: '另一個名字' }; // 條件 id 不同, 內容相同
    const changed = { ...structuredClone(a), id: 'd', name: '改過', startDate: '2020-01-01' };
    const empty = newStrategy('新策略');
    const { keep, removed } = cleanupStrategies([a, empty, copy, rebuilt, changed]);
    expect(keep.map((x) => x.name)).toEqual([a.name, '改過']);
    expect(removed.map((x) => x.name)).toEqual(['新策略', a.name + ' (複製)', '另一個名字']);
  });
  it('清單已有同名策略時不重複加入', () => {
    stubStorage();
    const saved = [macdHistStrategy()];
    expect(seedStrategies(saved).filter((s) => s.name === 'MACD 柱狀體 + 零軸')).toHaveLength(1);
    vi.unstubAllGlobals();
  });
});

describe('MA20 + DMI 策略', () => {
  it('訊號與 MA20、DI+/DI- 逐根一致 (真實資料)', () => {
    const c = JSON.parse(readFileSync('tests/fixtures/AAPL.daily.json', 'utf8')).candles as Candle[];
    const s = ma20DmiStrategy();
    const ma = INDICATOR_MAP.sma.compute(c, { length: 20 }).ma;
    const dmi = INDICATOR_MAP.dmi.compute(c, { length: 14, adx: 14 });
    const entry = evalGroup(s.entry, c, new Map());
    const exit = evalGroup(s.exit, c, new Map());
    c.forEach((x, i) => {
      const m = ma[i], p = dmi.plus[i], n = dmi.minus[i];
      const ready = m != null && p != null && n != null;
      expect(entry[i]).toBe(ready && x.close > m! && p! > n!);
      expect(exit[i]).toBe(ready && x.close < m! && p! < n!);
    });
  });
});

describe('部位大小: 最低手續費不可讓現金變負數', () => {
  it('本金 10,000、股價 5、台股手續費: 只用費率估算會買 1997 股 (花 10,005), 正確是 1996 股', () => {
    expect(Math.floor(10000 / (5 * 1.001425))).toBe(1997);
    const n = sharesForBudget(10000, 5, 0.001425, 20);
    expect(n).toBe(1996);
    expect(5 * n + Math.max(5 * n * 0.001425, 20)).toBeLessThanOrEqual(10000);
  });
  it('大額交易不受影響 (手續費本來就超過最低)', () => {
    expect(sharesForBudget(2218310.86, 1945, 0.001425, 20)).toBe(1138);
  });
  it('回測中買進後現金永遠 >= 0', () => {
    const c = flat([5, 5.5, 5.5, 5, 5.5, 5.5]);
    const s = strat([closeAbove(5.2)], [closeBelow(5.2)], { initialCapital: 10000, sizing: { mode: 'percent', value: 100 }, feePct: 0.1425, minFee: 20, taxPct: 0.3 });
    for (const t of runBacktest(s, c).trades) expect(t.entryPrice * t.shares + Math.max(t.entryPrice * t.shares * 0.001425, 20)).toBeLessThanOrEqual(10000);
  });
});

describe('BITX EMA20 / EMA60 交叉策略', () => {
  it('買 = EMA20 向上穿越 EMA60, 賣 = 向下穿越; 訊號與 EMA 數值逐根一致 (真實資料)', () => {
    const c = JSON.parse(readFileSync('tests/fixtures/AAPL.daily.json', 'utf8')).candles as Candle[];
    const s = bitxEmaStrategy();
    expect([s.feePct, s.minFee, s.taxPct]).toEqual([0, 0, 0]);
    const e20 = INDICATOR_MAP.ema.compute(c, { length: 20 }).ema;
    const e60 = INDICATOR_MAP.ema.compute(c, { length: 60 }).ema;
    const entry = evalGroup(s.entry, c, new Map());
    const exit = evalGroup(s.exit, c, new Map());
    c.forEach((_, i) => {
      const [a, b, pa, pb] = [e20[i], e60[i], e20[i - 1], e60[i - 1]];
      const ready = a != null && b != null && pa != null && pb != null;
      expect(entry[i]).toBe(ready && pa! <= pb! && a! > b!);
      expect(exit[i]).toBe(ready && pa! >= pb! && a! < b!);
    });
    expect(entry.some(Boolean)).toBe(true);
  });
});
