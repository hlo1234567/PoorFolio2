import type { Timeframe } from '../api';
import { INDICATOR_MAP } from '../indicators';
import type { CompareOp, Condition, IntradaySettings, Operand, Strategy } from './types';

export const uid = () => Math.random().toString(36).slice(2, 10);

export const price = (field: 'open' | 'high' | 'low' | 'close' | 'volume' = 'close'): Operand => ({ kind: 'price', field });
export const value = (v: number): Operand => ({ kind: 'value', value: v });
export function ind(defId: string, params: Record<string, number> = {}, output?: string): Operand {
  const def = INDICATOR_MAP[defId];
  return {
    kind: 'indicator',
    defId,
    params: { ...Object.fromEntries(def.params.map((p) => [p.key, p.default])), ...params },
    output: output ?? def.outputs[0].key,
  };
}
export const cond = (left: Operand, op: CompareOp, right: Operand): Condition => ({ id: uid(), left, op, right });

export const defaultIntraday = (): IntradaySettings => ({ flatAtClose: false, entryStart: null, entryEnd: null });

const base = (): Omit<Strategy, 'id' | 'name' | 'entry' | 'exit'> => ({
  timeframe: '1D',
  intraday: defaultIntraday(),
  direction: 'long',
  stopLossPct: null,
  takeProfitPct: null,
  initialCapital: 1_000_000,
  sizing: { mode: 'percent', value: 100 },
  feePct: 0.1425,
  minFee: 20,
  taxPct: 0.3,
  dayTradeTaxPct: 0.15,
  fillAt: 'nextOpen',
  startDate: null,
});

export function newStrategy(name = '新策略', timeframe: Timeframe = '1D'): Strategy {
  return { ...base(), timeframe, id: uid(), name, entry: { logic: 'and', conditions: [] }, exit: { logic: 'and', conditions: [] } };
}

/** 舊版存在 localStorage 的策略沒有週期/當沖欄位, 補上預設值 */
export function normalizeStrategy(s: Partial<Strategy> & Pick<Strategy, 'id'>): Strategy {
  const b = base();
  return { ...b, ...s, intraday: { ...b.intraday, ...s.intraday } } as Strategy;
}

/** 買: 柱狀體 > 0 (綠) 且 MACD 線 > 0; 賣: 柱狀體 < 0 (紅) 且 MACD 線 < 0 */
export function macdHistStrategy(): Strategy {
  const hist = () => ind('macd', {}, 'hist');
  const line = () => ind('macd', {}, 'macd');
  return {
    ...base(),
    id: uid(),
    name: MACD_HIST_NAME,
    entry: { logic: 'and', conditions: [cond(hist(), 'gt', value(0)), cond(line(), 'gt', value(0))] },
    exit: { logic: 'and', conditions: [cond(hist(), 'lt', value(0)), cond(line(), 'lt', value(0))] },
  };
}
const MACD_HIST_NAME = 'MACD 柱狀體 + 零軸';

/** 買: 收盤 > MA20 且柱狀體 > 0 (綠); 賣: 收盤 < MA20 且柱狀體 < 0 (紅) */
export function ma20MacdStrategy(): Strategy {
  const ma = () => ind('sma', { length: 20 });
  const hist = () => ind('macd', {}, 'hist');
  return {
    ...base(),
    id: uid(),
    name: MA20_MACD_NAME,
    entry: { logic: 'and', conditions: [cond(price('close'), 'gt', ma()), cond(hist(), 'gt', value(0))] },
    exit: { logic: 'and', conditions: [cond(price('close'), 'lt', ma()), cond(hist(), 'lt', value(0))] },
  };
}
const MA20_MACD_NAME = 'MA20 + MACD 柱狀體';

/** 買: 收盤 > MA20 且 DI+ > DI-; 賣: 收盤 < MA20 且 DI+ < DI- */
export function ma20DmiStrategy(): Strategy {
  const ma = () => ind('sma', { length: 20 });
  const plus = () => ind('dmi', {}, 'plus');
  const minus = () => ind('dmi', {}, 'minus');
  return {
    ...base(),
    id: uid(),
    name: MA20_DMI_NAME,
    entry: { logic: 'and', conditions: [cond(price('close'), 'gt', ma()), cond(plus(), 'gt', minus())] },
    exit: { logic: 'and', conditions: [cond(price('close'), 'lt', ma()), cond(plus(), 'lt', minus())] },
  };
}
const MA20_DMI_NAME = 'MA20 + DMI';

/** 雙標的反手範例: SOXL / SOXS 各自站上 20MA 買進、跌破賣出 (美股成本) */
export function soxlSoxsStrategy(): Strategy {
  const ma = () => ind('sma', { length: 20 });
  return {
    ...base(),
    id: uid(),
    name: SOXL_SOXS_NAME,
    feePct: 0,
    minFee: 0,
    taxPct: 0,
    dayTradeTaxPct: 0,
    entry: { logic: 'and', conditions: [cond(price('close'), 'crossAbove', ma())] },
    exit: { logic: 'and', conditions: [cond(price('close'), 'crossBelow', ma())] },
    pair: {
      symbolA: 'SOXL',
      symbolB: 'SOXS',
      entryB: { logic: 'and', conditions: [cond(price('close'), 'crossAbove', ma())] },
      exitB: { logic: 'and', conditions: [cond(price('close'), 'crossBelow', ma())] },
    },
  };
}
const SOXL_SOXS_NAME = 'SOXL / SOXS 反手 (範例)';

