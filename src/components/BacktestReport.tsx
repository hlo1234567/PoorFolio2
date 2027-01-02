import { useEffect, useRef } from 'react';
import { AreaSeries, ColorType, LineSeries, PriceScaleMode, createChart, type IChartApi, type UTCTimestamp } from 'lightweight-charts';
import { tradeLedger, type BacktestResult, type LampColor, type LampNow, type Trade, type WaveNow } from '../strategy/engine';
import type { Strategy } from '../strategy/types';
import type { Palette } from './Chart';
import { fmtDisplayTime, type TimeMode } from '../time';

export const fmtMoney = (v: number) => Math.round(v).toLocaleString('en-US');
export const fmtSigned = (v: number) => (v > 0 ? '+' : '') + fmtMoney(v);
const fmtPct = (v: number | null, signed = true) => (v == null || !isFinite(v) ? '—' : (signed && v > 0 ? '+' : '') + v.toFixed(2) + '%');
const fmtNum = (v: number | null, d = 2) => (v == null || !isFinite(v) ? '—' : v.toFixed(d));
const fmtP = (v: number) => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: v < 1 ? 4 : 2 });

export function fmtTime(t: number, intraday: boolean, tz?: string, mode: TimeMode = 'exchange') {
  return fmtDisplayTime(t, intraday, tz, mode);
}

function EquityChart({ result, palette }: { result: BacktestResult; palette: Palette }) {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);

  useEffect(() => {
    const chart = createChart(ref.current!, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: '#131722' }, textColor: '#b2b5be', attributionLogo: false, panes: { separatorColor: '#2a2e39' } },
      grid: { vertLines: { visible: false }, horzLines: { color: '#1e222d' } },
      rightPriceScale: { borderColor: '#2a2e39', mode: PriceScaleMode.Logarithmic }, // 長期回測用對數刻度才看得出策略與持有的差異
      timeScale: { borderColor: '#2a2e39', minBarSpacing: 0.001, fixLeftEdge: true, fixRightEdge: true },
      handleScroll: false,
      handleScale: false,
    });
    chartRef.current = chart;
    return () => { chart.remove(); chartRef.current = null; };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    for (const s of chart.panes().flatMap((p) => p.getSeries())) chart.removeSeries(s);
    const eq = result.equity;
    const t = (x: number) => x as UTCTimestamp;
    const fmt = { type: 'custom' as const, formatter: (v: number) => fmtMoney(v), minMove: 1 };

    const bh = chart.addSeries(LineSeries, { color: '#787b86', lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false, priceFormat: fmt, title: '買進持有' });
    bh.setData(eq.map((e) => ({ time: t(e.time), value: e.buyHold })));
    const strat = chart.addSeries(AreaSeries, {
      lineColor: '#2962ff',
      topColor: 'rgba(41,98,255,0.35)',
      bottomColor: 'rgba(41,98,255,0.02)',
      lineWidth: 2,
      priceLineVisible: false,
      priceFormat: fmt,
      title: '策略總資產',
    });
    strat.setData(eq.map((e) => ({ time: t(e.time), value: e.equity })));

    // 副圖: 回撤 %
    let peak = -Infinity;
    const dd = chart.addSeries(
      AreaSeries,
      {
        lineColor: palette.down,
        topColor: 'rgba(0,0,0,0)',
        bottomColor: palette.down + '66',
        lineWidth: 1,
        invertFilledArea: true,
        priceLineVisible: false,
        priceFormat: { type: 'custom', formatter: (v: number) => v.toFixed(1) + '%', minMove: 0.01 },
        title: '回撤',
      },
      1
    );
    dd.setData(eq.map((e) => { peak = Math.max(peak, e.equity); return { time: t(e.time), value: peak > 0 ? ((e.equity - peak) / peak) * 100 : 0 }; }));
    chart.panes()[0]?.setStretchFactor(3);
    chart.panes()[1]?.setStretchFactor(1);
    chart.priceScale('right', 1).applyOptions({ mode: PriceScaleMode.Normal });
    chart.timeScale().fitContent();
  }, [result, palette]);

  return <div ref={ref} className="equity-chart" />;
}

