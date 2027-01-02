/** 畫面上「回測標的」的說明 */
import { describe, expect, it } from 'vitest';
import { missingBuiltins, newStrategy } from '../src/strategy/presets';
import { holdSymbol, targetText } from '../src/strategy/roles';

const builtin = (name: string) => missingBuiltins([]).find((s) => s.name === name)!;

describe('回測標的', () => {
  it('單一股票的策略用圖上那一檔', () => {
    expect(targetText(newStrategy(), 'NVDA')).toBe('NVDA');
    expect(holdSymbol(newStrategy(), 'NVDA')).toBe('NVDA');
  });
  it('QQQ 只看訊號時, 標的與買進持有都是 SOXL', () => {
    const s = builtin('QQQ 三日新低 + 空手時順勢 SOXL');
    expect(targetText(s, 'NVDA')).toBe('SOXL (看 QQQ 訊號)');
    expect(holdSymbol(s, 'NVDA')).toBe('SOXL');
  });
  it('兩檔都買賣時兩檔都列出, 買進持有用 A', () => {
    const s = builtin('60分 SOXL SMA10/100 反手 SOXS');
    expect(targetText(s, 'NVDA')).toBe('SOXL / SOXS');
    expect(holdSymbol(s, 'NVDA')).toBe('SOXL');
  });
});
