/**
 * 行情資料處理 (server/data.js) 單元測試 — 合成資料, 不連網.
 * 真實個股的分割/反分割/減資驗證在 tests/live/splits.live.test.ts (npm run test:live).
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error 伺服器端是純 JS 模組
import { aggregate, aggregateClockHours, aggregateHours, applyDividendAdjust, olderRegular, rthBars, buildDaily, buildIntraday, detectAnomalies, detectIntradayGaps, offsetFinder, parseChart, repairSplitGlitches, sessionClassifier } from '../server/data.js';
import type { Candle } from '../src/api';
import { runBacktest } from '../src/strategy/engine';
import { cond, newStrategy, price, value } from '../src/strategy/presets';

const DAY = 86400;
const T0 = Date.UTC(2005, 0, 3) / 1000; // 2005-01-03 星期一, 台股漲跌停 7%
type Bar = Candle & { adjFactor?: number };
/** 每天一根, 開高低收相同 */
const series = (closes: number[], start = T0): Bar[] =>
  closes.map((c, i) => ({ time: start + i * DAY, open: c, high: c, low: c, close: c, volume: 1000 }));
const closes = (b: Bar[]) => b.map((x) => +x.close.toFixed(6));

describe('parseChart', () => {
  const raw = {
    meta: { gmtoffset: 8 * 3600 },
    // 台北 09:00 = UTC 01:00
    timestamp: [T0 + 3600, T0 + DAY + 3600, T0 + 2 * DAY + 3600, T0 + 2 * DAY + 5 * 3600],
    indicators: {
      quote: [{ open: [1, 2, 3, 3.5], high: [1, 2, 3, 3.5], low: [1, 2, 3, 3.5], close: [1, 2, 3, 3.4], volume: [10, 20, 30, 35] }],
      adjclose: [{ adjclose: [0.9, 1.8, 3, 3.4] }],
    },
    events: { splits: { a: { date: T0 + DAY + 3600, numerator: 4, denominator: 1, splitRatio: '4:1' } }, dividends: { b: { date: T0 + 3600, amount: 0.5 } } },
  };
  const p = parseChart(raw);
  it('時間換算為當地日期 00:00', () => expect(p.bars.map((b: Bar) => b.time)).toEqual([T0, T0 + DAY, T0 + 2 * DAY]));
  it('同一天重複的即時棒以最新為準', () => expect(p.bars[2].close).toBe(3.4));
  it('股利還原係數 = adjclose / close', () => expect(p.bars[0].adjFactor).toBeCloseTo(0.9, 10));
  it('分割比例 = numerator / denominator', () => expect(p.splits[0]).toMatchObject({ time: T0 + DAY, ratio: 4 }));
  it('股利事件', () => expect(p.dividends[0]).toEqual({ time: T0, amount: 0.5 }));
});

