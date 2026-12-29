# -*- coding: utf-8 -*-
"""策略平台后端 API（FastAPI）
启动：E:/.../strategy-server 下  python -m uvicorn main:app --host 127.0.0.1 --port 8018
或    python main.py                     （内置 uvicorn.run，端口取环境变量 STRATEGY_PORT 默认 8018）

接口一览：
  POST /api/register            {username,password} -> {userId,username}
  POST /api/login               {username,password} -> {token,userId,username}
  GET  /api/strategies          (auth) -> {list:[...]}
  POST /api/strategies          (auth) {name,desc,tags,visibility,spec} -> {id,version}
  PUT  /api/strategies/{sid}    (auth) 更新（版本+1，旧版本入 strategy_versions）
  DELETE /api/strategies/{sid}  (auth)
  GET  /api/strategies/{sid}    (auth) -> {id,name,desc,tags,visibility,version,spec,versions:[...]}
  POST /api/backtest            (auth) {strategyId?|spec, secid, startDate, endDate, adjust?, cost?, benchmark?} -> 报告
  GET  /api/backtests           (auth) -> {list:[...]}（个人回测记录）
  GET  /api/factors             -> 因子清单（前端编辑器动态渲染用）
  GET  /api/health              -> {ok:true}
  二期：虚拟模拟账户 /api/sim/*、策略社区 /api/community/*、信号监控 /api/monitor/*
"""
import os
import market, engine, factors, simulator, community, monitor, optimizer, ops
import db as store
import auth as authmod
from common import check_words as _check_words, FORBIDDEN_WORDS
from fastapi import FastAPI, Depends, HTTPException, Body
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from typing import Optional
import json, datetime

app = FastAPI(title='股票盯盘-策略平台后端', version='0.1.0')
app.add_middleware(
    CORSMiddleware, allow_origins=['*'], allow_methods=['*'], allow_headers=['*'])
ops.install_middleware(app)

store.init()
ops.backup_if_needed()

FACTOR_CATALOG = [
    {'group': '均线趋势', 'items': [
        {'id': 'ma_cross_up', 'label': 'MA金叉', 'params': {'short': 5, 'long': 20}},
        {'id': 'ma_cross_down', 'label': 'MA死叉', 'params': {'short': 5, 'long': 20}},
        {'id': 'ma_above', 'label': '价格站上均线', 'params': {'n': 20}},
        {'id': 'ma_below', 'label': '价格跌破均线', 'params': {'n': 20}},
        {'id': 'ma_bull', 'label': '均线多头排列', 'params': {'a': 5, 'b': 10, 'c': 20}},
        {'id': 'ma_bear', 'label': '均线空头排列', 'params': {'a': 5, 'b': 10, 'c': 20}}]},
    {'group': '动量指标', 'items': [
        {'id': 'macd_cross_up', 'label': 'MACD金叉', 'params': {}},
        {'id': 'macd_cross_down', 'label': 'MACD死叉', 'params': {}},
        {'id': 'macd_hist_expand', 'label': '红柱放大', 'params': {}},
        {'id': 'macd_hist_shrink', 'label': '红柱收缩', 'params': {}}]},
    {'group': '超买超卖', 'items': [
        {'id': 'kdj_cross_up', 'label': 'KDJ金叉', 'params': {'n': 9}},
        {'id': 'kdj_cross_down', 'label': 'KDJ死叉', 'params': {'n': 9}},
        {'id': 'kdj_gold', 'label': 'KDJ低位金叉', 'params': {'n': 9, 'threshold': 30}},
        {'id': 'rsi_range', 'label': 'RSI区间', 'params': {'n': 14, 'low': 30, 'high': 70}},
        {'id': 'rsi_over', 'label': 'RSI超买', 'params': {'n': 14, 'high': 70}},
        {'id': 'rsi_under', 'label': 'RSI超卖', 'params': {'n': 14, 'low': 30}},
        {'id': 'cci_range', 'label': 'CCI区间', 'params': {'n': 14, 'low': -100, 'high': 100}},
        {'id': 'boll_touch_upper', 'label': 'BOLL触上轨', 'params': {'n': 20, 'k': 2}},
        {'id': 'boll_touch_lower', 'label': 'BOLL触下轨', 'params': {'n': 20, 'k': 2}}]},
    {'group': '量价关系', 'items': [
        {'id': 'vol_expand', 'label': '放量', 'params': {'n': 5, 'threshold': 1.5}},
        {'id': 'vol_shrink', 'label': '缩量', 'params': {'n': 5, 'threshold': 0.7}},
        {'id': 'obv_div_up', 'label': 'OBV顶背离', 'params': {'n': 20}},
        {'id': 'obv_div_down', 'label': 'OBV底背离', 'params': {'n': 20}}]},
    {'group': '波动过滤', 'items': [
        {'id': 'atr_range', 'label': 'ATR波动区间%', 'params': {'n': 14, 'low': 0, 'high': 6}},
        {'id': 'vol_narrow', 'label': '波动收敛', 'params': {'n': 20, 'k': 2, 'threshold': 8}}]},
    {'group': '形态规则', 'items': [
        {'id': 'new_high', 'label': '创N日新高', 'params': {'n': 20}},
        {'id': 'new_low', 'label': '创N日新低', 'params': {'n': 20}},
        {'id': 'up_streak', 'label': '连续上涨N期', 'params': {'n': 3}},
        {'id': 'down_streak', 'label': '连续下跌N期', 'params': {'n': 3}},
        {'id': 'break_high', 'label': '突破N期高点', 'params': {'n': 20}},
        {'id': 'break_low', 'label': '跌破N期低点', 'params': {'n': 20}}]},
    {'group': '选股过滤', 'items': [
        {'id': 'price_range', 'label': '价格区间', 'params': {'low': 0, 'high': 9999}},
        {'id': 'pct_range', 'label': '涨跌幅区间%', 'params': {'low': -11, 'high': 11}}]},
]