/** BITX 日線: EMA20 向上穿越 EMA60 買進, 向下穿越賣出 (美股成本) */
export function bitxEmaStrategy(): Strategy {
  const e20 = () => ind('ema', { length: 20 });
  const e60 = () => ind('ema', { length: 60 });
  return {
    ...base(),
    id: uid(),
    name: BITX_EMA_NAME,
    feePct: 0,
    minFee: 0,
    taxPct: 0,
    dayTradeTaxPct: 0,
    entry: { logic: 'and', conditions: [cond(e20(), 'crossAbove', e60())] },
    exit: { logic: 'and', conditions: [cond(e20(), 'crossBelow', e60())] },
  };
}
const BITX_EMA_NAME = 'BITX EMA20 / EMA60 交叉';

/** MACD DIF 線向上穿越 0 軸買進, 向下穿越 0 軸賣出 */
export function macdZeroCrossStrategy(): Strategy {
  const dif = () => ind('macd', {}, 'macd');
  return {
    ...base(),
    id: uid(),
    name: MACD_ZERO_NAME,
    entry: { logic: 'and', conditions: [cond(dif(), 'crossAbove', value(0))] },
    exit: { logic: 'and', conditions: [cond(dif(), 'crossBelow', value(0))] },
  };
}
const MACD_ZERO_NAME = 'MACD DIF 穿越 0 軸';

/** 買: DIF > DEA 或 DIF ≥ 0; 賣: DIF < DEA 或 DIF ≤ 0 (狀態條件, 不看交叉當下) */
export function macdCrossOrZeroStrategy(): Strategy {
  const dif = () => ind('macd', {}, 'macd');
  const dea = () => ind('macd', {}, 'signal');
  return {
    ...base(),
    id: uid(),
    name: MACD_CROSS_ZERO_NAME,
    entry: { logic: 'or', conditions: [cond(dif(), 'gt', dea()), cond(dif(), 'gte', value(0))] },
    exit: { logic: 'or', conditions: [cond(dif(), 'lt', dea()), cond(dif(), 'lte', value(0))] },
  };
}
const MACD_CROSS_ZERO_NAME = 'MACD DIF 在 DEA 上 或 0 軸上';

/** SOXL 日線策略搜尋 (2018-01-01 起, 2,744 種) 的前 10 名. 美股零成本, 資金 10,000, 下一根開盤價成交 */
function soxlTop(name: string, entry: Condition[], exit: Condition[], stopLossPct: number | null, exitLogic: 'and' | 'or' = 'and'): Strategy {
  return {
    ...base(),
    id: uid(),
    name,
    stopLossPct,
    initialCapital: 10000,
    feePct: 0,
    minFee: 0,
    taxPct: 0,
    dayTradeTaxPct: 0,
    startDate: '2018-01-01',
    entry: { logic: 'and', conditions: entry },
    exit: { logic: exitLogic, conditions: exit },
  };
}
const close = () => price('close');
const rsi = (n: number) => ind('rsi', { length: n });
const sma = (n: number) => ind('sma', { length: n });
const ema = (n: number) => ind('ema', { length: n });
export const SOXL_TOP: [string, () => Strategy][] = [
  ['SOXL #1 RSI2 < 20 買 > 90 賣 (停損 10%)', () => soxlTop('SOXL #1 RSI2 < 20 買 > 90 賣 (停損 10%)', [cond(rsi(2), 'lt', value(20))], [cond(rsi(2), 'gt', value(90))], 10)],
  ['SOXL #2 RSI3 < 30 買 > 80 賣 (停損 10%)', () => soxlTop('SOXL #2 RSI3 < 30 買 > 80 賣 (停損 10%)', [cond(rsi(3), 'lt', value(30))], [cond(rsi(3), 'gt', value(80))], 10)],
  ['SOXL #3 SMA100 濾網 + RSI3 (停損 10%)', () => soxlTop('SOXL #3 SMA100 濾網 + RSI3 (停損 10%)', [cond(close(), 'gt', sma(100)), cond(rsi(3), 'lt', value(30))], [cond(rsi(3), 'gt', value(80)), cond(close(), 'lt', sma(100))], 10, 'or')],
  ['SOXL #4 SMA100 濾網 + RSI3', () => soxlTop('SOXL #4 SMA100 濾網 + RSI3', [cond(close(), 'gt', sma(100)), cond(rsi(3), 'lt', value(30))], [cond(rsi(3), 'gt', value(80)), cond(close(), 'lt', sma(100))], null, 'or')],
  ['SOXL #5 寶塔線(7) (停損 15%)', () => soxlTop('SOXL #5 寶塔線(7) (停損 15%)', [cond(ind('tower', { n: 7, basis: 1 }), 'gt', value(0))], [cond(ind('tower', { n: 7, basis: 1 }), 'lt', value(0))], 15)],
  ['SOXL #6 EMA3 > EMA100 (停損 10%)', () => soxlTop('SOXL #6 EMA3 > EMA100 (停損 10%)', [cond(ema(3), 'gt', ema(100))], [cond(ema(3), 'lt', ema(100))], 10)],
  ['SOXL #7 SMA10 > SMA100', () => soxlTop('SOXL #7 SMA10 > SMA100', [cond(sma(10), 'gt', sma(100))], [cond(sma(10), 'lt', sma(100))], null)],
  ['SOXL #8 EMA5 > EMA60 (停損 10%)', () => soxlTop('SOXL #8 EMA5 > EMA60 (停損 10%)', [cond(ema(5), 'gt', ema(60))], [cond(ema(5), 'lt', ema(60))], 10)],
  ['SOXL #9 MACD(8,17) DIF > 0 (停損 10%)', () => soxlTop('SOXL #9 MACD(8,17) DIF > 0 (停損 10%)', [cond(ind('macd', { fast: 8, slow: 17, signal: 9 }, 'macd'), 'gt', value(0))], [cond(ind('macd', { fast: 8, slow: 17, signal: 9 }, 'macd'), 'lt', value(0))], 10)],
  ['SOXL #10 CCI14 上穿 100 買 下穿 -100 賣 (停損 10%)', () => soxlTop('SOXL #10 CCI14 上穿 100 買 下穿 -100 賣 (停損 10%)', [cond(ind('cci', { length: 14 }), 'crossAbove', value(100))], [cond(ind('cci', { length: 14 }), 'crossBelow', value(-100))], 10)],
];

