import { useEffect, useRef, useState } from 'react';
import { SymbolResults, useSymbolSearch } from './SymbolResults';

interface Props {
  value: string;
  onSelect(symbol: string): void;
}

export default function SearchBox({ value, onSelect }: Props) {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const search = useSymbolSearch(text);
  const wrapRef = useRef<HTMLDivElement>(null);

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
    if (e.nativeEvent.isComposing || search.move(e)) return;
    if (e.key === 'Enter') {
      if (search.q) choose(search.pick());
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
          <SymbolResults search={search} emptyHint="直接開啟" onChoose={choose} />
        </div>
      )}
    </div>
  );
}