# ---------------- 账户 ----------------
class Cred(BaseModel):
    username: str
    password: str


@app.post('/api/register')
def register(c: Cred):
    uid = authmod.register(c.username, c.password)
    return {'ok': True, 'userId': uid, 'username': c.username.strip()}


@app.post('/api/login')
def login(c: Cred):
    return {'ok': True, **authmod.login(c.username, c.password)}


# ---------------- 策略 CRUD ----------------
class StrategyIn(BaseModel):
    name: str = Field(min_length=1, max_length=40)
    desc: str = ''
    tags: str = ''
    visibility: str = 'private'
    spec: dict


def _own_strategy(sid: int, user: dict):
    row = store.query('SELECT * FROM strategies WHERE id=?', (sid,), one=True)
    if not row or row['user_id'] != user['userId']:
        raise HTTPException(404, '策略不存在或无权访问')
    return row


@app.get('/api/strategies')
def list_strategies(user: dict = Depends(authmod.auth)):
    rows = store.query('SELECT id,name,desc,tags,visibility,version,updated_at FROM strategies '
                       'WHERE user_id=? ORDER BY updated_at DESC', (user['userId'],))
    return {'ok': True, 'list': [dict(r) for r in rows]}


@app.post('/api/strategies')
def create_strategy(s: StrategyIn, user: dict = Depends(authmod.auth)):
    _check_words(s.name); _check_words(s.desc)
    _validate_spec(s.spec)
    now = store.now()
    sid = store.execute(
        'INSERT INTO strategies(user_id,name,desc,tags,visibility,version,spec_json,created_at,updated_at) '
        'VALUES(?,?,?,?,?,1,?,?,?)',
        (user['userId'], s.name.strip(), s.desc.strip(), s.tags.strip(), s.visibility, json.dumps(s.spec, ensure_ascii=False), now, now))
    store.execute('INSERT INTO strategy_versions(strategy_id,version,spec_json,created_at) VALUES(?,?,?,?)',
                  (sid, 1, json.dumps(s.spec, ensure_ascii=False), now))
    return {'ok': True, 'id': sid, 'version': 1}


@app.put('/api/strategies/{sid}')
def update_strategy(sid: int, s: StrategyIn, user: dict = Depends(authmod.auth)):
    row = _own_strategy(sid, user)
    _check_words(s.name); _check_words(s.desc)
    _validate_spec(s.spec)
    now = store.now()
    ver = row['version'] + 1
    store.execute('UPDATE strategies SET name=?,desc=?,tags=?,visibility=?,version=?,spec_json=?,updated_at=? WHERE id=?',
                  (s.name.strip(), s.desc.strip(), s.tags.strip(), s.visibility, ver,
                   json.dumps(s.spec, ensure_ascii=False), now, sid))
    store.execute('INSERT INTO strategy_versions(strategy_id,version,spec_json,created_at) VALUES(?,?,?,?)',
                  (sid, ver, json.dumps(s.spec, ensure_ascii=False), now))
    return {'ok': True, 'id': sid, 'version': ver}