/** 買: 收盤 ≥ EMA20 且 DIF ≥ 0; 賣: 收盤 ≤ EMA20 且 DIF ≤ 0 (美股零成本, 資金 10,000, 2018-01-01 起) */
export function ema20MacdZeroStrategy(): Strategy {
  const e20 = () => ind('ema', { length: 20 });
  const dif = () => ind('macd', {}, 'macd');
  return {
    ...base(),
    id: uid(),
    name: EMA20_MACD0_NAME,
    initialCapital: 10000,
    feePct: 0,
    minFee: 0,
    taxPct: 0,
    dayTradeTaxPct: 0,
    startDate: '2018-01-01',
    entry: { logic: 'and', conditions: [cond(price('close'), 'gte', e20()), cond(dif(), 'gte', value(0))] },
    exit: { logic: 'and', conditions: [cond(price('close'), 'lte', e20()), cond(dif(), 'lte', value(0))] },
  };
}
const EMA20_MACD0_NAME = 'EMA20 + MACD 0 軸';

/** 買: 收盤 ≥ EMA10 且 %K > %D; 賣: 收盤 ≤ EMA10 且 %K < %D 且 %K < 45. thinkorswim Stochastic (9,3,3 指數), 美股零成本, 資金 10,000, 2018-01-01 起 */
export function ema10KdStrategy(): Strategy {
  const e10 = () => ind('ema', { length: 10 });
  const st = { length: 9, smoothK: 3, smoothD: 3, avg: 1 };
  const k = () => ind('stoch', st, 'k');
  const d = () => ind('stoch', st, 'd');
  return {
    ...base(),
    id: uid(),
    name: EMA10_KD_NAME,
    initialCapital: 10000,
    feePct: 0,
    minFee: 0,
    taxPct: 0,
    dayTradeTaxPct: 0,
    startDate: '2018-01-01',
    entry: { logic: 'and', conditions: [cond(price('close'), 'gte', e10()), cond(k(), 'gt', d())] },
    exit: { logic: 'and', conditions: [cond(price('close'), 'lte', e10()), cond(k(), 'lt', d()), cond(k(), 'lt', value(45))] },
  };
}
const EMA10_KD_NAME = 'EMA10 + Stoch (thinkorswim)';

/** SOXL EMA20 / EMA60 交叉, 2025-01-01 起 (下一根開盤成交, 美股零成本, 資金 10,000) */
export function soxlEma2060Strategy(): Strategy {
  const e20 = () => ind('ema', { length: 20 });
  const e60 = () => ind('ema', { length: 60 });
  return {
    ...base(),
    id: uid(),
    name: SOXL_EMA2060_NAME,
    initialCapital: 10000,
    feePct: 0,
    minFee: 0,
    taxPct: 0,
    dayTradeTaxPct: 0,
    fillAt: 'nextOpen',
    startDate: '2025-01-01',
    entry: { logic: 'and', conditions: [cond(e20(), 'crossAbove', e60())] },
    exit: { logic: 'and', conditions: [cond(e20(), 'crossBelow', e60())] },
  };
}
const SOXL_EMA2060_NAME = 'SOXL EMA20 / EMA60 交叉 (2025 起)';

/** 規則內容是否相同 (忽略 id 與名稱) */
const ruleKey = (x: Strategy) => JSON.stringify({ ...x, id: null, name: null }, (k, v) => (k === 'id' ? undefined : v));
const isEmpty = (x: Strategy) =>
  x.entry.conditions.length === 0 && x.exit.conditions.length === 0 && (!x.pair || (x.pair.entryB.conditions.length === 0 && x.pair.exitB.conditions.length === 0 && !x.pair.trend?.when.conditions.length && !x.pair.wave));