describe('repairSplitGlitches 修正除權調整錯誤', () => {
  const split = (dayIdx: number, ratio: number) => [{ time: T0 + dayIdx * DAY, ratio, label: String(ratio) }];

  it('重複調整: 除權日出現 +20% 假跳空 (配股 1.2) → 之前的價格 ×1.2', () => {
    const b = series([100, 101, 100, 120, 121]); // 第 3 根 +20%, 超過 7% 漲停
    const r = repairSplitGlitches(b, split(3, 1.2), '2303.TW');
    expect(closes(r.bars)).toEqual([120, 121.2, 120, 120, 121]);
    expect(r.repairs).toHaveLength(1);
    expect(r.repairs[0].before).toBeCloseTo(0.2, 10);
    expect(r.repairs[0].after).toBeCloseTo(0, 10);
  });
  it('漏調整: 除權日出現 -28.6% 假跳空 (配股 1.4) → 之前的價格 ÷1.4', () => {
    const b = series([140, 140, 100, 101]);
    const r = repairSplitGlitches(b, split(2, 1.4), '2317.TW');
    expect(closes(r.bars)).toEqual([100, 100, 100, 101]);
  });
  it('成交量反向調整 (價格 ×1.2 → 量 ÷1.2)', () => {
    const r = repairSplitGlitches(series([100, 120]), split(1, 1.2), '2303.TW');
    expect(r.bars[0].volume).toBe(Math.round(1000 / 1.2));
  });
  it('Yahoo 已正確調整 (沒有跳空) → 不動', () => {
    const b = series([100, 101, 99, 100]);
    const r = repairSplitGlitches(b, split(2, 1.2), '2303.TW');
    expect(r.repairs).toHaveLength(0);
    expect(closes(r.bars)).toEqual([100, 101, 99, 100]);
  });
  it('跳動在漲跌停內 → 不動 (不能把真實行情當錯誤)', () => {
    const r = repairSplitGlitches(series([100, 106]), split(1, 1.05), '2303.TW');
    expect(r.repairs).toHaveLength(0);
  });
  it('跳動與分割比例對不上 → 不動', () => {
    const r = repairSplitGlitches(series([100, 150]), split(1, 1.2), '2303.TW');
    expect(r.repairs).toHaveLength(0);
  });
  it('沒有分割事件的大漲 → 不動', () => {
    const r = repairSplitGlitches(series([100, 200]), [], 'AIG');
    expect(r.repairs).toHaveLength(0);
  });
  it('事件日期與實際跳空差 1~3 天也能找到', () => {
    const b = series([100, 100, 115, 116, 117]);
    const r = repairSplitGlitches(b, split(4, 1.15), '2303.TW'); // 事件記在第 4 根, 跳空在第 2 根
    expect(closes(r.bars)).toEqual([115, 115, 115, 116, 117]);
  });
  it('視窗內有兩天異常時, 選擇整體最正常的修正 (2317 2009-06 案例)', () => {
    // 第 2 根 -9.3% (單日錯價), 第 3 根 +20.7% (配股 1.15 重複調整)
    const b = series([100, 100, 90.7, 109.47, 110]);
    const r = repairSplitGlitches(b, split(3, 1.15), '2317.TW');
    expect(r.repairs).toHaveLength(1);
    expect(r.repairs[0].time).toBe(T0 + 3 * DAY);
  });
  it('美股反分割 1:10 若 Yahoo 漏調整 (+900%) 也能修正', () => {
    const b = series([1, 1.02, 10.1, 10.2], Date.UTC(2011, 4, 5) / 1000);
    const r = repairSplitGlitches(b, [{ time: Date.UTC(2011, 4, 7) / 1000, ratio: 0.1, label: '1:10' }], 'C');
    expect(closes(r.bars)).toEqual([10, 10.2, 10.1, 10.2]);
  });
  it('不修改輸入陣列', () => {
    const b = series([100, 120]);
    repairSplitGlitches(b, split(1, 1.2), '2303.TW');
    expect(b[0].close).toBe(100);
  });
});

describe('假跳空對回測的影響', () => {
  // 持有中遇到 -28.6% 的假跳空 (配股 1.4 漏調整), 停損 10%
  const raw = series([100, 140, 140, 100, 101, 102]);
  const s = { ...newStrategy(), feePct: 0, minFee: 0, taxPct: 0, stopLossPct: 10, sizing: { mode: 'shares' as const, value: 1 },
    // 第 0 根收盤就進場 (第 1 根開盤買), 與價格水準無關
    entry: { logic: 'and' as const, conditions: [cond(price('close'), 'gt', value(0))] }, exit: { logic: 'and' as const, conditions: [] } };
  it('未修正: 觸發停損, 回測顯示虧損 40', () => {
    const t = runBacktest(s, raw).trades[0];
    expect(t.exitReason).toBe('stopLoss');
    expect(t.pnl).toBeCloseTo(-40, 6);
  });
  it('修正後: 沒有假停損, 持有到最後', () => {
    const fixed = repairSplitGlitches(raw, [{ time: T0 + 3 * DAY, ratio: 1.4 }], '2317.TW').bars;
    const t = runBacktest(s, fixed).trades[0];
    expect(t.exitReason).toBe('open');
  });
});

describe('還原權值 (現金股利)', () => {
  it('OHLC 乘上係數, 成交量不變', () => {
    const b = [{ time: T0, open: 10, high: 12, low: 9, close: 11, volume: 500, adjFactor: 0.5 }];
    expect(applyDividendAdjust(b)[0]).toMatchObject({ open: 5, high: 6, low: 4.5, close: 5.5, volume: 500 });
  });
  it('可依日期套用 (盤中資料用日線的係數)', () => {
    const intraday = [{ time: T0 + 9 * 3600, open: 10, high: 10, low: 10, close: 10, volume: 1 }];
    const out = applyDividendAdjust(intraday, new Map([[T0, 0.8]]));
    expect(out[0].close).toBeCloseTo(8, 10);
  });
});

