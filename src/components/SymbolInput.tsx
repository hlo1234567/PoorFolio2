import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { SymbolResults, useSymbolSearch } from './SymbolResults';

/** 策略的股票代號欄位, 打字時列出符合的股票. 選取、按 Enter 或離開欄位才套用 (避免每打一個字就重抓資料) */
export default function SymbolInput({ value, onChange, autoFocus }: { value: string; onChange(v: string): void; autoFocus?: boolean }) {
  const [text, setText] = useState(value);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<React.CSSProperties>({});
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const search = useSymbolSearch(open ? text : '');
  const shown = open && !!text.trim();
  useEffect(() => setText(value), [value]);

  // 策略面板在畫面底部又會捲動, 所以固定在視窗上, 下方放不下就往上開
  useLayoutEffect(() => {
    if (!shown) return;
    const place = () => {
      const b = inputRef.current!.getBoundingClientRect();
      const below = window.innerHeight - b.bottom - 12;
      const above = b.top - 12;
      const down = below >= 300 || below >= above;
      const width = Math.min(520, window.innerWidth - 16);
      setPos({
        width,
        left: Math.max(8, Math.min(b.left, window.innerWidth - width - 8)),
        maxHeight: Math.min(420, down ? below : above),
        ...(down ? { top: b.bottom + 4 } : { bottom: window.innerHeight - b.top + 4 }),
      });
    };
    const onScroll = (e: Event) => {
      if (!listRef.current?.contains(e.target as Node)) setOpen(false);
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [shown]);

  const commit = (symbol: string) => {
    const v = symbol.trim().toUpperCase();
    setOpen(false);
    setText(value); // 套用成功時 value 會變, 上面的 effect 會跟著更新; 被拒絕時就停在原本的代號
    if (v && v !== value) onChange(v);
  };

  return (
    <>
      <input
        ref={inputRef}
        className="text symbol-input"
        value={text}
        placeholder="代號, 例如 SOXL"
        spellCheck={false}
        autoComplete="off"
        autoFocus={autoFocus}
        onFocus={(e) => e.target.select()}
        onChange={(e) => { setText(e.target.value); setOpen(true); }}
        onBlur={() => commit(text)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') commit(shown ? search.pick() : text);
          else if (e.key === 'Escape') { setOpen(false); setText(value); }
          else if (shown) search.move(e);
        }}
      />
      {shown && (
        <div ref={listRef} className="search-dropdown floating" style={pos} onMouseDown={(e) => e.preventDefault()}>
          <SymbolResults search={search} emptyHint="直接使用" onChoose={commit} />
        </div>
      )}
    </>
  );
}
