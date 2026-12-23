import type { Candle } from './api';

export type Series = (number | null)[];

export interface ParamDef {
  key: string;
  label: string;
  default: number;
  min?: number;
  max?: number;
  step?: number;
}

export interface OutputDef {
  key: string;
  label: string;
  color: string;
  style: 'line' | 'histogram' | 'dots' | 'tower'; // tower = 寶塔線紅黑柱 (數值為方向 1 / -1)
  lineWidth?: number;
}

export interface IndicatorDef {
  id: string;
  name: string; // 縮寫, 顯示在圖例
  title: string; // 完整名稱, 顯示在指標清單
  overlay: boolean; // true = 疊在主圖, false = 獨立副圖
  priceScaleId?: string; // 疊圖但使用獨立刻度 (如成交量)
  params: ParamDef[];
  outputs: OutputDef[];
  levels?: number[]; // 副圖參考線 (如 RSI 30/70)
  compute(c: Candle[], p: Record<string, number>): Record<string, Series>;
}

export interface IndicatorInstance {
  uid: string;
  defId: string;
  params: Record<string, number>;
  colors: Record<string, string>;
  hidden?: boolean;
}

// ---------- 基礎運算 ----------

const closes = (c: Candle[]) => c.map((x) => x.close);

export function sma(v: Series, n: number): Series {
  const out: Series = new Array(v.length).fill(null);
  let sum = 0;
  let count = 0;
  for (let i = 0; i < v.length; i++) {
    const x = v[i];
    if (x == null) { sum = 0; count = 0; continue; }
    sum += x;
    count++;
    if (count > n) { sum -= v[i - n] as number; count = n; }
    if (count === n) out[i] = sum / n;
  }
  return out;
}

/**
 * EMA, 可接受前段為 null 的序列.
 * seed = 'first' (預設): 以第一個值為起點, 從第一根就有值 — 與 thinkorswim ExpAverage、TradingView ta.ema 相同.
 *   上市不久、歷史很短的股票 (例: BITX 2023-06 上市) 用 SMA 起算會讓交叉日期晚好幾天.
 * seed = 'sma': 以前 n 個值的簡單平均為起點 (TA-Lib 的做法), 前 n-1 根沒有值.
 * 兩種起算方式的差異會隨時間指數衰減, 歷史夠長後結果相同.
 */
export function ema(v: Series, n: number, alpha = 2 / (n + 1), seed: 'first' | 'sma' = 'first'): Series {
  const out: Series = new Array(v.length).fill(null);
  let prev: number | null = null;
  let sum = 0;
  let count = 0;
  for (let i = 0; i < v.length; i++) {
    const x = v[i];
    if (x == null) continue;
    if (prev == null) {
      if (seed === 'first') {
        prev = x;
        out[i] = prev;
        continue;
      }
      sum += x;
      count++;
      if (count === n) { prev = sum / n; out[i] = prev; }
    } else {
      prev = alpha * x + (1 - alpha) * prev;
      out[i] = prev;
    }
  }
  return out;
}

export const rma = (v: Series, n: number) => ema(v, n, 1 / n, 'sma'); // Wilder 平滑: 以前 n 個值的平均起算 (RSI / ATR / DMI 已與 TA-Lib 逐根驗證)

export function wma(v: Series, n: number): Series {
  const out: Series = new Array(v.length).fill(null);
  const denom = (n * (n + 1)) / 2;
  for (let i = n - 1; i < v.length; i++) {
    let s = 0;
    let ok = true;
    for (let j = 0; j < n; j++) {
      const x = v[i - j];
      if (x == null) { ok = false; break; }
      s += x * (n - j);
    }
    if (ok) out[i] = s / denom;
  }
  return out;
}

function stdev(v: Series, n: number, mean: Series): Series {
  return v.map((_, i) => {
    const m = mean[i];
    if (m == null) return null;
    let s = 0;
    for (let j = 0; j < n; j++) s += ((v[i - j] as number) - m) ** 2;
    return Math.sqrt(s / n);
  });
}

function highest(v: number[], n: number, i: number) {
  let m = -Infinity;
  for (let j = Math.max(0, i - n + 1); j <= i; j++) m = Math.max(m, v[j]);
  return m;
}
function lowest(v: number[], n: number, i: number) {
  let m = Infinity;
  for (let j = Math.max(0, i - n + 1); j <= i; j++) m = Math.min(m, v[j]);
  return m;
}

function trueRange(c: Candle[]): Series {
  return c.map((x, i) =>
    i === 0 ? x.high - x.low : Math.max(x.high - x.low, Math.abs(x.high - c[i - 1].close), Math.abs(x.low - c[i - 1].close))
  );
}