/** 整理清單: 拿掉沒有任何條件的空策略, 以及規則完全相同的重複策略 (保留第一個) */
export function cleanupStrategies(list: Strategy[]): { keep: Strategy[]; removed: { name: string; reason: string }[] } {
  const seen = new Map<string, string>();
  const keep: Strategy[] = [];
  const removed: { name: string; reason: string }[] = [];
  for (const x of list) {
    if (isEmpty(x)) { removed.push({ name: x.name, reason: '沒有任何條件' }); continue; }
    const k = ruleKey(x);
    const dup = seen.get(k);
    if (dup != null) { removed.push({ name: x.name, reason: `跟「${dup}」完全相同` }); continue; }
    seen.set(k, x.name);
    keep.push(x);
  }
  return { keep, removed };
}

/** 買: 收盤 ≥ EMA2 且 %K ≥ %D; 賣: 收盤 ≤ EMA2 且 %K ≤ %D. thinkorswim Stochastic (9,3,3 指數), 美股零成本, 資金 10,000, 2018-01-01 起 */
export function ema2StochStrategy(): Strategy {
  const e2 = () => ind('ema', { length: 2 });
  const st = { length: 9, smoothK: 3, smoothD: 3, avg: 1 };
  const k = () => ind('stoch', st, 'k');
  const d = () => ind('stoch', st, 'd');
  return {
    ...base(),
    id: uid(),
    name: EMA2_STOCH_NAME,
    initialCapital: 10000,
    feePct: 0,
    minFee: 0,
    taxPct: 0,
    dayTradeTaxPct: 0,
    startDate: '2018-01-01',
    entry: { logic: 'and', conditions: [cond(price('close'), 'gte', e2()), cond(k(), 'gte', d())] },
    exit: { logic: 'and', conditions: [cond(price('close'), 'lte', e2()), cond(k(), 'lte', d())] },
  };
}
const EMA2_STOCH_NAME = 'EMA2 + Stoch (thinkorswim)';

/** 買: 收盤 ≥ EMA2 且 DIF ≥ DEA; 賣: 收盤 ≤ EMA2 且 DIF ≤ DEA. MACD (12,26,9), 美股零成本, 資金 10,000, 2018-01-01 起 */
export function ema2MacdStrategy(): Strategy {
  const e2 = () => ind('ema', { length: 2 });
  const dif = () => ind('macd', {}, 'macd');
  const dea = () => ind('macd', {}, 'signal');
  return {
    ...base(),
    id: uid(),
    name: EMA2_MACD_NAME,
    initialCapital: 10000,
    feePct: 0,
    minFee: 0,
    taxPct: 0,
    dayTradeTaxPct: 0,
    startDate: '2018-01-01',
    entry: { logic: 'and', conditions: [cond(price('close'), 'gte', e2()), cond(dif(), 'gte', dea())] },
    exit: { logic: 'and', conditions: [cond(price('close'), 'lte', e2()), cond(dif(), 'lte', dea())] },
  };
}
const EMA2_MACD_NAME = 'EMA2 + MACD DIF / DEA';

/** 買: DI+ ≥ DI- 且 DIF ≥ DEA; 賣: DI- ≥ DI+ 且 DEA ≥ DIF. SOXL 2025-01-01 起, 下一根開盤成交, 美股零成本, 資金 10,000 */
export function dmiMacdStrategy(): Strategy {
  const plus = () => ind('dmi', {}, 'plus');
  const minus = () => ind('dmi', {}, 'minus');
  const dif = () => ind('macd', {}, 'macd');
  const dea = () => ind('macd', {}, 'signal');
  return {
    ...base(),
    id: uid(),
    name: DMI_MACD_NAME,
    initialCapital: 10000,
    feePct: 0,
    minFee: 0,
    taxPct: 0,
    dayTradeTaxPct: 0,
    fillAt: 'nextOpen',
    startDate: '2025-01-01',
    entry: { logic: 'and', conditions: [cond(plus(), 'gte', minus()), cond(dif(), 'gte', dea())] },
    exit: { logic: 'and', conditions: [cond(minus(), 'gte', plus()), cond(dea(), 'gte', dif())] },
  };
}
const DMI_MACD_NAME = 'DMI + MACD DIF / DEA (2025 起)';

/** 買: DIF ≥ 0 且 DI+ ≥ DI-; 賣: DIF ≤ 0 且 DI- ≥ DI+. SOXL 2025-01-01 起, 下一根開盤成交, 美股零成本, 資金 10,000 */
export function dmiMacdZeroStrategy(): Strategy {
  const plus = () => ind('dmi', {}, 'plus');
  const minus = () => ind('dmi', {}, 'minus');
  const dif = () => ind('macd', {}, 'macd');
  return {
    ...dmiMacdStrategy(),
    id: uid(),
    name: DMI_MACD0_NAME,
    entry: { logic: 'and', conditions: [cond(dif(), 'gte', value(0)), cond(plus(), 'gte', minus())] },
    exit: { logic: 'and', conditions: [cond(dif(), 'lte', value(0)), cond(minus(), 'gte', plus())] },
  };
}
const DMI_MACD0_NAME = 'DMI + MACD DIF 0 軸 (2025 起)';

