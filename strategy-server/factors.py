# -*- coding: utf-8 -*-
"""因子库：策略 JSON 的条件 → pandas DataFrame 列。
口径对齐 APP 内 js/stats.js（MA/MACD(12,26,9)/KDJ(9,3,3)/RSI/BOLL(20,2)/ATR(14)/OBV/量比），
对齐测试见 scripts/test_strategy_server.py 与 scripts/test_factor_align.js。

策略 JSON（spec）结构：
{
  "buy":  {"logic": "and"|"or", "conds": [ {factor, op, value?, params?} ... ]},
  "sell": {"logic": "and"|"or", "conds": [...], "rules": {"stopProfit": 10, "stopLoss": 8, "atrStop": 2.5, "maBreak": 20}},
  "position": {"ratio": 100, "maxHold": 5, "addRules": "none"},
  "meta": {"name": "", "desc": "", "tags": "", "visibility": "private"}
}
cond: {"factor": "ma_cross_up", "value": 20, "value2": 5, "op": null, "params": {...}}
"""
import numpy as np
import pandas as pd

OP_MAP = {
    'gt': lambda s, v: s > v, 'lt': lambda s, v: s < v,
    'gte': lambda s, v: s >= v, 'lte': lambda s, v: s <= v,
    'cross_up': None, 'cross_down': None,  # 序列型，单列处理
}


def sma(s: pd.Series, n: int) -> pd.Series:
    return s.rolling(int(n), min_periods=int(n)).mean()


def ema(s: pd.Series, n: int) -> pd.Series:
    return s.ewm(span=int(n), adjust=False).mean()


def macd(close: pd.Series, fast=12, slow=26, sig=9):
    dif = ema(close, fast) - ema(close, slow)
    dea = ema(dif, sig)
    hist = (dif - dea) * 2  # 与 stats.js/国内口径一致：MACD柱 = 2*(DIF-DEA)
    return dif, dea, hist


def kdj(df: pd.DataFrame, n=9, m1=3, m2=3):
    low_n = df['low'].rolling(int(n), min_periods=1).min()
    high_n = df['high'].rolling(int(n), min_periods=1).max()
    rsv = (df['close'] - low_n) / (high_n - low_n).replace(0, np.nan) * 100
    k = rsv.ewm(alpha=1.0 / m1, adjust=False).mean()
    d = k.ewm(alpha=1.0 / m2, adjust=False).mean()
    j = 3 * k - 2 * d
    return k, d, j


def rsi(close: pd.Series, n=14) -> pd.Series:
    diff = close.diff()
    up = diff.clip(lower=0).ewm(alpha=1.0 / n, adjust=False).mean()
    dn = (-diff.clip(upper=0)).ewm(alpha=1.0 / n, adjust=False).mean()
    rs = up / dn.replace(0, np.nan)
    return (100 - 100 / (1 + rs)).fillna(100)


def boll(close: pd.Series, n=20, k=2):
    mid = sma(close, n)
    std = close.rolling(int(n), min_periods=int(n)).std(ddof=0)  # stats.js 用总体标准差
    return mid + k * std, mid, mid - k * std


def atr(df: pd.DataFrame, n=14) -> pd.Series:
    prev = df['close'].shift(1)
    tr = pd.concat([df['high'] - df['low'], (df['high'] - prev).abs(), (df['low'] - prev).abs()], axis=1).max(axis=1)
    return tr.ewm(alpha=1.0 / n, adjust=False).mean()


def obv(df: pd.DataFrame) -> pd.Series:
    sign = np.sign(df['close'].diff()).fillna(0)
    return (sign * df['volume']).cumsum()


def vol_ratio(df: pd.DataFrame, n=5) -> pd.Series:
    """量比口径（stats.js）：当日成交量 / 近 N 日均量"""
    return df['volume'] / sma(df['volume'], n).shift(1)


# ---------------------------------------------------------------- 因子注册表
# 每个因子：func(df, params) -> bool Series（True = 条件成立）
def _cross_up(a: pd.Series, b: pd.Series) -> pd.Series:
    return (a > b) & (a.shift(1) <= b.shift(1))


def _cross_down(a: pd.Series, b: pd.Series) -> pd.Series:
    return (a < b) & (a.shift(1) >= b.shift(1))


def factor_ma_cross_up(df, p):
    """MA金叉：短期均线(value2,默认5) 上穿 长期均线(value,默认20)"""
    return _cross_up(sma(df['close'], p.get('short', 5)), sma(df['close'], p.get('long', 20)))


def factor_ma_cross_down(df, p):
    return _cross_down(sma(df['close'], p.get('short', 5)), sma(df['close'], p.get('long', 20)))