// ---------- 指標定義 ----------

const P = (key: string, label: string, def: number, extra: Partial<ParamDef> = {}): ParamDef => ({ key, label, default: def, min: 1, step: 1, ...extra });

export const INDICATORS: IndicatorDef[] = [
  {
    id: 'vol',
    name: 'Vol',
    title: '成交量 Volume',
    overlay: true,
    priceScaleId: 'vol',
    params: [P('ma', '均量週期 (0=不顯示)', 20, { min: 0 })],
    outputs: [
      { key: 'vol', label: 'Vol', color: '#26a69a', style: 'histogram' },
      { key: 'ma', label: 'MA', color: '#ff9800', style: 'line', lineWidth: 1 },
    ],
    compute: (c, p) => {
      const v = c.map((x) => x.volume);
      return { vol: v, ma: p.ma > 0 ? sma(v, p.ma) : v.map(() => null) };
    },
  },
  {
    id: 'sma',
    name: 'MA',
    title: '移動平均線 SMA',
    overlay: true,
    params: [P('length', '週期', 20)],
    outputs: [{ key: 'ma', label: 'MA', color: '#2962ff', style: 'line' }],
    compute: (c, p) => ({ ma: sma(closes(c), p.length) }),
  },
  {
    id: 'ema',
    name: 'EMA',
    title: '指數移動平均線 EMA',
    overlay: true,
    params: [P('length', '週期', 20)],
    outputs: [{ key: 'ema', label: 'EMA', color: '#f23645', style: 'line' }],
    compute: (c, p) => ({ ema: ema(closes(c), p.length) }),
  },
  {
    id: 'wma',
    name: 'WMA',
    title: '加權移動平均線 WMA',
    overlay: true,
    params: [P('length', '週期', 20)],
    outputs: [{ key: 'wma', label: 'WMA', color: '#9c27b0', style: 'line' }],
    compute: (c, p) => ({ wma: wma(closes(c), p.length) }),
  },
  {
    id: 'bb',
    name: 'BB',
    title: '布林通道 Bollinger Bands',
    overlay: true,
    params: [P('length', '週期', 20), P('mult', '標準差倍數', 2, { step: 0.1, min: 0.1 })],
    outputs: [
      { key: 'basis', label: '中軌', color: '#ff6d00', style: 'line', lineWidth: 1 },
      { key: 'upper', label: '上軌', color: '#2962ff', style: 'line', lineWidth: 1 },
      { key: 'lower', label: '下軌', color: '#2962ff', style: 'line', lineWidth: 1 },
    ],
    compute: (c, p) => {
      const v = closes(c);
      const basis = sma(v, p.length);
      const sd = stdev(v, p.length, basis);
      return {
        basis,
        upper: basis.map((b, i) => (b == null ? null : b + p.mult * (sd[i] as number))),
        lower: basis.map((b, i) => (b == null ? null : b - p.mult * (sd[i] as number))),
      };
    },
  },
  {
    id: 'closeRange',
    name: '收盤高低',
    title: 'N 日最低 / 最高收盤',
    overlay: true,
    // 含當根: 「收盤價 ≤ 最低收盤」= 收盤創 N 日新低
    params: [P('length', '週期', 10)],
    outputs: [
      { key: 'low', label: '最低收盤', color: '#ef5350', style: 'line', lineWidth: 1 },
      { key: 'high', label: '最高收盤', color: '#26a69a', style: 'line', lineWidth: 1 },
    ],
    compute: (c, p) => {
      const v = closes(c);
      return {
        low: v.map((_, i) => (i < p.length - 1 ? null : lowest(v, p.length, i))),
        high: v.map((_, i) => (i < p.length - 1 ? null : highest(v, p.length, i))),
      };
    },
  },
  {
    id: 'sar',
    name: 'SAR',
    title: '拋物線轉向 Parabolic SAR',
    overlay: true,
    params: [
      P('start', '起始值', 0.02, { step: 0.01, min: 0.001 }),
      P('inc', '遞增值', 0.02, { step: 0.01, min: 0.001 }),
      P('max', '最大值', 0.2, { step: 0.01, min: 0.01 }),
    ],
    outputs: [{ key: 'sar', label: 'SAR', color: '#2962ff', style: 'dots' }],
    // Wilder 原始規則 (與 TA-Lib 相同):
    // 1) 當根 SAR 是前一根算好、且已被前兩根的低點(多)/高點(空)夾住的值
    // 2) 價格觸及 SAR 即反轉, 新 SAR = 前段極值, 且不得落在當根與前一根的價格區間內
    compute: (c, p) => {
      const out: Series = new Array(c.length).fill(null);
      if (c.length < 2) return { sar: out };
      // 用第 1 根的 -DM 決定初始方向
      const minusDM = c[0].low - c[1].low;
      const plusDM = c[1].high - c[0].high;
      let up = !(minusDM > 0 && minusDM > plusDM);
      let ep = up ? c[1].high : c[1].low;
      let sar = up ? c[0].low : c[0].high;
      let af = p.start;
      for (let i = 1; i < c.length; i++) {
        // 第一根沒有「前兩根」可夾, 依 TA-Lib 慣例以當根代替
        const prevLow = i === 1 ? c[1].low : c[i - 1].low;
        const prevHigh = i === 1 ? c[1].high : c[i - 1].high;
        const { low, high } = c[i];
        if (up) {
          if (low <= sar) {
            up = false;
            sar = Math.max(ep, prevHigh, high);
            out[i] = sar;
            af = p.start;
            ep = low;
            sar = Math.max(sar + af * (ep - sar), prevHigh, high);
          } else {
            out[i] = sar;
            if (high > ep) { ep = high; af = Math.min(af + p.inc, p.max); }
            sar = Math.min(sar + af * (ep - sar), prevLow, low);
          }
        } else {
          if (high >= sar) {
            up = true;
            sar = Math.min(ep, prevLow, low);
            out[i] = sar;
            af = p.start;
            ep = high;
            sar = Math.min(sar + af * (ep - sar), prevLow, low);
          } else {
            out[i] = sar;
            if (low < ep) { ep = low; af = Math.min(af + p.inc, p.max); }
            sar = Math.max(sar + af * (ep - sar), prevHigh, high);
          }
        }
      }
      return { sar: out };
    },
  },
  {
    id: 'tower',
    name: '寶塔',
    title: '寶塔線 Tower (MoneyDJ 定義)',
    overlay: false,
    // 依 MoneyDJ 理財網定義 (https://www.moneydj.com/kmdj/wiki/wikiviewer.aspx?keyid=ca68f272-094f-4944-9547-33dc7077b0a5):
    // 翻紅: 收盤價 > 前 n 日 (預設 3) 的最高價; 翻綠: 收盤價 < 前 n 日的最低價; 其餘不論漲跌都維持原本顏色.
    // 每根柱子只畫實體, 由前一日收盤畫到當日收盤, 沒有上下影線. 訊號在收盤確認, 次日才進出場.
    // 「比較」= 0 改用前 n 根的收盤價 (XQ 論壇流傳的 XS 寫法), 僅供對照.
    params: [P('n', '比較根數', 3), P('basis', '比較 (1=最高最低價 MoneyDJ, 0=收盤價)', 1, { min: 0, max: 1 })],
    outputs: [{ key: 'dir', label: '方向', color: '#ef5350', style: 'tower' }],
    compute: (c, p) => {
      const n = Math.max(1, Math.round(p.n));
      const hi = c.map((x) => (p.basis >= 1 ? x.high : x.close));
      const lo = c.map((x) => (p.basis >= 1 ? x.low : x.close));
      const dir: Series = new Array(c.length).fill(null);
      let state: number | null = null;
      for (let i = n; i < c.length; i++) {
        const hh = highest(hi, n, i - 1);
        const ll = lowest(lo, n, i - 1);
        if (c[i].close > hh) state = 1;
        else if (c[i].close < ll) state = -1;
        dir[i] = state;
      }
      return { dir };
    },
  },
  {
    id: 'rsi',
    name: 'RSI',
    title: '相對強弱指標 RSI',
    overlay: false,
    params: [P('length', '週期', 14)],
    outputs: [{ key: 'rsi', label: 'RSI', color: '#7e57c2', style: 'line' }],
    levels: [70, 30],
    compute: (c, p) => {
      const v = closes(c);
      const gain: Series = v.map((x, i) => (i === 0 ? null : Math.max(x - v[i - 1], 0)));
      const loss: Series = v.map((x, i) => (i === 0 ? null : Math.max(v[i - 1] - x, 0)));
      const ag = rma(gain, p.length);
      const al = rma(loss, p.length);
      return {
        rsi: ag.map((g, i) => {
          const l = al[i];
          if (g == null || l == null) return null;
          return l === 0 ? 100 : 100 - 100 / (1 + g / l);
        }),
      };
    },
  },
  {
    id: 'macd',
    name: 'MACD',
    title: '指數平滑異同移動平均線 MACD',
    overlay: false,
    params: [P('fast', '快線', 12), P('slow', '慢線', 26), P('signal', '訊號線', 9)],
    outputs: [
      { key: 'hist', label: '柱狀體', color: '#26a69a', style: 'histogram' },
      { key: 'macd', label: 'DIF', color: '#2962ff', style: 'line', lineWidth: 1 },
      { key: 'signal', label: 'DEA', color: '#ff6d00', style: 'line', lineWidth: 1 },
    ],
    levels: [0],
    compute: (c, p) => {
      const v = closes(c);
      const f = ema(v, p.fast);
      const s = ema(v, p.slow);
      const macd: Series = f.map((x, i) => (x == null || s[i] == null ? null : x - (s[i] as number)));
      const signal = ema(macd, p.signal);
      const hist: Series = macd.map((m, i) => (m == null || signal[i] == null ? null : m - (signal[i] as number)));
      return { macd, signal, hist };
    },
  },
  {
    id: 'kd',
    name: 'KD',
    title: '隨機指標 KD (Stochastic)',
    overlay: false,
    params: [P('length', 'RSV 週期', 9), P('k', 'K 平滑', 3), P('d', 'D 平滑', 3)],
    outputs: [
      { key: 'k', label: 'K', color: '#2962ff', style: 'line', lineWidth: 1 },
      { key: 'd', label: 'D', color: '#ff6d00', style: 'line', lineWidth: 1 },
    ],
    levels: [80, 20],
    compute: (c, p) => {
      // 台灣常用算法: K = 前K*(1-1/k) + RSV/k, 初始值 50
      const hi = c.map((x) => x.high);
      const lo = c.map((x) => x.low);
      const K: Series = new Array(c.length).fill(null);
      const D: Series = new Array(c.length).fill(null);
      let k = 50;
      let d = 50;
      for (let i = p.length - 1; i < c.length; i++) {
        const h = highest(hi, p.length, i);
        const l = lowest(lo, p.length, i);
        const rsv = h === l ? 50 : ((c[i].close - l) / (h - l)) * 100;
        k = k * (1 - 1 / p.k) + rsv / p.k;
        d = d * (1 - 1 / p.d) + k / p.d;
        K[i] = k;
        D[i] = d;
      }
      return { k: K, d: D };
    },
  },
  {
    id: 'stoch',
    name: 'Stoch',
    title: '隨機指標 Stochastic (thinkorswim 版)',
    overlay: false,
    // thinkorswim StochasticFull: FastK = (C - 最低) / (最高 - 最低), %K = avg(FastK, 平滑), %D = avg(%K, D)
    // 與台灣 KD 不同: 台灣 KD 是用前值遞推 (K = 前K×2/3 + RSV/3)
    params: [
      P('length', 'K 週期', 9),
      P('smoothK', 'K 平滑', 3),
      P('smoothD', 'D 平滑', 3),
      P('avg', '平均 (1=指數, 0=簡單)', 1, { min: 0, max: 1 }),
    ],
    outputs: [
      { key: 'k', label: '%K', color: '#26a69a', style: 'line', lineWidth: 1 },
      { key: 'd', label: '%D', color: '#ef5350', style: 'line', lineWidth: 1 },
    ],
    levels: [80, 20],
    compute: (c, p) => {
      const hi = c.map((x) => x.high);
      const lo = c.map((x) => x.low);
      const fastK: Series = c.map((x, i) => {
        if (i < p.length - 1) return null;
        const h = highest(hi, p.length, i);
        const l = lowest(lo, p.length, i);
        return h === l ? 50 : ((x.close - l) / (h - l)) * 100;
      });
      const avg = p.avg >= 1 ? ema : sma;
      const k = avg(fastK, p.smoothK);
      return { k, d: avg(k, p.smoothD) };
    },
  },
  {
    id: 'atr',
    name: 'ATR',
    title: '平均真實區間 ATR',
    overlay: false,
    params: [P('length', '週期', 14)],
    outputs: [{ key: 'atr', label: 'ATR', color: '#e91e63', style: 'line' }],
    compute: (c, p) => ({ atr: rma(trueRange(c), p.length) }),
  },
  {
    id: 'cci',
    name: 'CCI',
    title: '順勢指標 CCI',
    overlay: false,
    params: [P('length', '週期', 20)],
    outputs: [{ key: 'cci', label: 'CCI', color: '#2196f3', style: 'line' }],
    levels: [100, -100],
    compute: (c, p) => {
      const tp = c.map((x) => (x.high + x.low + x.close) / 3);
      const m = sma(tp, p.length);
      return {
        cci: m.map((mean, i) => {
          if (mean == null) return null;
          let md = 0;
          for (let j = 0; j < p.length; j++) md += Math.abs(tp[i - j] - mean);
          md /= p.length;
          return md === 0 ? 0 : (tp[i] - mean) / (0.015 * md);
        }),
      };
    },
  },
  {
    id: 'willr',
    name: '%R',
    title: '威廉指標 Williams %R',
    overlay: false,
    params: [P('length', '週期', 14)],
    outputs: [{ key: 'r', label: '%R', color: '#7e57c2', style: 'line' }],
    levels: [-20, -80],
    compute: (c, p) => {
      const hi = c.map((x) => x.high);
      const lo = c.map((x) => x.low);
      return {
        r: c.map((x, i) => {
          if (i < p.length - 1) return null;
          const h = highest(hi, p.length, i);
          const l = lowest(lo, p.length, i);
          return h === l ? -50 : ((h - x.close) / (h - l)) * -100;
        }),
      };
    },
  },
  {
    id: 'dmi',
    name: 'DMI',
    title: '趨向指標 DMI / ADX',
    overlay: false,
    params: [P('length', 'DI 週期', 14), P('adx', 'ADX 平滑', 14)],
    outputs: [
      { key: 'plus', label: '+DI', color: '#26a69a', style: 'line', lineWidth: 1 },
      { key: 'minus', label: '-DI', color: '#ef5350', style: 'line', lineWidth: 1 },
      { key: 'adx', label: 'ADX', color: '#ff9800', style: 'line' },
    ],
    compute: (c, p) => {
      const plusDM: Series = c.map((x, i) => {
        if (i === 0) return null;
        const up = x.high - c[i - 1].high;
        const dn = c[i - 1].low - x.low;
        return up > dn && up > 0 ? up : 0;
      });
      const minusDM: Series = c.map((x, i) => {
        if (i === 0) return null;
        const up = x.high - c[i - 1].high;
        const dn = c[i - 1].low - x.low;
        return dn > up && dn > 0 ? dn : 0;
      });
      const tr = trueRange(c).map((x, i) => (i === 0 ? null : x));
      const str = rma(tr, p.length);
      const sp = rma(plusDM, p.length);
      const sm = rma(minusDM, p.length);
      const plus: Series = sp.map((x, i) => (x == null || !str[i] ? null : (100 * x) / (str[i] as number)));
      const minus: Series = sm.map((x, i) => (x == null || !str[i] ? null : (100 * x) / (str[i] as number)));
      const dx: Series = plus.map((pl, i) => {
        const mi = minus[i];
        if (pl == null || mi == null) return null;
        return pl + mi === 0 ? 0 : (100 * Math.abs(pl - mi)) / (pl + mi);
      });
      return { plus, minus, adx: rma(dx, p.adx) };
    },
  },
  {
    id: 'obv',
    name: 'OBV',
    title: '能量潮 OBV',
    overlay: false,
    params: [],
    outputs: [{ key: 'obv', label: 'OBV', color: '#2962ff', style: 'line' }],
    compute: (c) => {
      let acc = 0;
      return {
        obv: c.map((x, i) => {
          if (i > 0) acc += x.close > c[i - 1].close ? x.volume : x.close < c[i - 1].close ? -x.volume : 0;
          return acc;
        }),
      };
    },
  },
];

