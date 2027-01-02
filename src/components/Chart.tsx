import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type Logical,
  type MouseEventParams,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type Time,
  type ISeriesApi,
  type SeriesType,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { CandleResponse } from '../api';
import { INDICATOR_MAP, instanceLabel, type IndicatorInstance, type Series } from '../indicators';
import { barsInBox, barsInTime } from '../boxZoom';
import { displayParts, type TimeMode } from '../time';
import type { Trade } from '../strategy/engine';
import { fmtSigned, fmtTime, REASON, WAVE_COLOR } from './BacktestReport';

export interface Palette {
  up: string;
  down: string;
}

/** 並排的圖表彼此同步: 滑鼠所在的那張圖通知其他張 */
export interface ChartPeer {
  range(from: number, to: number, time: number, index: number): void; // time / index: 對齊用的那根 K 棒
  hover(time: number | null): void;
  band(span: [number, number] | null): void; // 別張圖正在框選的日期
  sync(): void; // 把自己的範圍套到其他圖
  markZoomed(on: boolean): void; // 一起放大 / 還原時, 各自記住或忘掉放大前的範圍
}

interface Props {
  peers?: MutableRefObject<Set<ChartPeer>>; // 同一組的圖表共用
  data: CandleResponse | null;
  indicators: IndicatorInstance[];
  palette: Palette;
  onEdit(uid: string): void;
  onRemove(uid: string): void;
  onToggle(uid: string): void;
  trades?: Trade[] | null; // 回測交易, 顯示為買賣標記
  onTradeHover?(no: number | null): void; // 滑鼠移到買賣標記上
  onTradeClick?(no: number): void;
  focus?: { time: number; nonce: number } | null; // 捲動到指定時間
  legendOpen?: boolean; // 左上角主圖指標名稱是否展開
  onLegendOpen?(open: boolean): void;
  boxZoom?: boolean; // 拖曳滑鼠改成框選放大 (關閉時按住 Shift 拖曳也可以)
  linked?: boolean; // 並排的圖表時間軸是否一起移動與放大
  timeMode?: TimeMode; // 盤中 K 棒時間顯示: 交易所時間或本機時區 (只影響顯示)
}

const MAIN_STRETCH = 3;

const alpha = (hex: string, a: number) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};

export function fmtPrice(v: number | null | undefined) {
  if (v == null || !isFinite(v)) return '—';
  const abs = Math.abs(v);
  return v.toLocaleString('en-US', { minimumFractionDigits: abs < 1 ? 4 : 2, maximumFractionDigits: abs < 1 ? 4 : 2 });
}

export function fmtVolume(v: number | null | undefined) {
  if (v == null || !isFinite(v)) return '—';
  const abs = Math.abs(v);
  if (abs >= 1e9) return (v / 1e9).toFixed(2) + 'B';
  if (abs >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (abs >= 1e3) return (v / 1e3).toFixed(2) + 'K';
  return v.toFixed(0);
}

const fmtDate = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);
const pct = (v: number) => (v >= 0 ? '+' : '') + (v * 100).toFixed(1) + '%';

interface MarkerSpot {
  no: number;
  exit: boolean;
  time: UTCTimestamp;
  above: boolean; // 畫在 K 棒上方
  price: number; // 緊貼的價位 (上方 = 最高價, 下方 = 最低價)
}

const TF_LABEL: Record<string, string> = { '1M': '月', '1W': '週', '1D': '日', '60m': '60分', '5m': '5分' };

