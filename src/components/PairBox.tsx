import { useState } from 'react';
import SymbolInput from './SymbolInput';

export interface PairSymbols { a: string; b: string }

/** 雙標的策略的第二組標的: 平常是「＋ 比較」按鈕, 標的 A 先帶入第一組的, 選好標的 B 才生效 */
export default function PairBox({ value, defaultA, onChange }: { value: PairSymbols | null; defaultA: string; onChange(v: PairSymbols | null): void }) {
  const [draftA, setDraftA] = useState<string | null>(null); // 不是 null = 正在新增
  if (!value && draftA == null)
    return (
      <button className="tool-btn" title="把同一個策略也套用到另一組股票 (各自獨立回測)，用下方的按鈕切換看哪一組" onClick={() => setDraftA(defaultA)}>
        ＋ 比較
      </button>
    );
  const a = value?.a ?? draftA ?? '';
  return (
    <div
      className="compare-box"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDraftA(null);
      }}
    >
      <span className="muted">比較 A</span>
      <SymbolInput value={a} onChange={(v) => (value ? onChange({ ...value, a: v }) : setDraftA(v))} />
      <span className="muted">B</span>
      <SymbolInput
        value={value?.b ?? ''}
        autoFocus={!value}
        onChange={(b) => {
          setDraftA(null);
          onChange({ a, b });
        }}
      />
      <button className="icon-btn" title={value ? '不比較了' : '取消'} onClick={() => (value ? onChange(null) : setDraftA(null))}>✕</button>
    </div>
  );
}