/** 60分線 SOXL SMA10 / SMA100: SMA10 > SMA100 持有 SOXL, SMA10 < SMA100 反手持有 SOXS; SOXS 也看 SOXL 的均線 */
export function soxlSoxsSma60Strategy(): Strategy {
  const up = () => cond(ind('sma', { length: 10 }), 'gt', ind('sma', { length: 100 }));
  const down = () => cond(ind('sma', { length: 10 }), 'lt', ind('sma', { length: 100 }));
  return {
    ...base(),
    id: uid(),
    name: SOXL_SOXS_SMA60_NAME,
    timeframe: '60m',
    initialCapital: 10000,
    feePct: 0,
    minFee: 0,
    taxPct: 0,
    dayTradeTaxPct: 0,
    entry: { logic: 'and', conditions: [up()] },
    exit: { logic: 'and', conditions: [down()] },
    pair: { symbolA: 'SOXL', symbolB: 'SOXS', bUsesA: true, entryB: { logic: 'and', conditions: [down()] }, exitB: { logic: 'and', conditions: [up()] } },
  };
}
const SOXL_SOXS_SMA60_NAME = '60分 SOXL SMA10/100 反手 SOXS';

/** 只交易 SOXS, 訊號看 SOXL: SOXL SMA10 < SMA100 買 SOXS, SMA10 > SMA100 賣. 用雙標的模式, SOXL 本身永不進場 */
export function soxsBySoxlSma60Strategy(): Strategy {
  const s = soxlSoxsSma60Strategy();
  return {
    ...s,
    name: SOXS_BY_SOXL_NAME,
    entry: { logic: 'and', conditions: [cond(price('close'), 'lt', value(0))] }, // 永遠不成立 = 不買 SOXL
    exit: { logic: 'and', conditions: [cond(price('close'), 'lt', value(0))] },
  };
}
const SOXS_BY_SOXL_NAME = '60分 只做 SOXS (看 SOXL SMA10/100)';

/** 60分線 SOXS 自己的 SMA10 / SMA100: 站上買, 跌破賣. 2026-07-01 起, 美股零成本, 資金 10,000 (圖表要開 SOXS 60分) */
export function soxsSma60Strategy(): Strategy {
  const s10 = () => ind('sma', { length: 10 });
  const s100 = () => ind('sma', { length: 100 });
  return {
    ...base(),
    id: uid(),
    name: SOXS_SMA60_NAME,
    timeframe: '60m',
    initialCapital: 10000,
    feePct: 0,
    minFee: 0,
    taxPct: 0,
    dayTradeTaxPct: 0,
    startDate: '2026-07-01',
    entry: { logic: 'and', conditions: [cond(s10(), 'gt', s100())] },
    exit: { logic: 'and', conditions: [cond(s10(), 'lt', s100())] },
  };
}
const SOXS_SMA60_NAME = '60分 SOXS SMA10/100 (2026/7 起)';

/** 60分線 SOXS MACD: DIF ≥ DEA 買; DIF ≤ DEA 且 DIF < 0 才賣 (0 軸之上的死亡交叉不賣). 2026-07-01 起 */
export function soxsMacd60Strategy(): Strategy {
  const dif = () => ind('macd', {}, 'macd');
  const dea = () => ind('macd', {}, 'signal');
  return {
    ...soxsSma60Strategy(),
    id: uid(),
    name: SOXS_MACD60_NAME,
    entry: { logic: 'and', conditions: [cond(dif(), 'gte', dea())] },
    exit: { logic: 'and', conditions: [cond(dif(), 'lte', dea()), cond(dif(), 'lt', value(0))] },
  };
}
const SOXS_MACD60_NAME = '60分 SOXS MACD (0 軸上不賣, 2026/7 起)';

/**
 * QQQ 收盤創 10 日新低 → 隔天開盤買 SOXL; QQQ 收盤站上 5 日均線 → 隔天開盤賣. QQQ 只當訊號, 不交易.
 * 部位 = min(100%, 80% ÷ SOXL 近 20 日年化波動率), 進場時決定. 美股零成本 (沒有算滑價).
 * 注意: 這是從上萬種規則中事後挑出的候選, 2010~2019 落後買進持有; 先用模擬單追蹤, 不要再調參數.
 */
export function qqqDipSoxlStrategy(): Strategy {
  return {
    ...base(),
    id: uid(),
    name: QQQ_DIP_NAME,
    initialCapital: 1000,
    sizing: { mode: 'vol', value: 80 },
    feePct: 0,
    minFee: 0,
    taxPct: 0,
    dayTradeTaxPct: 0,
    startDate: '2010-06-01',
    entry: { logic: 'and', conditions: [] },
    exit: { logic: 'and', conditions: [] },
    pair: {
      symbolA: 'QQQ',
      symbolB: 'SOXL',
      bUsesA: true,
      entryB: { logic: 'and', conditions: [cond(price('close'), 'lte', ind('closeRange', { length: 10 }, 'low'))] },
      exitB: { logic: 'and', conditions: [cond(price('close'), 'gt', ind('sma', { length: 5 }))] },
    },
  };
}
const QQQ_DIP_NAME = 'QQQ 急跌買 SOXL (依波動率)';

