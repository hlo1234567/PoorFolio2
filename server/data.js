// 行情資料處理 (純函式, 不碰網路, 方便測試)
//
// Yahoo 的價格已做「分割/減資/配股」調整, 但沒有做「現金股利」調整.
// 經實測 (見 tests/data.test.ts、tests/live/splits.live.test.ts):
//  - 美股分割與反分割 (NVDA, AAPL, TSLA, GE, C, AIG …) 調整正確
//  - 台股近年的減資/面額變更 (2317 2018, 2409 2022, 2327 2014/2025) 調整正確
//  - 台股 2000 年代的配股, 部分除權日被「重複調整」或「漏調整」, 造成與配股比例相同的假跳空
//    例: 2303 2000-05-10 +19% (配股 1.2), 2317 1995-08-16 -27% (配股 1.4)
// 這裡負責: 解析 → 修正假跳空 → (選擇性) 還原現金股利 → 合成週/月線 → 標出剩餘的異常跳動

const DAY = 86400;

/**
 * 回傳 t (UTC 秒) → 該時刻交易所時區的 UTC 偏移 (秒).
 * 不能只用 meta.gmtoffset: 那是「現在」的偏移, 美股冬令 (EST, UTC-5) 的資料會被錯移 1 小時.
 */
export function offsetFinder(meta) {
  const fallback = meta.gmtoffset || 0;
  const tz = meta.exchangeTimezoneName;
  let fmt = null;
  try {
    if (tz) fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  } catch {
    fmt = null;
  }
  if (!fmt) return () => fallback;
  const cache = new Map(); // 偏移只會在整點變動, 以小時為單位快取
  return (t) => {
    const key = Math.floor(t / 3600);
    let off = cache.get(key);
    if (off == null) {
      const p = Object.fromEntries(fmt.formatToParts(new Date(key * 3600 * 1000)).map((x) => [x.type, x.value]));
      off = (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) / 1000) - key * 3600;
      cache.set(key, off);
    }
    return off;
  };
}

/** 解析 Yahoo chart API 結果; 時間換算為交易所當地時間 (秒) */
export function parseChart(result, { intraday = false } = {}) {
  const meta = result.meta || {};
  const offsetAt = offsetFinder(meta);
  const ts = result.timestamp || [];
  const q = result.indicators?.quote?.[0] || {};
  const adj = result.indicators?.adjclose?.[0]?.adjclose;
  const toLocal = (t) => (intraday ? t + offsetAt(t) : Math.floor((t + offsetAt(t)) / DAY) * DAY);
  const sessionOf = intraday ? sessionClassifier(meta) : () => null;

  const bars = [];
  for (let i = 0; i < ts.length; i++) {
    const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
    if (o == null || h == null || l == null || c == null) continue;
    const time = toLocal(ts[i]);
    const bar = { time, open: o, high: h, low: l, close: c, volume: q.volume?.[i] ?? 0 };
    const session = sessionOf(ts[i]);
    if (session) bar.session = session; // 'pre' 盤前 / 'post' 盤後; 一般盤不標
    if (adj?.[i] != null && c !== 0) bar.adjFactor = adj[i] / c; // 現金股利還原係數 (<= 1)
    const prev = bars[bars.length - 1];
    if (prev && prev.time >= time) {
      // Yahoo 偶爾回傳重複/亂序的最後一根 (盤中即時棒), 以最新為準
      if (prev.time === time) bars.pop();
      else continue;
    }
    bars.push(bar);
  }

  const splits = Object.values(result.events?.splits || {})
    .map((s) => ({ time: toLocal(s.date), ratio: s.numerator / s.denominator, label: s.splitRatio }))
    .filter((s) => isFinite(s.ratio) && s.ratio > 0)
    .sort((a, b) => a.time - b.time);
  const dividends = Object.values(result.events?.dividends || {})
    .map((d) => ({ time: toLocal(d.date), amount: d.amount }))
    .sort((a, b) => a.time - b.time);

  return { meta, bars, splits, dividends };
}

/**
 * 依 Yahoo 的交易時段判斷每根盤中 K 棒屬於盤前/一般盤/盤後.
 * meta.tradingPeriods.regular 是逐日的一般盤時段 (UTC 秒); 沒有的日子用 currentTradingPeriod 的時刻推算.
 */