@app.delete('/api/strategies/{sid}')
def delete_strategy(sid: int, user: dict = Depends(authmod.auth)):
    _own_strategy(sid, user)
    store.execute('DELETE FROM strategies WHERE id=?', (sid,))
    store.execute('DELETE FROM strategy_versions WHERE strategy_id=?', (sid,))
    return {'ok': True}


@app.get('/api/strategies/{sid}')
def get_strategy(sid: int, user: dict = Depends(authmod.auth)):
    row = _own_strategy(sid, user)
    vers = store.query('SELECT version,created_at FROM strategy_versions WHERE strategy_id=? ORDER BY version DESC', (sid,))
    return {'ok': True, **{k: row[k] for k in ('id', 'name', 'desc', 'tags', 'visibility', 'version')},
            'spec': json.loads(row['spec_json']),
            'versions': [dict(v) for v in vers]}


# ---------------- 回测 ----------------
class BacktestIn(BaseModel):
    secid: str
    startDate: str
    endDate: str
    adjust: str = 'qfq'
    spec: Optional[dict] = None          # 直接传 spec
    strategyId: Optional[int] = None     # 或传已保存策略 id
    benchmark: Optional[str] = None      # 基准 secid（如 1.000001 上证指数）
    cost: Optional[dict] = None


@app.post('/api/backtest')
def backtest(b: BacktestIn, user: dict = Depends(authmod.auth)):
    if b.strategyId:
        row = _own_strategy(b.strategyId, user)
        spec = json.loads(row['spec_json'])
        sid = b.strategyId
    elif b.spec:
        spec = b.spec
        sid = None
    else:
        raise HTTPException(400, '缺少策略（spec 或 strategyId）')
    _validate_spec(spec)

    cost = dict(b.cost or {})
    try:
        data = market.get_daily(b.secid, b.startDate, b.endDate, b.adjust)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(502, f'行情数据拉取失败: {e}')
    if len(data['rows']) - data.get('warmup', 0) < 30:
        raise HTTPException(400, f'回测区间行情不足（仅 {len(data["rows"]) - data.get("warmup", 0)} 根日K），请扩大时间范围')
    if b.benchmark:
        try:
            bd = market.get_daily(b.benchmark, b.startDate, b.endDate, 'none')
            cost['benchRows'] = bd['rows']
        except Exception:
            cost['benchRows'] = None
    cost['dataInfo'] = {'source': data['source'], 'secid': b.secid, 'adjust': b.adjust,
                        'fetchedAt': store.now(), 'missing': '缺失日按自然日容忍，停牌日无K线'}
    try:
        report = engine.simulate(data['rows'], spec, b.benchmark, cost, start=b.startDate)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, f'回测计算失败: {e}')
    # 落库个人回测记录
    store.execute(
        'INSERT INTO backtests(strategy_id,user_id,secid,name,start_date,end_date,period,adjust,report_json,created_at) '
        'VALUES(?,?,?,?,?,?,?,?,?,?)',
        (sid, user['userId'], b.secid, spec.get('meta', {}).get('name', ''), b.startDate, b.endDate,
         'd', b.adjust, json.dumps(report, ensure_ascii=False), store.now()))
    report['backtestId'] = store.query('SELECT last_insert_rowid() AS id', one=True)['id'] if True else None
    return {'ok': True, 'report': report}


@app.get('/api/backtests')
def list_backtests(user: dict = Depends(authmod.auth)):
    rows = store.query('SELECT id,strategy_id,secid,name,start_date,end_date,adjust,created_at FROM backtests '
                       'WHERE user_id=? ORDER BY id DESC LIMIT 100', (user['userId'],))
    return {'ok': True, 'list': [dict(r) for r in rows]}


# ---------------- 三期增强：参数网格寻优 ----------------
class OptimizeIn(BaseModel):
    strategyId: Optional[int] = None
    spec: Optional[dict] = None
    secid: str
    startDate: str
    endDate: str
    adjust: str = 'qfq'
    factor: str
    param: str
    values: list
    metric: str = 'score'
    cost: Optional[dict] = None


@app.post('/api/optimize')
def optimize_params(b: OptimizeIn, user: dict = Depends(authmod.auth)):
    if b.strategyId:
        spec = json.loads(_own_strategy(b.strategyId, user)['spec_json'])
    elif b.spec:
        spec = b.spec
    else:
        raise HTTPException(400, '缺少策略（spec 或 strategyId）')
    _validate_spec(spec)
    try:
        data = market.get_daily(b.secid, b.startDate, b.endDate, b.adjust)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(502, f'行情数据拉取失败: {e}')
    if len(data['rows']) - data.get('warmup', 0) < 30:
        raise HTTPException(400, '回测区间行情不足（需≥30 根日K）')
    try:
        return optimizer.optimize(spec, data['rows'], b.startDate, b.factor, b.param,
                                  b.values, b.metric, b.cost)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, f'参数寻优失败: {e}')


