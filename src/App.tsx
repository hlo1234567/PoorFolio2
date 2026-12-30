import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchCandles, fetchSharedStrategies, type CandleResponse, type Timeframe } from './api';
import Chart, { type ChartPeer, type Palette } from './components/Chart';
import SearchBox from './components/SearchBox';
import { IndicatorPicker, IndicatorSettings } from './components/IndicatorDialogs';
import ExportDialog from './components/ExportDialog';
import StrategyPanel from './components/StrategyPanel';
import { createInstance, type IndicatorInstance } from './indicators';
import { runBacktest, type BacktestResult, type Trade } from './strategy/engine';
import { EMPTY_VIEW, applyView, editInView, removeFromView, strategyIndicators, toggleInView, type StrategyView } from './strategy/chartIndicators';
import { runPairBacktest } from './strategy/pair';
import { checkStrategy } from './strategy/logic';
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

/** 匯入的策略裡, 條件不合理的要說清楚 (照樣加入清單才能修, 但修好之前不會回測) */
const flawed = (list: Strategy[]) =>
  list.flatMap((s) => {
    const n = checkStrategy(s).filter((x) => x.level === 'error').length;
    return n ? [`⛔「${s.name}」有 ${n} 個不合理的條件，修正之前不會回測`] : [];
  });

