"""
用 TA-Lib (業界標準技術指標函式庫) 產生指標參考值, 供 tests/indicators.test.ts 比對.

需要: pip install TA-Lib numpy   (Windows 若無法編譯, 請用 --only-binary :all: TA-Lib==0.8.1)
執行: python scripts/gen_talib_reference.py
輸入: tests/fixtures/<symbol>.daily.json   輸出: tests/fixtures/<symbol>.talib.json
"""
import glob
import json
import math
import os

import numpy as np
import talib

HERE = os.path.dirname(os.path.abspath(__file__))
FIX = os.path.join(HERE, "..", "tests", "fixtures")


def clean(a):
    return [None if (x is None or (isinstance(x, float) and math.isnan(x))) else float(x) for x in a]


for path in glob.glob(os.path.join(FIX, "*.daily.json")):
    data = json.load(open(path, encoding="utf-8"))
    c = data["candles"]
    o = np.array([x["open"] for x in c], dtype=float)
    h = np.array([x["high"] for x in c], dtype=float)
    l = np.array([x["low"] for x in c], dtype=float)
    cl = np.array([x["close"] for x in c], dtype=float)
    v = np.array([x["volume"] for x in c], dtype=float)

    up, mid, lo = talib.BBANDS(cl, 20, 2, 2, 0)
    macd, sig, hist = talib.MACD(cl, 12, 26, 9)
    # 台灣 KD: K = 前K*2/3 + RSV/3, 等同週期 5 的 EMA (alpha = 2/(5+1) = 1/3)
    k, d = talib.STOCH(h, l, cl, fastk_period=9, slowk_period=5, slowk_matype=1, slowd_period=5, slowd_matype=1)

    ref = {
        "sma20": clean(talib.SMA(cl, 20)),
        "ema20": clean(talib.EMA(cl, 20)),
        "wma20": clean(talib.WMA(cl, 20)),
        "bb_upper": clean(up),
        "bb_basis": clean(mid),
        "bb_lower": clean(lo),
        "rsi14": clean(talib.RSI(cl, 14)),
        "macd": clean(macd),
        "macd_signal": clean(sig),
        "macd_hist": clean(hist),
        "kd_k": clean(k),
        "kd_d": clean(d),
        "atr14": clean(talib.ATR(h, l, cl, 14)),
        "cci20": clean(talib.CCI(h, l, cl, 20)),
        "willr14": clean(talib.WILLR(h, l, cl, 14)),
        "plus_di14": clean(talib.PLUS_DI(h, l, cl, 14)),
        "minus_di14": clean(talib.MINUS_DI(h, l, cl, 14)),
        "adx14": clean(talib.ADX(h, l, cl, 14)),
        "obv": clean(talib.OBV(cl, v)),
        "sar": clean(talib.SAR(h, l, 0.02, 0.2)),
    }
    out = path.replace(".daily.json", ".talib.json")
    json.dump({"talib": talib.__version__, "ref": ref}, open(out, "w", encoding="utf-8"))
    print("wrote", os.path.basename(out))