@app.get('/api/factors')
def factor_catalog():
    return {'ok': True, 'groups': FACTOR_CATALOG}


@app.get('/api/health')
def health():
    return {
        'ok': True,
        'time': store.now(),
        'version': '1.15.0',
        'db': 'ok',
        'backups': len(ops.list_backups()),
    }


@app.get('/api/ops/preflight')
def ops_preflight(user: dict = Depends(authmod.auth)):
    """只读自检摘要（需登录），供 App 内查看本机后端运行状态。"""
    p = ops.preflight(os.environ.get('STRATEGY_HOST', '127.0.0.1'),
                      int(os.environ.get('STRATEGY_PORT', '8018')))
    return {
        'ok': p['ok'],
        'db': p['db'],
        'disk_free_gb': p['disk_free_gb'],
        'backup_count': p['backup_count'],
        'last_backup': p['last_backup'],
        'deps': p['deps'],
    }


# ---------------- 二期：虚拟模拟账户仿真 ----------------
class SimRunIn(BaseModel):
    strategyId: int
    secid: str
    startDate: Optional[str] = None
    endDate: Optional[str] = None
    adjust: str = 'qfq'


class SimResetIn(BaseModel):
    initCash: float = 1000000


@app.get('/api/sim/account')
def sim_account(user: dict = Depends(authmod.auth)):
    return simulator.summary(user['userId'])


@app.post('/api/sim/run')
def sim_run(b: SimRunIn, user: dict = Depends(authmod.auth)):
    row = _own_strategy(b.strategyId, user)
    spec = json.loads(row['spec_json'])
    try:
        return simulator.advance(user['userId'], spec, b.strategyId, b.secid,
                                 b.startDate, b.endDate, b.adjust)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except RuntimeError as e:
        raise HTTPException(502, str(e))
    except Exception as e:
        raise HTTPException(500, f'模拟撮合失败: {e}')


@app.post('/api/sim/reset')
def sim_reset(b: SimResetIn = SimResetIn(), user: dict = Depends(authmod.auth)):
    try:
        return simulator.reset(user['userId'], b.initCash)
    except ValueError as e:
        raise HTTPException(400, str(e))


# ---------------- 二期：策略社区互动 ----------------
class CommunityPublishIn(BaseModel):
    strategyId: int
    visibility: str = 'public'


class CommentIn(BaseModel):
    content: str


@app.get('/api/community/strategies')
def community_list(q: str = '', sort: str = 'latest', limit: int = 50,
                   user: dict = Depends(authmod.auth)):
    return community.list_public(user['userId'], q, sort, limit)


@app.get('/api/community/me')
def community_me(user: dict = Depends(authmod.auth)):
    return community.me_summary(user['userId'])


@app.post('/api/community/publish')
def community_publish(b: CommunityPublishIn, user: dict = Depends(authmod.auth)):
    try:
        return community.publish(b.strategyId, user['userId'], b.visibility)
    except LookupError as e:
        raise HTTPException(404, str(e))


@app.post('/api/community/strategies/{sid}/like')
def community_like(sid: int, user: dict = Depends(authmod.auth)):
    try:
        return community.toggle('community_likes', sid, user['userId'])
    except LookupError as e:
        raise HTTPException(404, str(e))


@app.post('/api/community/strategies/{sid}/favorite')
def community_favorite(sid: int, user: dict = Depends(authmod.auth)):
    try:
        return community.toggle('community_favorites', sid, user['userId'])
    except LookupError as e:
        raise HTTPException(404, str(e))


@app.get('/api/community/strategies/{sid}')
def community_detail(sid: int, user: dict = Depends(authmod.auth)):
    d = community.detail(sid, user['userId'])
    if not d:
        raise HTTPException(404, '公开策略不存在')
    return {'ok': True, **d}