export default function App() {
  const [symbol, setSymbol] = useState<string>(() => load('pf.symbol', '2330.TW'));
  const [tf, setTf] = useState<Timeframe>(() => load('pf.tf', '1D'));
  const [indicators, setIndicators] = useState<IndicatorInstance[]>(() => load('pf.indicators', defaultIndicators()));
  const [adjusted, setAdjusted] = useState<boolean>(() => load('pf.adjusted', false));
  const [extended, setExtended] = useState<boolean>(() => load('pf.extended', false));
  // 盤中 K 棒時間 (以開始時間標示): 'local' = 本機時區 (thinkorswim 設台北時間時與它一致), 'exchange' = 交易所時間 (美東)
  const [timeMode, setTimeMode] = useState<TimeMode>(() => load('pf.timeMode', 'local'));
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
  const [focus, setFocus] = useState<{ time: number; nonce: number; symbol?: string } | null>(null);
  // 編輯中的內容先放在 drafts (畫面與回測都用它), 按「儲存」才寫回 strategies; 切換策略時各自保留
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

  // ---------- 雙標的策略: 兩檔都用目前圖表的週期 / 還原權值 / 盤前盤後設定另外載入 ----------
  const pairKey = active?.pair ? [active.pair.symbolA, active.pair.symbolB, tf, adjusted, extended && intradayTf].join('|') : null;
  const [pairData, setPairData] = useState<{ key: string; a?: CandleResponse; b?: CandleResponse; error?: string } | null>(null);
  useEffect(() => {
    if (!pairKey || !active?.pair) return setPairData(null);
    const { symbolA, symbolB } = active.pair;
    if (!symbolA || !symbolB) return setPairData({ key: pairKey, error: '請在策略設定填入標的 A 與標的 B 的代號' });
    const ctrl = new AbortController();
    setPairData({ key: pairKey });
    Promise.all([symbolA, symbolB].map((sym) => fetchCandles(sym, tf, adjusted, extended && intradayTf, ctrl.signal)))
      .then(([a, b]) => setPairData({ key: pairKey, a, b }))
      .catch((e) => !ctrl.signal.aborted && setPairData({ key: pairKey, error: `載入資料失敗: ${e.message}` }));
    return () => ctrl.abort();
  }, [pairKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const backtest = useMemo((): { result: BacktestResult | null; error: string | null } => {
    // 持有期間遇到資料異常日 (資料源錯價), 該筆損益可能失真
    const flagAnomalies = (result: BacktestResult, bySymbol: (t: Trade) => number[]) => {
      const affected = result.trades.filter((t) => bySymbol(t).some((x) => x > t.entryTime && x <= (t.exitTime ?? Infinity))).length;
      if (affected) result.warnings.push(`有 ${affected} 筆交易的持有期間含資料異常日 (K 線圖左上角 ⚠ 可查看), 損益可能失真`);
    };
    if (!active) return { result: null, error: null };
    if (blocked) return { result: null, error: '買賣條件不合理, 所以沒有回測。請到「策略設定」修正標示的條件' };
    try {
      if (active.pair) {
        if (!pairData || pairData.key !== pairKey) return { result: null, error: null };
        if (pairData.error) return { result: null, error: pairData.error };
        if (!pairData.a || !pairData.b) return { result: null, error: null };
        const { a, b } = pairData;
        const result = runPairBacktest(active, a.candles, b.candles);
        flagAnomalies(result, (t) => (t.symbol === active.pair!.symbolB ? b : a).anomalies.map((x) => x.time));
        return { result, error: null };
      }
      if (!data?.candles.length) return { result: null, error: null };
      const result = runBacktest(active, data.candles);
      flagAnomalies(result, () => data.anomalies.map((x) => x.time));
      return { result, error: null };
    } catch (e) {
      return { result: null, error: (e as Error).message };
    }
  }, [active, blocked, data, pairData, pairKey]);

  // 雙標的策略: K 線圖只標示目前這檔的交易
  const chartTrades = useMemo(() => {
    const trades = backtest.result?.trades;
    if (!trades || !active?.pair) return trades ?? null;
    const sym = data?.symbol?.toUpperCase();
    return trades.filter((t) => t.symbol?.toUpperCase() === sym);
  }, [backtest.result, active?.pair, data?.symbol]);
  // 雙標的策略: 旁邊並排另一檔的 K 線 (例如用 QQQ 判斷、買賣 SOXL), 指標與主圖相同
  const chartPeers = useRef(new Set<ChartPeer>());
  const companion = useMemo(() => {
    if (!active?.pair || pairData?.key !== pairKey || !pairData?.a || !pairData.b) return null;
    const { symbolA, symbolB } = active.pair;
    const main = data?.symbol?.toUpperCase();
    const [other, sym] = main === symbolA.toUpperCase() ? [pairData.b, symbolB] : [pairData.a, symbolA];
    const trades = backtest.result?.trades.filter((t) => t.symbol?.toUpperCase() === sym.toUpperCase()) ?? null;
    return { data: other, trades };
  }, [active?.pair, pairData, pairKey, data?.symbol, backtest.result]);
  // 圖上標記 <-> 交易明細: 指到時標出那一列, 點一下打開明細. 回測結果一變, 點選就失效
  const [hoverTrade, setHoverTrade] = useState<number | null>(null);
  const [pick, setPick] = useState<{ no: number; nonce: number; result: unknown } | null>(null);
  const pickTrade = pick && pick.result === backtest.result ? pick : null;
  const chartFocus = focus && (!focus.symbol || focus.symbol.toUpperCase() === data?.symbol?.toUpperCase()) ? focus : null;

  const updateStrategy = useCallback((st: Strategy) => setDrafts((d) => ({ ...d, [st.id]: st })), []);
  const dropDraft = (id: string) => setDrafts(({ [id]: _, ...rest }) => rest);
  /** 條件不合理時擋下儲存並說明原因 */
  const rejected = () => {
    if (blocked) alert(`沒有儲存，因為買賣條件不合理：\n\n${issues.filter((x) => x.level === 'error').map((x) => '• ' + x.message).join('\n')}\n\n請先修正再儲存。`);
    return blocked;
  };
  const saveStrategy = () => {
    if (!active || rejected()) return;
    setStrategies((list) => list.map((x) => (x.id === active.id ? active : x)));
    dropDraft(active.id);
  };
  const discardChanges = () => {
    if (saved && confirm(`要放棄「${saved.name}」還沒儲存的修改，回到上次儲存的內容嗎？`)) dropDraft(saved.id);
  };
  /** 修改存成新策略, 原本的策略維持上次儲存的內容 */
  const saveAsNew = () => {
    if (!active || !saved || rejected()) return;
    const name = prompt('新策略的名稱', active.name === saved.name ? `${saved.name} (修改版)` : active.name)?.trim();
    if (!name) return;
    const st: Strategy = { ...structuredClone(active), id: uid(), name };
    setStrategies((list) => [...list, st]);
    dropDraft(saved.id);
    setActiveId(st.id);
  };
  const hasUnsaved = dirtyIds.size > 0;
  useEffect(() => {
    if (!hasUnsaved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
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
      importFiles([...e.dataTransfer!.files]);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, [importFiles]);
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
  const duplicateStrategy = () => {
    if (!active) return;
    const st: Strategy = { ...structuredClone(active), id: uid(), name: active.name + ' (複製)' };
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
    setStrategies([...strategies, ...missing]);
    setActiveId(missing[0].id);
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
        if (!ctrl.signal.aborted) setError(`${symbol}: ${e.message}`);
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
        <SearchBox value={symbol} onSelect={setSymbol} />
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
        <button className="tool-btn" onClick={() => setPickerOpen(true)}>
          <span className="fx">ƒx</span> 指標
        </button>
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
          data={data}
          indicators={chartIndicators}
          palette={PALETTES[paletteKey]}
          onEdit={setEditing}
          onRemove={removeIndicator}
          onToggle={toggleIndicator}
          trades={showMarkers ? chartTrades : null}
          focus={chartFocus}
          onTradeHover={setHoverTrade}
          onTradeClick={(no) => setPick({ no, nonce: Date.now(), result: backtest.result })}
          timeMode={timeMode}
        />
        {loading && <div className="overlay-msg">載入中…</div>}
        {error && !loading && <div className="overlay-msg error">{error}</div>}
        </div>
        {companion && (
          <div className="chart-cell">
            <Chart
              peers={chartPeers}
              data={companion.data}
              indicators={chartIndicators}
              palette={PALETTES[paletteKey]}
              onEdit={setEditing}
              onRemove={removeIndicator}
              onToggle={toggleIndicator}
              trades={showMarkers ? companion.trades : null}
              focus={chartFocus}
              onTradeHover={setHoverTrade}
              onTradeClick={(no) => setPick({ no, nonce: Date.now(), result: backtest.result })}
              timeMode={timeMode}
            />
          </div>
        )}
        </div>
        <StrategyPanel
          strategies={strategies}
          activeId={active?.id ?? null}
          enabled={showMarkers}
          result={backtest.result}
          error={backtest.error}
          palette={PALETTES[paletteKey]}
          intraday={tf === '60m' || tf === '5m'}
          timezone={data?.timezone}
          timeMode={timeMode}
          height={panelHeight}
          onHeight={setPanelHeight}
          onSelect={setActiveId}
          onChange={updateStrategy}
          draft={active}
          issues={issues}
          dirtyIds={dirtyIds}
          onSave={saveStrategy}
          onSaveAs={saveAsNew}
          onDiscard={discardChanges}
          onExport={() => setExporting(true)}
          onImport={importFiles}
          notice={notice}
          onNoticeClose={() => setNotice(null)}
          onNew={addStrategy}
          onDuplicate={duplicateStrategy}
          onDelete={deleteStrategy}
          onRestore={restoreBuiltins}
          onCleanup={cleanupList}
          onEnabled={setShowMarkers}
          followStrategy={followStrategy}
          onFollowStrategy={setFollowStrategy}
          onAddToChart={addStrategyIndicatorsToChart}
          chartSymbol={data?.symbol ?? symbol}
          hoverTrade={hoverTrade}
          pickTrade={pickTrade}
          onJump={(time, sym) => {
            setShowMarkers(true);
            if (sym && sym.toUpperCase() !== data?.symbol?.toUpperCase()) setSymbol(sym);
            setFocus({ time, nonce: Date.now(), symbol: sym });
          }}
        />
      </main>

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
