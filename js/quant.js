/* 量化策略实验室（v1.13.0）：零代码策略搭建 + Python 后端历史回测。
   依赖：app.js 的 $ $$ esc toast openModal closeModal makeChart destroyCharts（由 app.js 注入 window.__quantTools）。
   界面：我的策略 / 模拟账户 / 策略社区 / 信号监控；新增与编辑策略均为弹窗。 */
(function () {
  'use strict';

  var Q = { view: 'strategy' };  /* 模块状态：strategy | sim | community | monitor */
  var T = {};              /* app.js 注入的工具 {esc, toast, openModal, closeModal, makeChart, destroyCharts} */

  /* ---------------- 服务地址与令牌 ---------------- */
  var LS_ADDR = 'sdtool.quantServer';
  var LS_TOKEN = 'sdtool.quantToken';
  var LS_USER = 'sdtool.quantUser';

  function addr() { try { return localStorage.getItem(LS_ADDR) || 'http://127.0.0.1:8018'; } catch (e) { return 'http://127.0.0.1:8018'; } }
  function setAddr(v) { try { localStorage.setItem(LS_ADDR, String(v || '').replace(/\/+$/, '')); } catch (e) {} }
  function token() { try { return localStorage.getItem(LS_TOKEN) || ''; } catch (e) { return ''; } }
  function setToken(v) { try { v ? localStorage.setItem(LS_TOKEN, v) : localStorage.removeItem(LS_TOKEN); } catch (e) {} }
  function userName() { try { return localStorage.getItem(LS_USER) || ''; } catch (e) { return ''; } }
  function setUser(v) { try { v ? localStorage.setItem(LS_USER, v) : localStorage.removeItem(LS_USER); } catch (e) {} }
  function loggedIn() { return !!token(); }

  /* ---------------- 后端因子目录（GET /api/factors 拉取；离线时用内置兜底） ---------------- */
  var FALLBACK_GROUPS = [
    { group: '均线趋势', items: [
      { id: 'ma_cross_up', label: 'MA金叉', params: { short: 5, long: 20 } },
      { id: 'ma_cross_down', label: 'MA死叉', params: { short: 5, long: 20 } },
      { id: 'ma_above', label: '价格站上均线', params: { n: 20 } },
      { id: 'ma_below', label: '价格跌破均线', params: { n: 20 } },
      { id: 'ma_bull', label: '均线多头排列', params: { a: 5, b: 10, c: 20 } },
      { id: 'ma_bear', label: '均线空头排列', params: { a: 5, b: 10, c: 20 } }] },
    { group: '动量指标', items: [
      { id: 'macd_cross_up', label: 'MACD金叉', params: {} },
      { id: 'macd_cross_down', label: 'MACD死叉', params: {} },
      { id: 'macd_hist_expand', label: '红柱放大', params: {} },
      { id: 'macd_hist_shrink', label: '红柱收缩', params: {} }] },
    { group: '超买超卖', items: [
      { id: 'kdj_cross_up', label: 'KDJ金叉', params: { n: 9 } },
      { id: 'kdj_cross_down', label: 'KDJ死叉', params: { n: 9 } },
      { id: 'kdj_gold', label: 'KDJ低位金叉', params: { n: 9, threshold: 30 } },
      { id: 'rsi_range', label: 'RSI区间', params: { n: 14, low: 30, high: 70 } },
      { id: 'rsi_over', label: 'RSI超买', params: { n: 14, high: 70 } },
      { id: 'rsi_under', label: 'RSI超卖', params: { n: 14, low: 30 } },
      { id: 'cci_range', label: 'CCI区间', params: { n: 14, low: -100, high: 100 } },
      { id: 'boll_touch_upper', label: 'BOLL触上轨', params: { n: 20, k: 2 } },
      { id: 'boll_touch_lower', label: 'BOLL触下轨', params: { n: 20, k: 2 } }] },
    { group: '量价关系', items: [
      { id: 'vol_expand', label: '放量', params: { n: 5, threshold: 1.5 } },
      { id: 'vol_shrink', label: '缩量', params: { n: 5, threshold: 0.7 } },
      { id: 'obv_div_up', label: 'OBV顶背离', params: { n: 20 } },
      { id: 'obv_div_down', label: 'OBV底背离', params: { n: 20 } }] },
    { group: '波动过滤', items: [
      { id: 'atr_range', label: 'ATR波动区间%', params: { n: 14, low: 0, high: 6 } },
      { id: 'vol_narrow', label: '波动收敛', params: { n: 20, k: 2, threshold: 8 } }] },
    { group: '形态规则', items: [
      { id: 'new_high', label: '创N日新高', params: { n: 20 } },
      { id: 'new_low', label: '创N日新低', params: { n: 20 } },
      { id: 'up_streak', label: '连续上涨N期', params: { n: 3 } },
      { id: 'down_streak', label: '连续下跌N期', params: { n: 3 } },
      { id: 'break_high', label: '突破N期高点', params: { n: 20 } },
      { id: 'break_low', label: '跌破N期低点', params: { n: 20 } }] },
    { group: '选股过滤', items: [
      { id: 'price_range', label: '价格区间', params: { low: 0, high: 9999 } },
      { id: 'pct_range', label: '涨跌幅区间%', params: { low: -11, high: 11 } }] }
  ];
  var PARAM_LABELS = { short: '短期', long: '长期', n: '周期N', threshold: '阈值', low: '下限', high: '上限',
    a: '短均线', b: '中均线', c: '长均线', k: '标准差倍数', fast: '快线', slow: '慢线', sig: '信号' };
  var RULE_LABELS = { stopProfit: '止盈 %', stopLoss: '止损 %', maBreak: '跌破均线' };

  Q.groups = null;
  function ensureCatalog(force) {
    if (Q.groups && !force) return Promise.resolve(Q.groups);
    return api('GET', '/api/factors').then(function (r) {
      Q.groups = (r && r.groups) || FALLBACK_GROUPS;
      return Q.groups;
    }).catch(function () {
      Q.groups = FALLBACK_GROUPS;
      return Q.groups;
    });
  }
  function findFactor(id) {
    var gs = Q.groups || FALLBACK_GROUPS;
    for (var i = 0; i < gs.length; i++) {
      var it = (gs[i].items || []).filter(function (x) { return x.id === id; })[0];
      if (it) return it;
    }
    return null;
  }

  /* ---------------- API 封装 ---------------- */
  function api(method, path, body) {
    return fetch(addr() + path, {
      method: method,
      headers: Object.assign({ 'Content-Type': 'application/json' },
        token() ? { 'Authorization': 'Bearer ' + token() } : {}),
      body: body == null ? undefined : JSON.stringify(body)
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) {
          var msg = (j && j.detail) || ('HTTP ' + r.status);
          var err = new Error(typeof msg === 'string' ? msg : JSON.stringify(msg));
          err.status = r.status;
          throw err;
        }
        return j;
      });
    });
  }

  /* ---------------- 页面渲染入口（app.js renderPage 调用） ---------------- */
  function navHtml() {
    var tabs = [
      ['strategy', '我的策略'], ['sim', '模拟账户'],
      ['community', '策略社区'], ['monitor', '信号监控']
    ];
    return '<div class="quant-tabs">' + tabs.map(function (t) {
      return '<button class="quant-tab' + (Q.view === t[0] ? ' active' : '') + '" data-action="quant-tab" data-view="' + t[0] + '">' +
        t[1] + (t[0] === 'monitor' ? '<span id="q2UnreadBadge" class="q2-badge" style="display:none"></span>' : '') + '</button>';
    }).join('') + '</div>';
  }

  function render() {
    var box = document.getElementById('quantContent');
    if (!box) return;
    if (!loggedIn()) { box.innerHTML = authHtml(); bindAuth(); return; }
    /* 工具卡片放在四个页签上方，四页签共用 */
    box.innerHTML = toolbarHtml() + navHtml() + bodyHtml();
    if (Q.view === 'strategy') {
      refreshStrategies();
      ensureCatalog();
    } else if (window.Quant2) {
      window.Quant2.render(Q.view);
    } else {
      box.innerHTML += '<div class="empty">二期模块尚未加载</div>';
    }
  }

  /* ---------------- 登录 / 注册 ---------------- */
  function authHtml() {
    return '<div class="chart-card"><div class="chart-title">登录策略服务</div>' +
      '<div class="chart-note">本地后端服务（Python）：默认 ' + T.esc(addr()) + '，可在下方修改服务地址。账号为用户名 + 密码。</div>' +
      '<div class="form-row"><div class="field"><label>用户名（3~32 位字母数字）</label><input id="qa-user" type="text" maxlength="32" autocomplete="username"></div></div>' +
      '<div class="form-row"><div class="field"><label>密码（至少 6 位）</label><input id="qa-pass" type="password" autocomplete="current-password"></div></div>' +
      '<div class="form-row"><div class="field"><label>服务地址</label><input id="qa-addr" type="text" value="' + T.esc(addr()) + '" placeholder="http://127.0.0.1:8018"></div></div>' +
      '<div class="skin-row"><button class="primary-btn small" data-action="quant-login">登录</button>' +
      '<button class="ghost-btn" data-action="quant-register">注册新账号</button></div>' +
      '<p class="hint">注册 / 登录仅用于在本机数据库保存你的策略与回测记录；数据保存在本机，不上传云端。</p></div>';
  }

  function bindAuth() {
    /* 事件统一由 app.js 全局代理分发到 handleAction，这里无需单独绑定 */
  }

  function doAuth(isReg) {
    var u = (val('#qa-user') || '').trim();
    var p = (val('#qa-pass') || '').trim();
    var a = (val('#qa-addr') || '').trim();
    if (!u || !p) { T.toast('请填写用户名与密码', '', true); return; }
    if (a) setAddr(a);
    api('POST', isReg ? '/api/register' : '/api/login', { username: u, password: p }).then(function (r) {
      if (isReg) { T.toast('注册成功', '请点击登录'); return; }
      setToken(r.token); setUser(r.username || u);
      render();
      T.toast('欢迎，' + (r.username || u), '策略服务已连接');
    }).catch(function (e) {
      T.toast(isReg ? '注册失败' : '登录失败', String(e.message || e), true);
    });
  }
  function logout() {
    setToken(''); setUser(''); Q.view = 'strategy';
    render();
    T.toast('已退出登录');
  }

  /* ---------------- 主界面 ---------------- */
  /* 顶部工具条：一行横排，四页签完全一致，位于页签上方 */
  function toolbarHtml() {
    return '<div class="chart-card quant-toolbar"><div class="chart-title">量化策略实验室 · ' + T.esc(userName()) + '</div>' +
      '<div class="skin-row">' +
      '<button class="ghost-btn" data-action="quant-addr">服务地址</button>' +
      '<button class="ghost-btn" data-action="quant-logout">退出登录</button></div></div>';
  }

  function bodyHtml() {
    if (Q.view !== 'strategy') return '<div id="quantViewBody"></div>';
    /* 「我的策略」独立成卡片，新建入口放在卡片标题行右侧；回测与报告改弹窗，不再内嵌面板 */
    return '<div class="chart-card"><div class="quant-card-head"><div class="chart-title">我的策略</div>' +
      '<button class="primary-btn small" data-action="quant-new">新建策略</button></div>' +
      '<div id="quantStratList" class="card-list"><div class="loading">正在读取策略列表…</div></div></div>';
  }

  function refreshStrategies() {
    var box = document.getElementById('quantStratList');
    if (!box) return;
    api('GET', '/api/strategies').then(function (r) {
      Q.list = (r && r.list) || [];
      renderStratList();
    }).catch(function (e) {
      box.innerHTML = '<div class="empty">策略服务连接失败：' + T.esc(String(e.message || e)) +
        '<br>请确认本机后端已启动（python strategy-server/main.py），或点「服务地址」检查。</div>';
    });
  }

  function renderStratList() {
    var box = document.getElementById('quantStratList');
    if (!box) return;
    if (!Q.list || !Q.list.length) {
      box.innerHTML = '<div class="empty">还没有策略。点上方「新建策略」，用 33 个技术因子零代码组合你的第一套规则。</div>';
      return;
    }
    box.innerHTML = Q.list.map(function (s) {
      return '<div class="strategy-card' + (Q.curId === s.id ? ' weighted' : '') + '">' +
        '<div class="stc-head"><div class="stc-title"><span class="stc-name">' + T.esc(s.name) + '</span>' +
        '<span class="stc-cycle">v' + s.version + (s.visibility === 'public' ? ' · 公开' : ' · 私有') + '</span></div>' +
        '<span class="stc-score flat">' + T.esc(s.tags || '') + '</span></div>' +
        (s.desc ? '<div class="stc-compose">' + T.esc(s.desc) + '</div>' : '') +
        '<div class="card-actions">' +
        '<button class="mini-btn primary" data-action="quant-bt" data-id="' + s.id + '">回测</button>' +
        '<button class="mini-btn" data-action="quant-edit" data-id="' + s.id + '">编辑</button>' +
        '<button class="mini-btn" data-action="q2-publish" data-id="' + s.id + '" data-vis="' +
          (s.visibility === 'public' ? 'private' : 'public') + '">' +
          (s.visibility === 'public' ? '撤回公开' : '发布社区') + '</button>' +
        '<button class="mini-btn" data-action="quant-del" data-id="' + s.id + '">删除</button></div></div>';
    }).join('');
  }

  /* ---------------- 策略编辑器 ---------------- */
  function condRowHtml(sec, c, i) {
    c = c || { factor: '', params: {} };
    var f = findFactor(c.factor);
    var optHtml = '<option value="">选择因子…</option>' + (Q.groups || FALLBACK_GROUPS).map(function (g) {
      return '<optgroup label="' + T.esc(g.group) + '">' + g.items.map(function (it) {
        return '<option value="' + it.id + '"' + (it.id === c.factor ? ' selected' : '') + '>' + T.esc(it.label) + '</option>';
      }).join('') + '</optgroup>';
    }).join('');
    var params = Object.assign({}, (f && f.params) || {}, c.params || {});
    var pKeys = f ? Object.keys(f.params || {}) : [];
    var pHtml = pKeys.map(function (k) {
      return '<label class="qp"><span>' + T.esc(PARAM_LABELS[k] || k) + '</span>' +
        '<input type="number" step="any" data-qp="' + T.esc(k) + '" value="' + T.esc(params[k] != null ? params[k] : '') + '"></label>';
    }).join('');
    return '<div class="quant-cond" data-sec="' + sec + '" data-idx="' + i + '">' +
      '<select data-cond-factor>' + optHtml + '</select>' +
      (pHtml ? '<div class="quant-params">' + pHtml + '</div>' : '') +
      '<button class="ghost-btn sm" data-action="quant-cond-del" data-sec="' + sec + '" data-idx="' + i + '">移除</button></div>';
  }

  function editorHtml(s) {
    s = s || { name: '', desc: '', tags: '', visibility: 'private', spec: null };
    var spec = s.spec || { buy: { logic: 'and', conds: [{}] }, sell: { logic: 'or', conds: [], rules: {} }, position: { ratio: 95 }, meta: {} };
    spec.buy = spec.buy || { logic: 'and', conds: [] };
    spec.sell = spec.sell || { logic: 'or', conds: [], rules: {} };
    spec.sell.rules = spec.sell.rules || {};
    spec.position = spec.position || { ratio: 95 };
    Q.edit = { id: s.id || null, name: s.name, spec: spec, ver: s.version || null };
    function logicSel(sec) {
      return '<select data-logic="' + sec + '">' +
        '<option value="and"' + (spec[sec].logic !== 'or' ? ' selected' : '') + '>全部满足（且）</option>' +
        '<option value="or"' + (spec[sec].logic === 'or' ? ' selected' : '') + '>任一满足（或）</option></select>';
    }
    function ruleInput(k, label) {
      var v = spec.sell.rules[k];
      return '<label class="qp"><span>' + label + '</span>' +
        '<input id="qr-' + k + '" type="number" step="any" placeholder="不启用" value="' + T.esc(v != null ? v : '') + '"></label>';
    }
    return '<div class="quant-editor-modal">' +
      '<div class="modal-head"><h3>' + (s.id ? '编辑策略 v' + s.version : '新建策略') + '</h3>' +
      '<button class="close-btn" data-action="quant-cancel-edit" aria-label="关闭">×</button></div>' +
      '<div class="form-row"><div class="field"><label>策略名称</label><input id="qe-name" type="text" maxlength="40" value="' + T.esc(s.name) + '" placeholder="如：MA金叉+放量"></div>' +
      '<div class="field"><label>标签（逗号分隔）</label><input id="qe-tags" type="text" value="' + T.esc(s.tags || '') + '" placeholder="均线,量价"></div></div>' +
      '<div class="field"><label>描述</label><input id="qe-desc" type="text" maxlength="120" value="' + T.esc(s.desc || '') + '" placeholder="一句话说明思路（禁止收益承诺类表述）"></div>' +
      '<div class="sub-title small">买入条件（信号当日收盘判定，次日开盘成交）</div>' +
      '<div class="quant-logic-row">' + logicSel('buy') +
      '<button class="ghost-btn sm" data-action="quant-cond-add" data-sec="buy">+ 加条件</button></div>' +
      '<div id="qconds-buy">' + (spec.buy.conds.length ? spec.buy.conds.map(function (c, i) { return condRowHtml('buy', c, i); }).join('') : condRowHtml('buy', null, 0)) + '</div>' +
      '<div class="sub-title small">卖出条件与规则（至少配置其一）</div>' +
      '<div class="quant-logic-row">' + logicSel('sell') +
      '<button class="ghost-btn sm" data-action="quant-cond-add" data-sec="sell">+ 加条件</button></div>' +
      '<div id="qconds-sell">' + (spec.sell.conds.length ? spec.sell.conds.map(function (c, i) { return condRowHtml('sell', c, i); }).join('') : '') + '</div>' +
      '<div class="quant-params">' + ruleInput('stopProfit', RULE_LABELS.stopProfit) + ruleInput('stopLoss', RULE_LABELS.stopLoss) + ruleInput('maBreak', RULE_LABELS.maBreak) + '</div>' +
      '<div class="form-row"><div class="field"><label>仓位比例 %</label><input id="qe-ratio" type="number" min="1" max="100" value="' + T.esc(spec.position.ratio || 95) + '"></div>' +
      '<div class="field"><label>可见性</label><select id="qe-vis"><option value="private"' + (s.visibility !== 'public' ? ' selected' : '') + '>私有</option><option value="public"' + (s.visibility === 'public' ? ' selected' : '') + '>公开（二期社区用）</option></select></div></div>' +
      '<div class="skin-row"><button class="primary-btn small" data-action="quant-save">保存策略</button>' +
      '<button class="ghost-btn" data-action="quant-cancel-edit">取消</button></div>' +
      '<p class="hint">因子口径与 APP 内置统计一致（MA/MACD/KDJ/RSI/BOLL/ATR/OBV/量比）。平台禁止「稳赚/必涨/保本」等收益承诺表述，违者保存会被拒绝。</p>' +
      '</div>';
  }

  function openEditor(s) {
    ensureCatalog().then(function () {
      T.openModal(editorHtml(s), function () { Q.edit = null; }, {});
    });
  }
  function closeEditor() {
    if (document.querySelector('.quant-editor-modal')) T.closeModal();
    Q.edit = null;
  }
  function editing() { return !!Q.edit; }

  function collectSpec() {
    var e = Q.edit;
    if (!e) return null;
    function readSec(sec) {
      var logic = (document.querySelector('[data-logic="' + sec + '"]') || {}).value || 'and';
      var conds = [];
      $$('#qconds-' + sec + ' .quant-cond').forEach(function (row) {
        var fid = (row.querySelector('[data-cond-factor]') || {}).value || '';
        if (!fid) return;
        var params = {};
        $$('[data-qp]', row).forEach(function (ip) {
          var v = parseFloat(ip.value);
          if (isFinite(v)) params[ip.getAttribute('data-qp')] = v;
        });
        conds.push({ factor: fid, params: params });
      });
      return { logic: logic, conds: conds };
    }
    var spec = {
      buy: readSec('buy'), sell: readSec('sell'),
      position: { ratio: parseFloat(val('#qe-ratio')) || 95 },
      meta: { name: (val('#qe-name') || '').trim(), tags: (val('#qe-tags') || '').trim(), desc: (val('#qe-desc') || '').trim(), visibility: (val('#qe-vis') || 'private') }
    };
    var rules = {};
    ['stopProfit', 'stopLoss', 'maBreak'].forEach(function (k) {
      var v = parseFloat(val('#qr-' + k));
      if (isFinite(v) && v > 0) rules[k] = v;
    });
    spec.sell.rules = rules;
    e.spec = spec;
    return spec;
  }

  function saveStrategy() {
    var spec = collectSpec();
    var e = Q.edit;
    if (!e || !spec) return;
    var name = spec.meta.name;
    if (!name) { T.toast('请填写策略名称', '', true); return; }
    if (!spec.buy.conds.length) { T.toast('买入条件为空', '请至少添加一个买入条件', true); return; }
    if (!spec.sell.conds.length && !Object.keys(spec.sell.rules).length) {
      T.toast('卖出为空', '卖出条件与止盈止损规则至少配置其一', true); return;
    }
    var body = { name: name, desc: spec.meta.desc, tags: spec.meta.tags, visibility: spec.meta.visibility, spec: spec };
    var req = e.id ? api('PUT', '/api/strategies/' + e.id, body) : api('POST', '/api/strategies', body);
    req.then(function () {
      closeEditor();
      refreshStrategies();
      T.toast('策略已保存', e.id ? '版本已 +1，历史版本可追溯' : '现在可以点「回测」跑历史数据');
    }).catch(function (err) {
      T.toast('保存失败', String(err.message || err), true);
    });
  }

  function delStrategy(id) {
    T.openModal('<h3>删除策略</h3><p class="hint">删除后该策略与版本快照不可恢复（回测记录保留）。确定删除？</p>' +
      '<div class="skin-row"><button class="primary-btn small" data-action="quant-del-ok" data-id="' + id + '">确定删除</button>' +
      '<button class="ghost-btn" data-action="quant-modal-close">取消</button></div>', null, { centered: true });
  }

  /* ---------------- 回测（弹窗表单 → 同弹窗接续报告） ---------------- */
  /* 记住上次表单输入：从报告点「‹ 改参数」或再次打开回测时回填 */
  function btFormVals() {
    var last = Q.lastBacktest || {};
    var today = new Date().toISOString().slice(0, 10);
    var dHalfYear = new Date(Date.now() - 365 * 86400e3).toISOString().slice(0, 10);
    return {
      secid: last.secid || '1.600519',
      bench: last.benchmark || '1.000001',
      start: last.startDate || dHalfYear,
      end: last.endDate || today,
      cash: (last.cost && last.cost.initCash) || 1000000,
      adjust: last.adjust || 'qfq'
    };
  }

  function btFormHtml(id) {
    var s = (Q.list || []).filter(function (x) { return x.id === id; })[0];
    var v = btFormVals();
    function opt(val, label) { return '<option value="' + val + '"' + (v.adjust === val ? ' selected' : '') + '>' + label + '</option>'; }
    return '<div class="quant-bt-modal"><div class="modal-head"><h3>历史回测 · ' + T.esc(s ? s.name : '') + '</h3>' +
      '<button class="close-btn" data-action="quant-modal-close" aria-label="关闭">×</button></div>' +
      '<div class="chart-note">Python 后端（vectorbt）逐日模拟：信号当日收盘判定、次日开盘成交，含佣金 / 印花税 / 滑点；行情来自 baostock 日K（前复权）。</div>' +
      '<div class="form-row">' +
      '<div class="field"><label>股票代码</label>' + pickHtml('qb-secid', '1.600519 沪 / 0.000001 深', v.secid, false) + '</div>' +
      '<div class="field"><label>基准（可选）</label>' + pickHtml('qb-bench', '1.000001 上证指数', v.bench, true) + '</div></div>' +
      '<div class="form-row"><div class="field"><label>开始日期</label><input id="qb-start" type="date" value="' + T.esc(v.start) + '"></div>' +
      '<div class="field"><label>结束日期</label><input id="qb-end" type="date" value="' + T.esc(v.end) + '"></div></div>' +
      '<div class="form-row"><div class="field"><label>初始资金（元）</label><input id="qb-cash" type="number" step="10000" value="' + v.cash + '"></div>' +
      '<div class="field"><label>复权</label><select id="qb-adjust">' + opt('qfq', '前复权') + opt('hfq', '后复权') + opt('none', '不复权') + '</select></div></div>' +
      '<div class="skin-row"><button class="primary-btn small" data-action="quant-run" data-id="' + id + '">' + (Q.busy ? '回测中…' : '运行回测') + '</button>' +
      '<button class="ghost-btn" data-action="quant-modal-close">取消</button></div></div>';
  }

  /* 回测表单的股票代码 / 基准：既可从自选股下拉选择，也可直接手填代码 */
  function btWatch() {
    try {
      if (window.Store && typeof window.Store.getWatch === 'function') {
        var ws = window.Store.getWatch();
        if (ws && ws.length) return ws;
      }
    } catch (e) {}
    try {
      var raw = JSON.parse(localStorage.getItem('sdtool_watch') || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch (e) { return []; }
  }

  function pickHtml(inputId, ph, cur, allowEmpty) {
    var ws = btWatch();
    var inList = false;
    var opts = ws.map(function (w) {
      var sid = w && w.secid ? w.secid : '';
      if (!sid) return '';
      var sel = sid === cur ? ' selected' : '';
      if (sel) inList = true;
      var nm = (w.name || w.code || '') + ' ' + sid;
      return '<option value="' + T.esc(sid) + '"' + sel + '>' + T.esc(nm) + '</option>';
    }).join('');
    var selVal = inList ? cur : (cur ? '__manual__' : (allowEmpty ? '' : '__manual__'));
    if (allowEmpty) {
      opts = '<option value=""' + (selVal === '' ? ' selected' : '') + '>不设基准（留空）</option>' + opts;
    }
    opts += '<option value="__manual__"' + (selVal === '__manual__' ? ' selected' : '') + '>手动输入…</option>';
    return '<select class="qb-pick" id="' + inputId + '-pick">' + opts + '</select>' +
      '<input id="' + inputId + '" type="text" value="' + T.esc(cur) + '" placeholder="' + T.esc(ph) + '">';
  }

  function bindBtPicks() {
    ['qb-secid', 'qb-bench'].forEach(function (id) {
      var sel = document.getElementById(id + '-pick');
      var inp = document.getElementById(id);
      if (!sel || !inp) return;
      sel.onchange = function () {
        if (sel.value === '__manual__') { inp.focus(); return; }
        inp.value = sel.value;
      };
      inp.oninput = function () {
        var v = (inp.value || '').trim();
        var hit = false;
        for (var i = 0; i < sel.options.length; i++) {
          if (sel.options[i].value === v) { hit = true; break; }
        }
        sel.value = hit ? v : '__manual__';
      };
    });
  }

  function openBacktest(id) {
    var s = (Q.list || []).filter(function (x) { return x.id === id; })[0];
    if (!s) return;
    Q.curId = id;
    renderStratList();
    T.openModal(btFormHtml(id), null, { centered: true });
    bindBtPicks();
  }

  function runBacktest(id) {
    if (Q.busy) return;
    var body = {
      strategyId: id,
      secid: (val('#qb-secid') || '').trim(),
      benchmark: (val('#qb-bench') || '').trim() || null,
      startDate: (val('#qb-start') || '').trim(),
      endDate: (val('#qb-end') || '').trim(),
      adjust: (val('#qb-adjust') || 'qfq'),
      cost: { initCash: parseFloat(val('#qb-cash')) || 1000000 }
    };
    if (!/^[01]\.\d{6}$/.test(body.secid)) { T.toast('股票代码格式有误', '沪 1.600519 / 深 0.000001', true); return; }
    if (!body.startDate || !body.endDate || body.startDate > body.endDate) { T.toast('回测区间有误', '请检查开始 / 结束日期', true); return; }
    Q.busy = true;
    var btn = document.querySelector('[data-action="quant-run"]');
    if (btn) { btn.textContent = '回测中…'; btn.disabled = true; }
    api('POST', '/api/backtest', body).then(function (r) {
      Q.busy = false;
      if (btn) { btn.textContent = '运行回测'; btn.disabled = false; }
      Q.lastBacktest = body;
      Q.lastBtStrategyId = id;
      var st = (Q.list || []).filter(function (x) { return x.id === id; })[0];
      renderReport(r.report || {}, null, { modal: true, mine: true, strategyId: id, title: st ? st.name : '' });
      T.toast('回测完成', '策略收益 ' + ((r.report.metrics || {}).totalReturn != null ? r.report.metrics.totalReturn + '%' : '--'));
    }).catch(function (e) {
      Q.busy = false;
      if (btn) { btn.textContent = '运行回测'; btn.disabled = false; }
      T.toast('回测失败', String(e.message || e), true);
    });
  }

  function renderReport(rep, spec, opts) {
    Q.lastReport = rep;
    Q.lastSpec = spec || null;
    var m = rep.metrics || {};
    var meta = rep.meta || {};
    function cell(label, v, cls, sub) {
      return '<div class="bt-cell"><span>' + label + '</span><b class="' + (cls || '') + '">' + v + '</b>' + (sub ? '<em>' + sub + '</em>' : '') + '</div>';
    }
    function pct(v) { return v == null ? '--' : (v > 0 ? '+' : '') + Number(v).toFixed(2) + '%'; }
    function cls(v) { return v > 0 ? 'up' : (v < 0 ? 'down' : 'flat'); }
    var data = meta.data || {};
    var curve = rep.curve || {};
    var tradeRows = (rep.trades || []).map(function (t, i) {
      return '<div class="bt-sig-row"><span>#' + (i + 1) + '</span>' +
        '<span>入 ' + T.esc(t.entryDate) + ' @' + t.entryPrice + '</span>' +
        '<span>' + (t.exitDate ? '出 ' + T.esc(t.exitDate) + ' @' + (t.exitPrice != null ? t.exitPrice : '--') : '<i>持仓中</i>') + '</span>' +
        '<span class="bt-sig-ret"><b class="' + cls(t.returnPct) + '">' + pct(t.returnPct) + '</b></span></div>';
    }).join('');
    var html = '<div class="chart-card"><div class="chart-title">回测报告 · ' + T.esc((spec0(rep) || {}).name || '') + '</div>' +
      '<div class="skin-row"><button class="ghost-btn" data-action="quant-export">导出报告</button>' +
      '<button class="ghost-btn" data-action="quant-opt">参数寻优</button></div>' +
      '<div class="bt-head">区间 ' + T.esc(meta.startDate || '') + ' ~ ' + T.esc(meta.endDate || '') + '（' + meta.bars + ' 个交易日）· 初始资金 ¥' + Number(meta.initCash || 0).toLocaleString('zh-CN') +
      ' · 数据源 ' + T.esc(data.source || '--') + ' · 引擎 ' + T.esc(meta.engine || '') + '</div>' +
      '<div class="bt-grid">' +
      cell('策略总收益', pct(m.totalReturn), cls(m.totalReturn), '买入持有 ' + pct(m.benchmarkReturn)) +
      cell('年化收益', pct(m.annualReturn), cls(m.annualReturn), '按 244 交易日/年') +
      cell('最大回撤', m.maxDrawdown != null ? Number(m.maxDrawdown).toFixed(2) + '%' : '--', 'down', '区间净值峰值回落') +
      cell('交易次数', m.tradeCount != null ? m.tradeCount : '--', '', '胜率 ' + (m.winRate != null ? m.winRate + '%' : '--')) +
      cell('盈亏比', m.profitLossRatio != null ? Number(m.profitLossRatio).toFixed(2) : '--', '', '平均盈利/平均亏损') +
      cell('平均持仓', m.avgHoldDays != null ? m.avgHoldDays + ' 天' : '--', '', '期末价值 ¥' + Number(meta.finalValue || 0).toLocaleString('zh-CN')) +
      '</div>' +
      (curve.dates && curve.dates.length ? '<div class="bt-chart-box"><canvas id="quantBtChart"></canvas></div>' : '') +
      '<p class="hint">净值曲线按策略信号逐日模拟（含成本）；灰虚线为基准同期表现（基点=100）。</p>' +
      (tradeRows ? '<div class="bt-detail-list"><div class="sub-title small">逐笔交易（' + (rep.trades || []).length + ' 笔）</div>' + tradeRows + '</div>' : '<p class="hint">区间内策略未产生交易。可尝试放宽条件或拉长区间。</p>') +
      '</div>';
    if (opts && opts.modal) {
      T.closeModal();
      var isMine = !!(opts && opts.mine);
      var btId = opts && opts.strategyId != null ? opts.strategyId : Q.lastBtStrategyId;
      T.openModal('<div class="q2-report-modal"><div class="modal-head"><h3>' +
        (isMine ? '回测报告 · ' : '社区策略回测报告 · ') + T.esc((isMine ? (opts.title || spec0(rep) || '') : (opts.title || ''))) + '</h3>' +
        '<button class="close-btn" data-action="quant-modal-close" aria-label="关闭">×</button></div>' +
        html +
        '<div class="skin-row q2-report-foot">' +
        (isMine && btId != null ? '<button class="ghost-btn" data-action="quant-bt" data-id="' + btId + '">‹ 改参数</button>' : '') +
        '<button class="primary-btn small" data-action="quant-modal-close">关闭报告</button></div></div>',
        null, { centered: true });
    } else {
      var panel = document.getElementById('quantReportPanel');
      if (!panel) return;
      panel.innerHTML = html;
    }
    if (window.Chart && curve.dates && curve.dates.length > 1 && T.makeChart) {
      T.makeChart('quantBtChart', 'line', {
        labels: curve.dates,
        datasets: [
          { label: '策略净值(万)', data: (curve.equity || []).map(function (v) { return Math.round(v / 10000 * 100) / 100; }), borderColor: '#e03131', backgroundColor: 'rgba(224,49,49,.08)', borderWidth: 1.8, pointRadius: 0, fill: true, tension: .15 },
          { label: '基准(基点100)', data: curve.benchmark || [], borderColor: '#94a3b8', borderWidth: 1.2, borderDash: [4, 3], pointRadius: 0, fill: false, tension: .15 }
        ]
      }, {
        interaction: { mode: 'index', intersect: false },
        plugins: { legend: { display: true, position: 'bottom', labels: { color: '#64748b', boxWidth: 12, font: { size: 10 } } } },
        scales: {
          x: { ticks: { color: '#64748b', font: { size: 9 }, maxTicksLimit: 5, maxRotation: 0 }, grid: { display: false } },
          y: { ticks: { color: '#64748b', font: { size: 9 } }, grid: { color: '#eef1f6' } }
        }
      });
    }
  }
  function spec0(rep) { return (rep.meta || {}).specName || null; }

  /* ---------------- 动作分发（app.js 全局点击代理调用） ---------------- */
  function handleAction(action, btn) {
    var id = btn ? btn.getAttribute('data-id') : null;
    switch (action) {
      case 'quant-tab': Q.view = btn ? btn.getAttribute('data-view') : 'strategy'; render(); return true;
      case 'quant-login': doAuth(false); return true;
      case 'quant-register': doAuth(true); return true;
      case 'quant-logout': logout(); return true;
      case 'quant-new': openEditor(null); return true;
      case 'quant-edit':
        ensureCatalog().then(function () {
          var sid = parseInt(id, 10);
          api('GET', '/api/strategies/' + sid).then(function (r) { openEditor(r); }).catch(function (e) { T.toast('读取失败', String(e.message || e), true); });
        });
        return true;
      case 'quant-del': delStrategy(parseInt(id, 10)); return true;
      case 'quant-del-ok':
        T.closeModal();
        api('DELETE', '/api/strategies/' + id).then(function () {
          if (Q.curId === id) Q.curId = null;
          refreshStrategies();
          T.toast('已删除');
        }).catch(function (e) { T.toast('删除失败', String(e.message || e), true); });
        return true;
      case 'quant-modal-close':
        if (document.querySelector('.quant-editor-modal')) Q.edit = null;
        T.closeModal(); return true;
      case 'quant-save': saveStrategy(); return true;
      case 'quant-cancel-edit': closeEditor(); return true;
      case 'quant-bt': openBacktest(parseInt(id, 10)); return true;
      case 'quant-run': runBacktest(parseInt(id, 10)); return true;
      case 'quant-addr': editAddr(); return true;
      case 'quant-ops': openOpsCheck(); return true;
      case 'quant-export': exportReport(); return true;
      case 'quant-opt': openOptimize(); return true;
      case 'quant-opt-run': runOptimize(); return true;
      case 'quant-opt-apply': applyBestOpt(); return true;
      case 'quant-addr-save': {
        var v = (val('#qaddr-input') || '').trim();
        if (v) setAddr(v);
        T.closeModal();
        T.toast('服务地址已保存', v);
        render();
        return true;
      }
      case 'quant-cond-add': addCond(btn.getAttribute('data-sec')); return true;
      case 'quant-cond-del': delCond(btn.getAttribute('data-sec'), parseInt(btn.getAttribute('data-idx'), 10)); return true;
    }
    return false;
  }

  function addCond(sec) {
    if (!Q.edit) return;
    var box = document.getElementById('qconds-' + sec);
    if (!box) return;
    var idx = box.children.length;
    box.insertAdjacentHTML('beforeend', condRowHtml(sec, null, idx));
  }
  function delCond(sec, idx) {
    var row = document.querySelector('.quant-cond[data-sec="' + sec + '"][data-idx="' + idx + '"]');
    if (row) row.remove();
  }

  function editAddr() {
    T.openModal('<h3>策略服务地址</h3>' +
      '<div class="field"><label>后端地址（本机或局域网）</label><input id="qaddr-input" type="text" value="' + T.esc(addr()) + '" placeholder="http://127.0.0.1:8018"></div>' +
      '<p class="hint">APK 内 WebView 访问本机模拟器后端用 http://10.0.2.2:8018；真机请填电脑局域网 IP。</p>' +
      '<div class="skin-row"><button class="primary-btn small" data-action="quant-addr-save">保存</button>' +
      '<button class="ghost-btn" data-action="quant-ops">后端自检</button>' +
      '<button class="ghost-btn" data-action="quant-modal-close">取消</button></div>', null, { centered: true });
  }

  /* ---------------- 三期增强：报告导出 / 参数寻优 / 后端自检 ---------------- */
  function exportReport() {
    var rep = Q.lastReport;
    if (!rep || !rep.metrics) { T.toast('暂无可导出的回测报告', '', true); return; }
    var payload = {
      exportedAt: new Date().toISOString(),
      report: rep
    };
    try {
      var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'stockpan-backtest-' + new Date().toISOString().slice(0, 10) + '.json';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 3000);
      T.toast('回测报告已导出', 'JSON 文件');
    } catch (e) { T.toast('导出失败', String(e.message || e), true); }
  }

  function optCandidates() {
    var spec = Q.lastSpec || {};
    var out = [], seen = {};
    ['buy', 'sell'].forEach(function (sec) {
      (((spec[sec] || {}).conds) || []).forEach(function (c) {
        var params = c.params || {};
        Object.keys(params).forEach(function (k) {
          var key = sec + ':' + c.factor + ':' + k;
          if (seen[key]) return;
          seen[key] = 1;
          var f = findFactor(c.factor);
          out.push({
            key: key, sec: sec, factor: c.factor, param: k, value: params[k],
            label: (f ? f.label : c.factor) + ' · ' + (PARAM_LABELS[k] || k) + '（' + (sec === 'buy' ? '买入' : '卖出') + '）'
          });
        });
      });
    });
    return out;
  }

  function suggestValues(v) {
    var n = Number(v);
    if (!isFinite(n) || n === 0) return '3, 5, 10';
    var step = Math.abs(n) >= 20 ? 5 : (Math.abs(n) >= 5 ? 1 : 0.2);
    return [n - step, n, n + step].map(function (x) { return Math.round(x * 100) / 100; }).join(', ');
  }

  function openOptimize() {
    var spec = Q.lastSpec;
    if (!spec && Q.lastBtStrategyId) {
      api('GET', '/api/strategies/' + Q.lastBtStrategyId).then(function (r) {
        Q.lastSpec = (r && r.spec) || null;
        openOptimize();
      }).catch(function (e) { T.toast('读取策略失败', String(e.message || e), true); });
      return;
    }
    if (!spec) { T.toast('请先从「我的策略」发起一次回测', '', true); return; }
    ensureCatalog().then(function () {
      var cands = optCandidates();
      if (!cands.length) { T.toast('当前策略没有可调参数', '请给因子设置参数后重新回测', true); return; }
      var bt = Q.lastBacktest || {};
      var meta = ((Q.lastReport || {}).meta) || {};
      var secid = bt.secid || ((meta.data || {}).secid) || '1.600519';
      var start = bt.startDate || meta.startDate || '';
      var end = bt.endDate || meta.endDate || '';
      var opts = cands.map(function (c) {
        return '<option value="' + T.esc(c.key) + '">' + T.esc(c.label) + '</option>';
      }).join('');
      T.openModal('<h3>参数网格寻优</h3>' +
        '<p class="hint">标的 ' + T.esc(secid) + ' · 区间 ' + T.esc(start) + ' ~ ' + T.esc(end) + '</p>' +
        '<div class="field"><label>待优化参数</label><select id="qopt-key">' + opts + '</select></div>' +
        '<div class="field"><label>候选取值（逗号分隔，最多 20 组）</label><input id="qopt-values" type="text" value=""></div>' +
        '<div class="field"><label>排序指标</label><select id="qopt-metric">' +
        '<option value="score">综合分（收益 - 0.5×回撤）</option>' +
        '<option value="totalReturn">总收益</option>' +
        '<option value="annualReturn">年化收益</option>' +
        '<option value="maxDrawdown">最大回撤（越小越优）</option>' +
        '<option value="winRate">胜率</option></select></div>' +
        '<div class="skin-row"><button class="primary-btn small" data-action="quant-opt-run">开始寻优</button>' +
        '<button class="ghost-btn" data-action="quant-modal-close">取消</button></div>' +
        '<div id="qoptResult"></div>', null, { centered: true });
      var el = document.getElementById('qopt-values');
      if (el) el.value = suggestValues(cands[0].value);
      var sel = document.getElementById('qopt-key');
      if (sel) sel.onchange = function () {
        var c = cands.filter(function (x) { return x.key === sel.value; })[0];
        if (c && el) el.value = suggestValues(c.value);
      };
    });
  }

  function runOptimize() {
    var key = val('#qopt-key') || '';
    var parts = key.split(':');
    if (parts.length !== 3) { T.toast('请选择待优化参数', '', true); return; }
    var raw = val('#qopt-values') || '';
    var values = raw.split(/[,，\s]+/).filter(Boolean).map(Number).filter(function (x) { return isFinite(x); });
    if (!values.length || values.length > 20) { T.toast('请填 1~20 个数字取值', '', true); return; }
    var bt = Q.lastBacktest || {};
    var meta = ((Q.lastReport || {}).meta) || {};
    var body = {
      strategyId: Q.lastBtStrategyId || null,
      spec: Q.lastBtStrategyId ? null : Q.lastSpec,
      secid: bt.secid || ((meta.data || {}).secid) || '1.600519',
      startDate: bt.startDate || meta.startDate,
      endDate: bt.endDate || meta.endDate,
      adjust: bt.adjust || 'qfq',
      factor: parts[1], param: parts[2], values: values,
      metric: val('#qopt-metric') || 'score'
    };
    var box = document.getElementById('qoptResult');
    if (box) box.innerHTML = '<div class="loading">正在回测 ' + values.length + ' 组参数…</div>';
    api('POST', '/api/optimize', body).then(function (r) {
      Q.optResult = r;
      var rows = (r.results || []).map(function (x, i) {
        var m = x.metrics || {};
        return '<div class="opt-row' + (i === 0 ? ' best' : '') + '"><span>' + (i === 0 ? '★ ' : '') + T.esc(x.value) + '</span>' +
          '<span>收益 ' + (m.totalReturn != null ? m.totalReturn + '%' : '--') + '</span>' +
          '<span>回撤 ' + (m.maxDrawdown != null ? m.maxDrawdown + '%' : '--') + '</span>' +
          '<span>交易 ' + (m.tradeCount != null ? m.tradeCount : '--') + '</span>' +
          '<span>评分 ' + T.esc(x.score) + '</span></div>';
      }).join('');
      if (box) box.innerHTML = '<div class="sub-title small">寻优结果（' + r.count + ' 组，按所选指标排序）</div>' +
        '<div class="opt-list">' + rows + '</div>' +
        '<div class="skin-row"><button class="primary-btn small" data-action="quant-opt-apply">应用最优参数（' + T.esc(r.bestValue) + '）</button></div>';
    }).catch(function (e) {
      if (box) box.innerHTML = '<div class="empty">寻优失败：' + T.esc(String(e.message || e)) + '</div>';
    });
  }

  function applyBestOpt() {
    var r = Q.optResult;
    if (!r || !r.bestSpec) { T.toast('请先完成寻优', '', true); return; }
    if (!Q.lastBtStrategyId) {
      T.toast('该回测未绑定已保存策略', '请从「我的策略」发起回测后再应用', true);
      return;
    }
    var sid = Q.lastBtStrategyId;
    api('GET', '/api/strategies/' + sid).then(function (cur) {
      return api('PUT', '/api/strategies/' + sid, {
        name: cur.name, desc: cur.desc || '', tags: cur.tags || '',
        visibility: cur.visibility || 'private', spec: r.bestSpec
      });
    }).then(function () {
      T.closeModal();
      refreshStrategies();
      T.toast('已应用最优参数', '策略已保存为新版本');
    }).catch(function (e) { T.toast('应用失败', String(e.message || e), true); });
  }

  function openOpsCheck() {
    T.closeModal();
    T.openModal('<h3>本机后端自检</h3><div id="qopsBody" class="loading">正在读取…</div>' +
      '<div class="skin-row"><button class="ghost-btn" data-action="quant-modal-close">关闭</button></div>', null, { centered: true });
    api('GET', '/api/ops/preflight').then(function (r) {
      var db = r.db || {};
      var box = document.getElementById('qopsBody');
      if (!box) return;
      box.innerHTML = '<div class="stc-compose">' +
        '状态：' + (r.ok ? '正常' : '异常') + '<br>' +
        '数据库完整性：' + T.esc(db.integrity || '--') + '（' + T.esc(db.journal_mode || '--') + ' 模式）<br>' +
        '表 / 用户 / 策略 / 行情缓存：' + (db.table_count || 0) + ' / ' + (db.users || 0) + ' / ' + (db.strategies || 0) + ' / ' + (db.kline_cache || 0) + '<br>' +
        '自动备份：' + (r.backup_count || 0) + ' 份（最近 ' + T.esc(r.last_backup || '无') + '）<br>' +
        '磁盘可用：' + (r.disk_free_gb || '--') + ' GB<br>' +
        '依赖：' + Object.keys(r.deps || {}).map(function (k) { return k + ' ' + r.deps[k]; }).join(' · ') +
        '</div><p class="hint">数据仅保存在本机 SQLite；每日启动自动热备份，可用 server_ctl.py backup 手动备份。</p>';
    }).catch(function (e) {
      var box = document.getElementById('qopsBody');
      if (box) box.innerHTML = '<div class="empty">自检失败：' + T.esc(String(e.message || e)) + '</div>';
    });
  }

  /* ---------------- 小工具 ---------------- */
  function val(sel) { var el = document.querySelector(sel); return el ? el.value : ''; }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  /* app.js 启动时调用：注入工具并暴露接口 */
  function init(tools) {
    T = tools || {};
    window.Quant = {
      render: render,
      handleAction: handleAction,
      loggedIn: loggedIn,
      editing: editing,
      collectSpec: collectSpec,
      addr: addr,
      setAddr: setAddr,
      api: api,
      val: val,
      $$: $$,
      esc: T.esc,
      toast: T.toast,
      openModal: T.openModal,
      closeModal: T.closeModal,
      makeChart: T.makeChart,
      destroyCharts: T.destroyCharts,
      refreshStrategies: refreshStrategies,
      renderReport: renderReport,
      state: Q
    };
  }

  if (typeof window !== 'undefined') window.QuantInit = init;
})();
