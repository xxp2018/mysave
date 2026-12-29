# -*- coding: utf-8 -*-
"""信号监控与漂移告警（二期）：
- 监控项：用户已保存策略 × 标的；扫描最近 window 个交易日的策略信号（次日开盘成交口径）。
- 漂移基线：该策略/标的最近一次回测报告内同窗口的信号（数量、买卖方向）；
  另结合行情新鲜度与模拟账户回撤生成告警。
- 每条告警写库，可查询与标记已读；告警只做统计提示，不构成投资建议。
"""
import datetime
import json
import pandas as pd
import db
import factors
import engine
import market

DISCLAIMER = '信号监控与漂移告警仅为历史统计与口径对照，不构成投资建议，不接实盘；差异可能来自行情复权或数据更新。'
MAX_WINDOW = 120
STALE_DAYS = 7


def add_watch(user_id: int, strategy_id: int, secid: str, adjust: str = 'qfq') -> dict:
    row = db.query('SELECT * FROM strategies WHERE id=? AND user_id=?', (strategy_id, user_id), one=True)
    if not row:
        raise LookupError('策略不存在或无权访问')
    market.to_bs_code(secid)
    exists = db.query('SELECT id FROM monitor_watches WHERE user_id=? AND strategy_id=? AND secid=? AND adjust=?',
                      (user_id, strategy_id, secid, adjust), one=True)
    if exists:
        return {'ok': True, 'id': exists['id'], 'exists': True}
    wid = db.execute('INSERT INTO monitor_watches(user_id,strategy_id,secid,adjust,created_at) VALUES(?,?,?,?,?)',
                     (user_id, strategy_id, secid, adjust, db.now()))
    return {'ok': True, 'id': wid, 'exists': False}


def list_watches(user_id: int) -> dict:
    rows = db.query('SELECT w.*, s.name AS strategy_name FROM monitor_watches w '
                    'LEFT JOIN strategies s ON s.id=w.strategy_id '
                    'WHERE w.user_id=? ORDER BY w.id DESC', (user_id,))
    return {'ok': True, 'list': [dict(r) for r in rows], 'disclaimer': DISCLAIMER}


def delete_watch(user_id: int, wid: int) -> dict:
    row = db.query('SELECT id FROM monitor_watches WHERE id=? AND user_id=?', (wid, user_id), one=True)
    if not row:
        raise LookupError('监控项不存在')
    db.execute('DELETE FROM monitor_watches WHERE id=?', (wid,))
    return {'ok': True}


def _signals_in_window(rows: list, spec: dict, window_start: str, end_date: str) -> tuple:
    df_full = factors.to_dataframe(rows)
    rules = (spec.get('sell') or {}).get('rules') or {}
    buy = factors.combine((spec.get('buy') or {}), df_full)
    sell = factors.combine((spec.get('sell') or {}), df_full) | engine._rule_exits(df_full, rules)
    eb = buy.shift(1).fillna(False).astype(bool)
    es = sell.shift(1).fillna(False).astype(bool)
    w0, w1 = pd.Timestamp(window_start), pd.Timestamp(end_date)
    df = df_full[(df_full.index >= w0) & (df_full.index <= w1)]
    eb = eb[(eb.index >= w0) & (eb.index <= w1)]
    es = es[(es.index >= w0) & (es.index <= w1)]
    pts = []
    for d, r in df[eb].iterrows():
        pts.append({'date': d.strftime('%Y-%m-%d'), 'type': 'buy', 'price': round(float(r['open']), 3)})
    for d, r in df[es].iterrows():
        pts.append({'date': d.strftime('%Y-%m-%d'), 'type': 'sell', 'price': round(float(r['open']), 3)})
    pts.sort(key=lambda x: x['date'])
    return pts, df


def _save_alert(user_id, strategy_id, secid, atype, level, title, detail, alert_date) -> bool:
    dup = db.query('SELECT 1 FROM signal_alerts WHERE user_id=? AND type=? AND strategy_id=? AND secid=? '
                   'AND alert_date=?', (user_id, atype, strategy_id, secid, alert_date), one=True)
    if dup:
        return False
    db.execute('INSERT INTO signal_alerts(user_id,strategy_id,secid,type,level,title,detail,alert_date,read,created_at) '
               'VALUES(?,?,?,?,?,?,?,?,0,?)',
               (user_id, strategy_id, secid, atype, level, title, detail, alert_date, db.now()))
    return True


