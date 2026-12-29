# -*- coding: utf-8 -*-
"""行情服务：baostock 日K拉取 + SQLite 缓存。
- secid 格式与现有 APP 一致：1.600519（沪）/ 0.000001（深）
- baostock 代码：sh.600519 / sz.000001；指数另支持 1.000001（上证指数）→ sh.000001
- 复权：qfq 前复权 / hfq 后复权 / none 不复权（baostock adjustflag 2/1/3）
- 缓存表 kline_cache(secid, adjust, date, open, high, low, close, volume, amount, turnover, pct_chg)
- 增量补拉：缓存里该股最新日期 < 请求 end 或缺段时重拉缺口并覆盖。
注意：baostock 连接非线程安全，统一用一把锁串行。
"""
import threading, datetime
import db

_bs_lock = threading.Lock()
_bs = None  # 模块级 baostock 引用（延迟导入）

# 拉取/缓存起点前扩天数：一是覆盖春节/国庆长假（休市最长约 9 天），
# 二是给回测因子提供预热数据（最大窗口 MA60 约需 60 交易日 ≈ 90 自然日）。
PAD_DAYS = 120
# 覆盖判定时首根容忍天数：缓存首根晚于 start 但在此容忍内视为完整
# （前提：所有拉取都前扩 PAD_DAYS，start 附近真实存在的行情早已入缓存）。
HEAD_TOLERANCE_DAYS = 15

SEC_PREFIX = {1: 'sh.', 0: 'sz.'}


def _mod():
    global _bs
    if _bs is None:
        import baostock as bs
        _bs = bs
    return _bs


def to_bs_code(secid: str) -> str:
    m = str(secid or '').strip().split('.')
    if len(m) != 2 or m[1] != (m[1].zfill(6) if m[1].isdigit() else m[1]):
        raise ValueError(f'secid 格式错误: {secid}')
    pfx = int(m[0])
    if pfx not in SEC_PREFIX:
        raise ValueError(f'仅支持 1=沪 / 0=深 前缀: {secid}')
    return SEC_PREFIX[pfx] + m[1].zfill(6)


def _adjust_flag(adjust: str) -> str:
    return {'qfq': '2', 'hfq': '1', 'none': '3'}.get(adjust, '2')


def _ensure_login():
    bs = _mod()
    if getattr(_ensure_login, '_ok', False):
        return
    with _bs_lock:
        if getattr(_ensure_login, '_ok', False):
            return
        lg = bs.login()
        if lg.error_code != '0':
            raise RuntimeError('baostock 登录失败: ' + lg.error_msg)
        _ensure_login._ok = True


def fetch_daily(secid: str, start: str, end: str, adjust: str = 'qfq') -> list:
    """拉取并落库，返回 [{date,open,high,low,close,volume,amount,turnover,pctChg}]（升序）"""
    code = to_bs_code(secid)
    _ensure_login()
    bs = _mod()
    with _bs_lock:
        rs = bs.query_history_k_data_plus(
            code,
            'date,open,high,low,close,volume,amount,turn,pctChg',
            start_date=start, end_date=end, frequency='d', adjustflag=_adjust_flag(adjust))
        rows = []
        while rs.error_code == '0' and rs.next():
            rows.append(rs.get_row_data())
        if rs.error_code != '0':
            raise RuntimeError(f'baostock 拉取失败: {rs.error_msg}')
    out = []
    for r in rows:
        try:
            out.append({
                'date': r[0],
                'open': float(r[1] or 0), 'high': float(r[2] or 0), 'low': float(r[3] or 0),
                'close': float(r[4] or 0),
                'volume': float(r[5] or 0), 'amount': float(r[6] or 0),
                'turnover': float(r[7] or 0), 'pctChg': float(r[8] or 0)
            })
        except ValueError:
            continue
    _save_cache(secid, adjust, out)
    return out


def _save_cache(secid: str, adjust: str, rows: list):
    if not rows:
        return
    with db._lock:
        conn = db.connect()
        try:
            for r in rows:
                conn.execute('INSERT OR REPLACE INTO kline_cache VALUES(?,?,?,?,?,?,?,?,?,?,?)',
                             (secid, adjust, r['date'], r['open'], r['high'], r['low'], r['close'],
                              r['volume'], r['amount'], r['turnover'], r['pctChg']))
            conn.commit()
        finally:
            conn.close()


def _load_cache(secid: str, adjust: str, start: str, end: str) -> list:
    rows = db.query('SELECT * FROM kline_cache WHERE secid=? AND adjust=? AND date>=? AND date<=? ORDER BY date',
                    (secid, adjust, start, end))
    return [dict(r) for r in rows]


def _fmt(d) -> str:
    return d.strftime('%Y-%m-%d') if isinstance(d, (datetime.date, datetime.datetime)) else str(d)


def get_daily(secid: str, start, end, adjust: str = 'qfq') -> dict:
    """优先读缓存；缓存覆盖不满则走 baostock 补拉。
    覆盖判定：首根 <= start+HEAD_TOLERANCE（容忍长假）且末根距 end <= 3 自然日。
    返回 {rows, source, start, end, adjust, warmup}"""
    start, end = _fmt(start), _fmt(end)
    pad_start = (datetime.date.fromisoformat(start) - datetime.timedelta(days=PAD_DAYS)).isoformat()
    cached = _load_cache(secid, adjust, pad_start, end)
    full = False
    if cached:
        first, last = cached[0]['date'], cached[-1]['date']
        head_ok = first <= (datetime.date.fromisoformat(start)
                            + datetime.timedelta(days=HEAD_TOLERANCE_DAYS)).isoformat()
        end_dt = datetime.date.fromisoformat(end)
        last_dt = datetime.date.fromisoformat(last)
        full = head_ok and (end_dt - last_dt).days <= 3
    if full:
        rows = _rows_from(cached)
    else:
        rows = fetch_daily(secid, pad_start, end, adjust)
    warmup = 0
    for r in rows:
        if r['date'] >= start:
            break
        warmup += 1
    return {'rows': rows, 'source': 'cache' if full else 'baostock',
            'start': start, 'end': end, 'adjust': adjust, 'warmup': warmup}


def _rows_from(cached: list) -> list:
    return [{'date': r['date'], 'open': r['open'], 'high': r['high'], 'low': r['low'], 'close': r['close'],
             'volume': r['volume'], 'amount': r['amount'], 'turnover': r['turnover'], 'pctChg': r['pct_chg']}
            for r in cached]