def factor_ma_above(df, p):
    """价格站上均线(n)"""
    return df['close'] > sma(df['close'], p.get('n', 20))


def factor_ma_below(df, p):
    return df['close'] < sma(df['close'], p.get('n', 20))


def factor_ma_bull(df, p):
    """均线多头排列：短 > 中 > 长（5/10/20 或自定义）"""
    a, b, c = p.get('a', 5), p.get('b', 10), p.get('c', 20)
    return (sma(df['close'], a) > sma(df['close'], b)) & (sma(df['close'], b) > sma(df['close'], c))


def factor_ma_bear(df, p):
    a, b, c = p.get('a', 5), p.get('b', 10), p.get('c', 20)
    return (sma(df['close'], a) < sma(df['close'], b)) & (sma(df['close'], b) < sma(df['close'], c))


def factor_macd_cross_up(df, p):
    dif, dea, _ = macd(df['close'], p.get('fast', 12), p.get('slow', 26), p.get('sig', 9))
    return _cross_up(dif, dea)


def factor_macd_cross_down(df, p):
    dif, dea, _ = macd(df['close'], p.get('fast', 12), p.get('slow', 26), p.get('sig', 9))
    return _cross_down(dif, dea)


def factor_macd_hist_expand(df, p):
    """红柱放大：MACD柱>0 且较上期增大"""
    _, _, hist = macd(df['close'])
    return (hist > 0) & (hist > hist.shift(1))


def factor_macd_hist_shrink(df, p):
    _, _, hist = macd(df['close'])
    return (hist > 0) & (hist < hist.shift(1))


def factor_kdj_cross_up(df, p):
    k, d, _ = kdj(df, p.get('n', 9))
    return _cross_up(k, d)


def factor_kdj_cross_down(df, p):
    k, d, _ = kdj(df, p.get('n', 9))
    return _cross_down(k, d)


def factor_kdj_gold(df, p):
    """KDJ 低位金叉：K 上穿 D 且 D < 阈值(默认30)"""
    k, d, _ = kdj(df, p.get('n', 9))
    return _cross_up(k, d) & (d < p.get('threshold', 30))


def factor_rsi_range(df, p):
    r = rsi(df['close'], p.get('n', 14))
    lo, hi = p.get('low', 30), p.get('high', 70)
    return (r >= lo) & (r <= hi)


def factor_rsi_over(df, p):
    return rsi(df['close'], p.get('n', 14)) > p.get('high', 70)


def factor_rsi_under(df, p):
    return rsi(df['close'], p.get('n', 14)) < p.get('low', 30)


def factor_cci_range(df, p):
    n = p.get('n', 14)
    tp = (df['high'] + df['low'] + df['close']) / 3
    ma = sma(tp, n)
    md = tp.rolling(n).apply(lambda x: np.abs(x - x.mean()).mean(), raw=True)
    cci = (tp - ma) / (0.015 * md.replace(0, np.nan))
    return (cci >= p.get('low', -100)) & (cci <= p.get('high', 100))


def factor_boll_touch_upper(df, p):
    up, _, _ = boll(df['close'], p.get('n', 20), p.get('k', 2))
    return df['high'] >= up


def factor_boll_touch_lower(df, p):
    _, _, lo = boll(df['close'], p.get('n', 20), p.get('k', 2))
    return df['low'] <= lo


def factor_vol_expand(df, p):
    """放量：量比 >= 阈值(默认1.5)"""
    return vol_ratio(df, p.get('n', 5)) >= p.get('threshold', 1.5)


def factor_vol_shrink(df, p):
    return vol_ratio(df, p.get('n', 5)) < p.get('threshold', 0.7)


def factor_obv_div_up(df, p):
    """OBV 顶背离（简化）：价格创 N 日新高但 OBV 未创新高"""
    n = p.get('n', 20)
    price_new_high = df['close'] >= df['close'].rolling(n).max()
    ob = obv(df)
    obv_not_high = ob < ob.rolling(n).max()
    return price_new_high & obv_not_high


def factor_obv_div_down(df, p):
    n = p.get('n', 20)
    price_new_low = df['close'] <= df['close'].rolling(n).min()
    ob = obv(df)
    return price_new_low & (ob > ob.rolling(n).min())


def factor_atr_range(df, p):
    """ATR/价格 百分比区间（波动过滤）"""
    atr_pct = atr(df, p.get('n', 14)) / df['close'] * 100
    return (atr_pct >= p.get('low', 0)) & (atr_pct <= p.get('high', 10))


