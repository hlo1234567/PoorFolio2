import { useEffect, useRef, useState } from 'react';
import { searchSymbols, type SymbolInfo } from '../api';

interface Props {
  value: string;
  onSelect(symbol: string): void;
}

export default function SearchBox({ value, onSelect }: Props) {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<SymbolInfo[]>([]);
  const [active, setActive] = useState(0);
  const [loading, setLoading] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const q = text.trim();
    if (!q) { setResults([]); return; }
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const r = await searchSymbols(q, ctrl.signal);
        setResults(r);
        setActive(0);
      } catch {
        if (!ctrl.signal.aborted) setResults([]);
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    }, 250);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [text]);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  const choose = (symbol: string) => {
    onSelect(symbol.toUpperCase());
    setText('');
    setOpen(false);
    (document.activeElement as HTMLElement)?.blur();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, results.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === 'Enter') {
      if (results[active]) choose(results[active].symbol);
      else if (text.trim()) choose(text.trim());
    } else if (e.key === 'Escape') setOpen(false);
  };

  return (
    <div className="search" ref={wrapRef}>
      <span className="search-icon">⌕</span>
      <input
        value={open ? text : value}
        placeholder="搜尋股票代號，例如 2330、AAPL"
        onFocus={() => { setOpen(true); setText(''); }}
        onChange={(e) => { setText(e.target.value); setOpen(true); }}
        onKeyDown={onKey}
        spellCheck={false}
      />
      {open && text.trim() && (
        <div className="search-dropdown">
          {loading && results.length === 0 && <div className="search-empty">搜尋中…</div>}
          {!loading && results.length === 0 && <div className="search-empty">找不到結果，按 Enter 直接開啟「{text.trim().toUpperCase()}」</div>}
          {results.map((r, i) => (
            <div
              key={r.symbol}
              className={`search-item ${i === active ? 'active' : ''}`}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => { e.preventDefault(); choose(r.symbol); }}
            >
              <span className="si-symbol">{r.symbol}</span>
              <span className="si-name">{r.name}</span>
              <span className="si-meta">{r.type} · {r.exchange}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
