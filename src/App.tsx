import { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchCandles, type CandleResponse, type Timeframe } from './api';
import Chart, { type Palette } from './components/Chart';
import SearchBox from './components/SearchBox';
import { IndicatorPicker, IndicatorSettings } from './components/IndicatorDialogs';
import StrategyPanel from './components/StrategyPanel';
import { createInstance, type IndicatorInstance } from './indicators';
import { runBacktest, type BacktestResult, type Trade } from './strategy/engine';
import { runPairBacktest } from './strategy/pair';
import { localZoneName, type TimeMode } from './time';
import { cleanupStrategies, markSeeded, missingBuiltins, newStrategy, newestSeedId, presetStrategies, seedStrategies, uid } from './strategy/presets';
import type { Operand, Strategy } from './strategy/types';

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
  const active = strategies.find((x) => x.id === activeId) ?? strategies[0] ?? null;

  useEffect(() => save('pf.strategies', strategies), [strategies]);
  // 同時開好幾個分頁時, 每個分頁記憶體裡各有一份策略清單, 存檔時會互相覆蓋 (舊分頁把別的分頁新增的策略蓋掉).
  // 收到其他分頁寫入的通知就改用最新的清單, 之後的存檔才不會蓋掉別人的修改.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (!e.newValue) return;
      try {
        if (e.key === 'pf.strategies') setStrategies(JSON.parse(e.newValue));
        else if (e.key === 'pf.indicators') setIndicators(JSON.parse(e.newValue));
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
  }, [active, data, pairData, pairKey]);

  // 雙標的策略: K 線圖只標示目前這檔的交易
  const chartTrades = useMemo(() => {
    const trades = backtest.result?.trades;
    if (!trades || !active?.pair) return trades ?? null;
    const sym = data?.symbol?.toUpperCase();
    return trades.filter((t) => t.symbol?.toUpperCase() === sym);
  }, [backtest.result, active?.pair, data?.symbol]);
  const chartFocus = focus && (!focus.symbol || focus.symbol.toUpperCase() === data?.symbol?.toUpperCase()) ? focus : null;

  const updateStrategy = useCallback((st: Strategy) => setStrategies((list) => list.map((x) => (x.id === st.id ? st : x))), []);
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
    const { keep, removed } = cleanupStrategies(strategies);
    if (!removed.length) return alert('清單裡沒有空策略或重複的策略');
    if (!confirm(`要刪除以下 ${removed.length} 個策略嗎？\n\n${removed.map((x) => `• ${x.name} (${x.reason})`).join('\n')}`)) return;
    setStrategies(keep);
    if (!keep.some((x) => x.id === activeId)) setActiveId(keep[0]?.id ?? null);
  };
  const addStrategyIndicatorsToChart = () => {
    if (!active) return;
    const ops: Operand[] = [...active.entry.conditions, ...active.exit.conditions].flatMap((c) => [c.left, c.right]);
    setIndicators((list) => {
      const next = [...list];
      for (const o of ops) {
        if (o.kind !== 'indicator') continue;
        const exists = next.some((x) => x.defId === o.defId && JSON.stringify(x.params) === JSON.stringify(o.params));
        if (!exists) next.push(createInstance(o.defId, next, o.params));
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

  const addIndicator = useCallback((defId: string) => setIndicators((list) => [...list, createInstance(defId, list)]), []);
  const removeIndicator = useCallback((uid: string) => setIndicators((list) => list.filter((x) => x.uid !== uid)), []);
  const toggleIndicator = useCallback(
    (uid: string) => setIndicators((list) => list.map((x) => (x.uid === uid ? { ...x, hidden: !x.hidden } : x))),
    []
  );
  const editingInst = indicators.find((x) => x.uid === editing);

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
        <Chart
          data={data}
          indicators={indicators}
          palette={PALETTES[paletteKey]}
          onEdit={setEditing}
          onRemove={removeIndicator}
          onToggle={toggleIndicator}
          trades={showMarkers ? chartTrades : null}
          focus={chartFocus}
          timeMode={timeMode}
        />
        {loading && <div className="overlay-msg">載入中…</div>}
        {error && !loading && <div className="overlay-msg error">{error}</div>}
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
          onNew={addStrategy}
          onDuplicate={duplicateStrategy}
          onDelete={deleteStrategy}
          onRestore={restoreBuiltins}
          onCleanup={cleanupList}
          onEnabled={setShowMarkers}
          onAddToChart={addStrategyIndicatorsToChart}
          chartSymbol={data?.symbol ?? symbol}
          onJump={(time, sym) => {
            setShowMarkers(true);
            if (sym && sym.toUpperCase() !== data?.symbol?.toUpperCase()) setSymbol(sym);
            setFocus({ time, nonce: Date.now(), symbol: sym });
          }}
        />
      </main>

      {pickerOpen && <IndicatorPicker current={indicators} onAdd={addIndicator} onClose={() => setPickerOpen(false)} />}
      {editingInst && (
        <IndicatorSettings
          inst={editingInst}
          onClose={() => setEditing(null)}
          onSave={(inst) => {
            setIndicators((list) => list.map((x) => (x.uid === inst.uid ? inst : x)));
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}