@app.post('/api/community/strategies/{sid}/clone')
def community_clone(sid: int, user: dict = Depends(authmod.auth)):
    """把公开策略复制一份到「我的策略」（私有），不继承原作者身份。"""
    d = community.detail(sid, user['userId'])
    if not d:
        raise HTTPException(404, '公开策略不存在')
    if d.get('isMine') or d.get('userId') == user['userId']:
        raise HTTPException(400, '不能克隆自己的策略，请到「我的策略」直接编辑')
    name = (d.get('name') or '未命名策略') + '（克隆）'
    spec = d.get('spec') or {}
    _check_words(name)
    _validate_spec(spec)
    now = store.now()
    s_json = json.dumps(spec, ensure_ascii=False)
    new_id = store.execute(
        'INSERT INTO strategies(user_id,name,desc,tags,visibility,version,spec_json,created_at,updated_at) '
        'VALUES(?,?,?,?,?,1,?,?,?)',
        (user['userId'], name[:60], '克隆自社区公开策略，仅供学习统计', '克隆', 'private', s_json, now, now))
    store.execute('INSERT INTO strategy_versions(strategy_id,version,spec_json,created_at) VALUES(?,?,?,?)',
                  (new_id, 1, s_json, now))
    return {'ok': True, 'id': new_id, 'name': name[:60], 'version': 1}


@app.get('/api/community/strategies/{sid}/comments')
def community_comments(sid: int, user: dict = Depends(authmod.auth)):
    if not community._public_strategy(sid, user['userId']):
        raise HTTPException(404, '公开策略不存在')
    return {'ok': True, 'list': community.comments(sid)}


@app.post('/api/community/strategies/{sid}/comments')
def community_add_comment(sid: int, b: CommentIn, user: dict = Depends(authmod.auth)):
    try:
        return community.add_comment(sid, user['userId'], b.content)
    except LookupError as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.delete('/api/community/comments/{cid}')
def community_del_comment(cid: int, user: dict = Depends(authmod.auth)):
    try:
        return community.delete_comment(cid, user['userId'])
    except LookupError as e:
        raise HTTPException(404, str(e))


# ---------------- 二期：信号监控与漂移告警 ----------------
class WatchIn(BaseModel):
    strategyId: int
    secid: str
    adjust: str = 'qfq'


class MonitorScanIn(BaseModel):
    strategyId: int
    secid: str
    window: int = 20
    endDate: Optional[str] = None
    adjust: str = 'qfq'


@app.get('/api/monitor/watches')
def monitor_watches(user: dict = Depends(authmod.auth)):
    return monitor.list_watches(user['userId'])


@app.post('/api/monitor/watches')
def monitor_add_watch(b: WatchIn, user: dict = Depends(authmod.auth)):
    try:
        return monitor.add_watch(user['userId'], b.strategyId, b.secid, b.adjust)
    except LookupError as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.delete('/api/monitor/watches/{wid}')
def monitor_del_watch(wid: int, user: dict = Depends(authmod.auth)):
    try:
        return monitor.delete_watch(user['userId'], wid)
    except LookupError as e:
        raise HTTPException(404, str(e))


@app.post('/api/monitor/scan')
def monitor_scan(b: MonitorScanIn, user: dict = Depends(authmod.auth)):
    try:
        return monitor.scan(user['userId'], b.strategyId, b.secid, b.window, b.endDate, b.adjust)
    except LookupError as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))
    except RuntimeError as e:
        raise HTTPException(502, str(e))
    except Exception as e:
        raise HTTPException(500, f'信号扫描失败: {e}')


@app.get('/api/monitor/alerts')
def monitor_alerts(unreadOnly: bool = False, limit: int = 100, user: dict = Depends(authmod.auth)):
    return monitor.list_alerts(user['userId'], unreadOnly, limit)


@app.post('/api/monitor/alerts/read')
def monitor_read(aid: Optional[int] = None, user: dict = Depends(authmod.auth)):
    return monitor.mark_read(user['userId'], aid)


def _validate_spec(spec: dict):
    buy, sell = (spec or {}).get('buy') or {}, (spec or {}).get('sell') or {}
    if not (buy.get('conds') or []):
        raise HTTPException(400, '买入条件为空，请至少配置一个买入条件')
    if not (sell.get('conds') or []) and not (sell.get('rules') or {}):
        raise HTTPException(400, '卖出条件为空（条件与止盈止损规则至少配置其一）')
    for sec in (buy, sell):
        for c in (sec.get('conds') or []):
            if c.get('factor') not in factors.FACTORS:
                raise HTTPException(400, f'未知因子: {c.get("factor")}')


if __name__ == '__main__':
    import uvicorn
    uvicorn.run(app, host=os.environ.get('STRATEGY_HOST', '127.0.0.1'),
                port=int(os.environ.get('STRATEGY_PORT', '8018')))
