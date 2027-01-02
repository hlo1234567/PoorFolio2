import { useEffect, useState } from 'react';
import { searchSymbols, type SymbolInfo } from '../api';

/** 邊打字邊搜尋股票 (上方搜尋列與策略的標的欄位共用). query 為空字串時不搜尋 */
export function useSymbolSearch(query: string) {
  const q = query.trim();
  const [found, setFound] = useState<{ q: string; list: SymbolInfo[] }>({ q: '', list: [] });
  const [active, setActive] = useState(0);

  useEffect(() => {
    if (!q) { setFound({ q: '', list: [] }); return; }
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      const list = await searchSymbols(q, ctrl.signal).catch(() => [] as SymbolInfo[]);
      if (ctrl.signal.aborted) return;
      setFound({ q, list });
      setActive(Math.max(0, list.findIndex((r) => r.symbol.toUpperCase() === q.toUpperCase()))); // 代號完全相同的優先
    }, 250);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [q]);

  const loading = found.q !== q;
  return {
    q,
    results: found.list,
    active,
    setActive,
    loading,
    /** 按 Enter 時要用的代號. 結果還是上一次打的字時不能用, 否則會選到別檔 */
    pick: () => (!loading && found.list[active]?.symbol) || q,
    /** 上下鍵移動選取, 有處理就回傳 true */
    move(e: React.KeyboardEvent) {
      const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      if (!step) return false;
      e.preventDefault();
      setActive((a) => Math.max(0, Math.min(a + step, found.list.length - 1)));
      return true;
    },
  };
}

export function SymbolResults({ search, emptyHint, onChoose }: { search: ReturnType<typeof useSymbolSearch>; emptyHint: string; onChoose(symbol: string): void }) {
  const { results, active, setActive, loading, q } = search;
  if (!results.length) return <div className="search-empty">{loading ? '搜尋中…' : `找不到結果，按 Enter ${emptyHint}「${q.toUpperCase()}」`}</div>;
  return (
    <>
      {results.map((r, i) => (
        <div
          key={r.symbol}
          ref={(el) => { if (el && i === active) el.scrollIntoView({ block: 'nearest' }); }}
          className={`search-item ${i === active ? 'active' : ''}`}
          onMouseMove={() => i !== active && setActive(i)}
          onMouseDown={(e) => { e.preventDefault(); onChoose(r.symbol); }}
        >
          <span className="si-symbol">{r.symbol}</span>
          <span className="si-name">{r.name}</span>
          <span className="si-meta">{r.type} · {r.exchange}</span>
        </div>
      ))}
    </>
  );
}