def factor_vol_narrow(df, p):
    """波动收敛：BOLL带宽 N 日来收窄至阈值内"""
    up, mid, lo = boll(df['close'], p.get('n', 20), p.get('k', 2))
    width = (up - lo) / mid * 100
    return width <= p.get('threshold', 8)


def factor_new_high(df, p):
    """创 N 日新高"""
    return df['close'] >= df['close'].rolling(p.get('n', 20)).max()


def factor_new_low(df, p):
    return df['close'] <= df['close'].rolling(p.get('n', 20)).min()


def factor_up_streak(df, p):
    """连续上涨 N 期"""
    n = int(p.get('n', 3))
    up = df['close'] > df['close'].shift(1)
    return up.rolling(n).sum() == n


def factor_down_streak(df, p):
    n = int(p.get('n', 3))
    dn = df['close'] < df['close'].shift(1)
    return dn.rolling(n).sum() == n


def factor_break_high(df, p):
    """突破 N 期最高价（不含当期）"""
    prev_high = df['high'].rolling(p.get('n', 20)).max().shift(1)
    return df['close'] > prev_high


def factor_break_low(df, p):
    prev_low = df['low'].rolling(p.get('n', 20)).min().shift(1)
    return df['close'] < prev_low


def factor_price_range(df, p):
    """价格区间过滤（选股过滤类）"""
    return (df['close'] >= p.get('low', 0)) & (df['close'] <= p.get('high', 10 ** 9))


def factor_pct_range(df, p):
    """当日涨跌幅区间过滤（百分比）"""
    chg = df['close'].pct_change() * 100
    return (chg >= p.get('low', -100)) & (chg <= p.get('high', 100))


FACTORS = {
    # 均线趋势
    'ma_cross_up': factor_ma_cross_up, 'ma_cross_down': factor_ma_cross_down,
    'ma_above': factor_ma_above, 'ma_below': factor_ma_below,
    'ma_bull': factor_ma_bull, 'ma_bear': factor_ma_bear,
    # 动量指标
    'macd_cross_up': factor_macd_cross_up, 'macd_cross_down': factor_macd_cross_down,
    'macd_hist_expand': factor_macd_hist_expand, 'macd_hist_shrink': factor_macd_hist_shrink,
    # 超买超卖
    'kdj_cross_up': factor_kdj_cross_up, 'kdj_cross_down': factor_kdj_cross_down,
    'kdj_gold': factor_kdj_gold,
    'rsi_range': factor_rsi_range, 'rsi_over': factor_rsi_over, 'rsi_under': factor_rsi_under,
    'cci_range': factor_cci_range,
    'boll_touch_upper': factor_boll_touch_upper, 'boll_touch_lower': factor_boll_touch_lower,
    # 量价关系
    'vol_expand': factor_vol_expand, 'vol_shrink': factor_vol_shrink,
    'obv_div_up': factor_obv_div_up, 'obv_div_down': factor_obv_div_down,
    # 波动过滤
    'atr_range': factor_atr_range, 'vol_narrow': factor_vol_narrow,
    # 形态规则
    'new_high': factor_new_high, 'new_low': factor_new_low,
    'up_streak': factor_up_streak, 'down_streak': factor_down_streak,
    'break_high': factor_break_high, 'break_low': factor_break_low,
    # 选股过滤
    'price_range': factor_price_range, 'pct_range': factor_pct_range,
}


def combine(section: dict, df: pd.DataFrame) -> pd.Series:
    """把一组条件按 logic(and/or) 合成 bool Series；空条件返回全 False（编辑器已强制非空，这里兜底）"""
    conds = section.get('conds') or []
    if not conds:
        return pd.Series(False, index=df.index)
    masks = []
    for c in conds:
        name = c.get('factor')
        fn = FACTORS.get(name)
        if not fn:
            raise ValueError(f'未知因子: {name}')
        p = dict(c.get('params') or {})
        if c.get('value') is not None:
            p.setdefault('long', c['value']); p.setdefault('n', c['value'])
            p.setdefault('high', c['value']); p.setdefault('threshold', c['value'])
        if c.get('value2') is not None:
            p.setdefault('short', c['value2'])
        m = fn(df, p)
        op = c.get('op')
        if op in ('and', 'or') and masks:
            prev = masks[-1]
            m = (prev & m) if op == 'and' else (prev | m)
        masks.append(m)
    out = masks[0]
    for m in masks[1:]:
        out = (out & m) if (section.get('logic') or 'and') == 'and' else (out | m)
    return out.fillna(False)


def to_dataframe(rows: list) -> pd.DataFrame:
    df = pd.DataFrame(rows)
    df['date'] = pd.to_datetime(df['date'])
    return df.set_index('date')
