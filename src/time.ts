// K 棒時間的顯示方式.
// 資料裡的 time 是「交易所當地時間」(秒, 以 UTC 欄位表示; 例如美股 09:30 開盤就是 09:30).
// 'exchange' = 直接顯示交易所時間; 'local' = 換算成這台電腦的時區 (例如 thinkorswim 設台北時間時, 美股 09:30 顯示 22:30).

export type TimeMode = 'exchange' | 'local';

export interface TimeParts {
  y: number;
  mo: number; // 0–11
  day: number;
  hm: string; // 'HH:MM'
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string | undefined) {
  const key = tz ?? '';
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
    formatters.set(key, f);
  }
  return f;
}

/** UTC 秒 → 指定時區 (undefined = 本機) 的年月日時分 */
function zoneParts(utc: number, tz?: string): TimeParts & { h: number; mi: number } {
  const p = Object.fromEntries(formatter(tz).formatToParts(new Date(utc * 1000)).map((x) => [x.type, x.value]));
  const h = +p.hour, mi = +p.minute;
  return { y: +p.year, mo: +p.month - 1, day: +p.day, h, mi, hm: `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}` };
}

/** 交易所當地時間 → 真正的 UTC 秒 (考慮日光節約) */
export function exchangeToUtc(t: number, tz: string): number {
  const offsetAt = (u: number) => {
    const p = zoneParts(u, tz);
    return Date.UTC(p.y, p.mo, p.day, p.h, p.mi) / 1000 - Math.floor(u / 60) * 60;
  };
  let u = t - offsetAt(t);
  u = t - offsetAt(u); // 第二次修正: 日光節約切換附近第一次猜測可能差一小時
  return u;
}

/** 依顯示方式取得時間各欄位 */
export function displayParts(t: number, tz: string | undefined, mode: TimeMode, localTz?: string): TimeParts {
  if (mode === 'local' && tz) {
    const p = zoneParts(exchangeToUtc(t, tz), localTz);
    return { y: p.y, mo: p.mo, day: p.day, hm: p.hm };
  }
  const d = new Date(t * 1000);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), day: d.getUTCDate(), hm: d.toISOString().slice(11, 16) };
}

/** 'YYYY-MM-DD HH:MM' (盤中) 或 'YYYY-MM-DD' */
export function fmtDisplayTime(t: number, intraday: boolean, tz: string | undefined, mode: TimeMode) {
  const p = displayParts(t, tz, intraday ? mode : 'exchange');
  const date = `${p.y}-${String(p.mo + 1).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
  return intraday ? `${date} ${p.hm}` : date;
}

export const localZoneName = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
