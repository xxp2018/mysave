/* ============ app.js — UI 渲染与交互 ============ */
(function (global) {
  'use strict';

  var Store = global.Store;
  var Stats = global.Stats;
  var Predict = global.Predict;
  var Chart = global.Chart;
  var Engine = global.Engine;
  var Capture = global.Capture;
  var AIPredict = global.AIPredict;   // XGBoost 离线预测（可能异步加载）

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
    // 防御：预测模块缺失时只跳过预测区，绝不让整页渲染连锁失败
    if (!Predict) { console.warn('predict module missing, skip forecast panel'); return; }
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

    // 两套预测各自结算/生成，互不干扰；每期数据都会同时喂给它们。
    // 和局（settled==='hold'）是打平：不参与命中统计，预测保持不变，只顺延验证目标。
    var settled = Predict.settle(state);
    var f = (settled === 'hold') ? Predict.currentForecast(state) : Predict.forecast(state);

    var aiSettled = false, aiF = null;
    if (AIPredict && AIPredict.isReady()) {
      try {
        aiSettled = AIPredict.settle(state);
        aiF = (aiSettled === 'hold') ? AIPredict.currentForecast(state) : AIPredict.forecast(state);
      } catch (e) { console.warn('AI forecast failed', e); }
    }
    Store.save();

    var tab = (state.settings.forecastTab === 'ai') ? 'ai' : 'calc';
    // 警告条默认先收起：模型是异步加载的，加载中可能显示过「正在加载…」，
    // 就绪后必须主动隐藏，否则会一直挂在首页（即使设置页 4 个模型都已加载）。
    var noticeEl = $('aiNotice');
    if (noticeEl) noticeEl.hidden = true;
    if (tab === 'ai' && aiF) {
      renderForecast(aiF, aiSettled, 'ai');
    } else {
      renderForecast(f, settled, 'calc');
      // 用户选了 AI 但模型没就绪：提示原因，仍显示算力预测兜底
      if (tab === 'ai') renderAINotice();
    }
    renderForecastTabs(tab);
  }

  /** 顶部 tab 高亮 + 标题徽章 */
  function renderForecastTabs(tab) {
    document.querySelectorAll('#forecastTabs .ftab').forEach(function (b) {
      b.classList.toggle('active', b.dataset.ftab === tab);
    });
    var badge = $('forecastBadge');
    if (badge) badge.textContent = tab === 'ai' ? 'XGBoost 树模型' : '六算法并行';
    var u6b = $('u6Badge');
    if (u6b) u6b.textContent = tab === 'ai' ? 'XGBoost' : '六算法+规律';
    document.querySelectorAll('.parity-badge-dyn').forEach(function (el) {
      el.textContent = tab === 'ai' ? 'XGBoost' : '六算法';
    });
    var st = $('forecastStrength');
    if (st && tab === 'ai') st.textContent = 'AI 模型 · ' + ((AIPredict && AIPredict.modelInfo().featureCount) || 0) + ' 特征';
  }

  /** AI 不可用时的提示条（模型加载失败/未就绪） */
  function renderAINotice() {
    var el = $('aiNotice');
    if (!el) return;
    el.hidden = false;
    el.className = 'ai-notice warn';
    el.textContent = 'AI 模型尚未就绪：' + ((AIPredict && AIPredict.lastError()) || '正在加载…') +
      '。当前显示算力预测；可到「设置 → AI 模型」检查或导入模型包。';
  }

  /** 渲染下一期推测、算法明细、预测准确率与命中历史。source: 'calc' 算力 / 'ai' XGBoost */
  function renderForecast(f, settled, source) {
    if (!f) return;
    source = source || 'calc';
    var state = Store.state;
    var pv = source === 'ai'
      ? ((state.aiPrediction = state.aiPrediction || { correct: 0, total: 0, history: [], pending: null }))
      : state.prediction;
    var pick = f.pick; // red | blue
    var pickLabel = pick === 'red' ? '红大' : '蓝大';

    // 标题右侧只写「倾向哪一方」，概率交给下面的双栏（避免同一个红大概率出现两次）
    var pickEl = $('forecastPick');
    if (pickEl) {
      pickEl.textContent = '倾向 ' + pickLabel;
      pickEl.className = 'forecast-pick ' + pick;
    }
    renderSize(f);
    $('forecastStrength').textContent = '规律强度 ' + f.strength + '% · ' + f.samples + ' 期样本';

    // 方法明细只在「算力预测」下展示；AI tab 的内容已由大小/单双/终极6 三块完整表达，
    // 再列 4 张「XGBoost xx%」卡是重复噪音，用户要求去掉。
    var methodsBox = $('forecastMethods');
    if (methodsBox) methodsBox.hidden = (source === 'ai');
    if (methodsBox && !methodsBox.hidden) methodsBox.innerHTML = f.methods.map(function (m) {
      var cls = m.top === 'redBig' || m.top === 'ultimate6' ? 'red'
        : (m.top === 'blueBig' ? 'blue' : 'tie');
      return '<div class="forecast-method ' + cls + '" title="' + escapeHtml(m.name + ' · ' + m.note + ' · ' + m.samples + '样本') + '">' +
        '<div class="fm-top"><span>' + escapeHtml(m.name) + '</span><b>' + (m.prob * 100).toFixed(0) + '%</b></div>' +
        '<div class="fm-note">' + escapeHtml(m.note) + ' · ' + Stats.RESULT[m.top].label + '</div>' +
        '</div>';
    }).join('');

    // 单双（奇偶）六算法推测：随主预测缓存，和局时一并沿用
    if (f.parity) renderParity(f.parity);
    // 终极6：概率过半时红色闪动
    if (f.ultimate) renderUltimate(f.ultimate);

    var acc = source === 'ai' ? (AIPredict ? AIPredict.accuracy(state) : { rate: 0, correct: 0, total: 0 })
                              : Predict.accuracy(state);
    $('forecastAcc').textContent = (acc.rate * 100).toFixed(1) + '%';
    $('forecastAccCount').textContent = '命中 ' + acc.correct + ' / ' + acc.total + ' 期';

    var hist = (pv && pv.history) || [];
    $('forecastHistory').innerHTML = hist.length
      ? hist.slice(0, 8).map(function (h) {
          var pickName = h.pick === 'red' ? '红大' : '蓝大';
          var isTie = h.isTie === true || h.actual === 'tie' || h.actualLabel === 'tie' || h.hit === null;
          // 和局显示绿色「和」，既不算命中也不算未命中，不参与准确率统计
          var actualName = isTie ? '和' : (h.actual === 'red' ? '红大' : (h.actual === 'blue' ? '蓝大' : '和局'));
          var statusCls = isTie ? 'fh-tie' : (h.hit ? 'fh-hit' : 'fh-miss');
          var statusText = isTie ? '和' : (h.hit ? '命中' : '未命中');
          var actualCls = isTie ? ' class="fh-tie"' : '';
          return '<div class="fh-item"><span>' + escapeHtml(h.issue || '--') + '</span>' +
            '<span>预测 ' + pickName + ' ' + (h.pickProb * 100).toFixed(0) + '%</span>' +
            '<span' + actualCls + '>实际 ' + actualName + '（<b class="hist-num-blue">' + h.blue + '</b>·<b class="hist-num-red">' + h.red + '</b>）</span>' +
            '<span class="' + statusCls + '">' + statusText + '</span></div>';
        }).join('')
      : (acc.total > 0 ? '已有 ' + acc.total + ' 期校验记录，等待明细累积' : '暂无命中记录，采集两期后开始校验');

    // 「命中」火焰：本期刚校验为命中时点火。只叠加光效，文字是 DOM 本身不动；
    // 燃烧 3 秒后自动渐弱，火星上飘并淡出熄灭（减弱动效 / 低端机会降级或关闭）。
    if (settled === true && hist.length && hist[0] && hist[0].hit) {
      var hitEl = $('forecastHistory').querySelector('.fh-item .fh-hit');
      if (hitEl && window.Fire) Fire.ignite(hitEl);
    }
    if (settled === 'hold') {
      Store.log('本期为和局 · 打平不参与校验，预测保持不变');
    } else if (settled) {
      Store.log('预测校验：' + (acc.correct ? '累计命中 ' + acc.correct + '/' + acc.total : '本期未命中'));
    }
  }

  /**
   * 近 30 期红/蓝高频数字（与算力预测的 topDigit 同算法：
   * 轻微「大号优先」加权 Math.pow(1.04, d)，不改变众数本质）。
   * 高频数字是纯统计数据、不是模型输出，所以两个 tab 都从最新记录现算，
   * 避免 AI 预测只给方向、给不出数字时显示「高频数字 —」。
   */
  function hotDigit(side) {
    var freq = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0, 9: 0 };
    var recs = (Store.state.records || []).slice(-30);
    recs.forEach(function (r) {
      if (!r || r.abnormal || typeof r[side] !== 'number' || r[side] < 0 || r[side] > 9) return;
      freq[r[side]] += Math.pow(1.04, r[side]);
    });
    var best = 0, bv = -1;
    for (var d = 0; d <= 9; d++) if (freq[d] > bv) { bv = freq[d]; best = d; }
    return { digit: best, count: bv };
  }

  /**
   * 渲染红大/蓝大推测：与「单双预测」同款双栏样式。
   * 左蓝右红，各写方向概率 + 进度条 + 高频数字（六路结论行已删除）；
   * 概率每组只出现一次，标题右侧只写「倾向 红大/蓝大」。
   */
  function renderSize(f) {
    var sp = f.sideProb || {};
    ['blue', 'red'].forEach(function (side) {
      var box = $('size' + (side === 'blue' ? 'Blue' : 'Red'));
      if (!box) return;
      var p = Math.max(0, Math.min(100, (sp[side] || 0) * 100));
      var b = box.querySelector('.ps-top b');
      if (b) b.textContent = p.toFixed(1) + '%';
      var bar = box.querySelector('.ps-bar i');
      if (bar) bar.style.width = Math.max(2, p) + '%';
      var pred = hotDigit(side);
      var pat = box.querySelector('.ps-pattern');
      if (pat) pat.textContent = pred.count > 0 ? ('高频数字 ' + pred.digit) : '高频数字 —';
    });
  }

  /**
   * 蓝/红各自最近六期的单双（左旧右新）。直接用当前 records 现算，
   * 不读缓存的六算法结果，所以每采到一期就立刻跟着变。
   */
  function recentParity(side, n) {
    var recs = (Store.state.records || []), out = [];
    for (var i = recs.length - 1; i >= 0 && out.length < n; i--) {
      var r = recs[i];
      if (!r || r.abnormal || typeof r[side] !== 'number' || r[side] < 0 || r[side] > 9) continue;
      out.push(r[side] % 2 === 0 ? 'even' : 'odd');
    }
    // 取到的是「从新到旧」，翻回「左旧右新」更符合时间轴阅读习惯
    return out.reverse();
  }

  /** 渲染蓝/红单双推测：方向与概率、连双/隔期形态、各自最近六期单双 */
  function renderParity(par) {
    ['blue', 'red'].forEach(function (side) {
      var d = par[side];
      var box = $('parity' + (side === 'blue' ? 'Blue' : 'Red'));
      if (!d || !box) return;
      var nameOf = function (p) { return p === 'even' ? '双' : '单'; };
      var b = box.querySelector('.ps-top b');
      if (b) b.textContent = nameOf(d.pick) + ' ' + (d.prob * 100).toFixed(0) + '%';
      var bar = box.querySelector('.ps-bar i');
      if (bar) bar.style.width = Math.min(100, Math.max(2, d.prob * 100)) + '%';
      var pat = box.querySelector('.ps-pattern');
      if (pat) pat.textContent = d.stats ? d.stats.summary : '';
      // 近六期单双：原始数值的奇偶，与「单双预测」同一口径（0/2/4/6/8=双）
      var list = box.querySelector('.ps-seq-list');
      if (list) {
        var seq = recentParity(side, 6);
        list.innerHTML = seq.length
          ? seq.map(function (p, i) {
              return '<i class="' + p + (i === seq.length - 1 ? ' latest' : '') + '">' + nameOf(p) + '</i>';
            }).join('')
          : '<i class="empty">--</i>';
        var title = seq.length ? seq.map(nameOf).join(' ') : '样本不足';
        list.title = (side === 'blue' ? '蓝' : '红') + '最近六期单双（左旧右新）：' + title;
      }
    });
  }

  /** 渲染终极6横幅：概率、红号规律、是否触发红色闪动 */
  function renderUltimate(u) {
    var box = $('u6Box');
    if (!box || !u) return;
    var val = $('u6Val'), state = $('u6State'), pats = $('u6Patterns');
    if (u.hot) {
      val.textContent = '终极6 ' + (u.prob * 100).toFixed(1) + '%';
      box.classList.add('hot');
      state.textContent = '概率过半 · 重点留意';
    } else {
      val.textContent = (u.prob * 100).toFixed(1) + '%';
      box.classList.remove('hot');
      state.textContent = '概率未过半';
    }
    var top = (u.patterns || []).slice(0, 3).map(function (p) {
      return p.code + ' ' + p.u + '/' + p.n + ' ' + (p.rate * 100).toFixed(0) + '%';
    }).join(' · ');
    if (pats) {
      pats.textContent = top || ('历史终极6 ' + u.count + ' 次 / ' + u.samples + ' 期');
      pats.title = (u.methods || []).map(function (m) {
        return m.name + ' ' + (m.prob * 100).toFixed(1) + '%' + (m.note ? ' · ' + m.note : '');
      }).join('\n');
    }
    // 关注模式命中：说明「规律 50% + 六算法 50%」以及还持续几期
    var cus = $('u6Custom');
    if (cus) {
      if (u.custom) {
        var total = 2;                       // 命中后固定加权 2 期（本期 + 下一期）
        var nth = Math.max(1, total - (u.custom.left || 0) + 1);
        var hist = u.custom.n > 0
          ? '<br>同形态历史 ' + u.custom.n + ' 次 · 终极6 ' + u.custom.u6 + ' 次（' + (u.custom.rate * 100).toFixed(0) + '%）'
          : '';
        cus.hidden = false;
        cus.innerHTML = '<span class="u6c-tag">关注模式</span><b>' + escapeHtml(u.custom.code) + '</b> 命中<br>' +
          '规律 50% + 六算法 50% · 第 ' + nth + '/' + total + ' 期' + hist;
      } else {
        cus.hidden = true;
        cus.innerHTML = '';
      }
    }
    box.classList.toggle('custom', !!u.custom);
  }

  function renderAll() {
    renderLatest();
    renderProbAndPrediction();
    if (Chart) { try { Chart.draw(Store.state.records); } catch (e) { console.warn('chart draw failed', e); } }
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
        '<td class="b-num">' + r.blue + '</td>' +
        '<td class="r-num">' + r.red + '</td>' +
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
    var recs = (state.records || []).filter(function (r) {
      return r && !r.abnormal && typeof r.red === 'number' && typeof r.blue === 'number' &&
        r.red >= 0 && r.red <= 9 && r.blue >= 0 && r.blue <= 9;
    });
    var p2 = recs.length >= 2 ? recs[recs.length - 2] : null;
    var p1 = recs.length >= 2 ? recs[recs.length - 1] : null;
    var has = function (r, d) { return !!r && (r.red === d || r.blue === d); };
    $('customRuleList').innerHTML = state.customRules.map(function (r, i) {
      var ok = /^\d{3}$/.test(r);
      var u6 = ok && r.charAt(2) === '6';   // 末位 6 才对终极6 生效
      var hot = !!(u6 && p1 && has(p2, +r.charAt(0)) && has(p1, +r.charAt(1)));
      var title = !ok ? '格式需为三位数字'
        : (u6 ? '末位 6：命中时接下来两期终极6 按「规律 50% + 六算法 50%」加权'
              : '末位不是 6，不参与终极6 加权');
      if (hot) title = '当前命中：最近两期已满足前两位 → 本期与下一期终极6 各加 50% 权重';
      return '<span class="chip' + (hot ? ' hot' : '') + (u6 ? ' u6' : '') + '" title="' + escapeHtml(title) + '">' +
        escapeHtml(r) + '<span class="del" data-idx="' + i + '">&times;</span></span>';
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

  /** 渲染隔期/连续/交替三类数字序列模式（已纳入预测） */
  function renderPatterns() {
    var box = $('patternGroups');
    if (!box) return;
    if (!global.Patterns) { box.innerHTML = '<p class="hint small">模式模块未加载</p>'; return; }
    var groups;
    try { groups = global.Patterns.mine(Store.state.records, 6); }
    catch (e) { box.innerHTML = '<p class="hint small">模式挖掘失败</p>'; return; }
    var defs = [
      ['gap', '隔期模式', 'gap'],
      ['run', '连续模式', 'run'],
      ['alt', '交替模式', 'alt']
    ];
    box.innerHTML = defs.map(function (d) {
      var key = d[0], title = d[1];
      var list = groups[key] || [];
      var chips = list.length
        ? list.map(function (m) {
            return '<div class="pat-item"><span class="pat-code">' + escapeHtml(m.code) + '</span>' +
              '<span class="pat-desc">' + escapeHtml(m.desc) + '</span>' +
              '<span class="pat-cnt">' + m.count + ' 次</span></div>';
          }).join('')
        : '<div class="pat-empty">样本不足，继续采集后将自动归纳</div>';
      return '<div class="pat-group"><h4>' + title + '</h4>' + chips + '</div>';
    }).join('');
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
    $('captureInterval').value = s.captureInterval;
    $('hashAlgo').value = s.hashAlgo;
    renderRegionSetting();
    renderLog();
  }

  /** 设置页「选区记忆」：显示上次坐标，控制重新框选 / 清除 */
  function renderRegionSetting() {
    var note = $('regionSavedNote');
    if (!note) return;
    var pair = savedRegions();
    note.textContent = pair
      ? '已记住上次选区：' + regionPairText(pair) + '。点「选区」会带着这套坐标重新框选（可微调），确认后覆盖。'
      : '尚未保存选区。首次框选后坐标会一直保留（重启 App 也有效）。';
    var btn = $('btnReselect');
    if (btn) btn.disabled = !isNativeMode;
    var clr = $('btnClearRegion');
    if (clr) clr.disabled = !pair;
    renderOverlaySetting();
  }

  /** 设置页「倒计时浮层」：显示悬浮窗权限状态；未开启时给「去开启」按钮 */
  function renderOverlaySetting() {
    var note = $('overlayNote');
    var btn = $('btnOverlayPerm');
    if (!note || !btn) return;
    if (!isNativeMode) {
      note.textContent = '点「选区」后，切到目标软件时会在屏幕顶部显示 6 秒倒数（仅安装版可用）。';
      btn.hidden = true;
      return;
    }
    if (!Native.getOverlayStatus) {
      btn.hidden = true;
      return;
    }
    Native.getOverlayStatus().then(function (r) {
      overlayGranted = !!(r && r.granted);
      if (overlayGranted) {
        note.textContent = '已开启：点「选区」后切到目标软件，屏幕顶部会显示 6 秒倒数（不挡数字、不拦截触摸），到点自动抓屏。';
        btn.hidden = true;
      } else {
        note.textContent = '未开启：开启后点「选区」时，切到目标软件会在屏幕顶部看到 6 秒倒数；不开启也能用，只是看不到进度。';
        btn.hidden = false;
      }
    }).catch(function () { btn.hidden = true; });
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

  /* ---------------- 采集引擎诊断 ---------------- */
  function renderCapture(d) {
    if (!d) d = currentDiag();
    var badge = $('engineBadge');
    badge.className = 'engine-badge' + (d.running ? ' running' : (d.hasRegion ? ' ready' : ''));
    badge.textContent = d.running ? '采集中' : (d.hasRegion ? '已就绪' : '未就绪');

    $('capBaseline').textContent = d.baselineReady ? d.baselineHash : '未建立';
    $('capInterval').textContent = ((d.intervalMs || 10000) / 1000) + ' 秒/帧';

    $('cntFrames').textContent = d.frames;
    $('cntSkipped').textContent = d.skipped;
    $('cntRecognized').textContent = d.recognized;
    $('cntFailed').textContent = d.failed;

    var tl = $('captureTimeline');
    if (!d.timeline.length) {
      tl.innerHTML = '<div class="tl-empty">选区并开始采集后，逐帧判定记录在此</div>';
    } else {
      tl.innerHTML = d.timeline.map(function (e) {
        return '<div class="tl-item ' + e.type + '">' +
          '<span class="tl-dot"></span>' +
          '<div class="tl-body"><div class="tl-text">' + escapeHtml(e.text) + '</div>' +
          (e.detail ? '<div class="tl-detail">' + escapeHtml(e.detail) + '</div>' : '') + '</div>' +
          '<span class="tl-time">' + Engine.fmtTime(e.time) + '</span>' +
          '</div>';
      }).join('');
    }

    // 选区按钮状态
    $('btnSelect').classList.toggle('configured', d.hasRegion);
  }
  Capture.init({
    onEvent: function (d) { renderCapture(d); },
    onLog: function () { renderLog(); }
  });

  /* ---------------- 原生（Android）系统选区桥接 ---------------- */
  var Native = global.NativeCapture;
  var nativeDiag = {
    running: false, hasRegion: false, region: null, regions: null, baselineReady: false,
    baselineHash: '未建立', regionImage: null,
    frames: 0, skipped: 0, recognized: 0, failed: 0, timeline: []
  };
  var isNativeMode = !!(Native && Native.isNative);
  /** 悬浮倒计时权限的缓存（未知时按已开启处理，避免误报） */
  var overlayGranted = true;

  /* ---- 选区记忆：把蓝/红两个归一化矩形存进 settings.regions，重启后仍沿用 ---- */
  function savedRegions() {
    var r = Store.state.settings.regions;
    if (!r || !r.blue || !r.red) return null;
    function ok(v) {
      return v && isFinite(v.x) && isFinite(v.y) && isFinite(v.w) && isFinite(v.h) && v.w > 0 && v.h > 0;
    }
    return ok(r.blue) && ok(r.red) ? { blue: r.blue, red: r.red } : null;
  }
  function rememberRegions(pair) {
    Store.state.settings.regions = pair
      ? { blue: { x: pair.blue.x, y: pair.blue.y, w: pair.blue.w, h: pair.blue.h },
          red:  { x: pair.red.x,  y: pair.red.y,  w: pair.red.w,  h: pair.red.h } }
      : null;
    Store.save();
    renderRegionSetting();
  }
  function regionPairText(pair) {
    function fmt(r) { return 'x' + r.x.toFixed(2) + ' y' + r.y.toFixed(2) + ' ' + r.w.toFixed(2) + '×' + r.h.toFixed(2); }
    return pair ? ('蓝 ' + fmt(pair.blue) + ' · 红 ' + fmt(pair.red)) : '';
  }
  /** 把一对选区装进诊断镜像，让「开始」和状态栏立刻可用 */
  function applyRegions(pair) {
    if (!pair) return;
    Capture.setRegion(pair.blue);       // 复用现有 region 存储，保证 Engine/UI 一致
    nativeDiag.hasRegion = true;
    nativeDiag.region = pair.blue;
    nativeDiag.regions = pair;
    nativeDiag.baselineReady = false;
    nativeDiag.baselineHash = '未建立';
    nativeDiag.regionImage = null;
    renderCapture(nativeDiag); renderStatus();
  }
  /** 启动恢复：localStorage 优先，其次原生 SharedPreferences 兜底。
   *  同时用 getStatus() 同步 ready 状态——重启后 MediaProjection 授权不会自动恢复，
   *  JS 侧必须知道「还没授权」，点开始时才能重新弹系统授权框。 */
  function restoreRegions() {
    var pair = savedRegions();
    if (pair) applyRegions(pair);
    if (!isNativeMode || !Native || !Native.getStatus) return;
    Native.getStatus().then(function (s) {
      if (savedRegions()) return;      // getStatus 也刷新了 ready，不影响已装的选区
      var fromNative = s && s.region && Native.parseRegionPair
        ? Native.parseRegionPair(s.region) : null;
      if (!fromNative) {
        // 备份里没有选区记忆时，别让内存里旧的框继续生效
        nativeDiag.hasRegion = false; nativeDiag.region = null; nativeDiag.regions = null;
        renderCapture(nativeDiag); renderStatus();
        return;
      }
      rememberRegions(fromNative);
      applyRegions(fromNative);
    }).catch(function () {});
  }

  /** 确保 MediaProjection 已授权：重启 App 后授权会失效，这里会重新弹系统授权框 */
  function ensureNativePermission() {
    if (!isNativeMode || Native.isReady()) return Promise.resolve(true);
    toast('正在请求屏幕采集权限，请在系统弹窗中点「允许」…', 3200);
    return Native.requestPermission().then(function (granted) {
      if (!granted) {
        var why = Native.getPermissionReason ? Native.getPermissionReason() : '';
        toast('屏幕采集未就绪：' + (why || '授权未完成，请重试'), 5000);
      }
      return !!granted;
    }).catch(function (e) {
      toast('屏幕采集授权失败：' + ((e && e.message) || e), 4200);
      return false;
    });
  }

  function nativePushTimeline(type, text, detail) {
    nativeDiag.timeline.unshift({ type: type, text: text, detail: detail || '', time: Date.now() });
    if (nativeDiag.timeline.length > 2) nativeDiag.timeline.length = 2;
  }

  /* 抓帧实拍：蓝、红两个选区每帧各一张，左右并排显示 */
  function renderFramePreview(blueUrl, redUrl, blueCaption, redCaption) {
    var pairs = [
      ['frameBlueImg', 'frameBlueEmpty', 'frameBlueNote', blueUrl, blueCaption],
      ['frameRedImg', 'frameRedEmpty', 'frameRedNote', redUrl, redCaption]
    ];
    pairs.forEach(function (p) {
      var img = $(p[0]), empty = $(p[1]), note = $(p[2]);
      if (img && p[3]) { img.src = p[3]; img.hidden = false; }
      if (empty) empty.hidden = !!(img && p[3]);
      if (note) note.textContent = p[4] || '';
    });
    nativeDiag.regionImage = blueUrl || redUrl || null;
  }
  function resetFramePreview() {
    ['frameBlueImg', 'frameRedImg'].forEach(function (id) {
      var img = $(id);
      if (img) { img.hidden = true; img.removeAttribute('src'); }
    });
    ['frameBlueEmpty', 'frameRedEmpty'].forEach(function (id) {
      var el = $(id); if (el) el.hidden = false;
    });
    ['frameBlueNote', 'frameRedNote'].forEach(function (id) {
      var el = $(id); if (el) el.textContent = '等待抓帧…';
    });
  }
  if (Native) {
    Native.init({
      onEvent: function (type, text, detail) {
        nativeDiag.running = Native.isCapturing();
        if (type === 'frame') nativeDiag.frames++;
        else if (type === 'skip') { nativeDiag.frames++; nativeDiag.skipped++; } // 无变化只计数，不写逐帧判定记录
        else if (type === 'fail') { nativeDiag.frames++; nativeDiag.failed++; } // 需复核/本帧未写入只计数，不写逐帧判定记录
        else if (type === 'ok') { nativeDiag.frames++; nativeDiag.recognized++; nativeDiag.baselineReady = true; nativeDiag.baselineHash = '基准已建立'; nativePushTimeline('ok', text, detail); }
        nativeDiag.intervalMs = (parseInt(Store.state.settings.captureInterval, 10) || 10) * 1000;
        renderCapture(nativeDiag);
        renderLog();
      },
      onData: function (red, blue, time) {
        Engine.pushRecord({
          red: red, blue: blue, time: time || Date.now(),
          source: 'screen', note: '系统选区 · 离线识别'
        });
      },
      onPreviewPair: function (blueUrl, redUrl, blueCaption, redCaption) {
        renderFramePreview(blueUrl, redUrl, blueCaption, redCaption);
      }
    });
  }

  /** 统一的诊断数据源：原生模式优先用原生镜像 */
  function currentDiag() {
    return isNativeMode ? nativeDiag : Capture.getDiagnostics();
  }

  /* ---------------- 状态栏 ---------------- */
  function renderStatus() {
    var running = isNativeMode ? nativeDiag.running : Engine.isRunning();
    var pill = $('statusPill');
    pill.classList.toggle('running', running);
    $('statusText').textContent = running ? '采集中' : '未采集';
    $('btnStart').disabled = running;
    $('btnStart').classList.toggle('is-running', running);
    $('btnStop').disabled = !running;
    $('btnStart').title = running ? '采集中' : (Capture.hasRegion() ? '按选区链路采集' : '未选区，使用模拟数据');
    $('headerSub').textContent = running
      ? (isNativeMode ? '采集中 · 系统选区识别' : (Capture.hasRegion() ? '采集中 · 选区识别' : '采集中 · 屏幕采集'))
      : '历史统计 · 趋势追踪';
  }

  /* ---------------- 新数据到来 ---------------- */
  function handleNewData(rec, meta) {
    if (rec) {
      renderAll();
      renderHistory();
      // 每来一期数据轻提示（异常单独提示）
      if (rec.abnormal) toast('本期画面异常，已标记，请核对');
      // 真出终极6：全屏震动 + 撒花 + 礼炮
      if (rec.result === 'ultimate6' && global.Celebrate) {
        try { global.Celebrate.fire(); } catch (e) { console.warn('celebrate failed', e); }
        Store.log('🎉 本期开出终极6（红' + rec.red + '·蓝' + rec.blue + '）');
        toast('🎉 终极6！红 ' + rec.red + ' · 蓝 ' + rec.blue, 3200);
      }
      // 规律页当前可见时，数字序列模式也随新数据刷新
      var rulesView = $('view-rules');
      if (rulesView && rulesView.classList.contains('active')) renderPatterns();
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
    if (name === 'rules') { renderRules(); renderMining(); renderPatterns(); }
    if (name === 'settings') renderSettings();
    if (name === 'monitor') Chart.draw(Store.state.records);
  }

  /* ---------------- 选区交互 ---------------- */
  var sel = {
    active: false, drawing: false,
    startX: 0, startY: 0,   // 归一化 0-1
    cur: null,              // 当前框 {x,y,w,h}
    existing: null          // 进入时已有选区
  };

  function openSelector() {
    var overlay = $('selectOverlay');
    overlay.hidden = false;
    var canvas = $('selectCanvas');
    // 按 canvas 实际像素绘制预览帧
    Capture.paintPreview(canvas);
    $('selectGuide').style.display = '';
    var box = $('selectBox');
    box.hidden = true;
    box.innerHTML = '<span class="sb-corner tl"></span><span class="sb-corner tr"></span>' +
      '<span class="sb-corner bl"></span><span class="sb-corner br"></span><span class="sel-size"></span>';

    sel.cur = Capture.getRegion();
    sel.existing = sel.cur;
    if (sel.cur) {
      drawSelectionBox(sel.cur);
      $('btnSelectConfirm').disabled = false;
      $('selectGuide').style.display = 'none';
    } else {
      $('btnSelectConfirm').disabled = true;
    }
  }

  function closeSelector() {
    $('selectOverlay').hidden = true;
  }

  function pointFromEvent(e) {
    var rect = $('selectCanvas').getBoundingClientRect();
    var cx = (e.touches ? e.touches[0].clientX : e.clientX) - rect.left;
    var cy = (e.touches ? e.touches[0].clientY : e.clientY) - rect.top;
    return {
      x: Math.min(1, Math.max(0, cx / rect.width)),
      y: Math.min(1, Math.max(0, cy / rect.height))
    };
  }

  function drawSelectionBox(r) {
    var box = $('selectBox');
    box.hidden = false;
    box.style.left = (r.x * 100) + '%';
    box.style.top = (r.y * 100) + '%';
    box.style.width = (r.w * 100) + '%';
    box.style.height = (r.h * 100) + '%';
    var sizeEl = box.querySelector('.sel-size');
    if (sizeEl) sizeEl.textContent = Math.round(r.w * 100) + '% × ' + Math.round(r.h * 100) + '%';
  }

  function onSelectStart(e) {
    e.preventDefault();
    var p = pointFromEvent(e);
    sel.drawing = true;
    sel.startX = p.x; sel.startY = p.y;
    $('selectGuide').style.display = 'none';
    drawSelectionBox({ x: p.x, y: p.y, w: 0, h: 0 });
  }
  function onSelectMove(e) {
    if (!sel.drawing) return;
    e.preventDefault();
    var p = pointFromEvent(e);
    var x = Math.min(sel.startX, p.x), y = Math.min(sel.startY, p.y);
    var w = Math.abs(p.x - sel.startX), h = Math.abs(p.y - sel.startY);
    sel.cur = { x: x, y: y, w: w, h: h };
    drawSelectionBox(sel.cur);
  }
  function onSelectEnd(e) {
    if (!sel.drawing) return;
    e.preventDefault();
    sel.drawing = false;
    var ok = sel.cur && sel.cur.w > 0.02 && sel.cur.h > 0.02;
    $('btnSelectConfirm').disabled = !ok;
    if (!ok) { $('selectBox').hidden = true; $('selectGuide').style.display = ''; }
  }
  function bindSelector() {
    var stage = $('selectStage');
    stage.addEventListener('mousedown', onSelectStart);
    stage.addEventListener('mousemove', onSelectMove);
    window.addEventListener('mouseup', onSelectEnd);
    stage.addEventListener('touchstart', onSelectStart, { passive: false });
    stage.addEventListener('touchmove', onSelectMove, { passive: false });
    window.addEventListener('touchend', onSelectEnd, { passive: false });

    $('btnSelectClose').addEventListener('click', closeSelector);
    $('btnSelectReset').addEventListener('click', function () {
      Capture.clearRegion();
      Store.state.settings.regions = null; Store.save();
      sel.cur = null;
      $('selectBox').hidden = true;
      $('btnSelectConfirm').disabled = true;
      $('selectGuide').style.display = '';
      renderCapture(); renderStatus(); renderRegionSetting();
      toast('已清除选区');
    });
    $('btnSelectConfirm').addEventListener('click', function () {
      if (!sel.cur || sel.cur.w <= 0.02 || sel.cur.h <= 0.02) { toast('请拖拽框选一个区域'); return; }
      Capture.setRegion(sel.cur);
      closeSelector();
      renderCapture(); renderStatus();
      toast('选区已保存，可点击「开始」采集');
    });
  }

  /* ---------------- 原生选区 / 采集控制 ---------------- */
  /** 点「选区」：每次都重新授权 + 抓帧框选，旧坐标作为默认框带进框选界面 */
  function nativeSelectRegion(force) {
    var last = savedRegions();
    // 每次点选区都走授权 + 抓帧框选流程，不再「直接沿用」旧框。
    // 旧坐标只作为 initialRect 传给框选界面，摆成默认框，用户确认/微调后覆盖。
    // 先向原生同步一次状态：采集中点选区会先停服务，系统可能同时收回 MediaProjection 授权，
    // 同步后 ensureNativePermission 才能判断是否需要重新弹授权框。
    var sync = Native.getStatus ? Native.getStatus().catch(function () {}) : Promise.resolve();
    sync.then(function () { return ensureNativePermission(); }).then(function (granted) {
      if (!granted) return;
      // 关键：先让用户把目标软件切到前台、显示要框的数字，再抓帧。
      // 抓帧延迟放在原生侧计时（App 退到后台时 JS 定时器会被冻结，原生不会）。
      var delayMs = 6000;
      // 有悬浮窗权限时，原生会在屏幕顶部显示 6→1 的倒数；这里同步刷新一次权限缓存
      var tail = overlayGranted ? '' : '（未开「显示在其他应用上层」，看不到倒数）';
      toast((last
        ? '请切到目标软件并停留 6 秒，到点自动抓屏；上次的蓝/红框已摆好'
        : '请切到目标软件并停留 6 秒，让两个数字显示出来，到点自动抓屏') + tail, 6000);
      if (Native.getOverlayStatus) {
        Native.getOverlayStatus().then(function (r) {
          overlayGranted = !!(r && r.granted);
        }).catch(function () {});
      }
      // 把上次坐标交给原生：框选界面里两个框直接出现在旧位置，不必从零画起
      var initialRect = last
        ? [last.blue.x, last.blue.y, last.blue.w, last.blue.h].join(',') + ';' +
          [last.red.x, last.red.y, last.red.w, last.red.h].join(',')
        : '';
      return Native.selectRegion({ delayMs: delayMs, initialRect: initialRect });
    }).then(function (pair) {
      if (!pair || !pair.blue || !pair.red) return;
      rememberRegions(pair);
      applyRegions(pair);
      nativeDiag.frames = 0; nativeDiag.skipped = 0;
      nativeDiag.recognized = 0; nativeDiag.failed = 0; nativeDiag.timeline = [];
      renderCapture(nativeDiag);
      toast('蓝、红两个选区已框好并记住；点「开始」可直接采集', 3200);
      Store.log('系统双选区完成 · ' + regionPairText(pair));
      renderLog();
    }).catch(function (err) {
      var msg = (err && err.message) ? err.message : String(err);
      if (msg.indexOf('取消') < 0) toast('选区失败：' + msg, 3200);
    });
  }

  function nativeStart() {
    var s = Store.state.settings;
    if (!nativeDiag.regions || !nativeDiag.regions.blue || !nativeDiag.regions.red) {
      toast('请先框选蓝、红两个选区');
      return;
    }
    // 关键修复：重启 App 后系统收回 MediaProjection 授权，旧选区还在但采集权限没了。
    // 点「开始」时若未授权，先走一次系统授权，再启动采集服务，否则会报「尚未获得屏幕采集权限」。
    // 先向原生同步状态，避免 JS 缓存的 ready 过期（例如停止采集后系统已收回投影）。
    var sync = Native.getStatus ? Native.getStatus().catch(function () {}) : Promise.resolve();
    sync.then(function () { return ensureNativePermission(); }).then(function (granted) {
      if (!granted) return;
      startCaptureNow(s);
    });
  }

  function startCaptureNow(s) {
    nativeDiag.running = true;
    nativeDiag.intervalMs = (parseInt(s.captureInterval, 10) || 10) * 1000;
    nativeDiag.frames = 0; nativeDiag.skipped = 0;
    nativeDiag.recognized = 0; nativeDiag.failed = 0; nativeDiag.timeline = [];
    resetFramePreview();
    Native.setCapturing(true);
    renderStatus(); renderCapture(nativeDiag);
    Store.log('开始系统级双选区采集（每 ' + (nativeDiag.intervalMs / 1000) + ' 秒一帧，蓝/红分别识别）');
    renderLog();
    Native.startCapture({
      blueRegion: nativeDiag.regions.blue,
      redRegion: nativeDiag.regions.red,
      intervalMs: nativeDiag.intervalMs,
      algo: s.hashAlgo || 'dhash'
    }).catch(function (err) {
      nativeDiag.running = false; Native.setCapturing(false);
      renderStatus(); renderCapture(nativeDiag);
      toast('启动采集失败：' + ((err && err.message) || err), 3200);
    });
  }

  function nativeStop() {
    Native.stopCapture().then(function () {
      nativeDiag.running = false; Native.setCapturing(false);
      renderStatus(); renderCapture(nativeDiag);
      Store.log('停止系统级屏幕采集');
      renderLog();
      toast('已停止采集');
    });
  }

  /** 进选区前若正在采集则自动停止。模拟模式看 Engine，原生模式看 Native.isCapturing() */
  function stopCaptureBeforeSelect() {
    if (isNativeMode) {
      if (!Native.isCapturing()) return Promise.resolve();
      return Native.stopCapture().then(function () {
        nativeDiag.running = false; Native.setCapturing(false);
        renderStatus(); renderCapture(nativeDiag);
        Store.log('选区前自动停止采集'); renderLog();
        toast('已自动停止采集，进入选区');
      }).catch(function () {});
    }
    if (!Engine.isRunning()) return Promise.resolve();
    Engine.stop('选区前自动停止');
    renderStatus(); renderCapture();
    toast('已自动停止采集，进入选区');
    return Promise.resolve();
  }

  function bindEvents() {
    bindSelector();
    document.querySelectorAll('.nav-item').forEach(function (b) {
      b.addEventListener('click', function () { switchView(b.dataset.view); });
    });

    // 算力预测 / AI预测 切换
    document.querySelectorAll('#forecastTabs .ftab').forEach(function (b) {
      b.addEventListener('click', function () {
        var tab = b.dataset.ftab === 'ai' ? 'ai' : 'calc';
        Store.state.settings.forecastTab = tab;
        Store.save();
        renderProbAndPrediction();
      });
    });

    // AI 模型导入 / 导出 / 恢复
    if ($('btnImportModel')) $('btnImportModel').addEventListener('click', importAIModel);
    if ($('btnExportModel')) $('btnExportModel').addEventListener('click', exportAIModel);
    if ($('btnClearModel')) $('btnClearModel').addEventListener('click', function () {
      if (!AIPredict) return;
      if (!confirm('恢复为 App 内置的默认模型？你导入的模型将被移除。')) return;
      AIPredict.clearImported();
      toast('已恢复内置模型，正在重新加载…');
      reloadAIModels();
    });

    var selectBtn = $('btnSelect');
    selectBtn.addEventListener('click', function () {
      stopCaptureBeforeSelect().then(function () {
        if (isNativeMode) { nativeSelectRegion(selectBtn.dataset.force === '1'); selectBtn.dataset.force = ''; return; }
        openSelector();
      });
    });
    // 长按 = 重新框选：保留旧坐标作为默认框，仍可进系统级界面微调
    var pressTimer = null;
    function beginPress() {
      if (!isNativeMode) return;
      clearTimeout(pressTimer);
      pressTimer = setTimeout(function () {
        selectBtn.dataset.force = '1';
        toast('松开后进入重新框选（已带上次的框）', 1200);
      }, 600);
    }
    function endPress() {
      clearTimeout(pressTimer);
      // click 通常紧随 touchend；留一段缓冲后清掉标记，避免长按取消后影响下次普通点击
      setTimeout(function () { selectBtn.dataset.force = ''; }, 1000);
    }
    selectBtn.addEventListener('touchstart', beginPress, { passive: true });
    ['touchend', 'touchcancel', 'touchmove'].forEach(function (ev) {
      selectBtn.addEventListener(ev, endPress, { passive: true });
    });
    selectBtn.addEventListener('contextmenu', function (e) {
      if (!isNativeMode) return;
      e.preventDefault();
      stopCaptureBeforeSelect().then(function () { nativeSelectRegion(true); });
    });

    // 设置页：重新框选 / 清除记忆
    if ($('btnReselect')) $('btnReselect').addEventListener('click', function () {
      stopCaptureBeforeSelect().then(function () {
        if (isNativeMode) nativeSelectRegion(true); else openSelector();
      });
    });
    if ($('btnClearRegion')) $('btnClearRegion').addEventListener('click', function () {
      rememberRegions(null);
      Capture.clearRegion();
      nativeDiag.hasRegion = false; nativeDiag.region = null; nativeDiag.regions = null;
      renderCapture(); renderStatus();
      toast('已清除选区记忆，下次点「选区」需重新框选');
    });
    if ($('btnOverlayPerm')) $('btnOverlayPerm').addEventListener('click', function () {
      if (!isNativeMode || !Native.openOverlaySettings) return;
      Native.openOverlaySettings().then(function (ok) {
        if (ok) toast('请在系统设置里允许「显示在其他应用上层」，返回后即可看到倒计时', 4200);
      });
      // 用户从系统设置返回后会重新渲染设置页，这里延迟刷新一次状态
      setTimeout(renderOverlaySetting, 1200);
    });

    $('btnStart').addEventListener('click', function () {
      if (!Capture.hasRegion()) {
        toast('请先点击「选区」框选目标数字区域');
        if (isNativeMode) nativeSelectRegion(); else openSelector();
        return;
      }
      if (isNativeMode) { nativeStart(); return; }
      Engine.start(); renderStatus(); renderCapture();
    });
    $('btnStop').addEventListener('click', function () {
      if (isNativeMode) { nativeStop(); return; }
      Engine.stop('手动停止'); renderStatus();
    });

    // 屏幕采集后面的问号：打开使用方法弹窗
    var helpOverlay = $('helpOverlay');
    if ($('btnHelp') && helpOverlay) {
      $('btnHelp').addEventListener('click', function () { helpOverlay.hidden = false; });
      ['btnHelpClose', 'btnHelpOk'].forEach(function (id) {
        var el = $(id);
        if (el) el.addEventListener('click', function () { helpOverlay.hidden = true; });
      });
      helpOverlay.addEventListener('click', function (e) {
        if (e.target === helpOverlay) helpOverlay.hidden = true;
      });
    }

    // 历史
    $('historyFilter').addEventListener('change', renderHistory);
    $('btnLoadMore').addEventListener('click', function () { historyLimit += 50; renderHistory(); });
    $('btnClearHistory').addEventListener('click', function () {
      if (!confirm('确定清空全部历史数据？此操作不可撤销。')) return;
      Store.clearRecords();
      Store.state.prediction = { correct: 0, total: 0, history: [], pending: null };
      Store.state.aiPrediction = { correct: 0, total: 0, history: [], pending: null };
      Store.log('清空历史数据');
      renderAll(); renderHistory();
      toast('历史数据已清空');
    });
    $('btnExport').addEventListener('click', exportBackup);
    $('btnImport').addEventListener('click', importBackup);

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
    $('btnRefreshPatterns').addEventListener('click', function () {
      renderPatterns(); toast('数字序列模式已刷新');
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
    $('captureInterval').addEventListener('change', function (e) {
      Store.state.settings.captureInterval = e.target.value;
      Store.save();
      if (Capture.isRunning()) Capture.setIntervalMs(parseInt(e.target.value, 10) * 1000);
      renderCapture();
      toast('轮询周期已更新');
    });
    $('hashAlgo').addEventListener('change', function (e) {
      Store.state.settings.hashAlgo = e.target.value;
      Store.save();
      Capture.resetBaseline();
      toast('变化检测算法已切换，基准图已重置');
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

  /** 导出全量备份：历史记录 + 关注规则 + 预测统计 + 下一期号，JSON 格式，真机走系统文件选择器 */
  function exportBackup() {
    var state = Store.state;
    if (!state.records.length) { toast('暂无数据可导出'); return; }
    var backup = {
      app: '预测系统',
      version: 1,
      exportedAt: new Date().toISOString(),
      records: state.records,
      customRules: state.customRules,
      minedRules: state.minedRules,
      prediction: state.prediction,
      nextIssue: state.settings.nextIssue
    };
    var text = JSON.stringify(backup, null, 2);
    var name = '预测系统备份_' + new Date().toISOString().slice(0, 10) + '.json';
    toast('正在打开保存界面…', 2000);
    Native.exportFile(text, name, 'application/json').then(function (r) {
      Store.log('已导出备份 ' + state.records.length + ' 条记录');
      toast('已导出 ' + state.records.length + ' 条记录', 2500);
    }).catch(function (err) {
      var msg = (err && err.message) || String(err);
      if (msg.indexOf('取消') < 0) toast('导出失败：' + msg);
    });
  }

  /** 导入：支持本 App 的 JSON 备份；也兼容旧的 CSV（取蓝/红两列） */
  function importBackup() {
    Native.importFile().then(function (r) {
      var text = r && r.content;
      if (!text) { toast('文件内容为空'); return; }
      var added = 0, mode = '';
      var trimmed = text.replace(/^\uFEFF/, '').trim();
      if (trimmed.charAt(0) === '{') {
        // JSON 全量备份
        var data;
        try { data = JSON.parse(trimmed); }
        catch (e) { toast('备份文件解析失败，格式不是有效 JSON'); return; }
        if (!data || !Array.isArray(data.records)) { toast('备份文件里没有记录数据'); return; }
        if (!confirm('将用备份中的 ' + data.records.length + ' 条记录替换当前数据，确定继续？')) return;
        var nextIssue = data.nextIssue;
        added = Store.replaceState(data);
        if (nextIssue !== undefined) Store.state.settings.nextIssue = nextIssue;
        mode = 'JSON 备份';
      } else if (trimmed.indexOf(',') >= 0) {
        // CSV 兼容：表头 期号,时间戳,时间,蓝,红,结果,来源,异常,备注（也兼容旧版 红,蓝 顺序）
        var lines = trimmed.split(/\r?\n/).filter(function (l) { return l.trim(); });
        if (lines.length < 2) { toast('CSV 没有数据行'); return; }
        function cells(line) {
          var out = [], cur = '', q = false;
          for (var i = 0; i < line.length; i++) {
            var c = line.charAt(i);
            if (c === '"') { if (q && line.charAt(i + 1) === '"') { cur += '"'; i++; } else q = !q; }
            else if (c === ',' && !q) { out.push(cur); cur = ''; }
            else cur += c;
          }
          out.push(cur); return out;
        }
        var head = cells(lines[0]);
        var blueIdx = head.indexOf('蓝'), redIdx = head.indexOf('红');
        // 旧版备份表头是「红,蓝」：若未显式给出蓝列，按红在前、蓝在后的旧顺序推断
        var legacyOrder = blueIdx < 0 || redIdx < 0;
        var recs = [];
        for (var i = 1; i < lines.length; i++) {
          var c = cells(lines[i]);
          var red = parseInt(legacyOrder ? c[3] : c[redIdx], 10);
          var blue = parseInt(legacyOrder ? c[4] : c[blueIdx], 10);
          if (isNaN(red) || isNaN(blue) || red < 0 || red > 9 || blue < 0 || blue > 9) continue;
          var tm = parseInt(c[1], 10); if (isNaN(tm)) tm = Date.now();
          recs.push({
            id: 'imp' + i + '_' + tm, issue: c[0] || ('期' + i), time: tm,
            red: red, blue: blue,
            result: red === blue ? 'tie' : (red === 6 && blue < red ? 'ultimate6' : (red > blue ? 'redBig' : 'blueBig')),
            source: 'manual', abnormal: false, note: ''
          });
        }
        if (!recs.length) { toast('CSV 中没有可导入的有效数据'); return; }
        if (!confirm('将从 CSV 导入 ' + recs.length + ' 条记录并追加到现有数据，确定继续？')) return;
        recs.forEach(function (rec) { Store.addRecord(rec); });
        added = recs.length;
        mode = 'CSV';
      } else {
        toast('不支持的文件格式，请选择 JSON 备份或 CSV');
        return;
      }
      Store.state.prediction.pending = null;   // 导入后重新建立预测，避免校验错位
      if (AIPredict) AIPredict.resetPending(Store.state);
      Store.save();
      Store.log('导入' + mode + ' ' + added + ' 条记录');
      renderAll(); renderHistory(); renderSettings(); restoreRegions();
      toast('已导入 ' + added + ' 条记录', 2500);
    }).catch(function (err) {
      var msg = (err && err.message) || String(err);
      if (msg.indexOf('取消') < 0) toast('导入失败：' + msg);
    });
  }

  /* ---------------- AI(XGBoost) 模型管理 ---------------- */

  /** 渲染设置页的 AI 模型列表与状态 */
  function renderAIModelPanel() {
    var badge = $('aiModelBadge'), list = $('aiModelList');
    if (!list) return;
    if (!AIPredict) { if (badge) badge.textContent = '模块缺失'; return; }
    var info = AIPredict.modelInfo();
    if (badge) {
      badge.textContent = info.ready ? '已就绪' : '未就绪';
      badge.className = 'engine-badge' + (info.ready ? ' ready' : '');
    }
    if (!info.items.length) {
      list.innerHTML = '<div class="ai-model-row"><span class="am-meta">' +
        escapeHtml(info.error || '没有模型信息') + '</span></div>';
      return;
    }
    list.innerHTML = info.items.map(function (m) {
      var accTxt = m.acc == null ? '—' : ((m.acc * 100).toFixed(1) + '%');
      var aucTxt = m.auc == null ? '' : (' · AUC ' + m.auc.toFixed(2));
      var meta = '验证准确率 ' + accTxt + aucTxt + ' · 样本 ' + m.samples +
        (m.positive ? '（正例 ' + m.positive + '）' : '');
      return '<div class="ai-model-row"><div><div class="am-name">' + escapeHtml(m.label) +
        '</div><div class="am-meta">' + escapeHtml(meta) + '</div></div>' +
        '<span class="am-badge ' + (m.loaded ? 'on' : 'off') + '">' + (m.loaded ? '已加载' : '缺失') + '</span></div>';
    }).join('');
  }

  /** 重新加载 AI 模型（导入/恢复后）：重新构造 init 的 Promise 链 */
  function reloadAIModels() {
    if (!AIPredict) return;
    // AIPredict.init 内部有 loading 缓存，导入后需绕开：直接复用 importBundle 已更新的内存模型即可。
    // 恢复内置时 clearImported 后需重新走 fetch：用一个轻量重载——清掉内部缓存标志不可行，
    // 因此恢复内置走整页刷新最稳妥。
    location.reload();
  }

  /** 导入模型包 JSON（通过系统文件选择器） */
  function importAIModel() {
    if (!AIPredict || !Native.importFile) { toast('当前环境不支持导入模型'); return; }
    Native.importFile().then(function (r) {
      var text = r && r.content;
      if (!text) { toast('文件内容为空'); return; }
      try {
        var names = AIPredict.importBundle(text.replace(/^\uFEFF/, ''));
        Store.log('导入 AI 模型包：' + names);
        toast('已导入模型：' + names + '，正在重载…');
        setTimeout(function () { location.reload(); }, 400);
      } catch (e) {
        toast('导入失败：' + ((e && e.message) || String(e)), 3500);
      }
    }).catch(function (err) {
      var msg = (err && err.message) || String(err);
      if (msg.indexOf('取消') < 0) toast('导入失败：' + msg);
    });
  }

  /** 导出当前全部模型为可再次导入的包 */
  function exportAIModel() {
    if (!AIPredict || !AIPredict.isReady()) { toast('AI 模型未就绪，无法导出'); return; }
    var text = AIPredict.exportBundle();
    var name = '预测系统_AI模型_' + new Date().toISOString().slice(0, 10) + '.json';
    Native.exportFile(text, name, 'application/json').then(function () {
      Store.log('导出 AI 模型包');
      toast('已导出 AI 模型包', 2200);
    }).catch(function (err) {
      var msg = (err && err.message) || String(err);
      if (msg.indexOf('取消') < 0) toast('导出失败：' + msg);
    });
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
    renderPatterns();
    renderSettings();
    renderStatus();
    renderCapture();
    renderForecastTabs((Store.state.settings.forecastTab === 'ai') ? 'ai' : 'calc');
    restoreRegions();   // 重启 App 后把上次蓝/红选区装回诊断镜像，「开始」可直接用
    Engine.setupAutoRefresh();

    // 异步加载内置 XGBoost 模型；就绪后重算 AI 预测并刷新面板
    if (AIPredict && AIPredict.init) {
      AIPredict.init().then(function (ok) {
        renderAIModelPanel();
        if (ok && Store.state.settings.forecastTab === 'ai') {
          try {
            AIPredict.settle(Store.state);
            AIPredict.forecast(Store.state);
            Store.save();
          } catch (e) { console.warn('AI forecast after init failed', e); }
          renderProbAndPrediction();
        }
        if (!ok) renderAINotice();
        Store.log(ok ? 'AI(XGBoost) 模型加载完成' : ('AI 模型加载失败：' + AIPredict.lastError()));
      });
    } else {
      renderAIModelPanel();
    }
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
