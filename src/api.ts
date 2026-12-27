export type Timeframe = '1M' | '1W' | '1D' | '60m' | '5m';

export interface Candle {
  time: number; // 秒 (已換算為交易所當地時間)
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  session?: 'pre' | 'post'; // 盤前/盤後 K 棒 (一般盤不標)
}

export interface SymbolInfo {
  symbol: string;
  name: string;
  exchange: string;
  type: string;
}

export interface CandleResponse {
  symbol: string;
  name: string;
  currency: string;
  exchange: string;
  timezone?: string; // 交易所時區, 例如 America/New_York
  tf: Timeframe;
  adjusted: boolean; // 是否已還原現金股利
  extended: boolean; // 是否含盤前盤後
  notice?: string; // 資料說明 (例如資料期間受限)
  candles: Candle[];
  repairs: { time: number; split: string; before: number; after: number }[]; // 已自動修正的除權調整錯誤
  // 資料源問題: 無法解釋的異常跳動, 或 (盤中) 某天 K 棒缺漏
  anomalies: ({ time: number; change: number; kind?: undefined } | { time: number; kind: 'gap'; bars: number; expected: number })[];
}

async function get<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal });
  const body = await res.json().catch(() => ({ error: `伺服器沒有回應 (HTTP ${res.status})` }));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body as T;
}

export const searchSymbols = (q: string, signal?: AbortSignal) =>
  get<SymbolInfo[]>(`/api/search?q=${encodeURIComponent(q)}`, signal);

export const fetchCandles = (symbol: string, tf: Timeframe, adjust: boolean, ext: boolean, signal?: AbortSignal) =>
  get<CandleResponse>(`/api/candles?symbol=${encodeURIComponent(symbol)}&tf=${tf}&adjust=${adjust ? 1 : 0}&ext=${ext ? 1 : 0}`, signal);

/** strategies 資料夾裡的策略檔 (內容尚未檢查) */
export const fetchSharedStrategies = (signal?: AbortSignal) => get<{ file: string; text?: string; error?: string }[]>('/api/shared-strategies', signal);