export const INDICATOR_MAP = Object.fromEntries(INDICATORS.map((d) => [d.id, d]));

// 同一指標重複加入時輪替顏色 (例如 MA5 / MA20 / MA60)
const PALETTE = ['#2962ff', '#ff6d00', '#e91e63', '#00bcd4', '#9c27b0', '#4caf50', '#ffeb3b', '#795548'];

export function createInstance(defId: string, existing: IndicatorInstance[], params?: Record<string, number>): IndicatorInstance {
  const def = INDICATOR_MAP[defId];
  const sameCount = existing.filter((x) => x.defId === defId).length;
  const colors = Object.fromEntries(def.outputs.map((o) => [o.key, o.color]));
  if (def.outputs.length === 1 && sameCount > 0) {
    colors[def.outputs[0].key] = PALETTE[(PALETTE.indexOf(def.outputs[0].color) + sameCount) % PALETTE.length];
  }
  return {
    uid: Math.random().toString(36).slice(2, 10),
    defId,
    params: { ...Object.fromEntries(def.params.map((p) => [p.key, p.default])), ...params },
    colors,
  };
}

export function instanceLabel(inst: IndicatorInstance) {
  const def = INDICATOR_MAP[inst.defId];
  const ps = def.params.map((p) => inst.params[p.key]);
  return ps.length ? `${def.name} ${ps.join(' ')}` : def.name;
}
