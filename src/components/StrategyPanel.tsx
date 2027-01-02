import { useEffect, useRef, useState } from 'react';
import type { BacktestResult } from '../strategy/engine';
import type { LogicIssue } from '../strategy/logic';
import type { Strategy } from '../strategy/types';
import { holdSymbol, targetText } from '../strategy/roles';
import type { TimeMode } from '../time';
import { fmtSigned, LampBar, Summary, TradeList, WaveBar } from './BacktestReport';
import type { Palette } from './Chart';
import StrategyEditor from './StrategyEditor';
import DropdownMenu from './DropdownMenu';

type Tab = 'edit' | 'summary' | 'trades';

interface Props {
  strategies: Strategy[];
  activeId: string | null;
  result: BacktestResult | null;
  error: string | null;
  sides: { label: string; pct: number | null; on: boolean; onClick(): void }[] | null; // 並排兩檔時, 切換報表看哪一檔
  palette: Palette;
  intraday: boolean;
  timezone?: string;
  timeMode: TimeMode;
  height: number;
  onHeight(h: number): void;
  onSelect(id: string): void;
  onChange(s: Strategy): void;
  draft: Strategy | null; // 目前策略 (含還沒儲存的修改)
  reported: Strategy | null; // 報表對應的策略 (看比較的那一組時, A / B 代號不同)
  reportedSymbol: string; // 單一股票的策略: 報表是哪一檔的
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
        <DropdownMenu
          label="策略選單"
          title="新增、複製、刪除、匯出匯入策略"
          groups={[
            [
              { label: '儲存', title: !dirty ? '沒有需要儲存的修改' : errors.length ? '條件不合理，修正後才能儲存' : '把修改存進這個策略', disabled: !dirty, onClick: p.onSave },
              { label: '另存新策略', title: '把修改存成另一個新策略，原本的策略不變', disabled: !dirty, onClick: p.onSaveAs },
              { label: '放棄修改', title: '回到上次儲存的內容', disabled: !dirty, onClick: p.onDiscard },
            ],
            [
              { label: '新增', title: '新增空白策略', onClick: p.onNew },
              { label: '複製', title: '複製目前策略', disabled: !active, onClick: p.onDuplicate },
              { label: '刪除', title: '刪除目前策略', disabled: !active, danger: true, onClick: p.onDelete },
            ],
            [
              { label: '匯出', title: '把策略存成檔案，給別台電腦使用', disabled: !p.strategies.length, onClick: p.onExport },
              { label: '匯入', title: '讀取別人匯出的策略檔 (也可以直接把檔案拖進畫面)', onClick: () => fileRef.current?.click() },
            ],
            [
              { label: '還原內建策略', title: '把刪掉的內建策略加回來', onClick: p.onRestore },
              { label: '整理清單', title: '刪除沒有條件的空策略和重複的策略', onClick: p.onCleanup },
            ],
          ]}
        />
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
        {dirty && (
          <button className="btn primary save-btn" title={errors.length ? '條件不合理，修正後才能儲存' : '把修改存進這個策略'} disabled={errors.length > 0} onClick={p.onSave}>儲存</button>
        )}
        <div className="divider" />
        <div className="tabs">
          <button className={tab === 'edit' ? 'on' : ''} onClick={() => { setTab('edit'); setCollapsed(false); }}>策略設定</button>
          <button className={tab === 'summary' ? 'on' : ''} onClick={() => { setTab('summary'); setCollapsed(false); }}>績效摘要</button>
          <button className={tab === 'trades' ? 'on' : ''} onClick={() => { setTab('trades'); setCollapsed(false); }}>
            交易明細{p.result ? ` (${p.result.trades.length})` : ''}
          </button>
        </div>
        <span className="spacer" />
        <button className="icon-btn" title={collapsed ? '展開' : '收合'} onClick={() => setCollapsed(!collapsed)}>{collapsed ? '▴' : '▾'}</button>
      </div>

