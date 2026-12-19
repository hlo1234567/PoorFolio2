import { useRef, useState } from 'react';
import type { BacktestResult } from '../strategy/engine';
import type { Strategy } from '../strategy/types';
import type { TimeMode } from '../time';
import { fmtSigned, Summary, TradeList } from './BacktestReport';
import type { Palette } from './Chart';
import StrategyEditor from './StrategyEditor';

type Tab = 'edit' | 'summary' | 'trades';

interface Props {
  strategies: Strategy[];
  activeId: string | null;
  enabled: boolean;
  result: BacktestResult | null;
  error: string | null;
  palette: Palette;
  intraday: boolean;
  timezone?: string;
  timeMode: TimeMode;
  height: number;
  onHeight(h: number): void;
  onSelect(id: string): void;
  onChange(s: Strategy): void;
  onNew(): void;
  onDuplicate(): void;
  onDelete(): void;
  onRestore(): void;
  onCleanup(): void;
  onEnabled(v: boolean): void;
  onAddToChart(): void;
  onJump(time: number, symbol?: string): void;
  chartSymbol: string;
}

export default function StrategyPanel(p: Props) {
  const [tab, setTab] = useState<Tab>('edit');
  const [collapsed, setCollapsed] = useState(false);
  const active = p.strategies.find((s) => s.id === p.activeId) ?? null;
  const dragRef = useRef<{ y: number; h: number } | null>(null);

  const startDrag = (e: React.MouseEvent) => {
    dragRef.current = { y: e.clientY, h: p.height };
    const move = (ev: MouseEvent) => {
      if (!dragRef.current) return;
      const h = dragRef.current.h + (dragRef.current.y - ev.clientY);
      p.onHeight(Math.min(Math.max(h, 160), window.innerHeight - 200));
    };
    const up = () => {
      dragRef.current = null;
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const s = p.result?.stats;

  return (
    <div className="strategy-panel" style={{ height: collapsed ? 'auto' : p.height }}>
      {!collapsed && <div className="drag-handle" onMouseDown={startDrag} />}
      <div className="panel-bar">
        <span className="panel-title">策略回測</span>
        <select className="strategy-select" value={p.activeId ?? ''} onChange={(e) => p.onSelect(e.target.value)}>
          {p.strategies.map((x) => (
            <option key={x.id} value={x.id}>{x.name || '(未命名)'}</option>
          ))}
        </select>
        <button className="tool-btn" title="新增空白策略" onClick={p.onNew}>＋ 新增</button>
        <button className="tool-btn" title="複製目前策略" onClick={p.onDuplicate} disabled={!active}>複製</button>
        <button className="tool-btn" title="刪除目前策略" onClick={p.onDelete} disabled={!active}>刪除</button>
        <button className="tool-btn" title="把刪掉的內建策略加回來" onClick={p.onRestore}>還原內建策略</button>
        <button className="tool-btn" title="刪除沒有條件的空策略和重複的策略" onClick={p.onCleanup}>整理清單</button>
        <button className="tool-btn" title="把策略用到的指標加到 K 線圖" onClick={p.onAddToChart} disabled={!active}>指標加到圖表</button>
        <label className="toggle" title="在 K 線圖上顯示買賣點">
          <input type="checkbox" checked={p.enabled} onChange={(e) => p.onEnabled(e.target.checked)} />
          圖上標記
        </label>
        <div className="divider" />
        <div className="tabs">
          <button className={tab === 'edit' ? 'on' : ''} onClick={() => { setTab('edit'); setCollapsed(false); }}>策略設定</button>
          <button className={tab === 'summary' ? 'on' : ''} onClick={() => { setTab('summary'); setCollapsed(false); }}>績效摘要</button>
          <button className={tab === 'trades' ? 'on' : ''} onClick={() => { setTab('trades'); setCollapsed(false); }}>
            交易明細{p.result ? ` (${p.result.trades.length})` : ''}
          </button>
        </div>
        <span className="spacer" />
        {s && (
          <span className="quick-stats">
            淨利 <b style={{ color: s.netProfit >= 0 ? p.palette.up : p.palette.down }}>{fmtSigned(s.netProfit)} ({s.netProfitPct >= 0 ? '+' : ''}{s.netProfitPct.toFixed(2)}%)</b>
            <span className="qs-gap" />勝率 <b>{s.closedTrades ? s.winRate.toFixed(1) + '%' : '—'}</b>
            <span className="qs-gap" />最大回撤 <b style={{ color: p.palette.down }}>{s.maxDrawdownRealizedPct.toFixed(2)}%</b>
          </span>
        )}
        <button className="icon-btn" title={collapsed ? '展開' : '收合'} onClick={() => setCollapsed(!collapsed)}>{collapsed ? '▴' : '▾'}</button>
      </div>

      {!collapsed && (
        <div className="panel-body">
          {!active && <div className="muted empty-rule">按「＋ 新增」建立第一個策略</div>}
          {active && tab === 'edit' && <StrategyEditor strategy={active} onChange={p.onChange} chartSymbol={p.chartSymbol} />}
          {active && tab !== 'edit' && p.error && <div className="warn">⚠ {p.error}</div>}
          {active && tab === 'summary' && p.result && <Summary result={p.result} palette={p.palette} />}
          {active && tab === 'trades' && p.result && <TradeList result={p.result} palette={p.palette} intraday={p.intraday} timezone={p.timezone} timeMode={p.timeMode} onSelect={p.onJump} />}
        </div>
      )}
    </div>
  );
}
