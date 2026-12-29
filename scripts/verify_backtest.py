"""
獨立的回測程式 (Python), 用來驗證 PoorFolio 的回測結果.
依交易規則從頭實作 (不是照抄 TypeScript), 同一份 K 線與策略設定跑出交易與績效, 再逐筆比對.

規則:
- 訊號在 K 棒收盤判斷; fillAt=nextOpen 在下一根開盤成交, fillAt=close 在當根收盤成交
- 只做多. 持有中: 先檢查停損 (最低價觸及) 再停利 (最高價觸及), 開盤就跳空越過時用開盤價
- 手續費 = max(成交金額 x 費率, 最低手續費), 買賣各一次; 交易稅只在賣出收 (同一天買賣用當沖稅率)
- 股數: 資金比例 = floor(目前資金 x 比例 / (價格 x (1+費率))); 固定金額同理; 固定股數直接用
- 權益 = 現金 + 持股市值變動 - 已付的進場手續費
"""
import json
import math
import statistics
import sys

DAY = 86400


# ---------- 指標 (EMA 第一根起算, 同 thinkorswim; Wilder 平滑以前 n 個值的平均起算, 同 TA-Lib) ----------
def sma(v, n):
    out = [None] * len(v)
    for i in range(len(v)):
        w = v[max(0, i - n + 1): i + 1]
        if len(w) == n and all(x is not None for x in w):
            out[i] = sum(w) / n
    return out


def ema(v, n, alpha=None, first_seed=True):
    """first_seed=True: 第一個值當起點 (thinkorswim / TradingView 的 EMA); False: 前 n 個值平均起算 (Wilder 平滑)"""
    a = alpha if alpha is not None else 2 / (n + 1)
    out = [None] * len(v)
    prev, seed = None, []
    for i, x in enumerate(v):
        if x is None:
            continue
        if prev is None and first_seed:
            prev = x
            out[i] = prev
            continue
        if prev is None:
            seed.append(x)
            if len(seed) == n:
                prev = sum(seed) / n
                out[i] = prev
        else:
            prev = a * x + (1 - a) * prev
            out[i] = prev
    return out


def macd(c, p):
    close = [x['close'] for x in c]
    f, s = ema(close, p['fast']), ema(close, p['slow'])
    line = [None if a is None or b is None else a - b for a, b in zip(f, s)]
    sig = ema(line, p['signal'])
    hist = [None if a is None or b is None else a - b for a, b in zip(line, sig)]
    return {'macd': line, 'signal': sig, 'hist': hist}


def dmi(c, p):
    n = p['length']
    pdm, mdm, tr = [None], [None], [None]
    for i in range(1, len(c)):
        up = c[i]['high'] - c[i - 1]['high']
        dn = c[i - 1]['low'] - c[i]['low']
        pdm.append(up if up > dn and up > 0 else 0)
        mdm.append(dn if dn > up and dn > 0 else 0)
        pc = c[i - 1]['close']
        tr.append(max(c[i]['high'] - c[i]['low'], abs(c[i]['high'] - pc), abs(c[i]['low'] - pc)))
    S, P, M = ema(tr, n, 1 / n, False), ema(pdm, n, 1 / n, False), ema(mdm, n, 1 / n, False)
    plus = [None if x is None or not s else 100 * x / s for x, s in zip(P, S)]
    minus = [None if x is None or not s else 100 * x / s for x, s in zip(M, S)]
    dx = [None if a is None or b is None else 0 if a + b == 0 else 100 * abs(a - b) / (a + b) for a, b in zip(plus, minus)]
    return {'plus': plus, 'minus': minus, 'adx': ema(dx, p['adx'], 1 / p['adx'], False)}


def range_pos(c, n, flat):
    """收盤在近 n 根高低區間的位置 (0~100); 高低相同時用 flat"""
    out = [None] * len(c)
    for i in range(n - 1, len(c)):
        w = c[i - n + 1: i + 1]
        h, l = max(x['high'] for x in w), min(x['low'] for x in w)
        out[i] = flat if h == l else (c[i]['close'] - l) / (h - l) * 100
    return out


def stoch(c, p):
    avg = ema if p['avg'] >= 1 else sma
    k = avg(range_pos(c, p['length'], 50), p['smoothK'])
    return {'k': k, 'd': avg(k, p['smoothD'])}


