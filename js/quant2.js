/* 量化策略实验室二期（v1.14.0）：虚拟模拟账户 / 策略社区互动 / 信号监控与漂移告警。
   依赖：app.js 在 init 时先注入 window.Quant，再调用 window.Quant2Init(window.Quant)。
   页面：模拟账户 / 策略社区 / 信号监控（均由我的策略页签共用顶部工具条）。 */
(function () {
  'use strict';

  var Q = null;              /* window.Quant（api/esc/toast/makeChart/...） */
  var S = {
    sim: null,
    comm: { q: '', sort: 'latest', list: [], me: null, detail: null },
    mon: { watches: [], alerts: [], scan: null }
  };

  /* ---------------- 通用工具 ---------------- */
  function api(m, p, b) { return Q.api(m, p, b); }
  function esc(v) { return Q.esc(v == null ? '' : v); }
  function toast(a, b, c) { Q.toast(a, b, c); }
  function val(sel) { return Q.val(sel); }
  function body() { return document.getElementById('quantViewBody'); }
  function money(v) { return '¥' + Number(v || 0).toLocaleString('zh-CN', { maximumFractionDigits: 2 }); }
  function pct(v) { return v == null ? '--' : (v > 0 ? '+' : '') + Number(v).toFixed(2) + '%'; }
  function cls(v) { return v > 0 ? 'up' : (v < 0 ? 'down' : 'flat'); }
  function today() {
    var d = new Date();
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }
  function stratOptions(sel) {
    var list = (Q.state && Q.state.list) || [];
    if (!list.length) return '<option value="">请先创建策略</option>';
    return list.map(function (s) {
      return '<option value="' + s.id + '"' + (String(s.id) === String(sel) ? ' selected' : '') + '>' +
        esc(s.name) + ' (v' + s.version + ')</option>';
    }).join('');
  }
  function refreshStratSelects() {
    Q.$$('[data-q2-strat]').forEach(function (el) {
      var cur = el.value;
      el.innerHTML = stratOptions(cur);
    });
  }
  function ensureStrategies() {
    if ((Q.state && Q.state.list && Q.state.list.length) || !Q.refreshStrategies) return Promise.resolve();
    return api('GET', '/api/strategies').then(function (r) {
      Q.state.list = (r && r.list) || [];
      refreshStratSelects();
    }).catch(function () {});
  }
  function badge(n) {
    var el = document.getElementById('q2UnreadBadge');
    if (!el) return;
    el.style.display = n > 0 ? '' : 'none';
    el.textContent = n > 99 ? '99+' : String(n);
  }
  function render(view) {
    if (view === 'sim') renderSim();
    else if (view === 'community') renderCommunity();
    else if (view === 'monitor') renderMonitor();
  }

  /* ==================== 虚拟模拟账户 ==================== */
  function renderSim() {
    var box = body();
    if (!box) return;
    box.innerHTML = '<div class="chart-card"><div class="chart-title">虚拟账户仿真撮合</div>' +
      '<div class="form-row"><div class="field"><label>策略</label><select data-q2-strat>' + stratOptions() + '</select></div>' +
      '<div class="field"><label>标的 secid（1.沪 / 0.深）</label><input id="q2SimSecid" type="text" value="1.600519" placeholder="1.600519"></div></div>' +
      '<div class="form-row"><div class="field"><label>起始日期（留空=从上次推进日续跑）</label><input id="q2SimStart" type="text" placeholder="2025-10-01"></div>' +
      '<div class="field"><label>结束日期</label><input id="q2SimEnd" type="text" value="' + today() + '"></div></div>' +
      '<div class="skin-row"><button class="primary-btn small" data-action="q2-sim-run">推进仿真</button>' +
      '<button class="ghost-btn" data-action="q2-sim-reset">重置虚拟账户</button></div></div>' +
      '<div id="q2SimCards" class="bt-grid"><div class="empty">正在读取虚拟账户…</div></div>' +
      '<div class="chart-card"><div class="chart-title">虚拟账户净值曲线</div><div class="bt-chart-box"><canvas id="q2SimChart"></canvas></div></div>' +
      '<div class="chart-card"><div class="chart-title">当前持仓</div><div id="q2SimPos" class="card-list"></div></div>' +
      '<div class="chart-card"><div class="chart-title">模拟成交流水</div><div id="q2SimTrades" class="card-list"></div></div>';
    ensureStrategies();
    loadSim();
  }

  function loadSim() {
    api('GET', '/api/sim/account').then(function (r) { S.sim = r; renderSimData(r); })
      .catch(function (e) {
        var c = document.getElementById('q2SimCards');
        if (c) c.innerHTML = '<div class="empty">读取失败：' + esc(String(e.message || e)) + '</div>';
      });
  }

  function renderSimData(r) {
    var a = r.account || {};
    var cards = document.getElementById('q2SimCards');
    if (cards) {
      function cell(label, v, k, sub) {
        return '<div class="bt-cell"><span>' + label + '</span><b class="' + (k || '') + '">' + v + '</b>' + (sub ? '<em>' + sub + '</em>' : '') + '</div>';
      }
      cards.innerHTML =
        cell('虚拟总权益', money(a.equity), '', '初始 ' + money(a.initCash)) +
        cell('累计收益', pct(a.totalReturn), cls(a.totalReturn), '最大回撤 ' + (a.maxDrawdown || 0) + '%') +
        cell('可用现金', money(a.cash), '', '持仓市值 ' + money(a.positionValue)) +
        cell('模拟成交', a.tradeCount || 0, '', '胜率 ' + (a.winRate || 0) + '%') +
        cell('推进日期', a.lastDate || '未推进', '', '虚拟资金 · 不接实盘');
    }
    var pos = document.getElementById('q2SimPos');
    if (pos) {
      var ps = r.positions || [];
      pos.innerHTML = ps.length ? ps.map(function (p) {
        return '<div class="bt-sig-row"><span>' + esc(p.secid) + '</span>' +
          '<span>' + p.size + ' 股 @' + p.avgCost + '</span>' +
          '<span>现价 ' + p.lastClose + ' · ' + money(p.value) + '</span>' +
          '<span class="bt-sig-ret"><b class="' + cls(p.pnlPct) + '">' + pct(p.pnlPct) + '</b></span></div>';
      }).join('') : '<div class="empty">当前空仓</div>';
    }
    var tr = document.getElementById('q2SimTrades');
    if (tr) {
      var ts = r.trades || [];
      tr.innerHTML = ts.length ? ts.slice(0, 30).map(function (t) {
        return '<div class="bt-sig-row"><span>' + esc(t.date) + '</span>' +
          '<span class="' + (t.side === 'buy' ? 'up' : 'down') + '">' + (t.side === 'buy' ? '买入' : '卖出') + ' ' + esc(t.secid) + '</span>' +
          '<span>' + t.size + ' 股 @' + t.price + ' · 费用 ' + money((t.fee || 0) + (t.tax || 0)) + '</span>' +
          '<span class="bt-sig-ret"><b class="' + cls(t.pnl) + '">' + (t.side === 'sell' ? money(t.pnl) : '--') + '</b></span></div>';
      }).join('') : '<div class="empty">暂无模拟成交</div>';
    }
    var curve = (r.curve || {}).dates || [];
    if (curve.length && Q.makeChart) {
      Q.makeChart('q2SimChart', 'line', {
        labels: curve,
        datasets: [{ label: '虚拟账户净值', data: (r.curve || {}).equity || [],
          borderColor: '#e53935', backgroundColor: 'rgba(229,57,53,0.08)', borderWidth: 2,
          pointRadius: 0, tension: 0.25, fill: true }]
      });
    }
  }

  function runSim() {
    var sid = parseInt(val('[data-q2-strat]') || '', 10);
    var secid = (val('#q2SimSecid') || '').trim();
    if (!sid || !secid) { toast('请填写策略与标的', '', true); return; }
    var payload = { strategyId: sid, secid: secid,
      startDate: (val('#q2SimStart') || '').trim() || undefined,
      endDate: (val('#q2SimEnd') || '').trim() || today() };
    var btn = document.querySelector('[data-action="q2-sim-run"]');
    if (btn) btn.disabled = true;
    Q.toast('正在推进仿真…');
    var done = function () {
      var b = document.querySelector('[data-action="q2-sim-run"]');
      if (b) b.disabled = false;
    };
    api('POST', '/api/sim/run', payload).then(function (r) {
      done();
      S.sim = r; renderSimData(r);
      var ad = r.advanced || {};
      toast('仿真完成', ad.bars ? ('推进 ' + ad.bars + ' 个交易日') : (ad.note || '已更新'));
    }).catch(function (e) { done(); toast('仿真失败', String(e.message || e), true); });
  }

  function resetSim() {
    Q.openModal('<h3>重置虚拟账户</h3><p class="hint">将清空虚拟持仓、成交与净值曲线，恢复初始虚拟资金 100 万元。此操作不影响已保存策略与回测记录。</p>' +
      '<div class="skin-row"><button class="primary-btn small" data-action="q2-sim-reset-ok">确认重置</button>' +
      '<button class="ghost-btn" data-action="quant-modal-close">取消</button></div>', null, { centered: true });
  }

  /* ==================== 策略社区 ==================== */
  function renderCommunity() {
    var box = body();
    if (!box) return;
    box.innerHTML = '<div class="chart-card"><div class="chart-title">策略社区</div>' +
      '<div id="q2CommMe" class="bt-head">正在读取社区统计…</div>' +
      '<div class="form-row"><div class="field"><label>搜索（名称 / 标签 / 作者）</label><input id="q2CommQ" type="text" placeholder="如：均线"></div>' +
      '<div class="field"><label>排序</label><select id="q2CommSort"><option value="latest">最新发布</option><option value="likes">最多点赞</option><option value="favorites">最多收藏</option></select></div></div>' +
      '<div class="skin-row"><button class="primary-btn small" data-action="q2-comm-load">搜索 / 刷新</button>' +
      '<span class="hint">在「我的策略」点「发布社区」即可公开策略</span></div></div>' +
      '<div id="q2CommList" class="card-list"><div class="loading">正在读取社区策略…</div></div>';
    loadCommunity();
  }

  function loadCommunity() {
    var q = (S.comm.q || '').replace(/&/g, '');
    var sort = S.comm.sort || 'latest';
    Promise.all([
      api('GET', '/api/community/strategies?q=' + encodeURIComponent(q) + '&sort=' + encodeURIComponent(sort)),
      api('GET', '/api/community/me')
    ]).then(function (rs) {
      S.comm.list = (rs[0] && rs[0].list) || [];
      S.comm.me = rs[1] || {};
      renderCommunityData();
    }).catch(function (e) {
      var box = document.getElementById('q2CommList');
      if (box) box.innerHTML = '<div class="empty">社区读取失败：' + esc(String(e.message || e)) + '</div>';
    });
  }

  function renderCommunityData() {
    var me = S.comm.me || {};
    var m = document.getElementById('q2CommMe');
    if (m) m.textContent = '我发布 ' + (me.published || 0) + ' · 点赞 ' + (me.liked || 0) +
      ' · 收藏 ' + (me.favorites || 0) + ' · 评论 ' + (me.comments || 0);
    var box = document.getElementById('q2CommList');
    if (!box) return;
    var list = S.comm.list || [];
    if (!list.length) {
      box.innerHTML = '<div class="empty">社区暂无公开策略。你可以在「我的策略」里点「发布社区」分享规则。</div>';
      return;
    }
    box.innerHTML = list.map(function (s) {
      return '<div class="strategy-card"><div class="stc-head"><div class="stc-title">' +
        '<span class="stc-name">' + esc(s.name) + '</span>' +
        '<span class="stc-cycle">@' + esc(s.author) + ' · v' + s.version + '</span></div>' +
        '<span class="stc-score flat">' + esc(s.tags || '') + '</span></div>' +
        (s.desc ? '<div class="stc-compose">' + esc(s.desc) + '</div>' : '') +
        '<div class="stc-compose">赞 ' + s.likes + ' · 收藏 ' + s.favorites + ' · 评论 ' + s.comments + '</div>' +
        '<div class="card-actions">' +
        '<button class="mini-btn' + (s.liked ? ' primary' : '') + '" data-action="q2-comm-like" data-id="' + s.id + '">' + (s.liked ? '已赞' : '点赞') + '</button>' +
        '<button class="mini-btn' + (s.favorited ? ' primary' : '') + '" data-action="q2-comm-fav" data-id="' + s.id + '">' + (s.favorited ? '已藏' : '收藏') + '</button>' +
        '<button class="mini-btn" data-action="q2-comm-comments" data-id="' + s.id + '">评论</button>' +
        '<button class="mini-btn primary" data-action="q2-comm-bt" data-id="' + s.id + '">回测</button>' +
        '<button class="mini-btn" data-action="q2-comm-detail" data-id="' + s.id + '">查看规则</button>' +
        '</div></div>';
    }).join('');
  }

  function toggleComm(kind, sid) {
    api('POST', '/api/community/strategies/' + sid + '/' + kind, {}).then(function (r) {
      var item = S.comm.list.filter(function (x) { return x.id === sid; })[0];
      if (item) {
        item.likes = r.likes; item.favorites = r.favorites;
        if (kind === 'like') item.liked = r.active; else item.favorited = r.active;
      }
      renderCommunityData();
    }).catch(function (e) { toast('操作失败', String(e.message || e), true); });
  }

  function openComments(sid) {
    api('GET', '/api/community/strategies/' + sid).then(function (r) {
      S.comm.detail = r;
      var list = (r.comments || []).map(function (c) {
        return '<div class="bt-sig-row"><span>@' + esc(c.author) + '</span><span>' + esc(c.content) + '</span>' +
          '<span>' + esc(c.created_at) + '</span>' +
          (c.user_id === (Q.state && Q.state.userId) ? '<button class="mini-btn" data-action="q2-comm-cdel" data-id="' + c.id + '" data-sid="' + sid + '">删</button>' : '') +
          '</div>';
      }).join('');
      Q.openModal('<h3>策略评论</h3><div id="q2CommCmtList" class="card-list">' +
        (list || '<div class="empty">暂无评论</div>') + '</div>' +
        '<div class="field"><label>发表评论（1~300 字，禁止收益承诺与荐股表述）</label><input id="q2CommCmtText" type="text" maxlength="300"></div>' +
        '<div class="skin-row"><button class="primary-btn small" data-action="q2-comm-cadd" data-sid="' + sid + '">发表</button>' +
        '<button class="ghost-btn" data-action="quant-modal-close">关闭</button></div>', null, { centered: true });
    }).catch(function (e) { toast('读取失败', String(e.message || e), true); });
  }

  function addComment(sid) {
    var c = (val('#q2CommCmtText') || '').trim();
    if (!c) { toast('请填写评论内容', '', true); return; }
    api('POST', '/api/community/strategies/' + sid + '/comments', { content: c }).then(function (r) {
      toast('评论已发表');
      openComments(sid);
      loadCommunity();
    }).catch(function (e) { toast('发表失败', String(e.message || e), true); });
  }

  function delComment(cid, sid) {
    api('DELETE', '/api/community/comments/' + cid).then(function () {
      toast('评论已删除'); openComments(sid); loadCommunity();
    }).catch(function (e) { toast('删除失败', String(e.message || e), true); });
  }

  function openDetail(sid) {
    api('GET', '/api/community/strategies/' + sid).then(function (r) {
      S.comm.detail = r;
      var sp = r.spec || {};
      function conds(sec) {
        return ((sec && sec.conds) || []).map(function (c) {
          return esc(c.factor) + (c.params ? ' ' + JSON.stringify(c.params) : '');
        }).join('、') || '无';
      }
      var rules = ((sp.sell || {}).rules) || {};
      Q.openModal('<h3>' + esc(r.name) + '</h3>' +
        '<p class="hint">作者 @' + esc(r.author) + ' · v' + r.version + '</p>' +
        '<div class="field"><label>买入条件</label><div class="stc-compose">' + conds(sp.buy) + '</div></div>' +
        '<div class="field"><label>卖出条件</label><div class="stc-compose">' + conds(sp.sell) + '</div></div>' +
        '<div class="field"><label>风控规则</label><div class="stc-compose">' +
        '止盈 ' + (rules.stopProfit || '--') + '% · 止损 ' + (rules.stopLoss || '--') + '% · 跌破MA ' + (rules.maBreak || '--') +
        '</div></div><div class="skin-row"><button class="primary-btn small" data-action="q2-comm-bt" data-sid="' + sid + '">用此规则回测</button>' +
        (r.isMine ? '' : '<button class="ghost-btn" data-action="q2-comm-clone" data-sid="' + sid + '">克隆到我的策略</button>') +
        '<button class="ghost-btn" data-action="quant-modal-close">关闭</button></div>' +
        (r.isMine ? '<p class="hint">这是你发布的策略，不能克隆自己的策略；如需修改请到「我的策略」编辑。</p>' : ''),
        null, { centered: true });
    }).catch(function (e) { toast('读取失败', String(e.message || e), true); });
  }

  function commBacktest(sid) {
    var run = function (spec, name) {
      Q.closeModal();
      toast('正在回测社区策略…');
      var end = today();
      var start = (function () { var dt = new Date(); dt.setFullYear(dt.getFullYear() - 1);
        return dt.getFullYear() + '-' + ('0' + (dt.getMonth() + 1)).slice(-2) + '-' + ('0' + dt.getDate()).slice(-2); })();
      api('POST', '/api/backtest', { spec: spec, secid: '1.600519', startDate: start, endDate: end })
        .then(function (r) { Q.renderReport(r.report, spec, { modal: true, title: name || '' }); toast('回测完成'); })
        .catch(function (e) { toast('回测失败', String(e.message || e), true); });
    };
    var d = S.comm.detail;
    if (d && d.id === sid && d.spec) { run(d.spec, d.name); return; }
    api('GET', '/api/community/strategies/' + sid).then(function (r) {
      S.comm.detail = r;
      run(r.spec, r.name);
    }).catch(function (e) { toast('读取失败', String(e.message || e), true); });
  }

  function cloneStrategy(sid) {
    /* 兜底：详情数据已知是本人策略时直接拦截，不发请求 */
    if (S.comm.detail && S.comm.detail.id === sid && S.comm.detail.isMine) {
      toast('不能克隆自己的策略', '请到「我的策略」直接编辑', true);
      return;
    }
    toast('正在克隆策略…');
    api('POST', '/api/community/strategies/' + sid + '/clone', {}).then(function (r) {
      Q.closeModal();
      Q.state.view = 'strategy';
      Q.render();
      toast('已克隆到我的策略', r.name || '');
    }).catch(function (e) { toast('克隆失败', String(e.message || e), true); });
  }

  function publish(sid, vis) {
    api('POST', '/api/community/publish', { strategyId: sid, visibility: vis }).then(function () {
      toast(vis === 'public' ? '已发布到社区' : '已撤回公开');
      Q.refreshStrategies();
    }).catch(function (e) { toast('操作失败', String(e.message || e), true); });
  }

  /* ==================== 信号监控与漂移告警 ==================== */
  function renderMonitor() {
    var box = body();
    if (!box) return;
    box.innerHTML = '<div class="chart-card"><div class="chart-title">新增信号监控</div>' +
      '<div class="form-row"><div class="field"><label>策略</label><select data-q2-strat>' + stratOptions() + '</select></div>' +
      '<div class="field"><label>标的 secid</label><input id="q2MonSecid" type="text" value="1.600519" placeholder="1.600519"></div></div>' +
      '<div class="skin-row"><button class="primary-btn small" data-action="q2-mon-add">添加监控</button>' +
      '<button class="ghost-btn" data-action="q2-mon-read-all">全部已读</button></div></div>' +
      '<div class="chart-card"><div class="chart-title">监控列表</div><div id="q2MonWatches" class="card-list"><div class="loading">读取中…</div></div></div>' +
      '<div id="q2MonScanPanel"></div>' +
      '<div class="chart-card"><div class="chart-title">漂移告警</div><div id="q2MonAlerts" class="card-list"><div class="loading">读取中…</div></div></div>';
    ensureStrategies();
    loadMonitor();
  }

  function loadMonitor() {
    Promise.all([api('GET', '/api/monitor/watches'), api('GET', '/api/monitor/alerts')])
      .then(function (rs) {
        S.mon.watches = (rs[0] && rs[0].list) || [];
        S.mon.alerts = rs[1] || {};
        renderMonitorData();
      }).catch(function (e) {
        var w = document.getElementById('q2MonWatches');
        if (w) w.innerHTML = '<div class="empty">读取失败：' + esc(String(e.message || e)) + '</div>';
      });
  }

  function renderMonitorData() {
    var wbox = document.getElementById('q2MonWatches');
    var ws = S.mon.watches || [];
    if (wbox) {
      wbox.innerHTML = ws.length ? ws.map(function (w) {
        var last = null;
        try { last = w.last_signal ? JSON.parse(w.last_signal) : null; } catch (e) {}
        return '<div class="strategy-card"><div class="stc-head"><div class="stc-title">' +
          '<span class="stc-name">' + esc(w.strategy_name || ('策略#' + w.strategy_id)) + '</span>' +
          '<span class="stc-cycle">' + esc(w.secid) + '</span></div>' +
          '<span class="stc-score flat">' + esc(w.last_scan_at || '未扫描') + '</span></div>' +
          (last ? '<div class="stc-compose">最近信号：' + (last.type === 'buy' ? '买入' : '卖出') + ' @' + last.price + '（' + esc(last.date) + '）</div>' : '') +
          '<div class="card-actions"><button class="mini-btn primary" data-action="q2-mon-scan" data-id="' + w.id + '">立即扫描</button>' +
          '<button class="mini-btn" data-action="q2-mon-del" data-id="' + w.id + '">删除</button></div></div>';
      }).join('') : '<div class="empty">还没有监控项。添加「策略 + 标的」后即可扫描信号与漂移。</div>';
    }
    var abox = document.getElementById('q2MonAlerts');
    var al = (S.mon.alerts || {}).list || [];
    badge((S.mon.alerts || {}).unread || 0);
    if (abox) {
      abox.innerHTML = al.length ? al.map(function (a) {
        return '<div class="bt-sig-row"><span class="' + (a.level === 'warn' ? 'down' : 'flat') + '">' +
          (a.level === 'warn' ? '告警' : '提示') + '</span>' +
          '<span><b>' + esc(a.title) + '</b> · ' + esc(a.detail) + '</span>' +
          '<span>' + esc(a.alert_date || a.created_at) + '</span>' +
          (a.read ? '<span>已读</span>' : '<button class="mini-btn" data-action="q2-mon-read" data-id="' + a.id + '">已读</button>') +
          '</div>';
      }).join('') : '<div class="empty">暂无漂移告警</div>';
    }
  }

  function addWatch() {
    var sid = parseInt(val('[data-q2-strat]') || '', 10);
    var secid = (val('#q2MonSecid') || '').trim();
    if (!sid || !secid) { toast('请选择策略并填写标的', '', true); return; }
    api('POST', '/api/monitor/watches', { strategyId: sid, secid: secid }).then(function () {
      toast('监控已添加'); loadMonitor();
    }).catch(function (e) { toast('添加失败', String(e.message || e), true); });
  }

  function delWatch(wid) {
    api('DELETE', '/api/monitor/watches/' + wid).then(function () {
      toast('监控已删除'); loadMonitor();
    }).catch(function (e) { toast('删除失败', String(e.message || e), true); });
  }

  function scanWatch(wid) {
    var w = (S.mon.watches || []).filter(function (x) { return x.id === wid; })[0];
    if (!w) return;
    var btn = document.querySelector('[data-action="q2-mon-scan"][data-id="' + wid + '"]');
    if (btn) btn.disabled = true;
    var done = function () {
      var b = document.querySelector('[data-action="q2-mon-scan"][data-id="' + wid + '"]');
      if (b) b.disabled = false;
    };
    toast('正在扫描信号与漂移…');
    api('POST', '/api/monitor/scan', { strategyId: w.strategy_id, secid: w.secid, window: 20 })
      .then(function (r) {
        done();
        S.mon.scan = r;
        var panel = document.getElementById('q2MonScanPanel');
        if (panel) {
          var sigs = (r.signals || []).slice().reverse().map(function (s) {
            return '<div class="bt-sig-row"><span>' + esc(s.date) + '</span>' +
              '<span class="' + (s.type === 'buy' ? 'up' : 'down') + '">' + (s.type === 'buy' ? '买入' : '卖出') + '</span>' +
              '<span>次日开盘价 ' + s.price + '</span></div>';
          }).join('');
          panel.innerHTML = '<div class="chart-card"><div class="chart-title">扫描结果 · ' + esc(r.strategyName) +
            ' ' + esc(r.secid) + '（近 ' + r.window + ' 日，' + esc(r.dataSource) + '）</div>' +
            '<div class="bt-head">实时信号 ' + (r.signals || []).length + ' 个 · 回测基线 ' +
            (r.hasBaseline ? ((r.baseline || []).length + ' 个') : '无') + ' · 告警 ' + (r.alerts || []).length + ' 条</div>' +
            '<div class="card-list">' + (sigs || '<div class="empty">窗口内无信号</div>') + '</div></div>';
        }
        loadMonitor();
        toast('扫描完成');
      }).catch(function (e) { done(); toast('扫描失败', String(e.message || e), true); });
  }

  function markRead(aid) {
    api('POST', '/api/monitor/alerts/read' + (aid ? ('?aid=' + aid) : '')).then(function () {
      loadMonitor();
    }).catch(function (e) { toast('操作失败', String(e.message || e), true); });
  }

  /* ---------------- 动作分发 ---------------- */
  function handleAction(action, btn) {
    var id = btn ? btn.getAttribute('data-id') : null;
    switch (action) {
      case 'q2-publish': publish(parseInt(id, 10), btn.getAttribute('data-vis')); return true;
      case 'q2-sim-run': runSim(); return true;
      case 'q2-sim-reset': resetSim(); return true;
      case 'q2-sim-reset-ok':
        Q.closeModal();
        api('POST', '/api/sim/reset', {}).then(function (r) { S.sim = r; renderSimData(r); toast('虚拟账户已重置'); })
          .catch(function (e) { toast('重置失败', String(e.message || e), true); });
        return true;
      case 'q2-comm-load':
        S.comm.q = val('#q2CommQ') || '';
        S.comm.sort = val('#q2CommSort') || 'latest';
        loadCommunity(); return true;
      case 'q2-comm-like': toggleComm('like', parseInt(id, 10)); return true;
      case 'q2-comm-fav': toggleComm('favorite', parseInt(id, 10)); return true;
      case 'q2-comm-comments': openComments(parseInt(id, 10)); return true;
      case 'q2-comm-cadd': addComment(parseInt(btn.getAttribute('data-sid'), 10)); return true;
      case 'q2-comm-cdel': delComment(parseInt(id, 10), parseInt(btn.getAttribute('data-sid'), 10)); return true;
      case 'q2-comm-detail': openDetail(parseInt(id, 10)); return true;
      case 'q2-comm-bt': commBacktest(parseInt(btn.getAttribute('data-sid') || btn.getAttribute('data-id'), 10)); return true;
      case 'q2-comm-clone': cloneStrategy(parseInt(btn.getAttribute('data-sid'), 10)); return true;
      case 'q2-mon-add': addWatch(); return true;
      case 'q2-mon-del': delWatch(parseInt(id, 10)); return true;
      case 'q2-mon-scan': scanWatch(parseInt(id, 10)); return true;
      case 'q2-mon-read': markRead(parseInt(id, 10)); return true;
      case 'q2-mon-read-all': markRead(null); return true;
    }
    return false;
  }

  function init(quant) {
    Q = quant;
    window.Quant2 = { render: render, handleAction: handleAction, state: S };
  }

  if (typeof window !== 'undefined') window.Quant2Init = init;
})();