/** 買: MACD 柱狀體 > 0 (綠); 賣: 柱狀體 < 0 (紅) 且 DI+ ≤ DI-. 柱狀體轉紅但 DI+ 仍在 DI- 之上則續抱. SOXL 2018-01-01 起, 下一根開盤成交, 美股零成本, 資金 10,000 */
export function macdGreenDmiHoldStrategy(): Strategy {
  const hist = () => ind('macd', {}, 'hist');
  return {
    ...dmiMacdStrategy(),
    id: uid(),
    name: MACD_DMI_HOLD_NAME,
    startDate: '2018-01-01',
    entry: { logic: 'and', conditions: [cond(hist(), 'gt', value(0))] },
    exit: { logic: 'and', conditions: [cond(hist(), 'lt', value(0)), cond(ind('dmi', {}, 'plus'), 'lte', ind('dmi', {}, 'minus'))] },
  };
}
const MACD_DMI_HOLD_NAME = 'MACD 綠買 / 紅賣 (DI+ 在上不賣)';

/*
 * 以下三個量縮策略是用 2018 年至今的 SOXL 日線, 從約 1,400 萬種組合中事後挑出的.
 * 價格與訊號隨機錯開後做同樣的搜尋, 也能找到同等級的報酬, 所以回測金額不能當成預期; 先用模擬單追蹤.
 */
const volumeBelow = (ma: number) => cond(price('volume'), 'lt', ind('vol', { ma }, 'ma'));
const willrAbove = (length: number, level: number) => cond(ind('willr', { length }), 'gt', value(level));
const usDaily2018 = () => ({ ...base(), id: uid(), initialCapital: 1000, feePct: 0, minFee: 0, taxPct: 0, dayTradeTaxPct: 0, startDate: '2018-01-01' });

/** 買: Stoch(5,3,3) %K < %D 且量 < 5 日均量; 賣: %R(2) > -50 或 ADX(14) < 20 */
export function soxlStochLowVolStrategy(): Strategy {
  const st = (key: string) => ind('stoch', { length: 5 }, key);
  return {
    ...usDaily2018(),
    name: STOCH_LOWVOL_NAME,
    entry: { logic: 'and', conditions: [cond(st('k'), 'lt', st('d')), volumeBelow(5)] },
    exit: { logic: 'or', conditions: [willrAbove(2, -50), cond(ind('dmi', {}, 'adx'), 'lt', value(20))] },
  };
}
const STOCH_LOWVOL_NAME = 'SOXL KD 弱 + 量縮';

/** 買: 量同時 < 5 日與 20 日均量; 賣: %R(5) > -20 */
export function soxlLowVolStrategy(): Strategy {
  return {
    ...usDaily2018(),
    name: LOWVOL_NAME,
    entry: { logic: 'and', conditions: [volumeBelow(5), volumeBelow(20)] },
    exit: { logic: 'and', conditions: [willrAbove(5, -20)] },
  };
}
const LOWVOL_NAME = 'SOXL 雙量縮';

/** 買 SOXL: QQQ 收盤創 3 日新低且 QQQ 量 < 5 日均量; 賣: QQQ %R(2) > -10. QQQ 只當訊號, 不交易 */
export function qqqLow3LowVolStrategy(): Strategy {
  return {
    ...usDaily2018(),
    name: QQQ_LOW3_NAME,
    entry: { logic: 'and', conditions: [] },
    exit: { logic: 'and', conditions: [] },
    pair: {
      symbolA: 'QQQ',
      symbolB: 'SOXL',
      bUsesA: true,
      entryB: { logic: 'and', conditions: [cond(price('close'), 'lte', ind('closeRange', { length: 3 }, 'low')), volumeBelow(5)] },
      exitB: { logic: 'and', conditions: [willrAbove(2, -10)] },
    },
  };
}
const QQQ_LOW3_NAME = 'QQQ 三日新低 + 量縮買 SOXL';

/**
 * 三日新低 (規則不變) + 空手時順勢: SOXL SMA10 > SMA100 時用 30% 資金持有 SOXL, 收盤從高點回落 30% 先離場.
 * 注意: 順勢部分是看過 2026 年 3~6 月的大漲後才設計的, 試過約 100 種組合; 先用模擬單追蹤.
 */
export function qqqLow3TrendStrategy(): Strategy {
  const s = qqqLow3LowVolStrategy();
  return {
    ...s,
    name: QQQ_LOW3_TREND_NAME,
    initialCapital: 10000, // 順勢只用三成資金, 本金太小會買不到整股
    pair: { ...s.pair!, trend: { pct: 30, when: { logic: 'and', conditions: [cond(ind('sma', { length: 10 }), 'gt', ind('sma', { length: 100 }))] }, trailPct: 30 } },
  };
}
const QQQ_LOW3_TREND_NAME = 'QQQ 三日新低 + 空手時順勢 SOXL';

