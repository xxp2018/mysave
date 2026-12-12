/* ============ app.js — UI 渲染与交互 ============ */
(function (global) {
  'use strict';

  var Store = global.Store;
  var Stats = global.Stats;
  var Chart = global.Chart;
  var Engine = global.Engine;

  var $ = function (id) { return document.getElementById(id); };

  /* ---------------- Toast ---------------- */
  var toastTimer = null;
  function toast(msg, ms) {
    var el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, ms || 2400);
  }

  /* ---------------- 规则刷新 ---------------- */
  var Rules = {
    refresh: function (silent) {
      var state = Store.state;
      var old = state.minedRules.slice();
      var mined = Stats.mineRules(state.records, 3);
      var diff = Stats.diffMined(old, mined);
      state.minedRules = mined;
      state.miningMeta = {
        lastRun: Date.now(),
        added: diff.added.length,
        removed: diff.removed.length,
        changed: diff.changed
      };
      Store.save();
      renderRules();
      renderMining();
      if (!silent) {
        var parts = ['规律已更新'];
        parts.push('新增 ' + diff.added.length);
        parts.push('移除 ' + diff.removed.length);
        parts.push('频次变化 ' + diff.changed);
        toast(parts.join(' · '), 3000);
      } else {
        Store.log('自动刷新规律完成：新增' + diff.added.length + '，移除' + diff.removed.length);
        if (onLogRefresh) onLogRefresh();
      }
    }
  };
  global.Rules = Rules;

  /* ---------------- 渲染：监测页 ---------------- */
  /** 渲染单排期次（左蓝右红） */
  function renderIssueRow(rec, idx, prefix) {
    if (!rec) {
      $(prefix + 'Blue').textContent = '--';
      $(prefix + 'Red').textContent = '--';
      $(prefix + 'Issue').textContent = '期号 --';
      $(prefix + 'Time').textContent = '--:--:--';
      var tag0 = $(prefix + 'Result');
      tag0.textContent = '等待数据'; tag0.className = 'result-tag';
      return;
    }
    $(prefix + 'Blue').textContent = rec.blue;
    $(prefix + 'Red').textContent = rec.red;
    $(prefix + 'Issue').textContent = rec.issue || ('期 ' + idx);
    $(prefix + 'Time').textContent = Engine.fmtTime(rec.time);
    var t = $(prefix + 'Result');
    if (rec.abnormal) {
      t.textContent = '异常 · ' + (rec.note || '未计入');
      t.className = 'result-tag abnormal';
    } else {
      t.textContent = Stats.RESULT[rec.result].label;
      t.className = 'result-tag ' + rec.result;
    }
  }

  function renderLatest() {
    var recs = Store.state.records;
    // 仅展示实时读取到的目标软件屏幕最新数据（非本软件预测）
    renderIssueRow(recs.length ? recs[recs.length - 1] : null, recs.length, 'latest');
  }

  function renderProbAndPrediction() {
    var state = Store.state;
    var range = state.settings.statRange;
    var pool = Stats.sliceRange(state.records, range);
    var st = Stats.computeStats(pool);

    $('probTotal').textContent = '样本 ' + st.total + ' 期';
    $('rangeBadge').textContent = rangeText(range);

    var p = st.prob, c = st.counts;
    $('probRedBig').textContent = (p.redBig * 100).toFixed(1) + '%';
    $('probBlueBig').textContent = (p.blueBig * 100).toFixed(1) + '%';
    $('probTie').textContent = (p.tie * 100).toFixed(1) + '%';
    $('probUltimate6').textContent = (p.ultimate6 * 100).toFixed(1) + '%';
    $('cntRedBig').textContent = c.redBig + ' 次';
    $('cntBlueBig').textContent = c.blueBig + ' 次';
    $('cntTie').textContent = c.tie + ' 次';
    $('cntUltimate6').textContent = c.ultimate6 + ' 次';

    // 概率卡翻转闪烁提示
    ['redBig', 'blueBig', 'tie', 'ultimate6'].forEach(function (k) {
      var card = document.querySelector('.prob-card[data-key="' + k + '"]');
      if (card) { card.classList.remove('flash'); void card.offsetWidth; card.classList.add('flash'); }
    });

  }

  function renderAll() {
    renderLatest();
    renderProbAndPrediction();
    Chart.draw(Store.state.records);
  }

  function rangeText(r) {
    if (r === 'all') return '全部历史';
    if (r === 'today') return '今日';
    return '最近 ' + r + ' 期';
  }

  /* ---------------- 渲染：历史页 ---------------- */
  var historyLimit = 50;
  function renderHistory() {
    var state = Store.state;
    var filter = $('historyFilter').value;
    var recs = state.records.slice().reverse();
    if (filter === 'abnormal') recs = recs.filter(function (r) { return r.abnormal; });
    else if (filter !== 'all') recs = recs.filter(function (r) { return r.source === filter; });

    var shown = recs.slice(0, historyLimit);
    $('historyBody').innerHTML = shown.map(function (r) {
      var resLabel = r.abnormal ? '异常' : Stats.RESULT[r.result].label;
      var resCls = r.abnormal ? 'abnormal' : r.result;
      var srcLabel = ({ screen: '屏幕', manual: '手动' })[r.source] || r.source;
      return '<tr>' +
        '<td>' + escapeHtml(r.issue || '-') + '</td>' +
        '<td>' + Engine.fmtTime(r.time) + '</td>' +
        '<td class="r-num">' + r.red + '</td>' +
        '<td class="b-num">' + r.blue + '</td>' +
        '<td><span class="tag ' + resCls + '">' + resLabel + '</span></td>' +
        '<td>' + srcLabel + '</td>' +
        '<td>' + (r.abnormal ? '<span class="tag abnormal">需核对</span>' : '<span class="tag ok">正常</span>') + '</td>' +
        '</tr>';
    }).join('') || '<tr><td colspan="7" style="text-align:center;color:var(--text-2);padding:20px">暂无记录</td></tr>';

    var st = Stats.computeStats(state.records);
    var abn = state.records.filter(function (r) { return r.abnormal; }).length;
    $('historySummary').innerHTML = '共 <b>' + state.records.length + '</b> 期 · 红大 <b>' + st.counts.redBig +
      '</b> · 蓝大 <b>' + st.counts.blueBig + '</b> · 和局 <b>' + st.counts.tie +
      '</b> · 终极6 <b>' + st.counts.ultimate6 + '</b> · 异常 <b>' + abn + '</b>';
    $('btnLoadMore').style.display = recs.length > historyLimit ? '' : 'none';
  }

  /* ---------------- 渲染：规则页 ---------------- */
  function renderRules() {
    var state = Store.state;
    $('customRuleList').innerHTML = state.customRules.map(function (r, i) {
      return '<span class="chip">' + escapeHtml(r) + '<span class="del" data-idx="' + i + '">&times;</span></span>';
    }).join('') || '<span class="hint" style="margin:0">尚未添加关注模式</span>';
  }

  function renderMining() {
    var state = Store.state;
    var list = state.minedRules;
    $('minedRulesBody').innerHTML = list.map(function (m) {
      return '<tr>' +
        '<td class="code">' + escapeHtml(m.code) + '</td>' +
        '<td>' + m.count + '</td>' +
        '<td>' + (m.ratio * 100).toFixed(1) + '%</td>' +
        '<td>' + Engine.fmtTime(m.lastTime) + '</td>' +
        '<td>自动挖掘</td>' +
        '</tr>';
    }).join('') || '<tr><td colspan="5" style="text-align:center;color:var(--text-2);padding:20px">样本不足，点击「立即刷新规律」</td></tr>';

    var meta = state.miningMeta;
    $('miningMeta').innerHTML = meta.lastRun
      ? '上次刷新：' + Engine.fmtTime(meta.lastRun) + ' · 收录 ' + list.length + ' 条规律' +
        '（本次新增 ' + (meta.added || 0) + ' · 移除 ' + (meta.removed || 0) + ' · 频次变化 ' + (meta.changed || 0) + '）'
      : '尚未刷新 · 收录 0 条规律';
  }

  /* ---------------- 渲染：设置页 ---------------- */
  function renderSettings() {
    var s = Store.state.settings;
    document.querySelectorAll('#themeSeg button').forEach(function (b) {
      b.classList.toggle('active', b.dataset.theme === s.theme);
    });
    document.querySelectorAll('#colorOptions .color-opt').forEach(function (b) {
      b.classList.toggle('active', b.dataset.color === s.color);
    });
    $('statRange').value = s.statRange;
    $('dataSource').value = s.dataSource;
    $('apiUrl').value = s.apiUrl || '';
    $('simInterval').value = s.simInterval;
    $('autoRefresh').value = s.autoRefresh;

    $('apiUrlRow').style.display = s.dataSource === 'api' ? '' : 'none';
    $('simIntervalRow').style.display = s.dataSource === 'manual' ? 'none' : '';
    $('manualEntry').style.display = s.dataSource === 'manual' ? '' : 'none';
    renderLog();
  }

  var onLogRefresh = null;
  function renderLog() {
    var logs = Store.state.logs;
    $('logBox').innerHTML = logs.length
      ? logs.slice(0, 30).map(function (l) {
          return '<div class="log-line"><span class="log-time">[' + Engine.fmtTime(l.time) + ']</span> ' + escapeHtml(l.text) + '</div>';
        }).join('')
      : '暂无操作记录';
  }
  onLogRefresh = renderLog;

  /* ---------------- 状态栏 ---------------- */
  function renderStatus() {
    var running = Engine.isRunning();
    var pill = $('statusPill');
    pill.classList.toggle('running', running);
    $('statusText').textContent = running ? '采集中' : '未采集';
    $('btnStart').disabled = running;
    $('btnStop').disabled = !running;
    $('headerSub').textContent = running ? '采集中 · 屏幕采集' : '历史统计 · 趋势追踪';
  }

  /* ---------------- 新数据到来 ---------------- */
  function handleNewData(rec, meta) {
    if (rec) {
      renderAll();
      renderHistory();
      // 每来一期数据轻提示（异常单独提示）
      if (rec.abnormal) toast('本期画面异常，已标记，请核对');
    }
    if (meta) {
      if (meta.error) toast(meta.error, 3200);
      if (meta.stopped) { renderStatus(); }
    }
  }
  Engine.onNewData(handleNewData);
  Engine.onLog(function () { renderLog(); });

  /* ---------------- 事件绑定 ---------------- */
  function switchView(name) {
    document.querySelectorAll('.view').forEach(function (v) { v.classList.remove('active'); });
    $('view-' + name).classList.add('active');
    document.querySelectorAll('.nav-item').forEach(function (b) {
      b.classList.toggle('active', b.dataset.view === name);
    });
    if (name === 'history') renderHistory();
    if (name === 'rules') { renderRules(); renderMining(); }
    if (name === 'settings') renderSettings();
    if (name === 'monitor') Chart.draw(Store.state.records);
  }

  function bindEvents() {
    document.querySelectorAll('.nav-item').forEach(function (b) {
      b.addEventListener('click', function () { switchView(b.dataset.view); });
    });

    $('btnStart').addEventListener('click', function () {
      Engine.start(); renderStatus();
    });
    $('btnStop').addEventListener('click', function () {
      Engine.stop('手动停止'); renderStatus();
    });

    // 历史
    $('historyFilter').addEventListener('change', renderHistory);
    $('btnLoadMore').addEventListener('click', function () { historyLimit += 50; renderHistory(); });
    $('btnClearHistory').addEventListener('click', function () {
      if (!confirm('确定清空全部历史数据？此操作不可撤销。')) return;
      Store.clearRecords();
      Store.log('清空历史数据');
      renderAll(); renderHistory();
      toast('历史数据已清空');
    });
    $('btnExport').addEventListener('click', exportCSV);

    // 规则
    $('btnAddRule').addEventListener('click', addRules);
    $('customRuleInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') addRules(); });
    $('customRuleList').addEventListener('click', function (e) {
      if (e.target.classList.contains('del')) {
        var idx = parseInt(e.target.dataset.idx, 10);
        Store.state.customRules.splice(idx, 1);
        Store.save(); renderRules();
        toast('模式已删除');
      }
    });
    $('btnRefreshRules').addEventListener('click', function () {
      Rules.refresh(false);
    });
    $('autoRefresh').addEventListener('change', function (e) {
      Store.state.settings.autoRefresh = e.target.value;
      Store.save();
      Engine.setupAutoRefresh();
      toast(e.target.value === '0' ? '已关闭自动刷新' : '自动刷新周期已更新');
    });

    // 设置
    $('themeSeg').addEventListener('click', function (e) {
      if (!e.target.dataset.theme) return;
      Store.state.settings.theme = e.target.dataset.theme;
      Store.save(); Store.applyTheme(); renderSettings();
      Chart.draw(Store.state.records);
    });
    $('colorOptions').addEventListener('click', function (e) {
      var opt = e.target.closest('.color-opt');
      if (!opt) return;
      Store.state.settings.color = opt.dataset.color;
      Store.save(); Store.applyTheme(); renderSettings();
      Chart.draw(Store.state.records);
    });
    $('statRange').addEventListener('change', function (e) {
      Store.state.settings.statRange = e.target.value;
      Store.save(); renderProbAndPrediction();
    });
    $('dataSource').addEventListener('change', function (e) {
      Store.state.settings.dataSource = e.target.value;
      Store.save(); renderSettings();
    });
    $('apiUrl').addEventListener('change', function (e) {
      Store.state.settings.apiUrl = e.target.value.trim();
      Store.save();
    });
    $('simInterval').addEventListener('change', function (e) {
      Store.state.settings.simInterval = e.target.value;
      Store.save();
    });
    $('btnAddManual').addEventListener('click', function () {
      var red = parseInt($('manualRed').value, 10);
      var blue = parseInt($('manualBlue').value, 10);
      if (isNaN(red) || isNaN(blue) || red < 0 || red > 9 || blue < 0 || blue > 9) {
        toast('请输入 0-9 的数值'); return;
      }
      Engine.pushRecord({ red: red, blue: blue, source: 'manual', time: Date.now() });
      $('manualRed').value = ''; $('manualBlue').value = '';
      renderHistory();
      toast('已录入这一期');
    });

    window.addEventListener('resize', function () { Chart.draw(Store.state.records); });
  }

  function addRules() {
    var raw = $('customRuleInput').value.trim();
    if (!raw) { toast('请输入规则'); return; }
    var added = 0, invalid = 0;
    raw.split(',').forEach(function (part) {
      var r = part.trim();
      if (!r) return;
      if (!/^\d{3}$/.test(r)) { invalid++; return; }
      if (Store.state.customRules.indexOf(r) === -1) {
        Store.state.customRules.push(r); added++;
      }
    });
    Store.save();
    $('customRuleInput').value = '';
    renderRules();
    toast('已添加 ' + added + ' 个模式' + (invalid ? '，' + invalid + ' 个格式无效' : ''));
  }

  function exportCSV() {
    var recs = Store.state.records;
    if (!recs.length) { toast('暂无数据可导出'); return; }
    var rows = [['期号', '时间戳', '时间', '红', '蓝', '结果', '来源', '异常', '备注']];
    recs.forEach(function (r) {
      rows.push([
        r.issue, r.time, new Date(r.time).toLocaleString('zh-CN'),
        r.red, r.blue, r.abnormal ? '异常' : Stats.RESULT[r.result].label,
        r.source, r.abnormal ? '是' : '否', r.note || ''
      ]);
    });
    var csv = '\uFEFF' + rows.map(function (row) {
      return row.map(function (cell) { return '"' + String(cell).replace(/"/g, '""') + '"'; }).join(',');
    }).join('\r\n');
    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = '监测数据_' + new Date().toISOString().slice(0, 10) + '.csv';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast('已导出 ' + recs.length + ' 条记录');
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (m) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m];
    });
  }

  /* ---------------- 启动 ---------------- */
  function init() {
    Store.applyTheme();
    Chart.init();
    bindEvents();
    renderAll();
    renderHistory();
    renderRules();
    renderMining();
    renderSettings();
    renderStatus();
    Engine.setupAutoRefresh();
    // 监听系统主题变化
    if (window.matchMedia) {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () {
        if (Store.state.settings.theme === 'system') Store.applyTheme();
      });
    }
    // Service Worker
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').catch(function () {});
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
