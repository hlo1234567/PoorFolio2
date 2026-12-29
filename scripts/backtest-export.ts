// npm run verify:backtest 的第一步: 用 PoorFolio 實際的回測引擎跑多個情境, 把 K 線、策略、結果輸出成 JSON, 給獨立的 Python 回測程式比對
import { writeFileSync } from 'node:fs';
import type { Candle } from '../src/api';
import { runBacktest } from '../src/strategy/engine';
import { runPairBacktest } from '../src/strategy/pair';
import { cond, ind, ma20DmiStrategy, macdHistStrategy, newStrategy, qqqDipSoxlStrategy, qqqLampWaveStrategy, qqqLow3LampStrategy, qqqLow3LowVolStrategy, qqqLow3TrendStrategy, soxlLowVolStrategy, soxlSoxsStrategy, soxlStochLowVolStrategy } from '../src/strategy/presets';
import type { Strategy } from '../src/strategy/types';

const OUT = process.argv[2];
const get = async (sym: string, tf: string) =>
  ((await (await fetch(`http://localhost:3001/api/candles?symbol=${encodeURIComponent(sym)}&tf=${tf}`)).json()).candles as Candle[]);

const US = { feePct: 0, minFee: 0, taxPct: 0, dayTradeTaxPct: 0 };
const maCross: Strategy = {
  ...newStrategy('MA5/MA20 交叉'),
  entry: { logic: 'and', conditions: [cond(ind('sma', { length: 5 }), 'crossAbove', ind('sma', { length: 20 }))] },
  exit: { logic: 'and', conditions: [cond(ind('sma', { length: 5 }), 'crossBelow', ind('sma', { length: 20 }))] },
};

const scenarios: { name: string; symbols: string[]; tf: string; strategy: Strategy }[] = [
  { name: 'S1 2330 日線 MA5/MA20 交叉 (台股成本, 100%)', symbols: ['2330.TW'], tf: '1D', strategy: maCross },
  { name: 'S2 2330 日線 MACD 柱狀體+零軸 (台股成本)', symbols: ['2330.TW'], tf: '1D', strategy: macdHistStrategy() },
  { name: 'S3 SOXL 日線 MACD 柱狀體+零軸 (美股成本)', symbols: ['SOXL'], tf: '1D', strategy: { ...macdHistStrategy(), ...US } },
  {
    name: 'S4 AAPL 日線 MA20+DMI, 停損 8% 停利 20%, 收盤成交, 資金 50%',
    symbols: ['AAPL'],
    tf: '1D',
    strategy: { ...ma20DmiStrategy(), ...US, stopLossPct: 8, takeProfitPct: 20, fillAt: 'close', sizing: { mode: 'percent', value: 50 } },
  },
  {
    name: 'S5 中鋼 2002 日線 MA5/MA20, 本金 1 萬 (最低手續費 20 元的影響)',
    symbols: ['2002.TW'],
    tf: '1D',
    strategy: { ...maCross, initialCapital: 10000 },
  },
  {
    name: 'S6 SOXL 60 分 MA5/MA20, 固定金額 20,000, 起始日 2025-06-01',
    symbols: ['SOXL'],
    tf: '60m',
    strategy: { ...maCross, ...US, sizing: { mode: 'amount', value: 20000 }, startDate: '2025-06-01' },
  },
  { name: 'S7 SOXL/SOXS 反手 (範例) 日線', symbols: ['SOXL', 'SOXS'], tf: '1D', strategy: soxlSoxsStrategy() },
  { name: 'S8 QQQ 急跌買 SOXL, 依波動率, 本金 1,000', symbols: ['QQQ', 'SOXL'], tf: '1D', strategy: qqqDipSoxlStrategy() },
  { name: 'S9 SOXL KD 弱 + 量縮, 本金 1,000', symbols: ['SOXL'], tf: '1D', strategy: soxlStochLowVolStrategy() },
  { name: 'S10 SOXL 雙量縮, 本金 1,000', symbols: ['SOXL'], tf: '1D', strategy: soxlLowVolStrategy() },
  { name: 'S11 QQQ 三日新低 + 量縮買 SOXL, 本金 1,000', symbols: ['QQQ', 'SOXL'], tf: '1D', strategy: qqqLow3LowVolStrategy() },
  { name: 'S12 QQQ 三日新低 + 空手時順勢 SOXL', symbols: ['QQQ', 'SOXL'], tf: '1D', strategy: qqqLow3TrendStrategy() },
  { name: 'S13 同 S12, 台股成本, 收盤成交, 停損 8%', symbols: ['QQQ', 'SOXL'], tf: '1D', strategy: { ...qqqLow3TrendStrategy(), feePct: 0.1425, minFee: 20, taxPct: 0.3, fillAt: 'close', stopLossPct: 8, startDate: '2011-01-01' } },
  { name: 'S14 QQQ 紅綠燈 + 三日新低買 SOXL, 本金 1,000', symbols: ['QQQ', 'SOXL'], tf: '1D', strategy: qqqLow3LampStrategy() },
  { name: 'S15 同 S14, 加上順勢, 台股成本, 收盤成交', symbols: ['QQQ', 'SOXL'], tf: '1D', strategy: { ...qqqLow3LampStrategy(), initialCapital: 10000, feePct: 0.1425, minFee: 20, taxPct: 0.3, fillAt: 'close', startDate: '2010-06-01', pair: { ...qqqLow3LampStrategy().pair!, trend: qqqLow3TrendStrategy().pair!.trend } } },
  { name: 'S16 QQQ 紅綠燈 + 三日新低 + 大波段 SOXL, 本金 1,000', symbols: ['QQQ', 'SOXL'], tf: '1D', strategy: qqqLampWaveStrategy() },
  { name: 'S17 同 S16, 2011 起, 主策略 100%, 台股成本, 收盤成交, 停損 8%', symbols: ['QQQ', 'SOXL'], tf: '1D', strategy: { ...qqqLampWaveStrategy(), initialCapital: 100000, sizing: { mode: 'percent', value: 100 }, feePct: 0.1425, minFee: 20, taxPct: 0.3, fillAt: 'close', stopLossPct: 8, startDate: '2011-01-01' } },
];

const out = [];
for (const sc of scenarios) {
  const data = await Promise.all(sc.symbols.map((s) => get(s, sc.tf)));
  const r = sc.symbols.length === 2 ? runPairBacktest(sc.strategy, data[0], data[1]) : runBacktest(sc.strategy, data[0]);
  out.push({ name: sc.name, symbols: sc.symbols, tf: sc.tf, strategy: sc.strategy, candles: data, trades: r.trades, stats: r.stats, finalEquityCurve: r.equity.at(-1), equity: r.equity.map((e) => e.equity) });
  console.log(`${sc.name}: ${r.trades.length} 筆, 淨利 ${r.stats.netProfitPct.toFixed(2)}%`);
}
writeFileSync(OUT, JSON.stringify(out));