export function sessionClassifier(meta) {
  const tp = meta.tradingPeriods;
  const regular = (Array.isArray(tp) ? tp : tp?.regular || []).flat().filter((p) => p && p.start != null);
  const offsetAt = offsetFinder(meta);
  const localDay = (t) => Math.floor((t + offsetAt(t)) / DAY);
  const byDay = new Map(regular.map((p) => [localDay(p.start), p]));
  const cur = meta.currentTradingPeriod?.regular;
  const tod = (t) => (((t + offsetAt(t)) % DAY) + DAY) % DAY;
  return (t) => {
    const p = byDay.get(localDay(t));
    if (p) return t < p.start ? 'pre' : t >= p.end ? 'post' : null;
    if (!cur) return null;
    return tod(t) < tod(cur.start) ? 'pre' : tod(t) >= tod(cur.end) ? 'post' : null;
  };
}

export const isTaiwan = (symbol) => /\.(TW|TWO)$/i.test(symbol);

/** 單日漲跌幅上限 (台股); 其他市場無漲跌幅限制回傳 null */
export function priceLimit(symbol, time) {
  if (!isTaiwan(symbol)) return null;
  return time < Date.UTC(2015, 5, 1) / 1000 ? 0.07 : 0.1;
}

// 判定「異常跳動」的門檻: 台股 = 漲跌停 + 0.5% 緩衝; 其他市場 = 25%
const abnormalLimit = (symbol, time) => {
  const lim = priceLimit(symbol, time);
  return lim == null ? 0.25 : lim + 0.005;
};
const isAbnormal = (ratio, limit) => ratio > 1 + limit || ratio < 1 - limit;

/**
 * 修正「除權調整錯誤」造成的假跳空.
 * 在每個分割/配股/減資事件前後 3 根內, 若某根出現超過漲跌停的跳動, 而且把它之前的所有 K 棒
 * 乘上 r 或 1/r (r = 分割比例) 之後跳動就回到正常範圍, 即判定為調整錯誤並修正.
 * 回傳新的 bars (不修改輸入) 與修正紀錄.
 */
export function repairSplitGlitches(bars, splits, symbol) {
  const out = bars.map((b) => ({ ...b }));
  const repairs = [];
  for (const s of splits) {
    if (Math.abs(Math.log(s.ratio)) < 0.03) continue; // 比例 < 3% 的配股不可能造成超過漲跌停的跳動
    const k = out.findIndex((b) => b.time >= s.time);
    if (k < 0) continue;
    const lo = Math.max(1, k - 3);
    const hi = Math.min(out.length - 1, k + 3);
    // 視窗內「超出漲跌停的部分」總和; 修正 (i, f) = 把 i 之前的 K 棒乘上 f
    const excess = (i0, f) => {
      let sum = 0;
      for (let i = lo; i <= hi; i++) {
        const jump = (out[i].close / out[i - 1].close) / (i === i0 ? f : 1);
        sum += Math.max(0, Math.abs(Math.log(jump)) - Math.log(1 + abnormalLimit(symbol, out[i].time)));
      }
      return sum;
    };
    const baseline = excess(-1, 1);
    if (baseline === 0) continue; // 視窗內沒有異常跳動 = Yahoo 已正確調整
    let best = null;
    for (let i = lo; i <= hi; i++) {
      const jump = out[i].close / out[i - 1].close;
      const limit = abnormalLimit(symbol, out[i].time);
      if (!isAbnormal(jump, limit)) continue;
      for (const f of [s.ratio, 1 / s.ratio]) {
        const residual = jump / f;
        if (isAbnormal(residual, limit)) continue; // 修正後當日必須回到正常範圍
        const score = excess(i, f);
        if (score > baseline * 0.5) continue; // 必須明顯改善 (異常程度至少減半)
        if (!best || score < best.score || (score === best.score && Math.abs(Math.log(residual)) < Math.abs(Math.log(best.residual))))
          best = { i, f, jump, residual, score };
      }
    }
    if (!best) continue;
    for (let j = 0; j < best.i; j++) {
      const b = out[j];
      b.open *= best.f;
      b.high *= best.f;
      b.low *= best.f;
      b.close *= best.f;
      b.volume = Math.round(b.volume / best.f);
    }
    repairs.push({
      time: out[best.i].time,
      split: s.label ?? String(s.ratio),
      before: best.jump - 1, // 修正前當日漲跌
      after: best.residual - 1, // 修正後當日漲跌
    });
  }
  return { bars: out, repairs };
}

/** 現金股利還原 (還原權值): OHLC 乘上 adjclose/close; 成交量不變 */
export function applyDividendAdjust(bars, factorByDay) {
  return bars.map((b) => {
    const f = factorByDay ? factorByDay.get(Math.floor(b.time / DAY) * DAY) : b.adjFactor;
    if (f == null || !isFinite(f)) return b;
    return { ...b, open: b.open * f, high: b.high * f, low: b.low * f, close: b.close * f };
  });
}

