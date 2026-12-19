/**
 * 真實資料驗證 (需要網路, 直接打 Yahoo, 不需要啟動 API server):  npm run test:live
 *
 * 1) 美股分割 / 反分割: 分割日前後不應有與分割比例相符的跳空, 也不需要我們修正
 * 2) 台股配股 / 減資: 修正後, 事件前後不應有超過漲跌停的跳動
 * 3) 自行合成的週線 = Yahoo 週線
 * 4) 還原權值後的收盤價 = Yahoo adjclose
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error 伺服器端是純 JS 模組
import { aggregate, buildDaily, buildIntraday, parseChart, priceLimit } from '../../server/data.js';

const H = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' };
async function chart(symbol: string, query: string) {
  const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${query}&events=div,splits`, { headers: H });
  const j = await res.json();
  const r = j.chart?.result?.[0];
  if (!r) throw new Error(`${symbol}: ${JSON.stringify(j.chart?.error)}`);
  return r;
}
const full = (symbol: string) => chart(symbol, `interval=1d&period1=0&period2=${Math.floor(Date.now() / 1000)}`);
const day = (s: string) => Date.parse(s + 'T00:00:00Z') / 1000;
type C = { time: number; close: number };

/** 事件日前後 n 根的最大單日變動 */
function maxMoveAround(candles: C[], date: string, n = 5) {
  const k = candles.findIndex((c) => c.time >= day(date));
  let worst = 0;
  for (let i = Math.max(1, k - n); i <= Math.min(candles.length - 1, k + n); i++) {
    const ch = candles[i].close / candles[i - 1].close - 1;
    if (Math.abs(ch) > Math.abs(worst)) worst = ch;
  }
  return worst;
}

describe('美股分割 / 反分割 (Yahoo 已調整, 我們不應再動)', () => {
  const cases: [string, string, number][] = [
    ['NVDA', '2024-06-10', 10],
    ['NVDA', '2021-07-20', 4],
    ['AAPL', '2020-08-31', 4],
    ['AAPL', '2014-06-09', 7],
    ['TSLA', '2022-08-25', 3],
    ['TSLA', '2020-08-31', 5],
    ['GOOGL', '2022-07-18', 20],
    ['AMZN', '2022-06-06', 20],
    ['GE', '2021-08-02', 1 / 8],
    ['C', '2011-05-09', 1 / 10],
  ];
  for (const [sym, date, ratio] of cases) {
    it(`${sym} ${date} ${ratio >= 1 ? `${ratio}:1 分割` : `1:${1 / ratio} 反分割`}`, async () => {
      const parsed = parseChart(await full(sym));
      const ev = parsed.splits.find((s: { time: number }) => Math.abs(s.time - day(date)) < 3 * 86400);
      expect(ev, 'Yahoo 應有此分割事件').toBeTruthy();
      expect(ev.ratio).toBeCloseTo(ratio, 6);
      const { candles, repairs } = buildDaily(parsed, sym);
      expect(repairs.filter((r: { time: number }) => Math.abs(r.time - day(date)) < 10 * 86400)).toHaveLength(0);
      const move = maxMoveAround(candles, date);
      // 分割日前後的最大單日變動遠小於分割比例造成的跳空
      expect(Math.abs(Math.log(1 + move))).toBeLessThan(Math.abs(Math.log(ratio)) / 2);
      // 成交量也已調整: 分割前後 20 日均量差距不到分割比例的一半
      const k = candles.findIndex((c: C) => c.time >= day(date));
      const avg = (a: { volume: number }[]) => a.reduce((s, x) => s + x.volume, 0) / a.length;
      const volRatio = avg(candles.slice(k, k + 20)) / avg(candles.slice(k - 20, k));
      expect(Math.abs(Math.log(volRatio))).toBeLessThan(Math.abs(Math.log(ratio)) / 2);
    }, 30000);
  }
});

// 修正後, 事件前後每一天都必須「在漲跌停內」或「已被標為資料異常」(不能有沒告知使用者的假跳空)
describe('台股配股 / 減資 (修正後不應有未標示的超過漲跌停跳動)', () => {
  const cases: [string, string, string][] = [
    ['2303.TW', '2000-05-10', '配股 1.2 (Yahoo 重複調整, 需修正)'],
    ['2303.TW', '2001-07-13', '配股 1.15 (需修正)'],
    ['2317.TW', '1995-08-16', '配股 1.4 (Yahoo 漏調整, 需修正)'],
    ['2317.TW', '2009-06-02', '配股 1.15 (需修正; 前一天 06-01 是 Yahoo 單日錯價, 應被標示)'],
    ['2412.TW', '2011-01-07', '現金減資 20% (需修正)'],
    ['2317.TW', '2018-10-18', '現金減資 20%'],
    ['2409.TW', '2022-09-29', '彌補虧損減資 20%'],
    ['2327.TW', '2014-09-29', '減資 70%'],
    ['2327.TW', '2025-08-14', '面額分割 1:4'],
    ['2337.TW', '2017-08-15', '減資 51%'],
  ];
  for (const [sym, date, label] of cases) {
    it(`${sym} ${date} ${label}`, async () => {
      const parsed = parseChart(await full(sym));
      const { candles, anomalies } = buildDaily(parsed, sym);
      const flagged = new Set(anomalies.map((a: { time: number }) => a.time));
      const k = candles.findIndex((c: C) => c.time >= day(date));
      for (let i = Math.max(1, k - 2); i <= Math.min(candles.length - 1, k + 2); i++) {
        if (flagged.has(candles[i].time)) continue;
        const ch = candles[i].close / candles[i - 1].close - 1;
        const limit = priceLimit(sym, candles[i].time);
        const div = parsed.dividends.find((d: { time: number }) => d.time === candles[i].time);
        const refCh = div ? candles[i].close / (candles[i - 1].close - div.amount) - 1 : ch;
        expect(Math.min(Math.abs(ch), Math.abs(refCh)), new Date(candles[i].time * 1000).toISOString().slice(0, 10)).toBeLessThanOrEqual(limit + 0.005);
      }
    }, 30000);
  }
});