describe('週線 / 月線合成', () => {
  // 2005-01-03 (一) ~ 2005-01-14 (五), 跳過週末
  const days = [0, 1, 2, 3, 4, 7, 8, 9, 10, 11];
  const b: Bar[] = days.map((d, i) => ({ time: T0 + d * DAY, open: 10 + i, high: 20 + i, low: 5 + i, close: 11 + i, volume: 100 }));
  it('週線以星期一為起點, 開=第一天開, 收=最後一天收, 高低取極值, 量相加', () => {
    const w = aggregate(b, 'W');
    expect(w).toHaveLength(2);
    expect(w[0]).toEqual({ time: T0, open: 10, high: 24, low: 5, close: 15, volume: 500 });
    expect(w[1]).toEqual({ time: T0 + 7 * DAY, open: 15, high: 29, low: 10, close: 20, volume: 500 });
  });
  it('週中才開始的資料也歸到該週一', () => {
    const w = aggregate([{ time: T0 + 2 * DAY, open: 1, high: 1, low: 1, close: 1, volume: 1 }], 'W');
    expect(w[0].time).toBe(T0);
  });
  it('月線以每月 1 日為鍵', () => {
    const m = aggregate(
      [
        { time: Date.UTC(2005, 0, 31) / 1000, open: 1, high: 2, low: 1, close: 2, volume: 1 },
        { time: Date.UTC(2005, 1, 1) / 1000, open: 3, high: 3, low: 3, close: 3, volume: 1 },
      ],
      'M'
    );
    expect(m.map((x: Bar) => x.time)).toEqual([Date.UTC(2005, 0, 1) / 1000, Date.UTC(2005, 1, 1) / 1000]);
  });
  it('週線由「修正後」的日線合成 → 假跳空不會殘留在週線', () => {
    const parsed = { bars: series([100, 101, 100, 120, 121]), splits: [{ time: T0 + 3 * DAY, ratio: 1.2 }], dividends: [] };
    const w = buildDaily(parsed, '2303.TW', { tf: '1W' }).candles;
    expect(w[0].open).toBeCloseTo(120, 10);
    expect(w[0].low).toBeCloseTo(120, 10);
  });
});

describe('異常跳動偵測', () => {
  it('台股超過漲跌停且無法用除息解釋 → 標出', () => {
    const a = detectAnomalies(series([100, 85]), [], '2330.TW');
    expect(a).toHaveLength(1);
    expect(a[0].change).toBeCloseTo(-0.15, 10);
  });
  it('高殖利率除息 (扣掉股利後在漲跌停內) → 不標', () => {
    expect(detectAnomalies(series([30, 26]), [{ time: T0 + DAY, amount: 3.5 }], '2002.TW')).toHaveLength(0);
  });
  it('2015-06 起台股漲跌停放寬為 10%', () => {
    const t = Date.UTC(2016, 0, 4) / 1000;
    expect(detectAnomalies(series([100, 109], t), [], '2330.TW')).toHaveLength(0);
    expect(detectAnomalies(series([100, 109]), [], '2330.TW')).toHaveLength(1); // 2005 年 7%
  });
  it('無漲跌幅的市場只標 > 50% 的單日變動', () => {
    expect(detectAnomalies(series([100, 140]), [], 'AAPL')).toHaveLength(0);
    expect(detectAnomalies(series([100, 160]), [], 'AAPL')).toHaveLength(1);
  });
});

describe('盤前盤後時段判斷', () => {
  // 美東夏令 (UTC-4): 一般盤 09:30–16:00 = UTC 13:30–20:00
  const D = Date.UTC(2026, 9, 16) / 1000;
  const at = (h: number, m = 0) => D + (h + 4) * 3600 + m * 60; // 美東時間 → UTC 秒
  const meta = {
    gmtoffset: -4 * 3600,
    tradingPeriods: { regular: [[{ start: at(9, 30), end: at(16) }]] },
    currentTradingPeriod: { regular: { start: at(9, 30) + 3 * 86400, end: at(16) + 3 * 86400 } },
  };
  const cls = sessionClassifier(meta);
  it('09:00 盤前 / 09:30 一般盤 / 15:30 一般盤 / 16:00 盤後', () => {
    expect([cls(at(4)), cls(at(9)), cls(at(9, 30)), cls(at(15, 30)), cls(at(16)), cls(at(19))]).toEqual(['pre', 'pre', null, null, 'post', 'post']);
  });
  it('沒有逐日時段的日子, 用目前交易時段的時刻推算', () => {
    expect([cls(at(8) - 86400), cls(at(12) - 86400), cls(at(17) - 86400)]).toEqual(['pre', null, 'post']);
  });
});

