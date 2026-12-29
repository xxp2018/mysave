# -*- coding: utf-8 -*-
"""虚拟模拟账户仿真撮合（二期）：
- 纯虚拟资金，不接实盘、不涉及真实委托，仅用于策略信号仿真演练。
- 口径与 engine.simulate 对齐：信号当日收盘判定、次交易日开盘成交；
  佣金双边万2.5（最低5元）、印花税卖出单边0.05%、滑点0.1%；A股100股一手。
- 止盈/止损按持仓成本与每日收盘价判定，触发后次日开盘卖出；maBreak 由因子层判定。
- 支持按日期增量推进（sim_accounts.last_date），每日收盘写净值快照 sim_equity。
"""
import datetime
import pandas as pd
import db
import factors
import engine
import market

DEFAULT_INIT_CASH = 1000000.0
COMMISSION = 0.00025
MIN_COMMISSION = 5.0
STAMP_TAX = 0.0005
SLIPPAGE = 0.001
LOT_SIZE = 100
DISCLAIMER = '本账户为虚拟资金仿真撮合，不接实盘、不涉及真实交易；结果仅为历史/模拟统计，不构成投资建议。'


def _ensure_account(user_id: int, init_cash: float = DEFAULT_INIT_CASH):
    row = db.query('SELECT * FROM sim_accounts WHERE user_id=?', (user_id,), one=True)
    if not row:
        now = db.now()
        db.execute('INSERT INTO sim_accounts(user_id,init_cash,cash,last_date,created_at,updated_at) '
                   'VALUES(?,?,?,?,?,?)', (user_id, float(init_cash), float(init_cash), '', now, now))
        row = db.query('SELECT * FROM sim_accounts WHERE user_id=?', (user_id,), one=True)
    return row


def reset(user_id: int, init_cash: float = DEFAULT_INIT_CASH) -> dict:
    init_cash = float(init_cash)
    if init_cash < 10000:
        raise ValueError('虚拟初始资金不能低于 10000 元')
    with db._lock:
        conn = db.connect()
        try:
            for t in ('sim_positions', 'sim_trades', 'sim_equity', 'sim_accounts'):
                conn.execute('DELETE FROM ' + t + ' WHERE user_id=?', (user_id,))
            now = db.now()
            conn.execute('INSERT INTO sim_accounts(user_id,init_cash,cash,last_date,created_at,updated_at) '
                         'VALUES(?,?,?,?,?,?)', (user_id, init_cash, init_cash, '', now, now))
            conn.commit()
        finally:
            conn.close()
    return summary(user_id)


def _latest_close(secid: str, adjust: str, date_str: str, cache: dict) -> float:
    key = (secid, adjust, date_str)
    if key not in cache:
        r = db.query('SELECT close FROM kline_cache WHERE secid=? AND adjust=? AND date<=? '
                     'ORDER BY date DESC LIMIT 1', (secid, adjust, date_str), one=True)
        cache[key] = float(r['close']) if r else 0.0
    return cache[key]


def _positions(user_id: int) -> dict:
    rows = db.query('SELECT * FROM sim_positions WHERE user_id=?', (user_id,))
    return {r['secid']: dict(r) for r in rows}


def _save_position(user_id: int, secid: str, size: float, avg_cost: float, opened_at: str):
    if size <= 0:
        db.execute('DELETE FROM sim_positions WHERE user_id=? AND secid=?', (user_id, secid))
    else:
        db.execute('INSERT OR REPLACE INTO sim_positions(user_id,secid,size,avg_cost,opened_at) '
                   'VALUES(?,?,?,?,?)', (user_id, secid, size, avg_cost, opened_at))


def _record_trade(user_id, secid, strategy_id, side, date_str, price, size, fee=0.0, tax=0.0, pnl=0.0):
    amount = round(price * size, 2)
    db.execute('INSERT INTO sim_trades(user_id,secid,strategy_id,side,date,price,size,amount,fee,tax,pnl,created_at) '
               'VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
               (user_id, secid, strategy_id, side, date_str, round(price, 3), size,
                amount, round(fee, 2), round(tax, 2), round(pnl, 2), db.now()))


