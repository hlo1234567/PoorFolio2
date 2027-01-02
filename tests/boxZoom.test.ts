/** K 線圖框選放大 */
import { describe, expect, it } from 'vitest';
import { barsInBox, barsInTime } from '../src/boxZoom';

const bars = (...t: number[]) => t.map((time) => ({ time }));

describe('框選放大', () => {
  it('只取中心在框內的 K 棒, 往左往右拖都一樣', () => {
    expect(barsInBox(2.4, 7.6, 100)).toEqual([3, 7]);
    expect(barsInBox(7.6, 2.4, 100)).toEqual([3, 7]);
  });
  it('框到資料外面時只算有 K 棒的部分', () => {
    expect(barsInBox(-20, 5, 100)).toEqual([0, 5]);
    expect(barsInBox(95, 130, 100)).toEqual([95, 99]);
  });
  it('不到兩根就不放大', () => {
    expect(barsInBox(3.2, 4.1, 100)).toBeNull();
    expect(barsInBox(110, 120, 100)).toBeNull();
    expect(barsInBox(0, 5, 0)).toBeNull();
  });
  it('另一檔股票用日期對齊', () => {
    expect(barsInTime(bars(10, 20, 30, 40, 50), 20, 40)).toEqual([1, 3]);
    expect(barsInTime(bars(10, 20, 35, 50), 15, 40)).toEqual([1, 2]); // 缺日
    expect(barsInTime(bars(100, 110), 20, 40)).toBeNull(); // 那時還沒上市
    expect(barsInTime(bars(10, 20), 30, 40)).toBeNull();
  });
});