describe('時區與日光節約 (美股冬令/夏令)', () => {
  // meta.gmtoffset 是「現在」(夏令 -4h) 的偏移; 冬令資料必須用 -5h
  const meta = { gmtoffset: -4 * 3600, exchangeTimezoneName: 'America/New_York' };
  const off = offsetFinder(meta);
  it('夏令 (7 月) = UTC-4, 冬令 (1 月) = UTC-5', () => {
    expect(off(Date.UTC(2026, 6, 15, 14) / 1000)).toBe(-4 * 3600);
    expect(off(Date.UTC(2026, 0, 15, 15) / 1000)).toBe(-5 * 3600);
  });
  it('切換當天 (2026-03-08 02:00 起為夏令)', () => {
    expect(off(Date.UTC(2026, 2, 8, 6, 59) / 1000)).toBe(-5 * 3600);
    expect(off(Date.UTC(2026, 2, 8, 7, 0) / 1000)).toBe(-4 * 3600);
  });
  it('台北沒有日光節約, 一律 UTC+8', () => {
    const tw = offsetFinder({ gmtoffset: 8 * 3600, exchangeTimezoneName: 'Asia/Taipei' });
    expect([tw(Date.UTC(2026, 0, 1) / 1000), tw(Date.UTC(2026, 6, 1) / 1000)]).toEqual([8 * 3600, 8 * 3600]);
  });
  it('沒有時區名稱時退回 gmtoffset', () => {
    expect(offsetFinder({ gmtoffset: 3600 })(0)).toBe(3600);
  });
  it('冬令的 60 分 K 棒開盤顯示為 09:30 (之前錯成 10:30)', () => {
    const open = Date.UTC(2026, 0, 15, 14, 30) / 1000; // 09:30 EST
    const p = parseChart(
      { meta, timestamp: [open], indicators: { quote: [{ open: [1], high: [1], low: [1], close: [1], volume: [1] }] } },
      { intraday: true }
    );
    expect(new Date(p.bars[0].time * 1000).toISOString().slice(11, 16)).toBe('09:30');
  });
});

describe('盤中資料整理', () => {
  const D = Date.UTC(2026, 9, 16) / 1000; // 當地日期 00:00 (秒)
  const bar = (h: number, m: number, extra: Record<string, unknown> = {}) => ({ time: D + h * 3600 + m * 60, open: 1, high: 1, low: 1, close: 1, volume: 100, ...extra });
  it('只看一般盤時, 去掉美股收盤 16:00 的 0 量快照棒', () => {
    const parsed = { meta: {}, bars: [bar(15, 30), bar(16, 0, { session: 'post', volume: 0 })] };
    expect(buildIntraday(parsed, null, { symbol: 'SOXL', tf: '60m' }).candles).toHaveLength(1);
  });
  it('台股 13:30 收盤集合競價保留', () => {
    const parsed = { meta: {}, bars: [bar(13, 25), bar(13, 30, { session: 'post', volume: 0 })] };
    expect(buildIntraday(parsed, null, { symbol: '2330.TW', tf: '5m' }).candles).toHaveLength(2);
  });
  it('某天 K 棒不到應有的一半 → 標為缺漏; 半日市 (13:00 收) 不算', () => {
    const day = (d: number, hours: number[]) => hours.map((h) => ({ ...bar(h, 30), time: D + d * 86400 + h * 3600 + 30 * 60 }));
    const full = [9, 10, 11, 12, 13, 14, 15];
    const bars = [...day(0, full), ...day(1, [9]), ...day(2, [9, 10, 11]), ...day(3, full), ...day(4, full)];
    // 第 2 天是半日市: 一般盤 09:30–13:00 = 3.5 小時 → 應有 4 根
    const utc = (d: number, h: number, m: number) => D + d * 86400 + h * 3600 + m * 60 + 4 * 3600;
    const meta = {
      gmtoffset: -4 * 3600,
      exchangeTimezoneName: 'America/New_York',
      tradingPeriods: [[0, 1, 3, 4].map((d) => ({ start: utc(d, 9, 30), end: utc(d, 16, 0) })).concat([{ start: utc(2, 9, 30), end: utc(2, 13, 0) }])],
    };
    const gaps = detectIntradayGaps(bars, meta, 3600);
    expect(gaps).toEqual([{ time: D + 86400, kind: 'gap', bars: 1, expected: 7 }]);
  });
});