describe('週線合成 = Yahoo 週線', () => {
  for (const sym of ['AAPL', '2330.TW']) {
    it(`${sym} 近 2 年`, async () => {
      const [d, w] = await Promise.all([chart(sym, 'interval=1d&range=2y'), chart(sym, 'interval=1wk&range=2y')]);
      const mine = aggregate(parseChart(d).bars, 'W');
      const theirs = parseChart(w).bars;
      const byTime = new Map(mine.map((b: C) => [b.time, b]));
      let compared = 0;
      const days = parseChart(d).bars as C[];
      // 跳過頭尾 (range 起點可能切在週中, 最後一週可能是盤中即時資料)
      for (const b of theirs.slice(1, -1)) {
        const m = byTime.get(b.time) as (C & { open: number; high: number; low: number }) | undefined;
        if (!m) continue; // 整週休市 (如農曆年): Yahoo 仍給一根空週, 我們不產生
        expect(m.close).toBeCloseTo(b.close, 4);
        // 週一休市時 Yahoo 週線會用上週五收盤當開盤價 (例: 2330 2025-09-29 教師節補假), 只比收盤
        if (!days.some((x) => x.time === b.time)) continue;
        expect(m.high).toBeCloseTo(b.high, 4);
        expect(m.low).toBeCloseTo(b.low, 4);
        expect(m.open).toBeCloseTo(b.open, 4);
        compared++;
      }
      expect(compared).toBeGreaterThan(80);
    }, 30000);
  }
});

describe('還原權值 = Yahoo adjclose', () => {
  for (const sym of ['AAPL', '2330.TW', '2002.TW']) {
    it(sym, async () => {
      const raw = await chart(sym, 'interval=1d&range=5y');
      const adjclose = raw.indicators.adjclose[0].adjclose as (number | null)[];
      const parsed = parseChart(raw);
      const { candles } = buildDaily(parsed, sym, { adjust: true });
      const byTime = new Map(candles.map((c: C) => [c.time, c.close]));
      let n = 0;
      raw.timestamp.forEach((t: number, i: number) => {
        const local = Math.floor((t + raw.meta.gmtoffset) / 86400) * 86400;
        const mine = byTime.get(local);
        if (mine == null || adjclose[i] == null || raw.indicators.quote[0].close[i] == null) return;
        expect(Math.abs((mine as number) / (adjclose[i] as number) - 1)).toBeLessThan(1e-9);
        n++;
      });
      expect(n).toBeGreaterThan(1000);
    }, 30000);
  }
});

describe('盤中 K 棒時間 (日光節約)', () => {
  for (const sym of ['SOXL', 'AAPL']) {
    it(`${sym} 60 分線: 冬令與夏令每天第一根都是 09:30, 最後一根一般為 15:30`, async () => {
      const raw = await chart(sym, 'interval=60m&range=730d&includePrePost=false');
      const { candles, anomalies } = buildIntraday(parseChart(raw, { intraday: true }), null, { symbol: sym, tf: '60m' });
      // Yahoo 缺資料的日子 (已標示為缺漏) 不檢查
      const gapDays = new Set(anomalies.map((a: { time: number }) => new Date(a.time * 1000).toISOString().slice(0, 10)));
      const days = new Map<string, string[]>();
      for (const c of candles as C[]) {
        const iso = new Date(c.time * 1000).toISOString();
        const d = iso.slice(0, 10);
        if (gapDays.has(d)) continue;
        if (!days.has(d)) days.set(d, []);
        days.get(d)!.push(iso.slice(11, 16));
      }
      const firsts = new Set([...days.values()].map((v) => v[0]));
      expect([...firsts]).toEqual(['09:30']);
      const winter = [...days.keys()].filter((d) => d.slice(5, 7) === '01');
      expect(winter.length).toBeGreaterThan(15);
      const fullDays = [...days.values()].filter((v) => v.length === 7);
      expect(fullDays.every((v) => v.at(-1) === '15:30')).toBe(true);
    }, 30000);
  }
});
