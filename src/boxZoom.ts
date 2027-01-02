/** 框選的兩端對應到哪幾根 K 棒 (含頭尾, 限制在資料範圍內). 不到兩根就不放大, 回傳 null */
export function barsInBox(from: number, to: number, count: number): [number, number] | null {
  const a = Math.max(0, Math.ceil(Math.min(from, to)));
  const b = Math.min(count - 1, Math.floor(Math.max(from, to)));
  return b - a >= 1 ? [a, b] : null;
}

/** 某段日期在另一檔股票裡是哪幾根 K 棒. 兩檔的歷史長度不同, 只能用日期對 */
export function barsInTime(candles: { time: number }[], from: number, to: number): [number, number] | null {
  const a = candles.findIndex((c) => c.time >= from);
  if (a < 0) return null;
  let b = a - 1;
  while (b + 1 < candles.length && candles[b + 1].time <= to) b++;
  return b >= a ? [a, b] : null;
}