/** 由日線合成週線 (週一為起點) 或月線 */
export function aggregate(bars, period) {
  const keyOf = (t) => {
    const day = Math.floor(t / DAY);
    if (period === 'W') {
      const dow = (day + 4) % 7; // 1970-01-01 是星期四; 0 = 星期日
      return (day - ((dow + 6) % 7)) * DAY;
    }
    const d = new Date(t * 1000);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
  };
  const out = [];
  for (const b of bars) {
    const key = keyOf(b.time);
    const cur = out[out.length - 1];
    if (cur && cur.time === key) {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume += b.volume;
    } else {
      out.push({ time: key, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });
    }
  }
  return out;
}

/**
 * 找出仍無法解釋的異常跳動 (修正後), 例如資料源單日錯價.
 * 現金除息造成的跌幅以除息參考價扣除後再判斷.
 */
export function detectAnomalies(bars, dividends, symbol) {
  const divByDay = new Map(dividends.map((d) => [d.time, d.amount]));
  const list = [];
  for (let i = 1; i < bars.length; i++) {
    const prev = bars[i - 1].close;
    const limit = priceLimit(symbol, bars[i].time);
    const threshold = limit == null ? 0.5 : limit + 0.005; // 無漲跌幅市場只標出 > 50% 的單日變動
    const raw = bars[i].close / prev;
    if (!isAbnormal(raw, threshold)) continue;
    // 除息日: 以扣除股利後的參考價判斷 (例如中鋼高殖利率除息單日跌 > 10%)
    const div = divByDay.get(bars[i].time);
    if (div != null && prev - div > 0 && !isAbnormal(bars[i].close / (prev - div), threshold)) continue;
    list.push({ time: bars[i].time, change: raw - 1 });
  }
  return list;
}

const stripFactor = ({ adjFactor, ...b }) => b; // eslint-disable-line no-unused-vars

/** 日/週/月線完整處理流程 */
export function buildDaily(parsed, symbol, { tf = '1D', adjust = false } = {}) {
  const { bars, repairs } = repairSplitGlitches(parsed.bars, parsed.splits, symbol);
  const anomalies = detectAnomalies(bars, parsed.dividends, symbol);
  let daily = adjust ? applyDividendAdjust(bars) : bars;
  daily = daily.map(stripFactor);
  const candles = tf === '1W' ? aggregate(daily, 'W') : tf === '1M' ? aggregate(daily, 'M') : daily;
  return { candles, repairs, anomalies };
}

/**
 * 盤中資料缺漏: 某天一般盤 K 棒數不到應有的一半 (例: Yahoo SOXL 60 分線 2026-01-30 只有 09:30 一根).
 * 應有根數 = 當天一般盤時段長度 / K 棒週期 (半日市如感恩節隔天自然較少); 沒有時段資料時用最常見的根數.
 * 最後一天可能還在盤中, 不判斷.
 */
export function detectIntradayGaps(bars, meta = {}, barSeconds = 0) {
  const byDay = new Map();
  for (const b of bars) {
    if (b.session) continue;
    const d = Math.floor(b.time / DAY) * DAY;
    byDay.set(d, (byDay.get(d) || 0) + 1);
  }
  const counts = [...byDay.values()];
  if (counts.length < 3) return [];
  const freq = new Map();
  for (const c of counts) freq.set(c, (freq.get(c) || 0) + 1);
  const typical = [...freq.entries()].sort((a, b) => b[1] - a[1])[0][0];

  const tp = meta.tradingPeriods;
  const periods = (Array.isArray(tp) ? tp : tp?.regular || []).flat().filter((p) => p && p.start != null);
  const offsetAt = offsetFinder(meta);
  const sessionLen = new Map(periods.map((p) => [Math.floor((p.start + offsetAt(p.start)) / DAY) * DAY, p.end - p.start]));
  const expectedFor = (d) => (barSeconds && sessionLen.has(d) ? Math.ceil(sessionLen.get(d) / barSeconds) : typical);

  return [...byDay.keys()]
    .slice(0, -1)
    .filter((d) => byDay.get(d) < expectedFor(d) / 2)
    .map((d) => ({ time: d, kind: 'gap', bars: byDay.get(d), expected: expectedFor(d) }));
}

/**
 * 把較細的盤中 K 棒合成「對齊整點」的 60 分 K (09:00, 10:00 …), 與 thinkorswim 顯示盤前盤後時相同.
 * Yahoo 自己的 60 分盤前 K 棒是錯開半小時的 (標 09:00 的那根其實是 08:30–09:30), 不能直接用.
 * 含一般盤時段的 K 棒視為一般盤 (例: 09:00 那根包含 09:30 開盤).
 */