def indicator(c, defId, params, output):
    if defId == 'sma':
        return sma([x['close'] for x in c], params['length'])
    if defId == 'ema':
        return ema([x['close'] for x in c], params['length'])
    if defId == 'closeRange':
        v, n, f = [x['close'] for x in c], params['length'], min if output == 'low' else max
        return [f(v[i - n + 1: i + 1]) if i >= n - 1 else None for i in range(len(v))]
    if defId == 'macd':
        return macd(c, params)[output]
    if defId == 'dmi':
        return dmi(c, params)[output]
    if defId == 'stoch':
        return stoch(c, params)[output]
    if defId == 'willr':  # 威廉指標 = 區間位置 - 100
        return [None if x is None else x - 100 for x in range_pos(c, params['length'], 50)]
    if defId == 'vol' and output == 'ma':
        return sma([x['volume'] for x in c], params['ma'])
    raise ValueError('未支援的指標 ' + defId)


def operand(c, o):
    if o['kind'] == 'price':
        return [x[o['field']] for x in c]
    if o['kind'] == 'value':
        return [o['value']] * len(c)
    return indicator(c, o['defId'], o['params'], o['output'])


def rule(c, group):
    if not group['conditions']:
        return [False] * len(c)
    parts = []
    for cd in group['conditions']:
        L, R, op = operand(c, cd['left']), operand(c, cd['right']), cd['op']
        res = []
        for i in range(len(c)):
            l, r = L[i], R[i]
            if l is None or r is None:
                res.append(False)
            elif op == 'gt':
                res.append(l > r)
            elif op == 'lt':
                res.append(l < r)
            elif op == 'gte':
                res.append(l >= r)
            elif op == 'lte':
                res.append(l <= r)
            else:
                pl, pr = (L[i - 1], R[i - 1]) if i > 0 else (None, None)
                if pl is None or pr is None:
                    res.append(False)
                elif op == 'crossAbove':
                    res.append(pl <= pr and l > r)
                else:
                    res.append(pl >= pr and l < r)
        parts.append(res)
    combine = all if group['logic'] == 'and' else any
    return [combine(p[i] for p in parts) for i in range(len(c))]


# ---------- 回測 ----------
class Book:
    """現金 / 部位 / 交易紀錄, 單一與雙標的共用"""

    def __init__(self, s):
        self.s = s
        self.cash = s['initialCapital']
        self.pos = None
        self.trades = []
        self.overspend = []  # 買進後現金 < 0 的紀錄

    def fee(self, amount):
        return 0 if amount == 0 else max(amount * self.s['feePct'] / 100, self.s['minFee'])

    def size(self, price, closes, total):
        s = self.s
        mode, val = s['sizing']['mode'], s['sizing']['value']
        if mode == 'shares':
            return int(val)
        if mode == 'vol':  # closes = 到訊號那根為止的收盤價 (此腳本只用日線情境驗證)
            if len(closes) < 21:
                return 0
            r = [math.log(b / a) for a, b in zip(closes[-21:], closes[-20:])]
            vol = statistics.pstdev(r) * math.sqrt(252)
            val = min(100, val / vol) if vol else 100
        budget = val if mode == 'amount' else total * min(val, 100) / 100
        return self.affordable(budget, price)

    def affordable(self, budget, price):
        """買得起的最多股數: 股價 x 股數 + 手續費 (含最低手續費) <= 預算"""
        unit = price * (1 + self.s['feePct'] / 100)
        n = math.floor(budget / unit) if budget > 0 else 0
        while n > 0 and price * n + self.fee(price * n) > budget + 1e-9:
            n -= 1
        return n

    def buy(self, sym, t, price, closes, pct=None, trend=False, total=None, free=None):
        """total = 計算比例用的總資金, free = 實際可用的現金; 沒有另一個部位時兩者都是 cash"""
        total = self.cash if total is None else total
        sh = self.size(price, closes, total) if pct is None else self.affordable(total * pct / 100, price)
        if free is not None:
            sh = min(sh, self.affordable(free, price))
        if sh <= 0:
            return
        f = self.fee(price * sh)
        left = (self.cash if free is None else free) - price * sh - f
        if left < -1e-9:
            self.overspend.append((t, round(left, 4)))
        self.pos = {'sym': sym, 't': t, 'price': price, 'shares': sh, 'fee': f, 'trend': trend}

    def sell(self, t, price, reason):
        p = self.pos
        day_trade = reason != 'open' and p['t'] // DAY == t // DAY
        tax_rate = (self.s.get('dayTradeTaxPct', self.s['taxPct']) if day_trade else self.s['taxPct']) / 100
        exit_cost = 0 if reason == 'open' else self.fee(price * p['shares']) + price * p['shares'] * tax_rate
        pnl = (price - p['price']) * p['shares'] - p['fee'] - exit_cost
        if reason != 'open':
            self.cash += pnl
        self.trades.append({'symbol': p['sym'], 'entryTime': p['t'], 'entryPrice': p['price'], 'exitTime': None if reason == 'open' else t,
                            'exitPrice': price, 'reason': reason, 'shares': p['shares'], 'pnl': pnl,
                            'pnlPct': pnl / (p['price'] * p['shares']) * 100})
        self.pos = None

    def stops(self, bar, t):
        p, s = self.pos, self.s
        sl = p['price'] * (1 - s['stopLossPct'] / 100) if s.get('stopLossPct') is not None else None
        tp = p['price'] * (1 + s['takeProfitPct'] / 100) if s.get('takeProfitPct') is not None else None
        if sl is not None and bar['low'] <= sl:
            self.sell(t, bar['open'] if bar['open'] <= sl else sl, 'stopLoss')
        elif tp is not None and bar['high'] >= tp:
            self.sell(t, bar['open'] if bar['open'] >= tp else tp, 'takeProfit')

    def equity(self, close_by_sym):
        if not self.pos:
            return self.cash
        p = self.pos
        return self.cash + (close_by_sym[p['sym']] - p['price']) * p['shares'] - p['fee']