describe('整點對齊的 60 分 K (盤前盤後模式, 與 thinkorswim 相同)', () => {
  const D = Date.UTC(2026, 9, 23) / 1000;
  const b = (h: number, m: number, o: number, c: number, session?: string) => ({
    time: D + h * 3600 + m * 60, open: o, high: Math.max(o, c), low: Math.min(o, c), close: c, volume: 10, ...(session ? { session } : {}),
  });
  const bars = [b(8, 55, 84, 82.5, 'pre'), b(9, 0, 82.52, 83, 'pre'), b(9, 25, 83, 81, 'pre'), b(9, 30, 81.64, 84, undefined), b(9, 55, 84, 83.98, undefined), b(10, 0, 83.95, 85, undefined)];
  const out = aggregateClockHours(bars);
  it('09:00 那根 = 09:00–10:00 (開 = 09:00 第一筆, 收 = 09:55 最後一筆)', () => {
    expect(out.map((x: { time: number }) => new Date(x.time * 1000).toISOString().slice(11, 16))).toEqual(['08:00', '09:00', '10:00']);
    expect(out[1]).toMatchObject({ open: 82.52, high: 84, low: 81, close: 83.98, volume: 40 }); // 09:00/09:25/09:30/09:55 四根
  });
  it('包含 09:30 開盤的那根算一般盤, 純盤前的仍標盤前', () => {
    expect(out[0].session).toBe('pre');
    expect(out[1].session).toBeUndefined();
  });
});

describe('thinkorswim 美股一般盤規則', () => {
  const D = Date.UTC(2026, 10, 27) / 1000; // 半日市 (13:00 收)
  const b = (h: number, m: number, c: number, session?: string, volume = 100) => ({
    time: D + h * 3600 + m * 60, open: c, high: c, low: c, close: c, volume, ...(session ? { session } : {}),
  });
  it('只留 09:30–16:00; 半日市 13:00 之後的盤後成交也算進來 (thinkorswim 固定畫到 16:00)', () => {
    const bars = [b(9, 25, 1, 'pre'), b(9, 30, 2), b(12, 55, 3), b(13, 0, 4, 'post', 0), b(15, 55, 5, 'post', 0), b(16, 0, 6, 'post', 0)];
    const out = rthBars(bars);
    expect(out.map((x: { close: number }) => x.close)).toEqual([2, 3, 4, 5]);
    expect(out.every((x: { session?: string }) => !x.session)).toBe(true);
  });
  it('60 分 K 從 09:30 起算 (09:30, 10:30 …)', () => {
    const out = aggregateHours([b(9, 30, 1), b(10, 25, 2), b(10, 30, 3), b(15, 55, 4)], 30);
    expect(out.map((x: { time: number }) => new Date(x.time * 1000).toISOString().slice(11, 16))).toEqual(['09:30', '10:30', '15:30']);
    expect(out[0].close).toBe(2);
  });
  it('Yahoo 60 分舊資料: 半日市標成 13:00 的 0 量那根其實是 12:30–13:00, 改回 12:30; 一般日 16:00 快照去掉', () => {
    const half = [b(9, 30, 1), b(10, 30, 2), b(11, 30, 3), b(13, 0, 4, 'post', 0)];
    expect(olderRegular(half).map((x: { time: number }) => new Date(x.time * 1000).toISOString().slice(11, 16))).toEqual(['09:30', '10:30', '11:30', '12:30']);
    const normal = [b(14, 30, 1), b(15, 30, 2), b(16, 0, 3, 'post', 0)];
    expect(olderRegular(normal)).toHaveLength(2);
  });
});