/**
 * 三日新低 (規則不變) + 紅綠燈: QQQ SMA50 / SMA200 決定部位. 綠燈 50%, 黃燈 25%, 紅燈留現金.
 * 注意: 燈號是從多種開關中事後挑出的, 作用是在長空頭少賠, 2010 年以後反而會少賺; 先用模擬單追蹤.
 */
export function qqqLow3LampStrategy(): Strategy {
  const s = qqqLow3LowVolStrategy();
  return { ...s, name: QQQ_LOW3_LAMP_NAME, sizing: { mode: 'percent', value: 50 }, pair: { ...s.pair!, lamp: { fast: 50, slow: 200, yellowPct: 25 } } };
}
const QQQ_LOW3_LAMP_NAME = 'QQQ 紅綠燈 + 三日新低買 SOXL';

/**
 * 紅綠燈 + 三日新低 (規則不變) + 大波段部位: QQQ 高於一年前就用 30% 資金持有 SOXL, 高點回落 30% 離場, 創 100 日新高買回.
 * 注意: 用 2017 年以前的資料從約 1,200 種組合挑出, 2018 年後驗收; 盤整年份 (2018, 2022) 會更差.
 * 換到半導體以外的市場, 大波段的進場時機沒有比隨機好, 多賺的主要來自 SOXL 本身的大漲. 先用模擬單追蹤.
 */
export function qqqLampWaveStrategy(): Strategy {
  const s = qqqLow3LampStrategy();
  return { ...s, name: QQQ_LAMP_WAVE_NAME, pair: { ...s.pair!, wave: { pct: 30, lookback: 252, trailPct: 30, reentry: 100 } } };
}
const QQQ_LAMP_WAVE_NAME = 'QQQ 紅綠燈 + 三日新低 + 大波段 SOXL';

// 要補給已有存檔使用者的策略. 較舊的旗標曾在策略未加入時就被寫入 (StrictMode / 熱更新), 改用 v2 鍵重新補一次
const SEEDS: [string, string, () => Strategy][] = [
  ['macdHist', MACD_HIST_NAME, macdHistStrategy],
  ['ma20Macd', MA20_MACD_NAME, ma20MacdStrategy],
  ['ma20Dmi', MA20_DMI_NAME, ma20DmiStrategy],
  ['soxlSoxs', SOXL_SOXS_NAME, soxlSoxsStrategy],
  ['bitxEma', BITX_EMA_NAME, bitxEmaStrategy],
  ['macdZero', MACD_ZERO_NAME, macdZeroCrossStrategy],
  ['macdAboveZero', MACD_CROSS_ZERO_NAME, macdCrossOrZeroStrategy],
  ...SOXL_TOP.map(([name, make], i): [string, string, () => Strategy] => [`soxlTop${i + 1}`, name, make]),
  ['ema20Macd0', EMA20_MACD0_NAME, ema20MacdZeroStrategy],
  ['ema10Stoch', EMA10_KD_NAME, ema10KdStrategy],
  ['soxlEma2060', SOXL_EMA2060_NAME, soxlEma2060Strategy],
  ['ema2Stoch', EMA2_STOCH_NAME, ema2StochStrategy],
  ['ema2Macd', EMA2_MACD_NAME, ema2MacdStrategy],
  ['dmiMacd', DMI_MACD_NAME, dmiMacdStrategy],
  ['dmiMacd0', DMI_MACD0_NAME, dmiMacdZeroStrategy],
  ['soxlSoxsSma60', SOXL_SOXS_SMA60_NAME, soxlSoxsSma60Strategy],
  ['soxsBySoxl', SOXS_BY_SOXL_NAME, soxsBySoxlSma60Strategy],
  ['soxsSma60', SOXS_SMA60_NAME, soxsSma60Strategy],
  ['soxsMacd60', SOXS_MACD60_NAME, soxsMacd60Strategy],
  ['qqqDipSoxl', QQQ_DIP_NAME, qqqDipSoxlStrategy],
  ['macdDmiHold', MACD_DMI_HOLD_NAME, macdGreenDmiHoldStrategy],
  ['soxlStochLowVol', STOCH_LOWVOL_NAME, soxlStochLowVolStrategy],
  ['soxlLowVol', LOWVOL_NAME, soxlLowVolStrategy],
  ['qqqLow3LowVol', QQQ_LOW3_NAME, qqqLow3LowVolStrategy],
  ['qqqLow3Trend', QQQ_LOW3_TREND_NAME, qqqLow3TrendStrategy],
  ['qqqLow3Lamp', QQQ_LOW3_LAMP_NAME, qqqLow3LampStrategy],
  ['qqqLampWave', QQQ_LAMP_WAVE_NAME, qqqLampWaveStrategy],
];
const seedFlag = (key: string) => `pf.seeded.v2.${key}`;
const pendingSeeds = () => {
  try {
    return SEEDS.filter(([key]) => !localStorage.getItem(seedFlag(key)));
  } catch {
    return [];
  }
};

/** 把尚未補過的策略加進清單. 必須是純函式: React StrictMode 會執行兩次 (旗標由 markSeeded 寫入) */
export function seedStrategies(list: Strategy[]): Strategy[] {
  let out = list;
  for (const [key, name, make] of pendingSeeds()) {
    if (!out.some((s) => s.name === name)) out = [...out, { ...make(), id: `seed-${key}` }];
  }
  return out;
}