export function aggregateClockHours(bars) {
  return aggregateHours(bars, 0);
}

/** 合成 60 分 K; alignMin = 每小時從第幾分開始 (0 = 整點, 30 = 09:30/10:30 …) */
export function aggregateHours(bars, alignMin = 0) {
  const out = [];
  const shift = alignMin * 60;
  for (const b of bars) {
    const key = Math.floor((b.time - shift) / 3600) * 3600 + shift;
    const cur = out[out.length - 1];
    if (cur && cur.time === key) {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume += b.volume;
      if (!b.session) delete cur.session;
    } else {
      const bar = { time: key, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume };
      if (b.session) bar.session = b.session;
      out.push(bar);
    }
  }
  return out;
}

/**
 * thinkorswim 的美股一般盤規則 (不顯示盤前盤後時):
 * 每天固定畫 09:30–16:00, 半日市 (13:00 收盤) 13:00 之後的 K 棒用盤後成交補滿;
 * 60 分 K 從 09:30 起算 (09:30, 10:30 … 15:30).
 * Yahoo 的一般盤資料在半日市會漏掉 12:30–13:00 那根, 所以改用 5 分 (含盤前盤後) 自行合成.
 */
export const US_RTH = { startMin: 9 * 60 + 30, endMin: 16 * 60 };
export function rthBars(bars, { startMin, endMin } = US_RTH) {
  return bars
    .filter((b) => {
      const m = Math.floor((b.time % DAY) / 60);
      return m >= startMin && m < endMin;
    })
    .map(({ session, ...b }) => b); // eslint-disable-line no-unused-vars
}

/**
 * Yahoo 60 分一般盤的整理: 一般日 16:00 的 0 量快照棒去掉;
 * 半日市最後半小時 (12:30–13:00) 被標成 13:00、成交量 0, 改回 12:30 保留.
 */
export function olderRegular(bars) {
  const out = [];
  for (const b of bars) {
    const { session, ...bar } = b;
    if (session && !b.volume) {
      const tod = b.time % DAY;
      const prev = out[out.length - 1];
      if (tod < US_RTH.endMin * 60 && prev && Math.floor(prev.time / DAY) === Math.floor(b.time / DAY)) {
        out.push({ ...bar, time: prev.time + 3600 });
      }
      continue;
    }
    if (session) continue;
    out.push(bar);
  }
  return out;
}

/** 盤中 (60m/5m): 以日線的還原係數逐日套用 */
export function buildIntraday(
  parsedIntraday,
  parsedDaily,
  { adjust = false, ext = false, symbol = '', tf = '', clockHours = false, rth = false, older = null } = {}
) {
  let candles = parsedIntraday.bars.map(stripFactor);
  if (rth) {
    // parsedIntraday 是 5 分 (含盤前盤後); older 是更早的 Yahoo 60 分一般盤 (5 分只有約 60 天)
    candles = rthBars(candles);
    if (tf === '60m') candles = aggregateHours(candles, 30);
    if (older && candles.length) {
      const firstDay = Math.floor(candles[0].time / DAY) * DAY;
      candles = [...olderRegular(older.bars.map(stripFactor).filter((b) => b.time < firstDay)), ...candles];
    }
  } else if (clockHours) candles = aggregateClockHours(candles);
  // 只看一般盤時, 去掉 Yahoo 在收盤時刻附加的 0 量快照棒 (美股最新一天的 16:00);
  // 台股 13:30 那根是收盤集合競價, 保留
  if (!rth && !ext && !isTaiwan(symbol)) candles = candles.filter((b) => !(b.session && !b.volume));
  if (adjust && parsedDaily) {
    const factors = new Map(parsedDaily.bars.filter((b) => b.adjFactor != null).map((b) => [b.time, b.adjFactor]));
    candles = applyDividendAdjust(candles, factors);
  }
  const barSeconds = tf === '5m' ? 300 : tf === '60m' ? 3600 : 0;
  // 缺漏判斷要用到每天的交易時段; 接上的舊資料時段在 older.meta 裡
  const periods = (m) => (Array.isArray(m?.tradingPeriods) ? m.tradingPeriods : m?.tradingPeriods?.regular || []).flat();
  const gapMeta = rth && older ? { ...parsedIntraday.meta, tradingPeriods: [[...periods(older.meta), ...periods(parsedIntraday.meta)]] } : parsedIntraday.meta;
  return { candles, repairs: [], anomalies: detectIntradayGaps(candles, gapMeta, barSeconds) };
}