def scan(user_id: int, strategy_id: int, secid: str, window: int = 20,
         end_date: str = None, adjust: str = 'qfq') -> dict:
    row = db.query('SELECT * FROM strategies WHERE id=? AND user_id=?', (strategy_id, user_id), one=True)
    if not row:
        raise LookupError('策略不存在或无权访问')
    market.to_bs_code(secid)
    window = max(5, min(MAX_WINDOW, int(window or 20)))
    end_date = end_date or datetime.date.today().isoformat()
    # 前扩 120 自然日给 MA60 等长窗口因子预热
    start = (datetime.date.fromisoformat(end_date) - datetime.timedelta(days=window + 120)).isoformat()
    window_start = (datetime.date.fromisoformat(end_date) - datetime.timedelta(days=window)).isoformat()
    spec = json.loads(row['spec_json'])
    try:
        data = market.get_daily(secid, start, end_date, adjust)
    except ValueError as e:
        raise ValueError(str(e))
    except Exception as e:
        raise RuntimeError(f'行情数据拉取失败: {e}')
    signals, df = _signals_in_window(data['rows'], spec, window_start, end_date)
    if len(df) == 0:
        raise ValueError(f'{window_start} ~ {end_date} 区间无有效日K行情')

    # 回测基线：同策略同标的最近一次回测报告，截取相同日期窗口的信号
    bt = db.query('SELECT report_json,start_date,end_date FROM backtests '
                  'WHERE user_id=? AND strategy_id=? AND secid=? ORDER BY id DESC LIMIT 1',
                  (user_id, strategy_id, secid), one=True)
    base_signals = []
    if bt:
        rep = json.loads(bt['report_json'])
        base_signals = [s for s in (rep.get('signals') or [])
                        if window_start <= s.get('date', '') <= end_date]
    live_buy = [s for s in signals if s['type'] == 'buy']
    live_sell = [s for s in signals if s['type'] == 'sell']
    base_buy = [s for s in base_signals if s.get('type') == 'buy']
    base_sell = [s for s in base_signals if s.get('type') == 'sell']

    alerts = []
    if bt:
        diff = len(signals) - len(base_signals)
        rel = abs(diff) / max(1, len(base_signals))
        if abs(diff) >= 3 or rel >= 0.6:
            alerts.append(('signal_drift', 'warn', '信号频率漂移',
                           f'近{window}日实时扫描 {len(signals)} 个信号（买{len(live_buy)}/卖{len(live_sell)}），'
                           f'回测同期 {len(base_signals)} 个（买{len(base_buy)}/卖{len(base_sell)}），偏差 {diff:+d}。',
                           end_date))
        if (len(base_buy) > 0 and len(live_buy) == 0 and len(live_sell) > 0) or \
           (len(base_sell) > 0 and len(live_sell) == 0 and len(live_buy) > 0):
            alerts.append(('direction_flip', 'warn', '信号方向翻转',
                           '实时扫描与回测同期的买入/卖出方向完全相反，请检查行情复权或数据更新。', end_date))
    else:
        alerts.append(('no_baseline', 'info', '暂无回测基线',
                       '该策略/标的尚无回测记录，本次仅展示实时信号；先跑一次回测即可开启漂移对照。', end_date))

    last_bar = df.index[-1].strftime('%Y-%m-%d')
    stale = (datetime.date.today() - datetime.date.fromisoformat(last_bar)).days
    if stale > STALE_DAYS:
        alerts.append(('stale_data', 'warn', '行情数据滞后',
                       f'最新日K为 {last_bar}，距今天 {stale} 天，可能处于休市或数据源未更新。', last_bar))

    eq = db.query('SELECT equity FROM sim_equity WHERE user_id=? ORDER BY date DESC LIMIT 60', (user_id,))
    if len(eq) >= 10:
        vals = [float(r['equity']) for r in eq][::-1]
        peak = vals[0]
        dd = 0.0
        for v in vals:
            peak = max(peak, v)
            if peak > 0:
                dd = max(dd, (peak - v) / peak * 100.0)
        if dd >= 10:
            alerts.append(('sim_drawdown', 'warn', '模拟账户回撤告警',
                           f'虚拟模拟账户近 {len(vals)} 个净值日最大回撤 {dd:.2f}%，请复核策略风控规则。', last_bar))

    for atype, level, title, detail, adate in alerts:
        _save_alert(user_id, strategy_id, secid, atype, level, title, detail, adate)

    last_sig = signals[-1] if signals else None
    db.execute('UPDATE monitor_watches SET last_scan_at=?,last_signal=?,last_alert_count=? '
               'WHERE user_id=? AND strategy_id=? AND secid=? AND adjust=?',
               (db.now(), json.dumps(last_sig, ensure_ascii=False) if last_sig else '',
                len([a for a in alerts if a[1] == 'warn']), user_id, strategy_id, secid, adjust))
    return {'ok': True, 'strategyId': strategy_id, 'strategyName': row['name'], 'secid': secid,
            'window': window, 'endDate': last_bar, 'dataSource': data['source'],
            'signals': signals, 'baseline': base_signals, 'hasBaseline': bool(bt),
            'alerts': [{'type': a[0], 'level': a[1], 'title': a[2], 'detail': a[3], 'date': a[4]} for a in alerts],
            'disclaimer': DISCLAIMER}


def list_alerts(user_id: int, unread_only: bool = False, limit: int = 100) -> dict:
    sql = 'SELECT * FROM signal_alerts WHERE user_id=?' + (' AND read=0' if unread_only else '')
    sql += ' ORDER BY id DESC LIMIT ?'
    rows = db.query(sql, (user_id, max(1, min(200, int(limit or 100)))))
    unread = db.query('SELECT COUNT(*) AS c FROM signal_alerts WHERE user_id=? AND read=0', (user_id,), one=True)['c']
    return {'ok': True, 'list': [dict(r) for r in rows], 'unread': int(unread), 'disclaimer': DISCLAIMER}


def mark_read(user_id: int, aid=None) -> dict:
    if aid is None:
        db.execute('UPDATE signal_alerts SET read=1 WHERE user_id=?', (user_id,))
    else:
        db.execute('UPDATE signal_alerts SET read=1 WHERE user_id=? AND id=?', (user_id, aid))
    unread = db.query('SELECT COUNT(*) AS c FROM signal_alerts WHERE user_id=? AND read=0', (user_id,), one=True)['c']
    return {'ok': True, 'unread': int(unread)}
