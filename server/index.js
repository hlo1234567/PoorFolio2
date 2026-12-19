import express from 'express';
import { buildDaily, buildIntraday, isTaiwan, parseChart } from './data.js';

const app = express();
const PORT = process.env.API_PORT || 3001;
const YF = 'https://query1.finance.yahoo.com';
const HEADERS = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' };

// 日/週/月線一律抓完整日線再自行合成, 才能統一修正除權調整錯誤 (見 server/data.js)
// 注意: range=max 會被 Yahoo 自動降頻, 因此用 period1/period2 取全部歷史
// 盤中 Yahoo 限制: 5m 最多 60 天, 60m 最多 730 天
const INTRADAY = { '60m': { interval: '60m', range: '730d' }, '5m': { interval: '5m', range: '60d' } };
const TFS = ['1M', '1W', '1D', '60m', '5m'];

async function yf(path) {
  const res = await fetch(YF + path, { headers: HEADERS });
  if (!res.ok) throw new Error(`Yahoo ${res.status}: ${await res.text().catch(() => '')}`.slice(0, 300));
  return res.json();
}

app.get('/api/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) return res.json([]);
  try {
    const data = await yf(`/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=10&newsCount=0&listsCount=0`);
    const results = (data.quotes || [])
      .filter((x) => x.symbol && ['EQUITY', 'ETF', 'INDEX', 'MUTUALFUND', 'CRYPTOCURRENCY', 'FUTURE', 'CURRENCY'].includes(x.quoteType))
      .map((x) => ({
        symbol: x.symbol,
        name: x.longname || x.shortname || x.symbol,
        exchange: x.exchDisp || x.exchange,
        type: x.typeDisp || x.quoteType,
      }));
    res.json(results);
  } catch (e) {
    res.status(502).json({ error: String(e.message || e) });
  }
});

async function chart(symbol, query, prePost = false) {
  const data = await yf(`/v8/finance/chart/${encodeURIComponent(symbol)}?${query}&includePrePost=${prePost}&events=div,splits`);
  const result = data.chart?.result?.[0];
  if (!result) {
    const err = new Error(data.chart?.error?.description || 'No data');
    err.status = 404;
    throw err;
  }
  return result;
}

app.get('/api/candles', async (req, res) => {
  const symbol = String(req.query.symbol || '').trim();
  const tf = TFS.includes(req.query.tf) ? req.query.tf : '1D';
  const adjust = req.query.adjust === '1';
  const ext = req.query.ext === '1'; // 盤前盤後 (僅盤中週期; 日線以上本來就只有一般盤)
  if (!symbol) return res.status(400).json({ error: 'symbol required' });
  try {
    let meta, built, notice;
    // 美股一般盤: 依 thinkorswim 規則用 5 分 (含盤前盤後) 合成, 60 分再接上更早的 Yahoo 60 分一般盤
    let rthDone = false;
    if (INTRADAY[tf] && !ext && !isTaiwan(symbol)) {
      const [five, older, daily] = await Promise.all([
        chart(symbol, `interval=5m&range=${INTRADAY['5m'].range}`, true),
        tf === '60m' ? chart(symbol, `interval=60m&range=${INTRADAY['60m'].range}`) : null,
        adjust ? chart(symbol, `interval=1d&range=${tf === '5m' ? '3mo' : '3y'}`) : null,
      ]);
      const m = five.meta;
      if (m.exchangeTimezoneName === 'America/New_York' && ['EQUITY', 'ETF'].includes(m.instrumentType)) {
        meta = m;
        built = buildIntraday(parseChart(five, { intraday: true }), daily && parseChart(daily), {
          adjust,
          symbol,
          tf,
          rth: true,
          older: older && parseChart(older, { intraday: true }),
        });
        rthDone = true;
      }
    }
    if (rthDone) {
      // 已處理
    } else if (INTRADAY[tf]) {
      // 60 分 + 盤前盤後: 用 5 分線合成整點對齊的 60 分 K (Yahoo 的 60 分盤前 K 棒錯開半小時), 只有約 60 天
      const clockHours = tf === '60m' && ext;
      const { interval, range } = clockHours ? INTRADAY['5m'] : INTRADAY[tf];
      if (clockHours) notice = '盤前盤後的 60 分線由 5 分線合成並對齊整點 (與 thinkorswim 相同), Yahoo 只提供最近約 60 天; 關閉盤前盤後可看約 2 年';
      const [intra, daily] = await Promise.all([
        chart(symbol, `interval=${interval}&range=${range}`, ext),
        adjust ? chart(symbol, `interval=1d&range=${tf === '5m' ? '3mo' : '3y'}`) : null,
      ]);
      meta = intra.meta;
      built = buildIntraday(parseChart(intra, { intraday: true }), daily && parseChart(daily), { adjust, ext, symbol, tf, clockHours });
    } else {
      const raw = await chart(symbol, `interval=1d&period1=0&period2=${Math.floor(Date.now() / 1000)}`);
      meta = raw.meta;
      built = buildDaily(parseChart(raw), symbol, { tf, adjust });
    }
    res.json({
      symbol: meta.symbol,
      name: meta.longName || meta.shortName || meta.symbol,
      currency: meta.currency,
      exchange: meta.fullExchangeName || meta.exchangeName,
      timezone: meta.exchangeTimezoneName,
      tf,
      adjusted: adjust,
      extended: !!INTRADAY[tf] && ext,
      candles: built.candles,
      repairs: built.repairs,
      anomalies: built.anomalies,
      notice,
    });
  } catch (e) {
    res.status(e.status || 502).json({ error: String(e.message || e) });
  }
});

app.listen(PORT, () => console.log(`API listening on http://localhost:${PORT}`));