function Stat({ label, value, tone, sub }: { label: string; value: string; tone?: 'up' | 'down' | null; sub?: string }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className={`stat-value ${tone ?? ''}`}>{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

const LAMP: Record<LampColor, { icon: string; name: string }> = { green: { icon: '🟢', name: '綠燈' }, yellow: { icon: '🟡', name: '黃燈' }, red: { icon: '🔴', name: '紅燈' } };

/** 目前燈號與該怎麼做 */
export function LampBar({ now, strategy: s }: { now: LampNow; strategy: Strategy }) {
  const lamp = s.pair?.lamp;
  if (!lamp) return null;
  const { icon, name } = LAMP[now.color];
  const a = s.pair!.symbolA;
  const size = s.sizing.mode === 'percent' ? `每次用 ${Math.min(s.sizing.value, 100)}% 資金` : '用設定的資金';
  const act = now.color === 'red' ? '不買進，有持股就賣出、留現金' : now.color === 'yellow' ? (lamp.yellowPct > 0 ? `買進訊號出現時，每次用 ${lamp.yellowPct}% 資金` : '不買進') : `買進訊號出現時，${size}`;
  return (
    <div className={`lamp-bar ${now.color}`}>
      <b>{icon} {name}</b>
      <span>{act}</span>
      <span className="muted">
        {fmtTime(now.time, false)} {a} 收盤 {fmtP(now.close)}　MA{lamp.fast} {now.fast == null ? '—' : fmtP(now.fast)}　MA{lamp.slow} {now.slow == null ? '—' : fmtP(now.slow)}
      </span>
    </div>
  );
}

/** 大波段部位目前該持有還是空手, 以及下一個關鍵價位 */
export function WaveBar({ now, strategy: s }: { now: WaveNow; strategy: Strategy }) {
  const w = s.pair?.wave;
  if (!w) return null;
  const { symbolA: a, symbolB: b } = s.pair!;
  const price = now.level == null ? '' : fmtP(now.level);
  const act = {
    hold: `目前用 ${w.pct}% 資金長抱 ${b}，收盤跌破 ${price} 就賣出`,
    wait: `已賣出，等 ${b} 收盤到 ${price} 以上 (創 ${w.reentry} 根 K 棒新高) 才買回`,
    red: '紅燈，目前不持有',
    off: `目前不持有，因為 ${a} 收盤價沒有高於 ${w.lookback} 根 K 棒之前`,
  }[now.state];
  return (
    <div className={`lamp-bar ${now.state === 'hold' ? 'green' : ''}`}>
      <b title={`主要買賣之外，另外撥一部分資金長抱 ${b}；規則在策略設定裡`}>🌊 大波段</b>
      <span>{act}</span>
    </div>
  );
}

export function Summary({ result, palette, hold }: { result: BacktestResult; palette: Palette; hold: string }) {
  const s = result.stats;
  const tone = (v: number) => (v > 0 ? 'up' : v < 0 ? 'down' : null);
  return (
    <div className="summary" style={{ '--up': palette.up, '--down': palette.down } as React.CSSProperties}>
      {result.warnings.length > 0 && <div className="warn">⚠ {result.warnings.join('；')}</div>}
      <div className="stat-grid">
        <Stat label="淨利" value={fmtSigned(s.netProfit)} tone={tone(s.netProfit)} sub={fmtPct(s.netProfitPct)} />
        <Stat label="期末總資產" value={fmtMoney(s.finalEquity)} sub={`初始 ${fmtMoney(s.initialCapital)}`} />
        <Stat label={`買進持有 ${hold}`} value={fmtPct(s.buyHoldPct)} tone={tone(s.buyHoldPct)} sub={`策略 ${s.netProfitPct >= s.buyHoldPct ? '勝過' : '落後'}買進持有 ${hold}`} />
        <Stat label="年化報酬" value={fmtPct(s.cagr)} tone={s.cagr == null ? null : tone(s.cagr)} />
        <Stat label="最大回撤 (已實現)" value={fmtPct(-s.maxDrawdownRealizedPct)} tone={s.maxDrawdownRealizedPct > 0 ? 'down' : null} sub={`${fmtMoney(-s.maxDrawdownRealized)}，只看平倉後的資金`} />
        <Stat label="最大回撤 (含未實現)" value={fmtPct(-s.maxDrawdownPct)} tone={s.maxDrawdownPct > 0 ? 'down' : null} sub={`${fmtMoney(-s.maxDrawdown)}，持股以每日收盤價計`} />
        <Stat label="交易次數" value={String(s.totalTrades)} sub={`勝 ${s.winners} / 敗 ${s.losers}${s.totalTrades > s.closedTrades ? ' / 持有中 1' : ''}`} />
        <Stat label="勝率" value={s.closedTrades ? s.winRate.toFixed(1) + '%' : '—'} />
        <Stat label="獲利因子" value={fmtNum(s.profitFactor)} sub="總獲利 ÷ 總虧損" />
        <Stat label="平均每筆" value={fmtSigned(s.avgTrade)} tone={tone(s.avgTrade)} sub={fmtPct(s.avgTradePct)} />
        <Stat label="賺賠比" value={fmtNum(s.payoffRatio)} sub={`均賺 ${fmtMoney(s.avgWin)} / 均賠 ${fmtMoney(s.avgLoss)}`} />
        <Stat label="最大單筆獲利 / 虧損" value={`${fmtSigned(s.largestWin)} / ${fmtSigned(s.largestLoss)}`} />
        <Stat label="最大連續虧損" value={`${s.maxConsecLosses} 筆`} />
        <Stat label="平均持有" value={`${s.avgBars.toFixed(1)} 根 K 棒`} sub={`持有時間占 ${s.exposurePct.toFixed(1)}%`} />
        <Stat label="總交易成本" value={fmtMoney(s.totalCosts)} sub="手續費 + 交易稅" />
      </div>
      <EquityChart result={result} palette={palette} />
    </div>
  );
}

/** 大波段交易的顏色 (圖上標記與交易明細共用), 避開漲跌色與均線的顏色 */
export const WAVE_COLOR = '#e879f9';

export const REASON: Record<Trade['exitReason'], string> = { signal: '訊號', stopLoss: '停損', takeProfit: '停利', eod: '收盤平倉', open: '持有中', trail: '高點回落', switch: '讓位給主訊號', red: '紅燈' };

export function TradeList({ result, palette, intraday, timezone, timeMode = 'exchange', hoverNo = null, pick = null, onSelect }: { result: BacktestResult; palette: Palette; intraday: boolean; timezone?: string; timeMode?: TimeMode; hoverNo?: number | null; pick?: { no: number; nonce: number } | null; onSelect(time: number, symbol?: string): void }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const markNo = hoverNo ?? pick?.no ?? null; // 圖上指到的優先, 其次是點過的
  useEffect(() => {
    const wrap = wrapRef.current;
    const row = markNo == null ? null : wrap?.querySelector<HTMLElement>(`tr[data-no="${markNo}"]`);
    if (wrap && row) wrap.scrollTop = row.offsetTop - (wrap.clientHeight - row.offsetHeight) / 2;
  }, [markNo, pick?.nonce]);
  // 放空的第一腳是賣出, 有放空交易時不能寫成買進 / 賣出
  const [buy, sell] = result.trades.some((t) => t.side === 'short') ? ['進場', '出場'] : ['買進', '賣出'];
  const showSymbol = result.trades.some((t) => t.symbol);
  const color = (v: number) => (v > 0 ? palette.up : v < 0 ? palette.down : undefined);
  const { initialCapital } = result.stats;
  const ledger = tradeLedger(result.trades, initialCapital);
  const rows = result.trades.map((t) => ({ t, cum: ledger.get(t.no)! }));
  if (rows.length === 0) return <div className="muted empty-rule">此區間沒有任何交易</div>;
  return (
    <div className="trade-table-wrap" ref={wrapRef}>
      <table className="trade-table">
        <thead>
          <tr>
            <th>#</th>{showSymbol && <th>股票</th>}<th>方向</th><th>{buy}時間</th><th>{buy}價</th><th>{sell}時間</th><th>{sell}價</th><th>原因</th>
            <th>股數</th><th>損益</th><th>報酬率</th><th title={`起始資金 ${fmtMoney(initialCapital)}，加上到這筆為止的所有損益 (已扣手續費與稅)`}>累計資產</th><th title="累計資產比起始資金多 (或少) 了百分之幾">累計報酬率</th><th>最大浮盈</th><th>最大浮虧</th><th>K 棒數</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice().reverse().map(({ t, cum }) => (
            <tr key={t.no} data-no={t.no} onClick={() => onSelect(t.entryTime, t.symbol)} className={`${t.exitReason === 'open' ? 'open-trade' : ''} ${t.no === markNo ? 'marked' : ''}`}>
              <td>{t.no}</td>
              {showSymbol && <td>{t.symbol}</td>}
              <td style={t.wave ? { color: WAVE_COLOR, fontWeight: 600 } : undefined} title={t.lamp && `買進訊號當天是${LAMP[t.lamp].name}`}>{t.wave ? '波段' : t.trend ? '順勢' : t.side === 'long' ? '多' : '空'}{t.lamp && ` ${LAMP[t.lamp].icon}`}</td>
              <td>{fmtTime(t.entryTime, intraday, timezone, timeMode)}</td>
              <td>{fmtP(t.entryPrice)}</td>
              <td>{t.exitTime == null ? '—' : fmtTime(t.exitTime, intraday, timezone, timeMode)}</td>
              <td>{fmtP(t.exitPrice)}</td>
              <td>{REASON[t.exitReason]}</td>
              <td>{t.shares.toLocaleString()}</td>
              <td style={{ color: color(t.pnl) }}>{fmtSigned(t.pnl)}</td>
              <td style={{ color: color(t.pnl) }}>{fmtPct(t.pnlPct)}</td>
              <td style={{ color: color(cum.pct) }}>{fmtMoney(cum.assets)}</td>
              <td style={{ color: color(cum.pct) }}>{fmtPct(cum.pct)}</td>
              <td>{fmtSigned(t.runUp)}</td>
              <td>{fmtSigned(t.drawdown)}</td>
              <td>{t.bars}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
