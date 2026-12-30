import { useEffect, useRef, useState } from 'react';
import type { BacktestResult } from '../strategy/engine';
import type { LogicIssue } from '../strategy/logic';
import type { Strategy } from '../strategy/types';
import type { TimeMode } from '../time';
import { fmtSigned, LampBar, Summary, TradeList, WaveBar } from './BacktestReport';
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
  draft: Strategy | null; // 目前策略 (含還沒儲存的修改)
  issues: LogicIssue[]; // 目前策略的條件邏輯問題
  dirtyIds: Set<string>;
  onSave(): void;
  onSaveAs(): void;
  onDiscard(): void;
  onExport(): void;
  onImport(files: File[]): void;
  notice: string[] | null;
  onNoticeClose(): void;
  onNew(): void;
  onDuplicate(): void;
  onDelete(): void;
  onRestore(): void;
  onCleanup(): void;
  onEnabled(v: boolean): void;
  onAddToChart(): void;
  followStrategy: boolean; // 圖表只顯示目前策略用到的指標
  onFollowStrategy(v: boolean): void;
  onJump(time: number, symbol?: string): void;
  chartSymbol: string;
  hoverTrade: number | null; // 圖上滑鼠指到的那筆交易
  pickTrade: { no: number; nonce: number } | null; // 圖上點選的那筆交易
}

export default function StrategyPanel(p: Props) {
  const [tab, setTab] = useState<Tab>('edit');
  const [collapsed, setCollapsed] = useState(false);
  const active = p.draft;
  const dirty = !!active && p.dirtyIds.has(active.id);
  const errors = p.issues.filter((x) => x.level === 'error');
  const fileRef = useRef<HTMLInputElement>(null);
  const dragRef = useRef<{ y: number; h: number } | null>(null);

  const pickNonce = p.pickTrade?.nonce;
  useEffect(() => {
    if (pickNonce == null) return;
    setTab('trades');
    setCollapsed(false);
  }, [pickNonce]);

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
            <option key={x.id} value={x.id}>{p.dirtyIds.has(x.id) ? '● ' : ''}{x.name || '(未命名)'}</option>
          ))}
        </select>
        <button className={`tool-btn save-btn ${dirty ? 'dirty' : ''}`} title={!dirty ? '沒有需要儲存的修改' : errors.length ? '條件不合理，修正後才能儲存' : '把修改存進這個策略'} onClick={p.onSave} disabled={!dirty}>儲存</button>
        <button className="tool-btn" title="把修改存成另一個新策略，原本的策略不變" onClick={p.onSaveAs} disabled={!dirty}>另存新策略</button>
        <button className="tool-btn" title="放棄修改，回到上次儲存的內容" onClick={p.onDiscard} disabled={!dirty}>放棄修改</button>
        <div className="divider" />
        <button className="tool-btn" title="新增空白策略" onClick={p.onNew}>＋ 新增</button>
        <button className="tool-btn" title="複製目前策略" onClick={p.onDuplicate} disabled={!active}>複製</button>
        <button className="tool-btn" title="刪除目前策略" onClick={p.onDelete} disabled={!active}>刪除</button>
        <button className="tool-btn" title="把刪掉的內建策略加回來" onClick={p.onRestore}>還原內建策略</button>
        <button className="tool-btn" title="刪除沒有條件的空策略和重複的策略" onClick={p.onCleanup}>整理清單</button>
        <button className="tool-btn" title="把策略存成檔案，給別台電腦使用" onClick={p.onExport} disabled={!p.strategies.length}>匯出</button>
        <button className="tool-btn" title="讀取別人匯出的策略檔 (也可以直接把檔案拖進畫面)" onClick={() => fileRef.current?.click()}>匯入</button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          multiple
          hidden
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = ''; // 清掉才能再選同一個檔案
            if (files.length) p.onImport(files);
          }}
        />
        <label className="toggle" title="K 線圖只顯示目前策略用到的指標，換策略會自動跟著換；取消勾選就回到你自己選的指標">
          <input type="checkbox" checked={p.followStrategy} onChange={(e) => p.onFollowStrategy(e.target.checked)} />
          只顯示策略指標
        </label>
        {p.followStrategy ? (
          <button className="tool-btn" title="還原成這個策略用到的指標，清掉你在圖上另外增減的" onClick={p.onAddToChart} disabled={!active}>重設指標</button>
        ) : (
          <button className="tool-btn" title="把策略用到的指標加到 K 線圖" onClick={p.onAddToChart} disabled={!active}>指標加到圖表</button>
        )}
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

      {p.issues.length > 0 && (
        <div className={`logic-bar ${errors.length ? 'error' : ''}`} role="alert">
          <b>{errors.length ? '⛔ 條件不合理，不能儲存，也不會回測' : '⚠ 條件可能不是你要的'}</b>
          {p.issues.map((x, i) => <div key={i}>{x.level === 'error' ? '•' : '⚠'} {x.message}</div>)}
        </div>
      )}
      {active && p.result?.lamp && <LampBar now={p.result.lamp} strategy={active} />}
      {active && p.result?.wave && <WaveBar now={p.result.wave} strategy={active} />}
      {p.notice && (
        <div className="notice">
          <div>{p.notice.map((x, i) => <div key={i}>{x}</div>)}</div>
          <button className="icon-btn" title="關閉" onClick={p.onNoticeClose}>✕</button>
        </div>
      )}
      {!collapsed && (
        <div className="panel-body">
          {!active && <div className="muted empty-rule">按「＋ 新增」建立第一個策略</div>}
          {active && tab === 'edit' && <StrategyEditor strategy={active} issues={p.issues} onChange={p.onChange} chartSymbol={p.chartSymbol} />}
          {active && tab !== 'edit' && p.error && <div className="warn">⚠ {p.error}</div>}
          {active && tab === 'summary' && p.result && <Summary result={p.result} palette={p.palette} />}
          {active && tab === 'trades' && p.result && <TradeList result={p.result} palette={p.palette} intraday={p.intraday} timezone={p.timezone} timeMode={p.timeMode} hoverNo={p.hoverTrade} pick={p.pickTrade} onSelect={p.onJump} />}
        </div>
      )}
    </div>
  );
}
