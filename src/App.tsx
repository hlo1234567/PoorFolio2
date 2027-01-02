import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchCandles, fetchSharedStrategies, type CandleResponse, type Timeframe } from './api';
import Chart, { type ChartPeer, type Palette } from './components/Chart';
import CompareBox from './components/CompareBox';
import PairBox, { type PairSymbols } from './components/PairBox';
import SearchBox from './components/SearchBox';
import { IndicatorPicker, IndicatorSettings } from './components/IndicatorDialogs';
import DropdownMenu from './components/DropdownMenu';
import ExportDialog from './components/ExportDialog';
import StrategyPanel from './components/StrategyPanel';
import UnsavedDialog from './components/UnsavedDialog';
import { createInstance, type IndicatorInstance } from './indicators';
import { runBacktest, type BacktestResult, type Trade } from './strategy/engine';
import { EMPTY_VIEW, applyView, editInView, removeFromView, strategyIndicators, toggleInView, type StrategyView } from './strategy/chartIndicators';
import { runPairBacktest } from './strategy/pair';
import { checkStrategy } from './strategy/logic';
import { holdSymbol, targetText } from './strategy/roles';
import { localZoneName, type TimeMode } from './time';
import { cleanupStrategies, markSeeded, missingBuiltins, newStrategy, newestSeedId, presetStrategies, seedStrategies, uid } from './strategy/presets';
import { contentKey, exportFileName, exportStrategies, mergeStrategies, parseStrategyFile, sameStrategy } from './strategy/share';
import type { Strategy } from './strategy/types';

const TIMEFRAMES: { tf: Timeframe; label: string }[] = [
  { tf: '1M', label: '月' },
  { tf: '1W', label: '週' },
  { tf: '1D', label: '日' },
  { tf: '60m', label: '60分' },
  { tf: '5m', label: '5分' },
];

const PALETTES: Record<'tw' | 'us', Palette> = {
  tw: { up: '#ef5350', down: '#26a69a' }, // 紅漲綠跌
  us: { up: '#26a69a', down: '#ef5350' }, // 綠漲紅跌 (TradingView 預設)
};

function load<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}
function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore */
  }
}

function defaultIndicators() {
  const list: IndicatorInstance[] = [];
  list.push(createInstance('vol', list));
  for (const length of [5, 20, 60]) list.push(createInstance('sma', list, { length }));
  return list;
}

/** 載入失敗的說明. 代號打錯時 Yahoo 回的是一大段 JSON, 換成看得懂的話 */
const loadError = (symbol: string, e: Error) => (/404|No data found/i.test(e.message) ? `找不到「${symbol}」，請確認代號 (台股要加 .TW 或 .TWO)` : `${symbol}: ${e.message}`);

/** 匯入的策略裡, 條件不合理的要說清楚 (照樣加入清單才能修, 但修好之前不會回測) */
const flawed = (list: Strategy[]) =>
  list.flatMap((s) => {
    const n = checkStrategy(s).filter((x) => x.level === 'error').length;
    return n ? [`⛔「${s.name}」有 ${n} 個不合理的條件，修正之前不會回測`] : [];
  });

const same = (a?: string, b?: string) => a?.toUpperCase() === b?.toUpperCase();