export default function Chart({ data, indicators, palette, onEdit, onRemove, onToggle, trades, onTradeHover, onTradeClick, focus, timeMode = 'exchange', peers, boxZoom = false, linked = true, legendOpen = true, onLegendOpen }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const sessionRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const indSeriesRef = useRef<ISeriesApi<SeriesType>[]>([]);
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [tip, setTip] = useState<{ no: number; exit: boolean; x: number; y: number } | null>(null);
  const spotsRef = useRef<MarkerSpot[]>([]);
  const callbacks = useRef({ onTradeHover, onTradeClick });
  callbacks.current = { onTradeHover, onTradeClick };
  const [paneTops, setPaneTops] = useState<number[]>([0]);

  const candles = data?.candles ?? [];
  const candlesRef = useRef(candles);
  candlesRef.current = candles;
  const selfRef = useRef<ChartPeer | null>(null);
  // 框選放大: band = 正在框的範圍 (px), zoomed = 放大過, 可以還原
  const [band, setBand] = useState<{ left: number; width: number; label?: string } | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const zoomRef = useRef({ boxZoom, linked, reset: () => {}, label: (_a: number, _b: number): string => '' });
  zoomRef.current.boxZoom = boxZoom;
  zoomRef.current.linked = linked;
  zoomRef.current.label = (a, b) => {
    const intraday = data?.tf === '60m' || data?.tf === '5m';
    const time = (i: number) => fmtTime(candles[i].time, intraday, data?.timezone, timeMode);
    return `${time(a)} → ${time(b)}　${b - a + 1} 根`;
  };

  // 指標計算結果: uid -> { outputKey -> 數列 }
  const computed = useMemo(() => {
    const out: Record<string, Record<string, Series>> = {};
    for (const inst of indicators) {
      const def = INDICATOR_MAP[inst.defId];
      if (def) out[inst.uid] = def.compute(candles, inst.params);
    }
    return out;
  }, [candles, indicators]);

  const overlays = indicators.filter((i) => INDICATOR_MAP[i.defId]?.overlay);
  const separates = indicators.filter((i) => INDICATOR_MAP[i.defId] && !INDICATOR_MAP[i.defId].overlay);

  const measurePanes = () => {
    const chart = chartRef.current;
    if (!chart) return;
    const tops: number[] = [];
    let y = 0;
    for (const pane of chart.panes()) {
      tops.push(y);
      y += pane.getHeight() + 1; // 1px 分隔線
    }
    setPaneTops((prev) => (prev.length === tops.length && prev.every((v, i) => v === tops[i]) ? prev : tops));
  };

  // 建立圖表 (僅一次)
  useEffect(() => {
    const el = containerRef.current!;
    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: '#131722' },
        textColor: '#d1d4dc',
        fontFamily: '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, "Microsoft JhengHei", sans-serif',
        panes: { separatorColor: '#2a2e39', separatorHoverColor: 'rgba(41,98,255,0.3)', enableResize: true },
        attributionLogo: false,
      },
      grid: { vertLines: { color: '#1e222d' }, horzLines: { color: '#1e222d' } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: '#2a2e39' },
      timeScale: { borderColor: '#2a2e39', rightOffset: 5 },
    });
    chartRef.current = chart;
    // 盤前盤後背景色帶: 以滿版直條畫在獨立隱藏刻度上, 先加入所以在 K 棒後面
    sessionRef.current = chart.addSeries(HistogramSeries, {
      priceScaleId: 'session',
      priceLineVisible: false,
      lastValueVisible: false,
      base: 0,
    });
    chart.priceScale('session').applyOptions({ visible: false, scaleMargins: { top: 0, bottom: 0 } });
    candleRef.current = chart.addSeries(CandlestickSeries, { priceLineVisible: true });
    markersRef.current = createSeriesMarkers(candleRef.current, []);

    // 找出滑鼠指到的買賣標記. 不用圖表內建的偵測: 標記和均線重疊時, 內建只會回報均線
    const findSpot = (param: MouseEventParams<Time>) => {
      const series = candleRef.current;
      if (!param.point || param.paneIndex !== 0 || !series) return null;
      const { x, y } = param.point;
      const size = Math.min(Math.max(chart.timeScale().options().barSpacing, 12), 30);
      let best: MarkerSpot | null = null;
      let bestDx = 20; // 標記文字大約的半寬
      for (const s of spotsRef.current) {
        const sx = chart.timeScale().timeToCoordinate(s.time);
        if (sx == null || Math.abs(sx - x) >= bestDx) continue;
        const sy = series.priceToCoordinate(s.price);
        if (sy == null) continue;
        const away = s.above ? sy - y : y - sy; // 離 K 棒多遠
        if (away < 0 || away > size + 28) continue; // 箭頭 + 一行文字
        best = s;
        bestDx = Math.abs(sx - x);
      }
      return best;
    };

    // 兩檔的歷史長度不同, 所以用日期對齊, 不能直接用第幾根
    let pointerIn = false;
    let hoverTime: number | null = null; // 由別張圖帶過來的十字線日期
    let lastHit: MarkerSpot | null = null;
    let before: { from: number; to: number } | null = null; // 第一次放大前的範圍
    const self: ChartPeer = {
      range(from, to, time, index) {
        const list = candlesRef.current;
        if (!list.length) return;
        const i = list.findIndex((c) => c.time >= time);
        const shift = (i < 0 ? list.length - 1 : i) - index;
        chart.timeScale().setVisibleLogicalRange({ from: from + shift, to: to + shift });
      },
      hover(time) {
        hoverTime = time;
        const i = time == null ? -1 : candlesRef.current.findIndex((c) => c.time === time);
        setHoverIdx(i < 0 ? null : i);
        const r = chart.timeScale().getVisibleLogicalRange();
        // 兩張圖各看各的時間時, 那天可能不在畫面上: 不畫, 否則十字線會卡在邊緣並標出錯的日期
        if (i < 0 || !r || i < r.from || i > r.to) chart.clearCrosshairPosition();
        else chart.setCrosshairPosition(candlesRef.current[i].close, time as UTCTimestamp, candleRef.current!);
      },
      band(span) {
        const bars = span && barsInTime(candlesRef.current, span[0], span[1]);
        if (!bars) return setBand(null);
        const half = chart.timeScale().options().barSpacing / 2;
        const [x0, x1] = bars.map((i) => chart.timeScale().logicalToCoordinate(i as Logical) ?? 0);
        const left = Math.max(0, x0 - half);
        const right = Math.min(chart.timeScale().width(), x1 + half);
        setBand(right > left ? { left, width: right - left } : null);
      },
      sync: () => pushRange(),
      markZoomed(on) {
        if (!on) before = null;
        else before ??= chart.timeScale().getVisibleLogicalRange();
        setZoomed(!!before);
      },
    };
    selfRef.current = self;
    peers?.current.add(self);
    const tellPeers = (fn: (p: ChartPeer) => void) => pointerIn && peers?.current.forEach((p) => p !== self && fn(p));
    const onEnter = () => {
      pointerIn = true;
      hoverTime = null;
    };
    const onLeave = () => {
      tellPeers((p) => p.hover(null));
      pointerIn = false;
    };
    el.addEventListener('pointerenter', onEnter);
    el.addEventListener('pointerleave', onLeave);
    const others = () => (zoomRef.current.linked ? [...(peers?.current ?? [])].filter((p) => p !== self) : []);
    const pushRange = (r: { from: number; to: number } | null = chart.timeScale().getVisibleLogicalRange()) => {
      const list = candlesRef.current;
      if (!r || !list.length) return;
      const index = Math.min(Math.max(Math.floor(r.to), 0), list.length - 1);
      others().forEach((p) => p.range(r.from, r.to, list[index].time, index));
    };
    const showRange = (r: { from: number; to: number }) => {
      chart.priceScale('right').applyOptions({ autoScale: true }); // 手動調過價格軸時, 放大後才不會看不到 K 棒
      chart.timeScale().setVisibleLogicalRange(r);
      pushRange(r);
    };
    zoomRef.current.reset = () => {
      if (before) showRange(before);
      [self, ...others()].forEach((p) => p.markZoomed(false));
    };

    // 框選放大. 在圖表套件之前攔下滑鼠按下, 它才不會同時拖動畫面
    let endBox: (() => void) | null = null;
    const startBox = (e: MouseEvent) => {
      if (e.button !== 0 || !(zoomRef.current.boxZoom || e.shiftKey) || !candlesRef.current.length) return;
      const scale = chart.timeScale();
      const rect = el.getBoundingClientRect();
      const y = e.clientY - rect.top;
      const at = (ev: MouseEvent) => Math.min(Math.max(ev.clientX - rect.left, 0), scale.width());
      if (e.clientX - rect.left > scale.width() || y > rect.height - scale.height()) return; // 價格軸 / 時間軸維持原本的拖曳
      let edge = 0;
      for (const p of chart.panes()) {
        edge += p.getHeight() + 1;
        if (Math.abs(y - edge) < 5) return; // 副圖分隔線
      }
      e.stopPropagation();
      e.preventDefault();
      const x0 = at(e);
      const logical = (x: number) => {
        const i = scale.coordinateToLogical(x) as number; // 套件只回傳整數, 補回小數才知道有沒有蓋到 K 棒中心
        return i + (x - (scale.logicalToCoordinate(i as Logical) ?? x)) / scale.options().barSpacing;
      };
      const pick = (x: number) => barsInBox(logical(x0), logical(x), candlesRef.current.length);
      const isDrag = (x: number) => Math.abs(x - x0) >= 5;
      const move = (ev: MouseEvent) => {
        const x = at(ev);
        const bars = isDrag(x) ? pick(x) : null;
        setBand(isDrag(x) ? { left: Math.min(x0, x), width: Math.abs(x - x0), label: bars ? zoomRef.current.label(...bars) : undefined } : null);
        others().forEach((p) => p.band(bars && [candlesRef.current[bars[0]].time, candlesRef.current[bars[1]].time]));
      };
      const up = (ev: MouseEvent) => {
        const x = at(ev);
        endBox?.();
        if (!isDrag(x)) return void (lastHit && callbacks.current.onTradeClick?.(lastHit.no)); // 沒拖動 = 點一下買賣標記
        const bars = pick(x);
        if (!bars) return;
        [self, ...others()].forEach((p) => p.markZoomed(true));
        showRange({ from: bars[0] - 0.5, to: bars[1] + 0.5 });
      };
      const key = (ev: KeyboardEvent) => ev.key === 'Escape' && endBox?.();
      endBox = () => {
        endBox = null;
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        window.removeEventListener('keydown', key);
        setBand(null);
        others().forEach((p) => p.band(null));
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
      window.addEventListener('keydown', key);
    };
    el.addEventListener('mousedown', startBox, true);
    chart.timeScale().subscribeVisibleLogicalRangeChange(() => {
      if (pointerIn) pushRange();
      else if (hoverTime != null) self.hover(hoverTime); // 捲動後十字線要跟著同一天移動
    });

    chart.subscribeCrosshairMove((param) => {
      const time = param.point == null ? null : ((param.time as number | undefined) ?? null);
      tellPeers((p) => p.hover(time));
      setHoverIdx(param.logical == null || param.point == null ? null : Math.round(param.logical));
      const hit = endBox ? null : findSpot(param);
      lastHit = hit;
      setTip(hit && param.point ? { no: hit.no, exit: hit.exit, x: param.point.x, y: param.point.y } : null);
      el.style.cursor = hit ? 'pointer' : '';
      measurePanes();
    });
    chart.subscribeClick((param) => {
      const hit = findSpot(param);
      if (hit) callbacks.current.onTradeClick?.(hit.no);
    });
    const ro = new ResizeObserver(() =>
      requestAnimationFrame(() => {
        measurePanes();
        if (peers?.current.values().next().value === self) pushRange(); // 並排圖出現或改變大小後, 以主圖的範圍為準
      })
    );
    ro.observe(el);
    // 使用者拖曳分隔線調整副圖高度後重新量測
    const onUp = () => requestAnimationFrame(measurePanes);
    el.addEventListener('mouseup', onUp);

    return () => {
      endBox?.();
      el.removeEventListener('mousedown', startBox, true);
      ro.disconnect();
      peers?.current.delete(self);
      el.removeEventListener('pointerenter', onEnter);
      el.removeEventListener('pointerleave', onLeave);
      el.removeEventListener('mouseup', onUp);
      chart.remove();
      chartRef.current = null;
      candleRef.current = null;
      sessionRef.current = null;
      markersRef.current = null;
      indSeriesRef.current = [];
    };
  }, []);

  // 顏色
  useEffect(() => {
    candleRef.current?.applyOptions({
      upColor: palette.up,
      downColor: palette.down,
      borderUpColor: palette.up,
      borderDownColor: palette.down,
      wickUpColor: palette.up,
      wickDownColor: palette.down,
    });
  }, [palette]);

  // K 線資料
  useEffect(() => {
    const chart = chartRef.current;
    const series = candleRef.current;
    if (!chart || !series) return;
    // 先移除上一檔的指標: 它們的日期還留在時間軸上時, 買賣標記會算錯位置而跑到畫面外 (指標隨後會重建)
    for (const s of indSeriesRef.current) chart.removeSeries(s);
    indSeriesRef.current = [];
    series.setData(candles.map((c) => ({ time: c.time as UTCTimestamp, open: c.open, high: c.high, low: c.low, close: c.close })));
    sessionRef.current?.setData(
      candles.map((c) =>
        c.session ? { time: c.time as UTCTimestamp, value: 1, color: 'rgba(120, 123, 134, 0.13)' } : { time: c.time as UTCTimestamp }
      )
    );
    const last = candles[candles.length - 1]?.close ?? 1;
    const precision = last < 1 ? 4 : 2;
    series.applyOptions({ priceFormat: { type: 'price', precision, minMove: 1 / 10 ** precision } });
    if (candles.length) {
      const n = candles.length;
      const from = Math.max(0, n - 150);
      chart.timeScale().setVisibleLogicalRange({ from, to: n + 5 });
      selfRef.current?.markZoomed(false);
      // 主圖換股票時, 並排圖也回到同一段日期; 並排圖換股票時, 對齊主圖正在看的日期
      const main = peers?.current.values().next().value;
      if (linked && main !== selfRef.current) main?.sync();
      else if (linked) peers?.current.forEach((p) => p !== selfRef.current && p.range(from, n + 5, candles[n - 1].time, n - 1));
    }
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  // 改回兩圖一起時, 以主圖的範圍為準
  useEffect(() => {
    if (!linked || peers?.current.values().next().value !== selfRef.current) return;
    selfRef.current?.sync();
    peers?.current.forEach((p) => p !== selfRef.current && p.markZoomed(false));
  }, [linked]); // eslint-disable-line react-hooks/exhaustive-deps

  // 時間軸與十字線的時間標示 (盤中可改用本機時區, 例如 thinkorswim 設台北時間時)
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const intraday = data?.tf === '60m' || data?.tf === '5m';
    const mode: TimeMode = intraday ? timeMode : 'exchange';
    const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const parts = (t: Time) => displayParts(t as number, data?.timezone, mode);
    chart.applyOptions({
      localization: {
        timeFormatter: (t: Time) => {
          const p = parts(t);
          return `${p.day} ${MON[p.mo]} '${String(p.y).slice(2)}${intraday ? '  ' + p.hm : ''}`;
        },
      },
      timeScale: {
        timeVisible: intraday,
        secondsVisible: false,
        // 0 年 / 1 月 / 2 日 / 3 時間 / 4 含秒
        tickMarkFormatter: (t: Time, type: number) => {
          const p = parts(t);
          return type === 0 ? String(p.y) : type === 1 ? MON[p.mo] : type === 2 ? String(p.day) : p.hm;
        },
      },
    });
  }, [data?.tf, data?.timezone, timeMode]);

  const hoverNo = tip?.no ?? null;
  useEffect(() => { callbacks.current.onTradeHover?.(hoverNo); }, [hoverNo]);

  // 回測買賣標記
  useEffect(() => {
    setTip(null); // 換策略或股票後, 舊的筆數不再適用
    const m = markersRef.current;
    if (!m) return;
    spotsRef.current = [];
    if (!trades?.length || !candles.length) { m.setMarkers([]); return; }
    const list: SeriesMarker<Time>[] = [];
    const spots: MarkerSpot[] = [];
    const have = new Map(candles.map((c) => [c.time, c]));
    const spot = (no: number, exit: boolean, time: number, above: boolean) => {
      const c = have.get(time)!;
      spots.push({ no, exit, time: time as UTCTimestamp, above, price: above ? c.high : c.low });
    };
    const t = (time: number) => time as UTCTimestamp;
    for (const tr of trades) {
      if (!have.has(tr.entryTime)) continue;
      const long = tr.side === 'long';
      spot(tr.no, false, tr.entryTime, !long);
      list.push({
        time: t(tr.entryTime),
        position: long ? 'belowBar' : 'aboveBar',
        shape: long ? 'arrowUp' : 'arrowDown',
        color: tr.wave ? WAVE_COLOR : long ? palette.up : palette.down,
        text: tr.wave ? '波段買' : tr.trend ? '順勢買' : long ? '買' : '空',
      });
      if (tr.exitTime != null && have.has(tr.exitTime)) {
        spot(tr.no, true, tr.exitTime, long);
        const tag = tr.wave ? '波段賣' : tr.exitReason === 'stopLoss' ? '停損' : tr.exitReason === 'takeProfit' ? '停利' : tr.exitReason === 'trail' ? '回落賣' : tr.exitReason === 'switch' ? '讓位' : tr.exitReason === 'red' ? '紅燈賣' : long ? '賣' : '補';
        list.push({
          time: t(tr.exitTime),
          position: long ? 'aboveBar' : 'belowBar',
          shape: long ? 'arrowDown' : 'arrowUp',
          color: tr.wave ? WAVE_COLOR : '#b2b5be',
          text: `${tag} ${tr.pnlPct >= 0 ? '+' : ''}${tr.pnlPct.toFixed(1)}%`,
        });
      }
    }
    list.sort((a, b) => (a.time as number) - (b.time as number));
    m.setMarkers(list);
    spotsRef.current = spots;
  }, [trades, candles, palette]);

  // 捲動到指定交易
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !focus || !candles.length) return;
    let idx = candles.findIndex((c) => c.time >= focus.time);
    if (idx < 0) idx = candles.length - 1;
    const r = chart.timeScale().getVisibleLogicalRange();
    const half = r ? Math.max(20, (r.to - r.from) / 2) : 75;
    chart.timeScale().setVisibleLogicalRange({ from: idx - half, to: idx + half });
  }, [focus]); // eslint-disable-line react-hooks/exhaustive-deps

  // 指標序列: 每次變更都整組重建 (數量少, 成本低, 邏輯最單純)
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    for (const s of indSeriesRef.current) chart.removeSeries(s);
    indSeriesRef.current = [];

    const times = candles.map((c) => c.time as UTCTimestamp);
    const add = (inst: IndicatorInstance, paneIndex: number) => {
      const def = INDICATOR_MAP[inst.defId];
      const res = computed[inst.uid];
      if (!res) return;
      let first: ISeriesApi<SeriesType> | null = null;
      for (const o of def.outputs) {
        const values = res[o.key];
        const color = inst.colors[o.key] ?? o.color;
        const common = {
          visible: !inst.hidden,
          priceLineVisible: false,
          lastValueVisible: !inst.hidden,
          title: '',
          ...(def.priceScaleId ? { priceScaleId: def.priceScaleId } : {}),
          ...(def.id === 'vol' ? { priceFormat: { type: 'volume' as const } } : {}),
        };
        let s: ISeriesApi<SeriesType>;
        if (o.style === 'tower') {
          // 寶塔線: 每根柱子由前一根收盤畫到這根收盤, 顏色依紅/黑狀態
          s = chart.addSeries(CandlestickSeries, { ...common, priceLineVisible: false }, paneIndex);
          s.setData(
            values.map((v, i) => {
              if (v == null) return { time: times[i] };
              const from = i > 0 ? candles[i - 1].close : candles[i].open;
              const to = candles[i].close;
              const col = v > 0 ? palette.up : palette.down;
              return { time: times[i], open: from, close: to, high: Math.max(from, to), low: Math.min(from, to), color: col, borderColor: col, wickColor: col };
            })
          );
        } else if (o.style === 'histogram') {
          s = chart.addSeries(HistogramSeries, { ...common, color }, paneIndex);
          s.setData(
            values.map((v, i) => {
              if (v == null) return { time: times[i] };
              let barColor: string;
              if (def.id === 'vol') barColor = alpha(candles[i].close >= candles[i].open ? palette.up : palette.down, 0.5);
              else {
                const prev = values[i - 1] ?? 0;
                const up = v >= 0;
                const strong = up ? v >= prev : v <= prev;
                barColor = alpha(up ? palette.up : palette.down, strong ? 0.9 : 0.45);
              }
              return { time: times[i], value: v, color: barColor };
            })
          );
        } else {
          s = chart.addSeries(
            LineSeries,
            {
              ...common,
              color,
              lineWidth: (o.lineWidth ?? 2) as 1 | 2,
              crosshairMarkerVisible: o.style !== 'dots',
              ...(o.style === 'dots' ? { lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: 1.5 } : {}),
            },
            paneIndex
          );
          s.setData(values.map((v, i) => (v == null ? { time: times[i] } : { time: times[i], value: v })));
        }
        if (!first) first = s;
        indSeriesRef.current.push(s);
      }
      if (first && def.levels && !inst.hidden) {
        for (const price of def.levels) {
          first.createPriceLine({ price, color: '#787b86', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false, title: '' });
        }
      }
      if (def.id === 'vol') {
        chart.priceScale('vol', 0).applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
      }
    };

    overlays.forEach((inst) => add(inst, 0));
    separates.forEach((inst, i) => add(inst, i + 1));

    const panes = chart.panes();
    panes.forEach((p, i) => p.setStretchFactor(i === 0 ? MAIN_STRETCH : 1));
    requestAnimationFrame(measurePanes);
  }, [computed, palette]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- 圖例 ----------
  const idx = candles.length === 0 ? -1 : hoverIdx == null ? candles.length - 1 : Math.min(Math.max(hoverIdx, 0), candles.length - 1);
  const bar = idx >= 0 ? candles[idx] : null;
  const prevBar = idx > 0 ? candles[idx - 1] : null;
  const change = bar && prevBar ? bar.close - prevBar.close : null;
  const changePct = change != null && prevBar ? (change / prevBar.close) * 100 : null;
  const barColor = bar ? (bar.close >= (prevBar?.close ?? bar.open) ? palette.up : palette.down) : '#d1d4dc';

  const renderIndicatorRow = (inst: IndicatorInstance) => {
    const def = INDICATOR_MAP[inst.defId];
    const res = computed[inst.uid];
    const fmt = def.id === 'vol' || def.id === 'obv' ? fmtVolume : fmtPrice;
    return (
      <div key={inst.uid} className={`legend-row ind ${inst.hidden ? 'is-hidden' : ''}`}>
        <span className="ind-name">{instanceLabel(inst)}</span>
        {!inst.hidden &&
          def.outputs.map((o) => {
            const v = idx >= 0 ? res?.[o.key]?.[idx] : null;
            if (o.style === 'tower') {
              return (
                <span key={o.key} className="ind-val" style={{ color: v == null ? undefined : v > 0 ? palette.up : palette.down }}>
                  {v == null ? '—' : v > 0 ? '紅' : '黑'}
                </span>
              );
            }
            let color = inst.colors[o.key] ?? o.color;
            if (o.style === 'histogram' && v != null) {
              if (def.id === 'vol' && bar) color = bar.close >= bar.open ? palette.up : palette.down;
              else color = v >= 0 ? palette.up : palette.down;
            }
            return (
              <span key={o.key} className="ind-val" style={{ color }}>
                {fmt(v)}
              </span>
            );
          })}
        <span className="legend-actions">
          <button title={inst.hidden ? '顯示' : '隱藏'} onClick={() => onToggle(inst.uid)}>
            {inst.hidden ? '◌' : '◉'}
          </button>
          {def.params.length > 0 || def.outputs.length > 0 ? (
            <button title="設定" onClick={() => onEdit(inst.uid)}>⚙</button>
          ) : null}
          <button title="移除" onClick={() => onRemove(inst.uid)}>✕</button>
        </span>
      </div>
    );
  };

  const tipTrade = tip ? trades?.find((t) => t.no === tip.no) : null;
  const renderTip = () => {
    if (!tip || !tipTrade) return null;
    const t = tipTrade;
    const intraday = data?.tf === '60m' || data?.tf === '5m';
    const time = (x: number) => fmtTime(x, intraday, data?.timezone, timeMode);
    const long = t.side === 'long';
    const box = containerRef.current;
    const left = !!box && tip.x > box.clientWidth - 300;
    const above = !!box && tip.y > box.clientHeight - 150;
    return (
      <div className="trade-tip" style={{ left: tip.x, top: tip.y, transform: `translate(${left ? 'calc(-100% - 14px)' : '14px'}, ${above ? 'calc(-100% - 14px)' : '14px'})` }}>
        <div className="trade-tip-title">第 {t.no} 筆{t.wave ? ' (大波段)' : t.trend ? ' (順勢)' : ''} · {tip.exit ? (long ? '賣出' : '回補') : long ? '買進' : '放空'}</div>
        <div className={tip.exit ? 'muted' : ''}>{long ? '買進' : '放空'}　{time(t.entryTime)}　{fmtPrice(t.entryPrice)}</div>
        <div className={tip.exit ? '' : 'muted'}>
          {t.exitTime == null ? `持有中　現價 ${fmtPrice(t.exitPrice)}` : `${long ? '賣出' : '回補'}　${time(t.exitTime)}　${fmtPrice(t.exitPrice)}　(${REASON[t.exitReason]})`}
        </div>
        <div>損益　<b style={{ color: t.pnl >= 0 ? palette.up : palette.down }}>{fmtSigned(t.pnl)} ({t.pnlPct >= 0 ? '+' : ''}{t.pnlPct.toFixed(2)}%)</b></div>
        <div className="muted trade-tip-hint">點一下看交易明細</div>
      </div>
    );
  };

  return (
    <div className="chart-wrap">
      <div ref={containerRef} className={`chart ${boxZoom ? 'box-zoom' : ''}`} />
      {band && (
        <div className="zoom-band" style={{ left: band.left, width: band.width }}>
          {band.label && <span>{band.label}</span>}
        </div>
      )}
      {zoomed && !band && <button className="zoom-reset" title="回到框選放大之前的範圍" onClick={() => zoomRef.current.reset()}>↩ 還原範圍</button>}
      {renderTip()}
      {data && (
        <div className="legend" style={{ top: paneTops[0] + 6 }}>
          <div className="legend-row main">
            <span className="sym">{data.symbol}</span>
            <span className="muted">· {TF_LABEL[data.tf]} · {data.exchange}{data.adjusted ? ' · 還原權值' : ''}{data.extended ? ' · 含盤前盤後' : ''}</span>
            {data.notice && (
              <span className="data-badge info" title={data.notice}>
                ⓘ 最近 60 天
              </span>
            )}
            {data.repairs.length > 0 && (
              <span
                className="data-badge ok"
                title={['Yahoo 資料在以下除權/減資日的調整有誤, 已自動修正:', ...data.repairs.map((r) => `${fmtDate(r.time)}  ${r.split}  ${pct(r.before)} → ${pct(r.after)}`)].join('\n')}
              >
                已修正 {data.repairs.length} 處除權錯誤
              </span>
            )}
            {data.anomalies.length > 0 && (
              <span
                className="data-badge warn"
                title={[
                  '資料源 (Yahoo) 的問題, 這些日期的 K 線可能與其他平台不同:',
                  ...data.anomalies
                    .slice(-40)
                    .map((a) =>
                      a.kind === 'gap'
                        ? `${fmtDate(a.time)}  盤中資料缺漏 (只有 ${a.bars} 根, 正常 ${a.expected} 根)`
                        : `${fmtDate(a.time)}  ${pct(a.change)}  單日漲跌超過漲跌停 (或 > 50%), 無法以除權息解釋`
                    ),
                  ...(data.anomalies.length > 40 ? [`…共 ${data.anomalies.length} 筆`] : []),
                ].join('\n')}
              >
                ⚠ {data.anomalies.length} 處資料異常
              </span>
            )}
            {bar && (
              <span className="ohlc">
                開<b style={{ color: barColor }}>{fmtPrice(bar.open)}</b>
                高<b style={{ color: barColor }}>{fmtPrice(bar.high)}</b>
                低<b style={{ color: barColor }}>{fmtPrice(bar.low)}</b>
                收<b style={{ color: barColor }}>{fmtPrice(bar.close)}</b>
                {bar.session && <span className="session-tag">{bar.session === 'pre' ? '盤前' : '盤後'}</span>}
                {change != null && (
                  <b style={{ color: barColor }}>
                    {change >= 0 ? '+' : ''}
                    {fmtPrice(change)} ({change >= 0 ? '+' : ''}
                    {changePct!.toFixed(2)}%)
                  </b>
                )}
              </span>
            )}
          </div>
          {legendOpen && overlays.map(renderIndicatorRow)}
          {overlays.length > 0 && (
            <button className="legend-toggle" title={legendOpen ? '收起指標名稱，不擋住 K 線' : '展開指標名稱'} onClick={() => onLegendOpen?.(!legendOpen)}>
              {legendOpen ? '▴ 收起' : `▾ 指標 (${overlays.length})`}
            </button>
          )}
        </div>
      )}
      {separates.map((inst, i) =>
        paneTops[i + 1] != null ? (
          <div key={inst.uid} className="legend" style={{ top: paneTops[i + 1] + 4 }}>
            {renderIndicatorRow(inst)}
          </div>
        ) : null
      )}
    </div>
  );
}
