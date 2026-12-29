# -*- coding: utf-8 -*-
"""参数网格寻优：对策略中某个因子的单个参数做有限网格扫描，复用回测引擎口径。

仅做历史统计对照，不构成投资建议；不承诺收益，不自动修改用户已保存策略。
"""
import copy
import engine

MAX_GRID = 20
DISCLAIMER = ('参数寻优仅对历史数据进行有限网格对照，存在过拟合风险，'
              '不构成投资建议，不承诺收益；历史表现不代表未来表现。')


def _select_metric(m, metric):
    if metric == 'maxDrawdown':
        return -float(m.get('maxDrawdown') or 0)  # 回撤越小越好，统一为越大越优
    if metric == 'profitLossRatio':
        return float(m.get('profitLossRatio') or 0)
    if metric == 'winRate':
        return float(m.get('winRate') or 0)
    if metric == 'annualReturn':
        return float(m.get('annualReturn') or 0)
    if metric == 'tradeCount':
        return float(m.get('tradeCount') or 0)
    # 默认综合分：收益为主，兼顾回撤惩罚
    return float(m.get('totalReturn') or 0) - 0.5 * float(m.get('maxDrawdown') or 0)


def _locate(spec, factor_id, param_name):
    """返回命中 (section, index) 列表，并校验参数存在。"""
    hits = []
    for sec in ('buy', 'sell'):
        conds = (spec.get(sec) or {}).get('conds') or []
        for i, c in enumerate(conds):
            if c.get('factor') == factor_id:
                if param_name not in (c.get('params') or {}):
                    raise ValueError(f'因子「{factor_id}」不含参数「{param_name}」')
                hits.append((sec, i))
    if not hits:
        raise ValueError(f'策略中未使用因子「{factor_id}」，无法优化该因子参数')
    return hits


def optimize(spec, rows, start, factor_id, param_name, values, metric='score', cost=None):
    values = list(values or [])
    if not values:
        raise ValueError('参数取值列表为空')
    if len(values) > MAX_GRID:
        raise ValueError(f'单次寻优最多 {MAX_GRID} 组参数')
    cleaned = []
    for v in values:
        if isinstance(v, bool) or not isinstance(v, (int, float)):
            raise ValueError('参数取值必须为数字')
        if abs(float(v)) > 100000:
            raise ValueError('参数取值超出合理范围')
        cleaned.append(int(v) if isinstance(v, int) else float(v))
    hits = _locate(spec, factor_id, param_name)
    results = []
    for v in cleaned:
        s = copy.deepcopy(spec)
        for sec, i in hits:
            s[sec]['conds'][i].setdefault('params', {})[param_name] = v
        rep = engine.simulate(rows, s, cost=cost, start=start)
        m = rep['metrics']
        results.append({
            'value': v,
            'metrics': m,
            'score': round(_select_metric(m, metric), 2)
        })
    results.sort(key=lambda x: x['score'], reverse=True)
    best = results[0]
    best_spec = copy.deepcopy(spec)
    for sec, i in hits:
        best_spec[sec]['conds'][i].setdefault('params', {})[param_name] = best['value']
    return {
        'ok': True,
        'factor': factor_id,
        'param': param_name,
        'metric': metric,
        'count': len(results),
        'results': results,
        'bestValue': best['value'],
        'bestMetrics': best['metrics'],
        'bestSpec': best_spec,
        'disclaimer': DISCLAIMER
    }