def start_index(times, start_date):
    if not start_date:
        return 0
    t0 = int(__import__('datetime').datetime.strptime(start_date, '%Y-%m-%d').replace(tzinfo=__import__('datetime').timezone.utc).timestamp())
    return next((i for i, t in enumerate(times) if t >= t0), len(times))


def run_single(s, c):
    entry, exit_ = rule(c, s['entry']), rule(c, s['exit'])
    b, eq, pend = Book(s), [], None
    sym = 'X'
    n = len(c)
    st = start_index([x['time'] for x in c], s.get('startDate'))
    for i in range(st, n):
        bar, t = c[i], c[i]['time']
        if pend == 'exit' and b.pos:
            b.sell(t, bar['open'], 'signal')
        if pend == 'entry' and not b.pos:
            b.buy(sym, t, bar['open'], [x['close'] for x in c[max(0, i - 21):i]])
        pend = None
        if b.pos:
            b.stops(bar, t)
        if b.pos and exit_[i]:
            if s['fillAt'] == 'close':
                b.sell(t, bar['close'], 'signal')
            elif i + 1 < n:
                pend = 'exit'
        if not b.pos and entry[i] and not (exit_[i] and s['exit']['conditions']):
            if s['fillAt'] == 'close':
                b.buy(sym, t, bar['close'], [x['close'] for x in c[max(0, i - 20):i + 1]])
            elif i + 1 < n:
                pend = 'entry'
        eq.append(b.equity({sym: bar['close']}))
    if b.pos:
        b.sell(c[-1]['time'], c[-1]['close'], 'open')
    bh = [(s['initialCapital'] * x['close'] / c[st]['close']) for x in c[st:]]
    return b, eq, bh, c[st]['time'], c[-1]['time']


def trend_states(c, trend):
    """每一根收盤時, 順勢部位該不該持有: 把每段連續成立的趨勢切出來, 各自從頭算高點與離場"""
    ok, out, i = rule(c, trend['when']), [False] * len(c), 0
    while i < len(c):
        if not ok[i]:
            i += 1
            continue
        j = i
        while j < len(c) and ok[j]:
            j += 1
        closes = [x['close'] for x in c[i:j]]
        for m in range(len(closes)):
            top = max(closes[:m + 1])
            since_top = closes[closes.index(top):m + 1]  # 創高之後 (含) 的收盤: 只要曾跌破門檻就已離場
            limit = None if trend['trailPct'] is None else top * (1 - trend['trailPct'] / 100)
            out[i + m] = limit is None or min(since_top) >= limit
        i = j
    return out


