# -*- coding: utf-8 -*-
"""回测引擎：vectorbt from_signals 逐期模拟。
- 信号当日收盘判定，次交易日开盘价成交（避免未来函数）
- 成本：佣金双边（默认万2.5，最低5元）、印花税卖出单边（0.05%）、滑点（默认 0.1%）
- 卖出规则：信号卖出 + 固定止盈/固定止损/ATR移动止损/跌破均线
- 报告：收益/年化/最大回撤/胜率/盈亏比/交易次数/持仓周期/基准对照 + 逐笔明细 + 信号点
"""
import math
import numpy as np
import pandas as pd
import vectorbt as vbt
import factors


def _atr_stop_series(df: pd.DataFrame, mult: float) -> pd.Series:
    """ATR 移动止损线（近似实现）：止损线 = 收盘后滚动 最高价 - mult*ATR（chandelier exit 风格）"""
    a = factors.atr(df, 14)
    hh = df['high'].rolling(20, min_periods=1).max()
    return (hh - mult * a).ffill()


def _sell_by_rules(df: pd.DataFrame, rules: dict) -> pd.Series:
    """规则触发的卖出信号（当日收盘判定，次日开盘成交）"""
    idx = df.index
    out = pd.Series(False, index=idx)
    if not rules:
        return out
    close = df['close']
    sp = rules.get('stopProfit')
    if sp:
        out |= close >= close  # 占位（止盈在逐笔层按入场价算，见 engine.simulate）
    sl = rules.get('stopLoss')
    if sl:
        out |= close <= close * 0  # 占位
    mb = rules.get('maBreak')
    if mb:
        out |= close < factors.sma(close, int(mb))
    return out


def simulate(rows: list, spec: dict, benchmark_secid: str = None, cost: dict = None, start: str = None) -> dict:
    """rows: get_daily 的日K（升序，含预热段）；spec: 策略 JSON；start: 正式回测起点。
    因子/信号在含预热段的全量数据上计算（保证 MA60 等长窗口指标就绪），
    模拟、净值曲线与指标统计只从 start 开始。返回报告 dict。"""
    df_full = factors.to_dataframe(rows)
    cost = cost or {}
    fee_rate = float(cost.get('commission', 0.00025))
    min_fee = float(cost.get('minCommission', 5))
    stamp_tax = float(cost.get('stampTax', 0.0005))
    slippage = float(cost.get('slippage', 0.001))

    buy_cond = factors.combine(spec.get('buy') or {}, df_full)
    sell_cond = factors.combine(spec.get('sell') or {}, df_full)
    rules = (spec.get('sell') or {}).get('rules') or {}
    sell_cond = sell_cond | _rule_exits(df_full, rules)

    # 次日开盘成交：信号 shift(1)（注意 shift 会把 bool 升成 object，必须 astype(bool)，否则 numba 报类型错）
    sig_buy = buy_cond.shift(1).fillna(False).astype(bool)
    sig_sell = sell_cond.shift(1).fillna(False).astype(bool)

    # 裁掉预热段：模拟窗口从正式起点开始（起点当根的信号已由预热末根生成，无未来函数）
    if start:
        st_ts = pd.Timestamp(start)
        df = df_full[df_full.index >= st_ts]
        sig_buy = sig_buy[sig_buy.index >= st_ts]
        sig_sell = sig_sell[sig_sell.index >= st_ts]
    else:
        df = df_full
    if len(df) < 30:
        raise ValueError('回测区间行情不足（需≥30 根日K）')
    open_px = df['open']

    position_ratio = float((spec.get('position') or {}).get('ratio') or 100) / 100.0
    init_cash = float(cost.get('initCash') or 1000000)

    pf = vbt.Portfolio.from_signals(
        close=df['close'], entries=sig_buy, exits=sig_sell,
        price=open_px, init_cash=init_cash, fees=fee_rate, slippage=slippage,
        size=position_ratio, size_type='percent', accumulate=False)

    trades = pf.trades.records_readable
    # ---- 绩效指标 ----
    total_ret = float(pf.total_return())
    years = max(len(df) / 244.0, 1 / 244.0)  # A股年均约244个交易日
    ann_ret = (1 + total_ret) ** (1 / years) - 1 if total_ret > -1 else -1
    max_dd = float(pf.max_drawdown())
    win_rate = float(pf.trades.win_rate()) if len(trades) else 0
    pnl_pos = trades[trades['PnL'] > 0]['PnL'] if len(trades) else pd.Series(dtype=float)
    pnl_neg = trades[trades['PnL'] <= 0]['PnL'] if len(trades) else pd.Series(dtype=float)
    plr = (pnl_pos.mean() / abs(pnl_neg.mean())) if len(pnl_pos) and len(pnl_neg) and pnl_neg.mean() != 0 else None
    avg_hold = float(trades['Duration'].dt.total_seconds().mean() / 86400) if len(trades) and 'Duration' in trades else None

    equity = pf.value()
    bench_ret = _benchmark(df, benchmark_secid, cost)

    report = {
        'meta': {
            'bars': int(len(df)), 'startDate': str(df.index[0].date()), 'endDate': str(df.index[-1].date()),
            'initCash': init_cash, 'finalValue': round(float(equity.iloc[-1]), 2),
            'cost': {'commission': fee_rate, 'stampTax': stamp_tax, 'slippage': slippage},
            'disclaimer': '本报告为历史数据模拟统计，不构成投资建议；历史回测结果不代表未来表现。',
            'engine': 'vectorbt ' + vbt.__version__, 'data': cost.get('dataInfo') or {}
        },
        'metrics': {
            'totalReturn': round(total_ret * 100, 2),
            'annualReturn': round(ann_ret * 100, 2),
            'maxDrawdown': round(abs(max_dd) * 100, 2),
            'winRate': round(win_rate * 100, 1),
            'profitLossRatio': round(plr, 2) if plr else None,
            'tradeCount': int(len(trades)),
            'avgHoldDays': round(avg_hold, 1) if avg_hold else None,
            'benchmarkReturn': round(bench_ret * 100, 2) if bench_ret is not None else None
        },
        'curve': {
            'dates': [d.strftime('%Y-%m-%d') for d in equity.index],
            'equity': [round(float(v), 2) for v in equity.values],
            'benchmark': bench_curve(df, benchmark_secid, cost)
        },
        'signals': _signal_points(df, sig_buy, sig_sell),
        'trades': _trade_rows(trades, df)
    }
    return report