/** 本次新補的最後一個策略 (開啟時選取), 沒有則 null */
export function newestSeedId(list: Strategy[]): string | null {
  const pending = pendingSeeds();
  const last = pending[pending.length - 1];
  return last ? list.find((s) => s.name === last[1])?.id ?? null : null;
}

/** 只標記真的已在清單中的策略: 熱更新時狀態不會重新初始化, 新策略還不在清單裡, 不能標記 */
export function markSeeded(list: Strategy[]) {
  try {
    for (const [key, name] of SEEDS) if (list.some((s) => s.name === name)) localStorage.setItem(seedFlag(key), '1');
  } catch {
    /* ignore */
  }
}

/** 所有內建策略中, 清單裡沒有 (以名稱比對) 的那些: 給「還原內建策略」用, 不看已補過的旗標 */
export function missingBuiltins(list: Strategy[]): Strategy[] {
  const names = new Set(list.map((x) => x.name));
  const all = [...presetStrategies(), ...SEEDS.map(([, , make]) => make())];
  const out: Strategy[] = [];
  for (const x of all) if (!names.has(x.name)) { names.add(x.name); out.push(x); }
  return out;
}

export function presetStrategies(): Strategy[] {
  return [
    macdHistStrategy(),
    ma20MacdStrategy(),
    ma20DmiStrategy(),
    soxlSoxsStrategy(),
    bitxEmaStrategy(),
    macdZeroCrossStrategy(),
    macdCrossOrZeroStrategy(),
    {
      ...base(),
      id: uid(),
      name: '均線黃金交叉 (MA5 / MA20)',
      entry: { logic: 'and', conditions: [cond(ind('sma', { length: 5 }), 'crossAbove', ind('sma', { length: 20 }))] },
      exit: { logic: 'and', conditions: [cond(ind('sma', { length: 5 }), 'crossBelow', ind('sma', { length: 20 }))] },
    },
    {
      ...base(),
      id: uid(),
      name: 'KD 低檔黃金交叉',
      entry: {
        logic: 'and',
        conditions: [cond(ind('kd', {}, 'k'), 'crossAbove', ind('kd', {}, 'd')), cond(ind('kd', {}, 'k'), 'lt', value(30))],
      },
      exit: { logic: 'or', conditions: [cond(ind('kd', {}, 'k'), 'crossBelow', ind('kd', {}, 'd'))] },
      stopLossPct: 8,
    },
    {
      ...base(),
      id: uid(),
      name: 'RSI 超賣反彈',
      entry: { logic: 'and', conditions: [cond(ind('rsi'), 'crossAbove', value(30))] },
      exit: { logic: 'or', conditions: [cond(ind('rsi'), 'crossAbove', value(70))] },
      stopLossPct: 10,
      takeProfitPct: 20,
    },
    {
      ...base(),
      id: uid(),
      name: 'MACD 零軸上黃金交叉',
      entry: {
        logic: 'and',
        conditions: [
          cond(ind('macd', {}, 'macd'), 'crossAbove', ind('macd', {}, 'signal')),
          cond(ind('macd', {}, 'macd'), 'gt', value(0)),
        ],
      },
      exit: { logic: 'and', conditions: [cond(ind('macd', {}, 'macd'), 'crossBelow', ind('macd', {}, 'signal'))] },
    },
    {
      ...base(),
      id: uid(),
      name: '5分線 EMA 9/21 交叉當沖',
      timeframe: '5m',
      intraday: { flatAtClose: true, entryStart: '09:15', entryEnd: '13:00' },
      entry: { logic: 'and', conditions: [cond(ind('ema', { length: 9 }), 'crossAbove', ind('ema', { length: 21 }))] },
      exit: { logic: 'and', conditions: [cond(ind('ema', { length: 9 }), 'crossBelow', ind('ema', { length: 21 }))] },
      stopLossPct: 1,
    },
    {
      ...base(),
      id: uid(),
      name: '5分線 布林下軌反彈當沖',
      timeframe: '5m',
      intraday: { flatAtClose: true, entryStart: '09:30', entryEnd: '13:00' },
      entry: { logic: 'and', conditions: [cond(price('close'), 'crossAbove', ind('bb', {}, 'lower'))] },
      exit: { logic: 'and', conditions: [cond(price('close'), 'crossAbove', ind('bb', {}, 'basis'))] },
      stopLossPct: 1,
    },
    {
      ...base(),
      id: uid(),
      name: '60分線 RSI 超賣波段',
      timeframe: '60m',
      entry: { logic: 'and', conditions: [cond(ind('rsi'), 'crossAbove', value(30))] },
      exit: { logic: 'and', conditions: [cond(ind('rsi'), 'crossAbove', value(70))] },
      stopLossPct: 5,
    },
    {
      ...base(),
      id: uid(),
      name: '布林通道突破',
      entry: { logic: 'and', conditions: [cond(price('close'), 'crossAbove', ind('bb', {}, 'upper'))] },
      exit: { logic: 'and', conditions: [cond(price('close'), 'crossBelow', ind('bb', {}, 'basis'))] },
    },
  ];
}
