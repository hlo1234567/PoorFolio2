import { useState } from 'react';
import SymbolInput from './SymbolInput';

/** 並排的第二檔股票: 平常是「＋ 比較」按鈕, 按下後輸入代號, 有代號時可以改或關掉 */
export default function CompareBox({ value, onChange }: { value: string; onChange(symbol: string): void }) {
  const [adding, setAdding] = useState(false);
  if (!value && !adding)
    return (
      <button className="tool-btn" title="把同一個策略也套用到另一檔股票，兩張圖並排比較 (各自獨立回測)" onClick={() => setAdding(true)}>
        ＋ 比較
      </button>
    );
  return (
    <div className="compare-box" onBlur={() => setAdding(false)}>
      <span className="muted">比較</span>
      <SymbolInput
        value={value}
        autoFocus={!value}
        onChange={(v) => {
          setAdding(false);
          onChange(v);
        }}
      />
      {value && <button className="icon-btn" title="不比較了" onClick={() => onChange('')}>✕</button>}
    </div>
  );
}
