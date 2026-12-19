import { describe, expect, it } from 'vitest';
import { displayParts, exchangeToUtc, fmtDisplayTime } from '../src/time';

// 資料裡的時間 = 交易所當地時間 (以 UTC 欄位表示)
const ex = (y: number, mo: number, d: number, h: number, mi = 0) => Date.UTC(y, mo - 1, d, h, mi) / 1000;
const NY = 'America/New_York';

describe('K 棒時間換算', () => {
  it('交易所時間 → UTC: 冬令 (EST, UTC-5) / 夏令 (EDT, UTC-4)', () => {
    expect(exchangeToUtc(ex(2026, 11, 25, 11, 30), NY)).toBe(Date.UTC(2026, 10, 25, 16, 30) / 1000);
    expect(exchangeToUtc(ex(2026, 7, 15, 9, 30), NY)).toBe(Date.UTC(2026, 6, 15, 13, 30) / 1000);
  });
  it('美東 11/25 11:30 那根 = 台北 11/26 00:30 (thinkorswim 設台北時間時的標示)', () => {
    expect(displayParts(ex(2026, 11, 25, 11, 30), NY, 'local', 'Asia/Taipei')).toEqual({ y: 2026, mo: 10, day: 26, hm: '00:30' });
  });
  it('美股開盤 09:30: 冬令 = 台北 22:30, 夏令 = 台北 21:30', () => {
    expect(displayParts(ex(2026, 11, 25, 9, 30), NY, 'local', 'Asia/Taipei').hm).toBe('22:30');
    expect(displayParts(ex(2026, 7, 15, 9, 30), NY, 'local', 'Asia/Taipei').hm).toBe('21:30');
  });
  it('日光節約切換當週也正確 (2026-03-09 起夏令)', () => {
    expect(displayParts(ex(2026, 3, 6, 9, 30), NY, 'local', 'Asia/Taipei').hm).toBe('22:30');
    expect(displayParts(ex(2026, 3, 9, 9, 30), NY, 'local', 'Asia/Taipei').hm).toBe('21:30');
  });
  it('交易所模式直接顯示美東時間', () => {
    expect(fmtDisplayTime(ex(2026, 11, 25, 11, 30), true, NY, 'exchange')).toBe('2026-11-25 11:30');
  });
  it('台股 (交易所也在台北) 兩種模式結果相同', () => {
    const t = ex(2026, 11, 25, 9, 0);
    expect(displayParts(t, 'Asia/Taipei', 'local', 'Asia/Taipei')).toEqual(displayParts(t, 'Asia/Taipei', 'exchange'));
  });
  it('日線以上只顯示日期, 不受時區模式影響', () => {
    expect(fmtDisplayTime(ex(2026, 11, 25, 0), false, NY, 'local')).toBe('2026-11-25');
  });
});