def advance(user_id: int, spec: dict, strategy_id, secid: str,
            start_date: str = None, end_date: str = None, adjust: str = 'qfq') -> dict:
    """按策略 once 推进仿真到 end_date；start_date 缺省从上次推进日次日开始。"""
    acc = _ensure_account(user_id)
    end_date = end_date or datetime.date.today().isoformat()
    if start_date:
        start = start_date
        if start > end_date:
            raise ValueError(f'起始日期 {start} 晚于结束日期 {end_date}')
    elif acc['last_date']:
        nxt = datetime.date.fromisoformat(acc['last_date']) + datetime.timedelta(days=1)
        start = nxt.isoformat()
        if start > end_date:
            res = summary(user_id)
            res['advanced'] = {'start': start, 'end': end_date, 'bars': 0,
                               'source': 'none', 'closedDays': 0, 'note': '已是最新，无需推进'}
            return res
    else:
        start = (datetime.date.fromisoformat(end_date) - datetime.timedelta(days=120)).isoformat()

    try:
        data = market.get_daily(secid, start, end_date, adjust)
    except ValueError as e:
        raise ValueError(str(e))
    except Exception as e:
        raise RuntimeError(f'行情数据拉取失败: {e}')
    rows = data['rows']
    formal = [r for r in rows if r['date'] >= start]
    if not formal:
        raise ValueError(f'{start} ~ {end_date} 区间无有效日K行情')

    df_full = factors.to_dataframe(rows)
    buy_cond = factors.combine((spec.get('buy') or {}), df_full)
    rules = (spec.get('sell') or {}).get('rules') or {}
    sell_cond = factors.combine((spec.get('sell') or {}), df_full) | engine._rule_exits(df_full, rules)
    # 次日开盘成交：信号 shift(1) 后必须显式转 bool，否则 pandas 升 object 触发 numba 类型错
    exec_buy = buy_cond.shift(1).fillna(False).astype(bool)
    exec_sell = sell_cond.shift(1).fillna(False).astype(bool)
    df = df_full[df_full.index >= pd.Timestamp(start)]
    exec_buy = exec_buy[exec_buy.index >= pd.Timestamp(start)]
    exec_sell = exec_sell[exec_sell.index >= pd.Timestamp(start)]

    position_ratio = float((spec.get('position') or {}).get('ratio') or 100) / 100.0
    position_ratio = max(0.01, min(1.0, position_ratio))
    sp = rules.get('stopProfit')
    sl = rules.get('stopLoss')
    cash = float(acc['cash'])
    positions = _positions(user_id)
    pos = positions.get(secid)
    size = float(pos['size']) if pos else 0.0
    avg_cost = float(pos['avg_cost']) if pos else 0.0
    opened_at = pos['opened_at'] if pos else ''
    close_cache = {}
    prev_close = None
    closed_days = 0

    for d, row in df.iterrows():
        d_str = d.strftime('%Y-%m-%d')
        open_px = float(row['open'])
        close_px = float(row['close'])
        if open_px <= 0 or close_px <= 0:
            continue
        want_buy = bool(exec_buy.get(d, False))
        want_sell = bool(exec_sell.get(d, False))
        # 止盈/止损按前一日收盘 vs 持仓成本判定，当日（次日）开盘成交
        force_sell = False
        if size > 0 and prev_close and avg_cost > 0:
            ret_pct = (prev_close - avg_cost) / avg_cost * 100.0
            if sp and ret_pct >= float(sp):
                force_sell = True
            if sl and ret_pct <= -float(sl):
                force_sell = True

        if size > 0 and (want_sell or force_sell):
            px = open_px * (1 - SLIPPAGE)
            amount = px * size
            fee = max(amount * COMMISSION, MIN_COMMISSION)
            tax = amount * STAMP_TAX
            cash += amount - fee - tax
            pnl = (px - avg_cost) * size - fee - tax
            _record_trade(user_id, secid, strategy_id, 'sell', d_str, px, size, fee, tax, pnl)
            size, avg_cost, opened_at = 0.0, 0.0, ''
            closed_days += 1

        if want_buy and size == 0 and cash > 0:
            px = open_px * (1 + SLIPPAGE)
            budget = cash * position_ratio
            lots = int(budget // (px * LOT_SIZE))
            while lots > 0:
                amt = px * lots * LOT_SIZE
                fee = max(amt * COMMISSION, MIN_COMMISSION)
                if amt + fee <= cash:
                    break
                lots -= 1
            if lots > 0:
                new_size = lots * LOT_SIZE
                amt = px * new_size
                fee = max(amt * COMMISSION, MIN_COMMISSION)
                cash -= amt + fee
                size, avg_cost, opened_at = new_size, px, d_str
                _record_trade(user_id, secid, strategy_id, 'buy', d_str, px, new_size, fee, 0.0, 0.0)

        _save_position(user_id, secid, size, avg_cost, opened_at)
        pv = 0.0
        for s, p in _positions(user_id).items():
            px_now = close_px if s == secid else _latest_close(s, adjust, d_str, close_cache)
            pv += float(p['size']) * px_now
        equity = cash + pv
        db.execute('INSERT OR REPLACE INTO sim_equity(user_id,date,equity,cash,position_value) '
                   'VALUES(?,?,?,?,?)', (user_id, d_str, round(equity, 2), round(cash, 2), round(pv, 2)))
        prev_close = close_px

    db.execute('UPDATE sim_accounts SET cash=?,last_date=?,updated_at=? WHERE user_id=?',
               (round(cash, 2), df.index[-1].strftime('%Y-%m-%d'), db.now(), user_id))
    res = summary(user_id)
    res['advanced'] = {'start': start, 'end': df.index[-1].strftime('%Y-%m-%d'),
                       'bars': int(len(df)), 'source': data['source'], 'closedDays': closed_days}
    return res


def summary(user_id: int) -> dict:
    acc = _ensure_account(user_id)
    init_cash = float(acc['init_cash'])
    cash = float(acc['cash'])
    eq_rows = db.query('SELECT date,equity,cash,position_value FROM sim_equity '
                       'WHERE user_id=? ORDER BY date', (user_id,))
    pos_rows = db.query('SELECT * FROM sim_positions WHERE user_id=? AND size>0 ORDER BY secid', (user_id,))
    close_cache = {}
    pv = 0.0
    positions = []
    for p in pos_rows:
        px = _latest_close(p['secid'], 'qfq', acc['last_date'] or datetime.date.today().isoformat(), close_cache)
        val = float(p['size']) * px
        pv += val
        positions.append({'secid': p['secid'], 'size': float(p['size']),
                          'avgCost': round(float(p['avg_cost']), 3), 'lastClose': round(px, 3),
                          'value': round(val, 2),
                          'pnlPct': round((px / float(p['avg_cost']) - 1) * 100, 2) if p['avg_cost'] else 0,
                          'openedAt': p['opened_at']})
    equity = round(cash + pv, 2)
    dates = [r['date'] for r in eq_rows]
    curve = [round(float(r['equity']), 2) for r in eq_rows]
    max_dd = 0.0
    if curve:
        peak = curve[0]
        for v in curve:
            peak = max(peak, v)
            if peak > 0:
                max_dd = max(max_dd, (peak - v) / peak * 100.0)
    trades = [dict(r) for r in db.query('SELECT id,secid,strategy_id,side,date,price,size,amount,fee,tax,pnl '
                                        'FROM sim_trades WHERE user_id=? ORDER BY id DESC LIMIT 100', (user_id,))]
    sells = [t for t in trades if t['side'] == 'sell']
    win = len([t for t in sells if float(t['pnl'] or 0) > 0])
    return {
        'ok': True,
        'account': {'initCash': init_cash, 'cash': round(cash, 2), 'positionValue': round(pv, 2),
                    'equity': equity, 'lastDate': acc['last_date'],
                    'totalReturn': round((equity / init_cash - 1) * 100, 2) if init_cash else 0,
                    'maxDrawdown': round(max_dd, 2),
                    'tradeCount': len(sells),
                    'winRate': round(win / len(sells) * 100, 1) if sells else 0},
        'positions': positions,
        'curve': {'dates': dates, 'equity': curve},
        'trades': trades,
        'disclaimer': DISCLAIMER
    }