      {active && (
        <div className="result-bar">
          <span className="muted">回測標的</span>
          {p.sides ? (
            <span className="seg" title="同一個策略在兩邊的淨利；按一下切換要看哪一邊">
              {p.sides.map((x, i) => (
                <button key={i} className={x.on ? 'on' : ''} onClick={x.onClick}>
                  {x.label} {x.pct == null ? '—' : `${x.pct >= 0 ? '+' : ''}${x.pct.toFixed(1)}%`}
                </button>
              ))}
            </span>
          ) : (
            <b title={active.pair ? '這個策略買賣的股票，在策略設定裡改' : '這個策略會套用在圖上的股票；在上方搜尋換股票，就會改測那一檔'}>{targetText(active, p.reportedSymbol)}</b>
          )}
          {s && (
            <span className="quick-stats">
              淨利 <b style={{ color: s.netProfit >= 0 ? p.palette.up : p.palette.down }}>{fmtSigned(s.netProfit)} ({s.netProfitPct >= 0 ? '+' : ''}{s.netProfitPct.toFixed(2)}%)</b>
              <span className="qs-gap" />勝率 <b>{s.closedTrades ? s.winRate.toFixed(1) + '%' : '—'}</b>
              <span className="qs-gap" /><span title="只看賣出後的資金，不含持股中的帳面虧損">最大回撤 (已實現)</span> <b style={{ color: p.palette.down }}>{s.maxDrawdownRealizedPct.toFixed(2)}%</b>
            </span>
          )}
          <span className="spacer" />
          <span className="period" title="回測期間。空白 = 不限。截止時還沒賣的股票，以當天收盤價計算 (持有中)">
            <span className="muted">回測期間</span>
            <input type="date" className="text" aria-label="回測起始日" value={active.startDate ?? ''} onChange={(e) => p.onChange({ ...active, startDate: e.target.value || null })} />
            <span className="muted">～</span>
            <input type="date" className="text" aria-label="回測截止日" value={active.endDate ?? ''} min={active.startDate ?? undefined} onChange={(e) => p.onChange({ ...active, endDate: e.target.value || null })} />
          </span>
        </div>
      )}
      {p.issues.length > 0 && (
        <div className={`logic-bar ${errors.length ? 'error' : ''}`} role="alert">
          <b>{errors.length ? '⛔ 條件不合理，不能儲存，也不會回測' : '⚠ 條件可能不是你要的'}</b>
          {p.issues.map((x, i) => <div key={i}>{x.level === 'error' ? '•' : '⚠'} {x.message}</div>)}
        </div>
      )}
      {p.reported && p.result?.lamp && <LampBar now={p.result.lamp} strategy={p.reported} />}
      {p.reported && p.result?.wave && <WaveBar now={p.result.wave} strategy={p.reported} />}
      {p.notice && (
        <div className="notice">
          <div>{p.notice.map((x, i) => <div key={i}>{x}</div>)}</div>
          <button className="icon-btn" title="關閉" onClick={p.onNoticeClose}>✕</button>
        </div>
      )}
      {!collapsed && (
        <div className="panel-body">
          {!active && <div className="muted empty-rule">按「策略選單」→「新增」建立第一個策略</div>}
          {active && tab === 'edit' && <StrategyEditor strategy={active} issues={p.issues} onChange={p.onChange} chartSymbol={p.chartSymbol} />}
          {active && tab !== 'edit' && p.error && <div className="warn">⚠ {p.error}</div>}
          {active && tab === 'summary' && p.result && <Summary result={p.result} palette={p.palette} hold={holdSymbol(p.reported ?? active, p.reportedSymbol)} />}
          {active && tab === 'trades' && p.result && <TradeList result={p.result} palette={p.palette} intraday={p.intraday} timezone={p.timezone} timeMode={p.timeMode} hoverNo={p.hoverTrade} pick={p.pickTrade} onSelect={p.onJump} />}
        </div>
      )}
    </div>
  );
}