def wave_hold(ca, cb, steps, wave, lamps):
    """大波段部位每一根收盤該不該持有: 逐段切出「A 高於 lookback 根之前」的區間, 各自往前走"""
    close_b = [cb[j]['close'] for _, j in steps]
    ok = [i >= wave['lookback'] and ca[i]['close'] > ca[i - wave['lookback']]['close'] for i, _ in steps]
    out, k = [False] * len(steps), 0
    while k < len(steps):
        if not ok[k]:
            k += 1
            continue
        end = next((m for m in range(k, len(steps)) if not ok[m]), len(steps))
        while k < end:  # 持有一趟: 從 k 進場, 到收盤低於 (這趟最高收盤 x (1 - 回落)) 為止
            top = close_b[k]
            m = k
            while m < end and close_b[m] >= top * (1 - wave['trailPct'] / 100):
                top = max(top, close_b[m])
                out[m] = True
                m += 1
            # 等買回: 超過這趟的高點, 或創 reentry 根新高
            k = next((q for q in range(m, end) if close_b[q] > top or (q > m and q >= wave['reentry'] and close_b[q] >= max(close_b[q - wave['reentry']:q]))), end)
    return [h and not (lamps and lamps[steps[q][0]] == 'red') for q, h in enumerate(out)]


def lamp_colors(c, lamp):
    """每一根收盤的燈號: 直接用收盤價平均, 不經過 PoorFolio 的指標程式"""
    closes, out = [x['close'] for x in c], []
    for i, x in enumerate(closes):
        if i + 1 < max(lamp['fast'], lamp['slow']):
            out.append('red')
            continue
        f = sum(closes[i + 1 - lamp['fast']:i + 1]) / lamp['fast']
        g = sum(closes[i + 1 - lamp['slow']:i + 1]) / lamp['slow']
        out.append('green' if f >= g else 'yellow' if x >= f else 'red')
    return out