interface PairData { key: string; a?: CandleResponse; b?: CandleResponse; error?: string }
/** 載入雙標的策略的兩檔 K 線. 還沒載入完是 null */
function usePairData(symbolA: string | undefined, symbolB: string | undefined, on: boolean, tf: Timeframe, adjusted: boolean, extended: boolean) {
  const key = on ? [symbolA, symbolB, tf, adjusted, extended].join('|') : null;
  const [state, setState] = useState<PairData | null>(null);
  useEffect(() => {
    if (!key) return setState(null);
    if (!symbolA || !symbolB) return setState({ key, error: '請在策略設定填入標的 A 與標的 B 的代號' });
    const ctrl = new AbortController();
    Promise.all([symbolA, symbolB].map((sym) => fetchCandles(sym, tf, adjusted, extended, ctrl.signal).catch((e) => { throw new Error(loadError(sym, e)); })))
      .then(([a, b]) => setState({ key, a, b }))
      .catch((e) => !ctrl.signal.aborted && setState({ key, error: `載入資料失敗: ${e.message}` }));
    return () => ctrl.abort();
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return state?.key === key ? state : null;
}

export default function App() {
  const [symbol, setSymbol] = useState<string>(() => load('pf.symbol', '2330.TW'));
  const [tf, setTf] = useState<Timeframe>(() => load('pf.tf', '1D'));
  const [indicators, setIndicators] = useState<IndicatorInstance[]>(() => load('pf.indicators', defaultIndicators()));
  const [adjusted, setAdjusted] = useState<boolean>(() => load('pf.adjusted', false));
  const [extended, setExtended] = useState<boolean>(() => load('pf.extended', false));
  // 盤中 K 棒時間 (以開始時間標示): 'local' = 本機時區 (thinkorswim 設台北時間時與它一致), 'exchange' = 交易所時間 (美東)
  const [timeMode, setTimeMode] = useState<TimeMode>(() => load('pf.timeMode', 'local'));
  // 框選放大: boxZoom = 拖曳改成畫框; linkCharts = 雙標的並排時兩張圖的時間軸一起動
  const [boxZoom, setBoxZoom] = useState<boolean>(() => load('pf.boxZoom', false));
  const [legendOpen, setLegendOpen] = useState<boolean>(() => load('pf.legendOpen', true));
  useEffect(() => save('pf.legendOpen', legendOpen), [legendOpen]);
  const [linkCharts, setLinkCharts] = useState<boolean>(() => load('pf.linkCharts', true));
  useEffect(() => save('pf.boxZoom', boxZoom), [boxZoom]);
  useEffect(() => save('pf.linkCharts', linkCharts), [linkCharts]);
  const intradayTf = tf === '60m' || tf === '5m';
  const [paletteKey, setPaletteKey] = useState<'tw' | 'us'>(() => load('pf.palette', 'tw'));
  const [data, setData] = useState<CandleResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);

  // ---------- 策略 ----------
  const [strategies, setStrategies] = useState<Strategy[]>(() => seedStrategies(load('pf.strategies', presetStrategies())));
  const [activeId, setActiveId] = useState<string | null>(() => newestSeedId(strategies) ?? load<string | null>('pf.activeStrategy', null));
  const [showMarkers, setShowMarkers] = useState<boolean>(() => load('pf.showMarkers', true));
  const [panelHeight, setPanelHeight] = useState<number>(() => load('pf.panelHeight', 320));
  // symbol: 雙標的策略點選另一檔的交易時, 等圖表換到那一檔後才捲動
  const [focus, setFocus] = useState<{ time: number; nonce: number; symbol?: string; side?: 'main' | 'compare' } | null>(null);
  // 編輯中的內容先放在 drafts (畫面與回測都用它), 按「儲存」才寫回 strategies; 離開策略前會先問 (guard)
  const [drafts, setDrafts] = useState<Record<string, Strategy>>({});
  const saved = strategies.find((x) => x.id === activeId) ?? strategies[0] ?? null;
  const active = saved && (drafts[saved.id] ?? saved);
  const dirtyIds = useMemo(() => new Set(strategies.filter((x) => drafts[x.id] && !sameStrategy(drafts[x.id], x)).map((x) => x.id)), [strategies, drafts]);
  // 條件邏輯檢查: 有 error 就不回測、也不能儲存, 免得拿到看似正常的數字
  const issues = useMemo(() => (active ? checkStrategy(active) : []), [active]);
  const blocked = issues.some((x) => x.level === 'error');
  // 圖表指標: 預設跟著目前策略走; 關掉後回到使用者自己的清單 (indicators), 兩者互不影響
  const [followStrategy, setFollowStrategy] = useState<boolean>(() => load('pf.followStrategy', true));
  const [views, setViews] = useState<Record<string, StrategyView>>(() => load('pf.strategyViews', {}));
  useEffect(() => save('pf.followStrategy', followStrategy), [followStrategy]);
  useEffect(() => save('pf.strategyViews', views), [views]);
  const following = followStrategy && !!active;
  const viewId = active?.id ?? '';
  const view = views[viewId] ?? EMPTY_VIEW;
  const usedIndicators = active ? strategyIndicators(active) : [];
  const usedKey = usedIndicators.map((x) => x.uid).join('|');
  const chartIndicators = useMemo(
    () => (following ? applyView(usedIndicators, view) : indicators),
    [following, usedKey, view, indicators] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const updateView = (fn: (v: StrategyView) => StrategyView) => setViews((all) => ({ ...all, [viewId]: fn(all[viewId] ?? EMPTY_VIEW) }));

  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState<string[] | null>(null);
  const [dropping, setDropping] = useState(false);

  useEffect(() => save('pf.strategies', strategies), [strategies]);
  // 同時開好幾個分頁時, 每個分頁記憶體裡各有一份策略清單, 存檔時會互相覆蓋 (舊分頁把別的分頁新增的策略蓋掉).
  // 收到其他分頁寫入的通知就改用最新的清單, 之後的存檔才不會蓋掉別人的修改.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (!e.newValue) return;
      try {
        if (e.key === 'pf.strategies') setStrategies(JSON.parse(e.newValue));
        else if (e.key === 'pf.indicators') setIndicators(JSON.parse(e.newValue));
        else if (e.key === 'pf.strategyViews') setViews(JSON.parse(e.newValue));
      } catch {
        /* ignore */
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  useEffect(() => markSeeded(strategies), [strategies]);
  useEffect(() => save('pf.activeStrategy', active?.id ?? null), [active?.id]);
  useEffect(() => save('pf.showMarkers', showMarkers), [showMarkers]);
  useEffect(() => save('pf.panelHeight', panelHeight), [panelHeight]);

  // ---------- 並排的第二檔股票: 單一標的策略各自套用在兩檔上 (雙標的策略本身就有兩檔, 不適用) ----------
  const [compareSymbol, setCompareSymbol] = useState<string>(() => load('pf.compare', ''));
  useEffect(() => save('pf.compare', compareSymbol), [compareSymbol]);
  const comparing = !!compareSymbol && !active?.pair && compareSymbol !== symbol;
  const [compare, setCompare] = useState<{ data: CandleResponse | null; loading: boolean; error: string | null }>({ data: null, loading: false, error: null });
  useEffect(() => {
    if (!comparing) return setCompare({ data: null, loading: false, error: null });
    const ctrl = new AbortController();
    setCompare((c) => ({ ...c, loading: true, error: null }));
    fetchCandles(compareSymbol, tf, adjusted, extended && intradayTf, ctrl.signal)
      .then((d) => {
        if (d.candles.length === 0) throw new Error('沒有資料');
        setCompare({ data: d, loading: false, error: null });
      })
      .catch((e) => !ctrl.signal.aborted && setCompare({ data: null, loading: false, error: loadError(compareSymbol, e) }));
    return () => ctrl.abort();
  }, [comparing, compareSymbol, tf, adjusted, extended && intradayTf]); // eslint-disable-line react-hooks/exhaustive-deps
  /** 主圖選到並排的那一檔時, 兩檔對調 */
  const selectSymbol = (s: string) => {
    if (comparing && s === compareSymbol) setCompareSymbol(symbol);
    // 搜尋的是另一組的標的時, 直接換到那一組
    const has = (x?: { symbolA: string; symbolB: string } | null) => !!x && (same(s, x.symbolA) || same(s, x.symbolB));
    if (strategy2) {
      if (has(strategy2.pair) && !has(active?.pair)) setReportSide('compare');
      else if (has(active?.pair) && !has(strategy2.pair)) setReportSide('main');
    }
    setSymbol(s);
  };
  const selectCompare = (s: string) => {
    if (s && s === symbol) {
      if (!comparing) return alert(`${s} 已經在左邊的圖了，請選另一檔`);
      setSymbol(compareSymbol);
    }
    setCompareSymbol(s);
  };

  // ---------- 雙標的策略: 兩檔都用目前圖表的週期 / 還原權值 / 盤前盤後設定另外載入 ----------
  const pairData = usePairData(active?.pair?.symbolA, active?.pair?.symbolB, !!active?.pair, tf, adjusted, extended && intradayTf);
  // 第二組標的: 同一套條件換成另一組 A / B 再回測一次, 每個策略各自記住. 線圖和報表一次看一組
  const [groups, setGroups] = useState<Record<string, PairSymbols>>(() => load('pf.pairGroups', {}));
  useEffect(() => save('pf.pairGroups', groups), [groups]);
  const group2 = (active?.pair && groups[active.id]) || null;
  const pairData2 = usePairData(group2?.a, group2?.b, !!group2, tf, adjusted, extended && intradayTf);
  const strategy2 = useMemo(() => (active?.pair && group2 ? { ...active, pair: { ...active.pair, symbolA: group2.a, symbolB: group2.b } } : null), [active, group2]);

  const runOn = (active: Strategy | null, d: CandleResponse | null, pairData: PairData | null): { result: BacktestResult | null; error: string | null } => {
    // 持有期間遇到資料異常日 (資料源錯價), 該筆損益可能失真
    const flagAnomalies = (result: BacktestResult, bySymbol: (t: Trade) => number[]) => {
      const affected = result.trades.filter((t) => bySymbol(t).some((x) => x > t.entryTime && x <= (t.exitTime ?? Infinity))).length;
      if (affected) result.warnings.push(`有 ${affected} 筆交易的持有期間含資料異常日 (K 線圖左上角 ⚠ 可查看), 損益可能失真`);
    };
    if (!active) return { result: null, error: null };
    if (blocked) return { result: null, error: '買賣條件不合理, 所以沒有回測。請到「策略設定」修正標示的條件' };
    try {
      if (active.pair) {
        if (!pairData) return { result: null, error: null };
        if (pairData.error) return { result: null, error: pairData.error };
        if (!pairData.a || !pairData.b) return { result: null, error: null };
        const { a, b } = pairData;
        const result = runPairBacktest(active, a.candles, b.candles);
        flagAnomalies(result, (t) => (t.symbol === active.pair!.symbolB ? b : a).anomalies.map((x) => x.time));
        return { result, error: null };
      }
      if (!d?.candles.length) return { result: null, error: null };
      const result = runBacktest(active, d.candles);
      flagAnomalies(result, () => d.anomalies.map((x) => x.time));
      return { result, error: null };
    } catch (e) {
      return { result: null, error: (e as Error).message };
    }
  };
  const backtest = useMemo(() => runOn(active, data, pairData), [active, blocked, data, pairData]); // eslint-disable-line react-hooks/exhaustive-deps
  const compareTest = useMemo(
    () => (comparing ? runOn(active, compare.data, null) : runOn(strategy2, null, pairData2)),
    [active, blocked, comparing, compare.data, strategy2, pairData2]
  ); // eslint-disable-line react-hooks/exhaustive-deps
  // 並排兩檔 (或兩組標的) 時, 下方報表看哪一檔 (哪一組)
  type Side = 'main' | 'compare';
  const [reportSide, setReportSide] = useState<Side>(() => load('pf.reportSide', 'main'));
  useEffect(() => save('pf.reportSide', reportSide), [reportSide]);
  const side: Side = comparing || group2 ? reportSide : 'main';
  const report = side === 'compare' ? compareTest : backtest;
  const shown = side === 'compare' && strategy2 ? { strategy: strategy2, data: pairData2 } : { strategy: active, data: pairData }; // 目前看的那一組
  // 換組時主圖跟著換: 原本看 A 就換成新的 A, 其他一律換成新的 B (買賣的那檔)
  useEffect(() => {
    const now = shown.strategy?.pair;
    const other = side === 'compare' ? active?.pair : strategy2?.pair;
    if (!now || !other || !strategy2 || same(symbol, now.symbolA) || same(symbol, now.symbolB)) return;
    setSymbol(same(symbol, other.symbolA) ? now.symbolA : now.symbolB);
  }, [side, strategy2, active?.pair?.symbolA, active?.pair?.symbolB]); // eslint-disable-line react-hooks/exhaustive-deps
  // 兩檔股票的策略, 主圖卻是別的股票: 要說明, 免得把下方的績效當成那一檔的
  const outsider = shown.strategy?.pair && !same(symbol, shown.strategy.pair.symbolA) && !same(symbol, shown.strategy.pair.symbolB) ? shown.strategy : null;
  const selectGroup2 = (v: PairSymbols | null) => {
    const p = active?.pair;
    if (!active || !p) return;
    if (v && same(v.a, p.symbolA) && same(v.b, p.symbolB)) return alert('和策略原本的股票一樣，請換另一檔');
    if (group2 && side === 'compare') {
      const to = v ?? { a: p.symbolA, b: p.symbolB };
      if (same(symbol, group2.b)) setSymbol(to.b);
      else if (same(symbol, group2.a)) setSymbol(to.a);
    }
    setReportSide(v ? 'compare' : 'main');
    setGroups(({ [active.id]: _, ...rest }) => (v ? { ...rest, [active.id]: v } : rest));
  };

  // 雙標的策略: K 線圖只標示目前這檔的交易
  const chartTrades = useMemo(() => {
    if (!active?.pair) return backtest.result?.trades ?? null;
    const trades = report.result?.trades;
    if (!trades) return null;
    const sym = data?.symbol?.toUpperCase();
    return trades.filter((t) => t.symbol?.toUpperCase() === sym);
  }, [backtest.result, report.result, active?.pair, data?.symbol]);
  // 雙標的策略: 旁邊並排另一檔的 K 線 (例如用 QQQ 判斷、買賣 SOXL), 指標與主圖相同
  const chartPeers = useRef(new Set<ChartPeer>());
  const companion = useMemo((): { data: CandleResponse | null; trades: Trade[] | null } | null => {
    if (comparing) return { data: compare.data, trades: compareTest.result?.trades ?? null };
    const pairData = shown.data;
    if (!shown.strategy?.pair || !pairData?.a || !pairData.b) return null;
    const { symbolA, symbolB } = shown.strategy.pair;
    const main = data?.symbol?.toUpperCase();
    const [other, sym] = main === symbolA.toUpperCase() ? [pairData.b, symbolB] : [pairData.a, symbolA];
    const trades = report.result?.trades.filter((t) => t.symbol?.toUpperCase() === sym.toUpperCase()) ?? null;
    return { data: other, trades };
  }, [shown.strategy, shown.data, data?.symbol, report.result, comparing, compare.data, compareTest.result]);
  // 圖上標記 <-> 交易明細: 指到時標出那一列, 點一下打開明細. 回測結果一變, 點選就失效
  const [hoverTrade, setHoverTrade] = useState<{ no: number | null; side: Side }>({ no: null, side: 'main' });
  const [pick, setPick] = useState<{ no: number; nonce: number; result: unknown } | null>(null);
  const pickTrade = pick && pick.result === report.result ? pick : null;
  const chartSide = (on: Side): Side => (comparing ? on : side); // 兩組標的時, 兩張圖都屬於目前看的那一組
  const clickTrade = (no: number, at: Side) => {
    const on = chartSide(at);
    setReportSide(on);
    setPick({ no, nonce: Date.now(), result: on === 'compare' ? compareTest.result : backtest.result });
  };
  const chartFocus = focus && (!focus.symbol || focus.symbol.toUpperCase() === data?.symbol?.toUpperCase()) ? focus : null;
  // 並排兩檔、時間軸各自獨立時, 只捲動那筆交易所在的圖
  const focusOn = (on: Side) => (comparing && !linkCharts && chartFocus?.side !== on ? null : chartFocus);

  const updateStrategy = useCallback((st: Strategy) => setDrafts((d) => ({ ...d, [st.id]: st })), []);
  const dropDraft = (id: string) => setDrafts(({ [id]: _, ...rest }) => rest);
  /** 條件不合理時擋下儲存並說明原因 */
  const rejected = () => {
    if (blocked) alert(`沒有儲存，因為買賣條件不合理：\n\n${issues.filter((x) => x.level === 'error').map((x) => '• ' + x.message).join('\n')}\n\n請先修正再儲存。`);
    return blocked;
  };
  const commitDraft = () => {
    if (!active) return;
    setStrategies((list) => list.map((x) => (x.id === active.id ? active : x)));
    dropDraft(active.id);
  };
  const saveStrategy = () => void (rejected() || commitDraft());
  const discardChanges = () => {
    if (saved && confirm(`要放棄「${saved.name}」還沒儲存的修改，回到上次儲存的內容嗎？`)) dropDraft(saved.id);
  };
  const newNameFor = active && saved && active.name === saved.name ? `${saved.name} (修改版)` : active?.name ?? '';
  /** 修改存成新策略, 原本的策略維持上次儲存的內容 */
  const saveAsNew = () => {
    if (!active || rejected()) return;
    const name = prompt('新策略的名稱', newNameFor)?.trim();
    if (name) commitAs(name);
  };
  const commitAs = (name: string) => {
    if (!active || !saved) return null;
    const st: Strategy = { ...structuredClone(active), id: uid(), name };
    setStrategies((list) => [...list, st]);
    setGroups((g) => (g[saved.id] ? { ...g, [st.id]: g[saved.id] } : g));
    dropDraft(saved.id);
    setActiveId(st.id);
    return st;
  };
  /**
   * 離開目前策略前先確認: 有未儲存的修改就跳出詢問, 選完才執行 go. go 收到的是處理後的目前策略
   * (儲存 = 改過的, 另存 = 新策略, 不儲存 = 原本的).
   */
  const [leaving, setLeaving] = useState<{ closing?: boolean; go(current: Strategy | null): void } | null>(null);
  const activeDirty = !!saved && dirtyIds.has(saved.id);
  const guard = (go: (current: Strategy | null) => void) => (activeDirty ? setLeaving({ go }) : go(active));
  const leave = (current: Strategy | null) => {
    setLeaving(null);
    leaving?.go(current);
  };
  const hasUnsaved = dirtyIds.size > 0;
  useEffect(() => {
    if (!hasUnsaved) return;
    // 瀏覽器規定關閉時只能跳它自己的「要離開嗎」視窗, 按鈕不能自訂; 使用者選擇留下時, 再用我們的視窗問要不要儲存
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      setLeaving({ closing: true, go: () => {} });
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasUnsaved]);

  // ---------- 匯出 / 匯入 ----------
  const strategiesRef = useRef(strategies);
  strategiesRef.current = strategies;
  const importStrategies = useCallback((incoming: Strategy[]) => {
    const r = mergeStrategies(strategiesRef.current, incoming);
    if (r.added.length) {
      strategiesRef.current = r.list;
      setStrategies(r.list);
      setActiveId(r.added[0].id);
    }
    return r;
  }, []);
  const importFiles = useCallback(
    async (files: File[]) => {
      const incoming: Strategy[] = [];
      const errors: string[] = [];
      for (const f of files) {
        try {
          const r = parseStrategyFile(await f.text());
          incoming.push(...r.strategies);
          errors.push(...r.errors.map((e) => `無法匯入 ${f.name}: ${e}`));
        } catch (e) {
          errors.push(`無法匯入 ${f.name}: ${(e as Error).message}`);
        }
      }
      const { added, skipped } = importStrategies(incoming);
      setNotice([
        ...(added.length ? [`已匯入 ${added.length} 個策略: ${added.map((x) => x.name).join('、')}`] : []),
        ...flawed(added),
        ...(skipped.length ? [`略過 ${skipped.length} 個 (清單裡已有相同內容): ${skipped.join('、')}`] : []),
        ...errors,
      ]);
    },
    [importStrategies]
  );
  // 開啟時讀 strategies 資料夾裡的策略檔. 每份內容只加入一次, 之後刪掉或修改都不會再被加回來
  useEffect(() => {
    const ctrl = new AbortController();
    fetchSharedStrategies(ctrl.signal)
      .then((files) => {
        if (ctrl.signal.aborted) return;
        const seen = new Set(load<string[]>('pf.sharedSeen', []));
        const fresh: Strategy[] = [];
        const errors: string[] = [];
        for (const f of files) {
          try {
            if (f.error) throw new Error(f.error);
            const r = parseStrategyFile(f.text ?? '');
            fresh.push(...r.strategies.filter((x) => !seen.has(x.name + contentKey(x))));
            errors.push(...r.errors.map((e) => `strategies 資料夾的 ${f.file}: ${e}`));
          } catch (e) {
            errors.push(`strategies 資料夾的 ${f.file}: ${(e as Error).message}`);
          }
        }
        const { added } = importStrategies(fresh);
        if (fresh.length) save('pf.sharedSeen', [...seen, ...fresh.map((x) => x.name + contentKey(x))]);
        const lines = [...(added.length ? [`已從 strategies 資料夾加入 ${added.length} 個策略: ${added.map((x) => x.name).join('、')}`] : []), ...flawed(added), ...errors];
        if (lines.length) setNotice(lines);
      })
      .catch(() => {
        /* 讀不到資料夾不影響使用 */
      });
    return () => ctrl.abort();
  }, [importStrategies]);
  const guardedImport = (files: File[]) => guard(() => void importFiles(files));
  const importRef = useRef(guardedImport);
  importRef.current = guardedImport;
  // 把策略檔拖進視窗任何位置
  useEffect(() => {
    const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDropping(true);
    };
    const leave = (e: DragEvent) => !e.relatedTarget && setDropping(false);
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDropping(false);
      importRef.current([...e.dataTransfer!.files]);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, []);
  const downloadStrategies = (list: Strategy[]) => {
    const url = URL.createObjectURL(new Blob([exportStrategies(list)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = exportFileName(list);
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    setExporting(false);
  };

  const addStrategy = () => {
    const st = newStrategy();
    setStrategies((list) => [...list, st]);
    setActiveId(st.id);
  };
  const duplicateStrategy = (from: Strategy | null) => {
    if (!from) return;
    const st: Strategy = { ...structuredClone(from), id: uid(), name: from.name + ' (複製)' };
    setStrategies((list) => [...list, st]);
    setActiveId(st.id);
  };
  const deleteStrategy = () => {
    if (!active || !confirm(`確定刪除策略「${active.name}」？`)) return;
    const rest = strategies.filter((x) => x.id !== active.id);
    setStrategies(rest);
    dropDraft(active.id);
    setActiveId(rest[0]?.id ?? null);
  };
  const restoreBuiltins = () => {
    const missing = missingBuiltins(strategies);
    if (!missing.length) return alert('內建策略都在清單裡, 沒有需要還原的');
    if (!confirm(`要加回以下 ${missing.length} 個內建策略嗎？\n\n${missing.map((x) => '• ' + x.name).join('\n')}`)) return;
    guard(() => {
      setStrategies((list) => [...list, ...missing]);
      setActiveId(missing[0].id);
    });
  };
  const cleanupList = () => {
    // 有未儲存修改的策略不整理, 免得剛加了條件但還沒儲存的策略被當成空的刪掉
    const { keep: kept, removed } = cleanupStrategies(strategies.filter((x) => !dirtyIds.has(x.id)));
    const keep = strategies.filter((x) => dirtyIds.has(x.id) || kept.includes(x));
    if (!removed.length) return alert('清單裡沒有空策略或重複的策略');
    if (!confirm(`要刪除以下 ${removed.length} 個策略嗎？\n\n${removed.map((x) => `• ${x.name} (${x.reason})`).join('\n')}`)) return;
    setStrategies(keep);
    if (!keep.some((x) => x.id === activeId)) setActiveId(keep[0]?.id ?? null);
  };
  const addStrategyIndicatorsToChart = () => {
    if (following) return updateView(() => EMPTY_VIEW);
    setIndicators((list) => {
      const next = [...list];
      for (const x of usedIndicators) {
        const exists = next.some((y) => y.defId === x.defId && Object.keys(x.params).every((k) => y.params[k] === x.params[k]));
        if (!exists) next.push(createInstance(x.defId, next, x.params));
      }
      return next;
    });
  };

  useEffect(() => save('pf.symbol', symbol), [symbol]);
  useEffect(() => save('pf.tf', tf), [tf]);
  useEffect(() => save('pf.indicators', indicators), [indicators]);
  useEffect(() => save('pf.palette', paletteKey), [paletteKey]);
  useEffect(() => save('pf.adjusted', adjusted), [adjusted]);
  useEffect(() => save('pf.extended', extended), [extended]);
  useEffect(() => save('pf.timeMode', timeMode), [timeMode]);
  const localTz = localZoneName();

  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    setError(null);
    fetchCandles(symbol, tf, adjusted, extended && intradayTf, ctrl.signal)
      .then((d) => {
        if (d.candles.length === 0) throw new Error('沒有資料');
        setData(d);
        document.title = `${d.symbol} · PoorFolio`;
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(loadError(symbol, e));
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [symbol, tf, adjusted, extended && intradayTf]); // eslint-disable-line react-hooks/exhaustive-deps

  const addIndicator = (defId: string) => {
    if (following) updateView((v) => ({ ...v, extra: [...v.extra, createInstance(defId, chartIndicators)] }));
    else setIndicators((list) => [...list, createInstance(defId, list)]);
  };
  const removeIndicator = (uid: string) => {
    if (following) updateView((v) => removeFromView(v, uid));
    else setIndicators((list) => list.filter((x) => x.uid !== uid));
  };
  const toggleIndicator = (uid: string) => {
    if (following) updateView((v) => toggleInView(v, uid, !chartIndicators.find((x) => x.uid === uid)?.hidden));
    else setIndicators((list) => list.map((x) => (x.uid === uid ? { ...x, hidden: !x.hidden } : x)));
  };
  const editingInst = chartIndicators.find((x) => x.uid === editing);

  return (
    <div className="app">
      <header className="toolbar">
        <div className="brand">PoorFolio</div>
        <SearchBox value={symbol} onSelect={selectSymbol} />
        {active?.pair ? (
          <PairBox key={active.id} value={group2} defaultA={active.pair.symbolA} onChange={selectGroup2} />
        ) : (
          <CompareBox value={comparing ? compareSymbol : ''} onChange={selectCompare} />
        )}
        <div className="divider" />
        <div className="tf-group">
          {TIMEFRAMES.map((t) => (
            <button key={t.tf} className={`tf-btn ${tf === t.tf ? 'active' : ''}`} onClick={() => setTf(t.tf)}>
              {t.label}
            </button>
          ))}
        </div>
        <div className="divider" />
        <button
          className={`tool-btn ${adjusted ? 'active' : ''}`}
          title="還原權值: 以現金股利調整歷史價格 (等同股利再投入), 回測報酬才會包含配息"
          onClick={() => setAdjusted(!adjusted)}
        >
          {adjusted ? '✓ ' : ''}還原權值
        </button>
        <button
          className={`tool-btn ${extended && intradayTf ? 'active' : ''}`}
          disabled={!intradayTf}
          title={intradayTf ? '顯示盤前盤後 (美股 04:00–09:30 / 16:00–20:00, 灰色背景); Yahoo 不提供盤前盤後成交量' : '盤前盤後只適用 60分 / 5分 (日線以上只含一般盤)'}
          onClick={() => setExtended(!extended)}
        >
          {extended && intradayTf ? '✓ ' : ''}盤前盤後
        </button>
        {intradayTf && data?.timezone && data.timezone !== localTz && (
          <button
            className="tool-btn"
            title={`K 棒以開始時間標示. 目前顯示${timeMode === 'local' ? `本機時間 (${localTz})` : `交易所時間 (${data.timezone})`}; 按一下切換`}
            onClick={() => setTimeMode(timeMode === 'local' ? 'exchange' : 'local')}
          >
            時區: {timeMode === 'local' ? '本機' : '交易所'}
          </button>
        )}
        <DropdownMenu
          label={<><span className="fx">ƒx</span> 指標</>}
          title="新增指標，或選擇圖上要顯示哪些指標"
          groups={[
            [{ label: '新增指標…', onClick: () => setPickerOpen(true) }],
            [
              { label: `${followStrategy ? '✓ ' : ''}只顯示策略用到的指標`, title: '換策略時，圖上的指標會自動跟著換；取消後回到你自己選的指標', onClick: () => setFollowStrategy(!followStrategy) },
              followStrategy
                ? { label: '還原成策略的指標', title: '清掉你在圖上另外增減的指標', disabled: !active, onClick: addStrategyIndicatorsToChart }
                : { label: '加入策略用到的指標', title: '把策略用到的指標加到 K 線圖', disabled: !active, onClick: addStrategyIndicatorsToChart },
            ],
          ]}
        />
        <button className={`tool-btn ${showMarkers ? 'active' : ''}`} title="在 K 線圖上標出策略的買賣點" onClick={() => setShowMarkers(!showMarkers)}>
          {showMarkers ? '✓ ' : ''}顯示買賣點
        </button>
        <button
          className={`tool-btn ${boxZoom ? 'active' : ''}`}
          title={boxZoom ? '現在拖曳滑鼠會畫框放大；再按一下改回拖曳移動圖表' : '開啟後，在 K 線圖上拖曳滑鼠畫框，就會放大那段時間 (不開啟也可以按住 Shift 再拖曳)'}
          onClick={() => setBoxZoom(!boxZoom)}
        >
          {boxZoom ? '✓ ' : ''}框選放大
        </button>
        {companion && (
          <button
            className={`tool-btn ${linkCharts ? 'active' : ''}`}
            title={linkCharts ? '框選、移動、縮放時，兩張圖一起動；按一下改成各動各的' : '兩張圖各動各的；按一下改成一起動'}
            onClick={() => setLinkCharts(!linkCharts)}
          >
            {linkCharts ? '✓ ' : ''}兩圖同步
          </button>
        )}
        <div className="spacer" />
        {data && <div className="symbol-name" title={data.name}>{data.name} <span className="muted">{data.currency}</span></div>}
        <button className="tool-btn" title="切換漲跌顏色" onClick={() => setPaletteKey((k) => (k === 'tw' ? 'us' : 'tw'))}>
          {paletteKey === 'tw' ? '紅漲綠跌' : '綠漲紅跌'}
        </button>
      </header>

      <main className="app-main">
        <div className="chart-area">
        <div className="chart-cell">
        <Chart
          peers={chartPeers}
          boxZoom={boxZoom}
          linked={linkCharts}
          legendOpen={legendOpen}
          onLegendOpen={setLegendOpen}
          data={data}
          indicators={chartIndicators}
          palette={PALETTES[paletteKey]}
          onEdit={setEditing}
          onRemove={removeIndicator}
          onToggle={toggleIndicator}
          trades={showMarkers ? chartTrades : null}
          focus={focusOn('main')}
          onTradeHover={(no) => setHoverTrade({ no, side: chartSide('main') })}
          onTradeClick={(no) => clickTrade(no, 'main')}
          timeMode={timeMode}
        />
        {loading && <div className="overlay-msg">載入中…</div>}
        {error && !loading && <div className="overlay-msg error">{error}</div>}
        {outsider && !loading && !error && (
          <div className="chart-note">
            {symbol} 不在這個策略裡，所以沒有買賣點。下方是 {targetText(outsider, symbol)} 的績效
            <button className="link-btn" onClick={() => setSymbol(holdSymbol(outsider, symbol))}>回到 {holdSymbol(outsider, symbol)}</button>
          </div>
        )}
        </div>
        {companion && (
          <div className="chart-cell">
            <Chart
              peers={chartPeers}
              boxZoom={boxZoom}
              linked={linkCharts}
              legendOpen={legendOpen}
              onLegendOpen={setLegendOpen}
              data={companion.data}
              indicators={chartIndicators}
              palette={PALETTES[paletteKey]}
              onEdit={setEditing}
              onRemove={removeIndicator}
              onToggle={toggleIndicator}
              trades={showMarkers ? companion.trades : null}
              focus={focusOn('compare')}
              onTradeHover={(no) => setHoverTrade({ no, side: chartSide('compare') })}
              onTradeClick={(no) => clickTrade(no, 'compare')}
              timeMode={timeMode}
            />
            {comparing && compare.loading && <div className="overlay-msg">載入中…</div>}
            {comparing && compare.error && <div className="overlay-msg error">{compare.error}</div>}
          </div>
        )}
        {shown.data?.error && (
          <div className="chart-cell">
            <div className="overlay-msg error">{shown.data.error}</div>
          </div>
        )}
        </div>
        <StrategyPanel
          strategies={strategies}
          activeId={active?.id ?? null}
          result={report.result}
          error={report.error}
          sides={
            comparing || (active?.pair && group2)
              ? ([
                  ['main', active?.pair ? targetText(active, symbol) : data?.symbol ?? symbol, backtest],
                  ['compare', strategy2 ? targetText(strategy2, symbol) : compare.data?.symbol ?? compareSymbol, compareTest],
                ] as const).map(([key, label, t]) => ({
                  label,
                  pct: t.result?.stats.netProfitPct ?? null,
                  on: side === key,
                  onClick: () => setReportSide(key),
                }))
              : null
          }
          palette={PALETTES[paletteKey]}
          intraday={tf === '60m' || tf === '5m'}
          timezone={(comparing && side === 'compare' ? compare.data : data)?.timezone}
          timeMode={timeMode}
          height={panelHeight}
          onHeight={setPanelHeight}
          onSelect={(id) => id !== active?.id && guard(() => setActiveId(id))}
          onChange={updateStrategy}
          draft={active}
          reported={shown.strategy}
          reportedSymbol={(comparing && side === 'compare' ? compare.data?.symbol : data?.symbol) ?? symbol}
          issues={issues}
          dirtyIds={dirtyIds}
          onSave={saveStrategy}
          onSaveAs={saveAsNew}
          onDiscard={discardChanges}
          onExport={() => setExporting(true)}
          onImport={guardedImport}
          notice={notice}
          onNoticeClose={() => setNotice(null)}
          onNew={() => guard(addStrategy)}
          onDuplicate={() => guard(duplicateStrategy)}
          onDelete={deleteStrategy}
          onRestore={restoreBuiltins}
          onCleanup={cleanupList}
          chartSymbol={data?.symbol ?? symbol}
          hoverTrade={hoverTrade.side === side ? hoverTrade.no : null}
          pickTrade={pickTrade}
          onJump={(time, sym) => {
            setShowMarkers(true);
            if (sym && sym.toUpperCase() !== data?.symbol?.toUpperCase()) setSymbol(sym);
            setFocus({ time, nonce: Date.now(), symbol: sym, side });
          }}
        />
      </main>

      {leaving && activeDirty && saved && (
        <UnsavedDialog
          name={saved.name}
          suggestedName={newNameFor}
          closing={!!leaving.closing}
          errors={issues.filter((x) => x.level === 'error')}
          onSave={() => {
            commitDraft();
            leave(active);
          }}
          onSaveAs={(name) => leave(commitAs(name))}
          onDiscard={() => {
            dropDraft(saved.id);
            leave(saved);
          }}
          onCancel={() => setLeaving(null)}
        />
      )}
      {dropping && <div className="drop-overlay">放開滑鼠即可匯入策略檔</div>}
      {exporting && (
        <ExportDialog strategies={strategies} activeId={active?.id ?? null} dirtyIds={dirtyIds} onExport={downloadStrategies} onClose={() => setExporting(false)} />
      )}
      {pickerOpen && <IndicatorPicker current={chartIndicators} onAdd={addIndicator} onClose={() => setPickerOpen(false)} />}
      {editingInst && (
        <IndicatorSettings
          inst={editingInst}
          onClose={() => setEditing(null)}
          onSave={(inst) => {
            if (following) updateView((v) => editInView(v, editingInst, inst));
            else setIndicators((list) => list.map((x) => (x.uid === inst.uid ? inst : x)));
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}