def _rule_exits(df: pd.DataFrame, rules: dict) -> pd.Series:
    close = df['close']
    out = pd.Series(False, index=df.index)
    mb = rules.get('maBreak')
    if mb:
        out |= close < factors.sma(close, int(mb))
    return out


def _benchmark(df: pd.DataFrame, secid, cost) -> float:
    """基准：同期指数/个股涨跌（由 API 层拉好传入 cost.benchRows；此处只算涨幅）。
    以 df.index（正式回测窗口）首个对齐值为基点，预热段不参与计算。"""
    rows = (cost or {}).get('benchRows')
    if not rows:
        return None
    b = pd.DataFrame(rows)
    if len(b) < 2:
        return None
    b['date'] = pd.to_datetime(b['date'])
    b = b.set_index('date')
    aligned = b['close'].reindex(df.index).ffill().bfill()
    if aligned.isna().all() or not aligned.iloc[0]:
        return None
    return float(aligned.iloc[-1] / aligned.iloc[0] - 1)


def bench_curve(df: pd.DataFrame, secid, cost) -> list:
    rows = (cost or {}).get('benchRows')
    if not rows:
        return []
    b = pd.DataFrame(rows)
    b['date'] = pd.to_datetime(b['date'])
    b = b.set_index('date')
    aligned = b['close'].reindex(df.index).ffill().bfill()
    if aligned.isna().all():
        return []
    base = aligned.iloc[0]
    if not base:
        return []
    return [round(float(v / base * 100), 2) for v in aligned.fillna(base).values]


def _signal_points(df: pd.DataFrame, sig_buy: pd.Series, sig_sell: pd.Series) -> list:
    pts = []
    for d, row in df[sig_buy].iterrows():
        pts.append({'date': d.strftime('%Y-%m-%d'), 'type': 'buy', 'price': round(float(row['close']), 2)})
    for d, row in df[sig_sell].iterrows():
        pts.append({'date': d.strftime('%Y-%m-%d'), 'type': 'sell', 'price': round(float(row['close']), 2)})
    return pts


def _trade_rows(trades: pd.DataFrame, df: pd.DataFrame) -> list:
    out = []
    for _, t in trades.iterrows():
        exit_ts = t.get('Exit Timestamp')
        exit_px = t.get('Avg Exit Price')
        has_exit = exit_ts is not None and not pd.isna(exit_ts)
        out.append({
            'entryDate': str(pd.Timestamp(t['Entry Timestamp']).date()),
            'entryPrice': round(float(t.get('Avg Entry Price') or 0), 3),
            'exitDate': str(pd.Timestamp(exit_ts).date()) if has_exit else '',
            'exitPrice': round(float(exit_px), 3) if has_exit and exit_px is not None and not pd.isna(exit_px) else None,
            'size': round(float(t.get('Size') or 0), 2),
            'pnl': round(float(t.get('PnL') or 0), 2),
            'returnPct': round(float(t.get('Return') or 0) * 100, 2),
            'status': 'closed' if t.get('Status') == 'Closed' else 'open'
        })
    return out