def run_pair(s, ca, cb):
    pair = s['pair']
    src = ca if pair.get('bUsesA') else cb  # B 的條件用哪一檔的 K 線計算
    legs = {'A': (pair['symbolA'], ca, rule(ca, s['entry']), rule(ca, s['exit'])),
            'B': (pair['symbolB'], cb, rule(src, pair['entryB']), rule(src, pair['exitB']))}
    ib = {x['time']: i for i, x in enumerate(cb)}
    steps = [(i, ib[x['time']]) for i, x in enumerate(ca) if x['time'] in ib]
    idx = lambda leg, k: steps[k][0] if leg == 'A' else steps[k][1]
    bar = lambda leg, k: legs[leg][1][idx(leg, k)]
    sidx = lambda leg, k: steps[k][0] if pair.get('bUsesA') else idx(leg, k)
    sig = lambda leg, kind, k: legs[leg][2 if kind == 'entry' else 3][sidx(leg, k)]
    fresh = lambda leg, k: sig(leg, 'entry', k) and not (sidx(leg, k) > 0 and legs[leg][2][sidx(leg, k) - 1])
    upto = lambda leg, k: [x['close'] for x in legs[leg][1][max(0, idx(leg, k) - 20):idx(leg, k) + 1]]
    other = {'A': 'B', 'B': 'A'}
    b, eq, pend = Book(s), [], (False, None, None, False)
    lamps = lamp_colors(ca, pair['lamp']) if pair.get('lamp') else None
    wave = pair.get('wave')
    hold = wave_hold(ca, cb, steps, wave, lamps) if wave else None
    w, wpend = Book(s), None  # 大波段部位: 另一本帳, 兩本帳的損益加起來才是總資金
    w.trades, init = b.trades, s['initialCapital']

    def funds(mine, theirs, k, field):
        """進場時的 (總資金, 可用現金); 沒有大波段設定或另一本帳空手時, 可用現金不另外限制"""
        cash = b.cash + w.cash - init
        p = theirs.pos
        if not p:
            return cash, (None if not wave else cash if s['sizing']['mode'] != 'shares' else None)
        px = bar(leg_of[p['sym']], k)[field]
        return cash + (px - p['price']) * p['shares'] - p['fee'], cash - p['price'] * p['shares'] - p['fee']

    def buy_main(leg, k, field, closes, pct, ride):
        total, free = funds(b, w, k, field)
        b.buy(legs[leg][0], bar('A', k)['time'], bar(leg, k)[field], closes, pct, ride, total, free)

    def buy_wave(k, field):
        total, free = funds(w, b, k, field)
        w.buy(legs['B'][0], bar('A', k)['time'], bar('B', k)[field], [], wave['pct'], False, total, free)

    trend = pair.get('trend')
    riding = trend_states(cb, trend) if trend else None
    leg_of = {legs['A'][0]: 'A', legs['B'][0]: 'B'}
    n = len(steps)
    st = start_index([ca[i]['time'] for i, _ in steps], s.get('startDate'))
    for k in range(st, n):
        t = bar('A', k)['time']
        if pend[0] and b.pos:
            b.sell(t, bar(leg_of[b.pos['sym']], k)['open'], 'signal')
        if wpend is False and w.pos:
            w.sell(t, bar('B', k)['open'], 'signal')
        if pend[1] and not b.pos:
            buy_main(pend[1], k, 'open', upto(pend[1], k - 1), pend[2], pend[3])
        if wpend and not w.pos:
            buy_wave(k, 'open')
        pend, wpend = (False, None, None, False), None
        if b.pos and not b.pos['trend']:
            b.stops(bar(leg_of[b.pos['sym']], k), t)
        do_exit, enter, pct, ride = False, None, None, False
        main = b.pos and not b.pos['trend']
        if main:
            x = leg_of[b.pos['sym']]
            y = other[x]
            switch = fresh(y, k) and not sig(y, 'exit', k)
            do_exit = sig(x, 'exit', k) or switch
            enter = y if switch else None
        else:
            okA = sig('A', 'entry', k) and not sig('A', 'exit', k)
            okB = sig('B', 'entry', k) and not sig('B', 'exit', k)
            enter = 'A' if okA else 'B' if okB else None
            do_exit = bool(b.pos) and (enter is not None or not riding[steps[k][1]])
        if trend and enter is None and riding[steps[k][1]] and (do_exit or not b.pos):
            enter, pct, ride = 'B', trend['pct'], True
        color = lamps[steps[k][0]] if lamps else 'green'
        if color == 'red':
            do_exit, enter = bool(b.pos), None
        elif color == 'yellow' and enter and not ride:
            pct = pair['lamp']['yellowPct']
        if s['fillAt'] == 'close':
            if do_exit and b.pos:
                b.sell(t, bar(leg_of[b.pos['sym']], k)['close'], 'signal')
            if wave and w.pos and not hold[k]:
                w.sell(t, bar('B', k)['close'], 'signal')
            if enter and not b.pos:
                buy_main(enter, k, 'close', upto(enter, k), pct, ride)
            if wave and hold[k] and not w.pos:
                buy_wave(k, 'close')
        elif k + 1 < n:
            pend = (do_exit, enter, pct, ride)
            wpend = hold[k] if wave else None
        px = {legs['A'][0]: bar('A', k)['close'], legs['B'][0]: bar('B', k)['close']}
        eq.append(b.equity(px) + w.equity(px) - init)
    if b.pos:
        b.sell(bar('A', n - 1)['time'], bar(leg_of[b.pos['sym']], n - 1)['close'], 'open')
    if w.pos:
        w.sell(bar('A', n - 1)['time'], bar('B', n - 1)['close'], 'open')
    b.overspend += w.overspend
    if wave:
        b.trades.sort(key=lambda x: x['entryTime'])
    held = 'A' if s['entry']['conditions'] else 'B'  # A 只當訊號時, 買進持有看 B
    a0 = bar(held, st)['close']
    bh = [s['initialCapital'] * bar(held, k)['close'] / a0 for k in range(st, n)]
    return b, eq, bh, bar('A', st)['time'], bar('A', n - 1)['time']


def stats(s, b, eq, bh, t0, t1):
    init = s['initialCapital']
    final = eq[-1]
    closed = [t for t in b.trades if t['reason'] != 'open']
    wins = [t for t in closed if t['pnl'] > 0]
    peak, dd = init, 0
    for e in eq:
        peak = max(peak, e)
        dd = max(dd, (peak - e) / peak * 100)
    years = (t1 - t0) / (365.25 * DAY)
    return {
        'finalEquity': final,
        'netProfitPct': (final - init) / init * 100,
        'buyHoldPct': (bh[-1] - init) / init * 100,
        'cagr': ((final / init) ** (1 / years) - 1) * 100 if years >= 0.25 and final > 0 else None,
        'maxDrawdownPct': dd,
        'winRate': len(wins) / len(closed) * 100 if closed else 0,
        'totalTrades': len(b.trades),
    }


def close_enough(a, b, rel=1e-9, abs_=1e-6):
    if a is None or b is None:
        return a is None and b is None
    return abs(a - b) <= max(abs_, rel * max(abs(a), abs(b)))


def main(path):
    data = json.load(open(path, encoding='utf-8'))
    all_ok = True
    for sc in data:
        s = sc['strategy']
        if len(sc['candles']) == 2:
            b, eq, bh, t0, t1 = run_pair(s, *sc['candles'])
        else:
            b, eq, bh, t0, t1 = run_single(s, sc['candles'][0])
        mine = stats(s, b, eq, bh, t0, t1)
        pf = sc['stats']
        problems = []
        # 逐筆比對交易
        if len(b.trades) != len(sc['trades']):
            problems.append(f'交易筆數不同: Python {len(b.trades)} vs PoorFolio {len(sc["trades"])}')
        for i, (x, y) in enumerate(zip(b.trades, sc['trades'])):
            same = (x['entryTime'] == y['entryTime'] and x['exitTime'] == y['exitTime'] and x['shares'] == y['shares']
                    and close_enough(x['entryPrice'], y['entryPrice']) and close_enough(x['exitPrice'], y['exitPrice'])
                    and close_enough(x['pnl'], y['pnl'], abs_=1e-4) and close_enough(x['pnlPct'], y['pnlPct'], abs_=1e-6))
            if not same:
                problems.append(f'第 {i + 1} 筆不同: Python {x} vs PoorFolio { {k: y[k] for k in ("entryTime", "exitTime", "entryPrice", "exitPrice", "shares", "pnl", "pnlPct")} }')
                break
        # 逐根比對權益曲線
        if len(eq) != len(sc['equity']) or any(not close_enough(a, c, abs_=1e-4) for a, c in zip(eq, sc['equity'])):
            problems.append('權益曲線不同')
        for k in ('finalEquity', 'netProfitPct', 'buyHoldPct', 'cagr', 'maxDrawdownPct', 'winRate', 'totalTrades'):
            if not close_enough(mine[k], pf[k], abs_=1e-6):
                problems.append(f'{k}: Python {mine[k]} vs PoorFolio {pf[k]}')
        # 恆等式: 期末權益 = 初始資金 + 所有交易損益
        if not close_enough(s['initialCapital'] + sum(t['pnl'] for t in b.trades), mine['finalEquity'], abs_=1e-4):
            problems.append('期末權益 != 初始資金 + 交易損益合計')
        status = '一致' if not problems else '不一致'
        all_ok &= not problems
        print(f"[{status}] {sc['name']}")
        print(f"    交易 {mine['totalTrades']} 筆 | 淨利 {mine['netProfitPct']:.4f}% (PoorFolio {pf['netProfitPct']:.4f}%) | 期末權益 {mine['finalEquity']:.2f} | "
              f"年化 {mine['cagr'] if mine['cagr'] is None else round(mine['cagr'], 4)}% | 最大回撤 {mine['maxDrawdownPct']:.4f}% | 勝率 {mine['winRate']:.2f}% | 買進持有 {mine['buyHoldPct']:.4f}%")
        for p in problems[:5]:
            print('    ✗ ' + p)
        if b.overspend:
            print(f'    ⚠ 買進後現金變成負數 {len(b.overspend)} 次, 例: {b.overspend[:3]}')
    print('\n全部一致' if all_ok else '\n有不一致')


if __name__ == '__main__':
    main(sys.argv[1])
