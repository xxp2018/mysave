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

  /* ---------------- 渲染：首页（监测页） ---------------- */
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

  /* 实时屏幕数据：只更新数字，不播放换号光波特效（v1.75 去掉） */
  function renderLatest() {
    var recs = Store.state.records;
    var rec = recs.length ? recs[recs.length - 1] : null;
    renderIssueRow(rec, recs.length, 'latest');
  }

  /**
   * 概率卡 + 预测区。拆成两段是为了首屏：
   *   统计部分（样本数、四类占比、图表）只需几毫秒，必须先出；
   *   预测部分要跑六算法 + 单双两翼 + 终极6 + 序列模式样本外验证，冷 JIT 下 600ms 以上，
   *   放在首帧里就会让界面「白屏且点不动」。故 init 时分两段走（见 renderAll）。
   */
  function renderProbAndPrediction() {
    renderStatsCards();
    renderPrediction();
  }

  /** 第一段：只做统计与概率卡，纯数字运算，毫秒级 */
  function renderStatsCards() {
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

  /** 第二段：结算 + 生成预测 + 渲染三块预测卡（较重） */
  function renderPrediction() {
    var state = Store.state;
    // 防御：预测模块缺失时只跳过预测区，绝不让整页渲染连锁失败
    if (!Predict) { console.warn('predict module missing, skip forecast panel'); return; }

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
    paintPrediction(f, settled, aiF, aiSettled);
  }

  /** 关注模式签名：与 Predict 内部保持同一口径，用于判断预测缓存是否仍然有效 */
  function ruleSigJs(rules) { return (rules || []).join(','); }

  /**
   * 首屏专用：把预测段切成多拍执行，每拍之间让出主线程。
   * 冷启动时六算法一次要跑 300~600ms（手机 6x 节流），作为单个任务就是一次长阻塞，
   * 期间点击无响应。拆成 settle / analyze / 单双 / 终极6 / 渲染 五拍后，
   * 单次阻塞降到 1/5 左右，用户体感从「点了没反应」变成「稍等一下下」。
   *
   * 只在首屏走这条路；新数据、导入、切页仍用同步的 renderPrediction，
   * 那些场景对「立刻出结果」的要求更高，且不在启动关键路径上。
   */
  function renderPredictionChunked() {
    var state = Store.state;
    if (!Predict) return;
    // 缓存命中时整条链路是 0ms，没必要分拍，直接同步走完
    var p = state.prediction;
    var cached = p && p.pending && p.lastForecast &&
      p.pending.afterIndex === (state.records || []).length && p.lastForecastRuleSig === ruleSigJs(state.customRules);
    if (cached) { renderPrediction(); return; }

    var settled = Predict.settle(state);
    if (settled === 'hold') {
      // 和局沿用上次结果，本来就不重算，直接同步渲染
      renderPrediction();
      return;
    }

    var result = null, usedCache = false;
    var steps = [
      function () {
        result = Predict.analyzePart(state);
        // analyzePart 命中缓存时 result 就是上次的完整结果（含 parity / ultimate），
        // 无需再跑两翼，直接跳到渲染
        usedCache = !!(result && result.parity && result.ultimate);
      },
      function () { if (!usedCache) Predict.parityPart(state, result); },
      function () {
        if (!usedCache) { Predict.ultimatePart(state, result); Predict.commitForecast(state, result); }
      },
      function () {
        var aiSettled = false, aiF = null;
        if (AIPredict && AIPredict.isReady()) {
          try {
            aiSettled = AIPredict.settle(state);
            aiF = (aiSettled === 'hold') ? AIPredict.currentForecast(state) : AIPredict.forecast(state);
          } catch (e) { console.warn('AI forecast failed', e); }
        }
        try { Store.save(); } catch (e) {}
        paintPrediction(result, settled, aiF, aiSettled);
      }
    ];
    (function next(i) {
      if (i >= steps.length) return;
      setTimeout(function () {
        try { steps[i](); } catch (e) { console.warn('chunked prediction step ' + i + ' failed', e); }
        next(i + 1);
      }, 0);
    })(0);
  }

  /** 第三段：把已经算好的预测画进 DOM（只做渲染，不做计算） */
  function paintPrediction(f, settled, aiF, aiSettled) {
    var state = Store.state;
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
    if (badge) {
      // 「树模型」这种字眼只增加权威感、不增加信息，和「未验证」挤在一起还会折行
      badge.textContent = tab === 'ai' ? 'XGBoost' : '六算法并行';
    }
    var u6b = $('u6Badge');
    if (u6b) u6b.textContent = tab === 'ai' ? 'XGBoost' : '六算法+规律';
    document.querySelectorAll('.parity-badge-dyn').forEach(function (el) {
      el.textContent = tab === 'ai' ? 'XGBoost' : '六算法';
    });
    var st = $('forecastStrength');
    // 标题右侧的数字由 renderForecast 按「实测命中率 + 基线」写入，这里不再覆盖，
    // 否则刚写好的验证数字会被「AI 模型 · 80 特征」这种跟准度无关的文案顶掉。
    if (st && !st.textContent) {
      st.textContent = tab === 'ai' ? 'AI 模型' : '实测 -- · 基线 50.0%';
    }
    // 第二步：所有「几算法」徽标统一打「未验证」标，避免把并行路数读成可靠性
    var allBadges = [badge, u6b].concat(
      Array.prototype.slice.call(document.querySelectorAll('.parity-badge-dyn')));
    allBadges.forEach(function (b) {
      if (!b) return;
      b.classList.toggle('unverified', true);
      b.title = BADGE_TIP;
      // 手机上 title 不显示（WebView 不支持悬停），绑点击弹气泡
      bindBadgeTip(b);
    });
  }

  /** 徽标「未验证」说明的正文，桌面 title 与手机气泡共用同一段 */
  var BADGE_TIP = '这个数字是算法加权算出来的倾向，不是中奖概率。用实力数据逐期回放核对过：'
    + '997 期命中 50.8%，随机基线 50.0%，差 0.8 个百分点，属于随机波动，'
    + '也就是说没能证明它比瞎猜更准。点开「实测命中率 vs 基线」可以看完整明细。';

  var tipEl = null, tipTimer = 0, tipFor = null;

  function ensureTip() {
    if (tipEl) return tipEl;
    tipEl = document.createElement('div');
    tipEl.className = 'badge-tip';
    document.body.appendChild(tipEl);
    return tipEl;
  }

  function hideTip() {
    if (tipEl) tipEl.classList.remove('show');
    if (tipFor && tipFor.classList) tipFor.classList.remove('tip-on');
    tipFor = null;
  }

  /**
   * 点徽标 / 问号弹说明气泡。坐标用 getBoundingClientRect + fixed 定位，
   * 不用父级 absolute —— 预测卡有 overflow:hidden，气泡会被裁掉。
   * text 不传时用徽标固定文案；传了则显示该元素自己的说明（「我的」页问号用）。
   */
  function showTip(anchor, text) {
    if (tipFor && tipFor !== anchor && tipFor.classList) tipFor.classList.remove('tip-on');
    var el = ensureTip();
    var custom = typeof text === 'string' && text;
    el.textContent = custom ? text : BADGE_TIP;
    el.classList.toggle('wide', !!custom);
    // 先显示才能量到实际高度
    el.style.visibility = 'hidden';
    el.classList.add('show');
    var r = anchor.getBoundingClientRect();
    var w = el.offsetWidth, h = el.offsetHeight;
    var gap = 8;
    var left = Math.min(Math.max(6, r.left + r.width / 2 - 18), window.innerWidth - w - 6);
    var below = r.top < h + gap + 10;      // 上方放不下就翻到下面
    var top = below ? r.bottom + gap : r.top - h - gap;
    // 长文案 + 按钮靠底部时，气泡可能超出屏幕：上下都夹回视口内，保证整段可读
    top = Math.min(top, window.innerHeight - h - 6);
    el.style.left = left + 'px';
    el.style.top = Math.max(6, top) + 'px';
    el.classList.toggle('below', below);
    el.style.visibility = '';
    tipFor = anchor;
    if (anchor && anchor.classList) anchor.classList.add('tip-on');
    clearTimeout(tipTimer);
    tipTimer = setTimeout(hideTip, custom ? 12000 : 6000);
  }

  /**
   * 「我的」页问号按钮：点开弹出对应说明气泡，正文来自 data-q-for 指向的元素
   * （元素本身以 .q-text 隐藏，只用于气泡与无障碍文本）。文案是动态的
   * （例如选区记忆 / 悬浮窗状态），所以点击时现读 textContent。
   */
  function bindQTexts() {
    document.querySelectorAll('.help-q').forEach(function (btn) {
      if (btn.dataset.qBound === '1') return;
      btn.dataset.qBound = '1';
      btn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        if (tipFor === btn) { hideTip(); return; }
        var ref = btn.dataset.qFor ? document.getElementById(btn.dataset.qFor) : null;
        var txt = (ref ? (ref.textContent || '') : '').trim() || btn.dataset.tip;
        if (!txt) return;
        showTip(btn, txt);
      });
    });
  }

  function bindBadgeTip(el) {
    if (el.dataset.tipBound === '1') return;
    el.dataset.tipBound = '1';
    el.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (tipFor === el) { hideTip(); return; }
      showTip(el);
    });
  }

  // 点别处 / 滚动就收起，避免气泡留在原地指着已经移走的徽标。
  // 点在同一个徽标上时不在这里收起，交给它的 click 做开合切换。
  function hideOnOutside(ev) {
    if (!tipFor) return;
    var t = ev.target;
    if (t === tipFor || (t && tipFor.contains && tipFor.contains(t))) return;
    hideTip();
  }
  document.addEventListener('click', hideOnOutside, true);
  window.addEventListener('scroll', function () { if (tipFor) hideTip(); }, true);
  document.addEventListener('touchstart', hideOnOutside, { capture: true, passive: true });

  /** AI 不可用时的提示条（模型加载失败/未就绪） */
  function renderAINotice() {
    var el = $('aiNotice');
    if (!el) return;
    el.hidden = false;
    el.className = 'ai-notice warn';
    el.textContent = 'AI 模型尚未就绪：' + ((AIPredict && AIPredict.lastError()) || '正在加载…') +
      '。当前显示算力预测；可到「设置 → AI 模型」检查或导入模型包。';
  }

  /**
   * 三块预测卡（终极6 / 单双 / 大小）共用同一组算法，命中水平在这里统一说一次。
   * v1.71：页面只留一行短摘要 + 问号按钮，完整口径说明（含免责声明）放进气泡，
   * 点问号才展开，不再占掉首屏 85px 的版面。气泡正文写入 #qForecastCaveat（.q-text）。
   */
  function renderForecastCaveat(source, laneData) {
    var box = $('forecastCaveat');
    if (!box) return;
    var state = Store.state;
    var short, full;
    if (source === 'ai') {
      var wf = AIPredict ? AIPredict.walkforward(state) : null;
      if (wf && wf.n > 0) {
        var diff = (wf.rate - 0.5) * 100;
        var bd = wf.baseRate != null ? (wf.rate - wf.baseRate) * 100 : diff;
        short = 'XGBoost · 样本外回放 <b>' + wf.n + ' 期</b>命中 <b>' + (wf.rate * 100).toFixed(1) + '%</b>';
        full = '下面三块都用同一个 XGBoost 模型。样本外回放 ' + wf.n + ' 期命中 ' +
          (wf.rate * 100).toFixed(1) + '%' + (wf.baseRate != null
            ? '，同窗口恒猜多数侧 ' + (wf.baseRate * 100).toFixed(1) + '%'
            : '') +
          '（' + (bd >= 0 ? '+' : '') + bd.toFixed(1) + 'pp）——' +
          (bd >= 0 ? '略高于直接猜' : '低于直接猜') + '，概率只表示模型倾向，不代表中奖把握。仅供回顾统计参考，不构成任何投注建议。';
      } else {
        short = 'XGBoost 模型 · 样本累积中';
        full = '下面三块都用同一个 XGBoost 模型，样本还在累积，命中水平暂无法核对；概率只表示模型倾向，不代表中奖把握。仅供回顾统计参考，不构成任何投注建议。';
      }
    } else {
      var c = laneData && laneData.combo;
      if (c && c.n) {
        var d = (c.rate - 0.5) * 100;
        var sig = c.p < 0.05 && c.rate > 0.5;
        short = '六算法 · 样本外 <b>' + c.n + ' 期</b>命中 <b>' + (c.rate * 100).toFixed(1) + '%</b>';
        full = '下面三块都由同一组六算法加权得出。这套算法在 ' + c.n + ' 期样本外回放里命中 ' +
          (c.rate * 100).toFixed(1) + '%，随机基线 50.0%（' + (d >= 0 ? '+' : '') + d.toFixed(1) + 'pp）——' +
          (sig ? '已达到统计显著。' : '差值在随机波动范围内，不算跑赢瞎猜。') +
          '概率只表示算法倾向，不代表中奖把握。仅供回顾统计参考，不构成任何投注建议。';
      } else {
        short = '六算法 · 样本累积中';
        full = '下面三块都由同一组六算法加权得出。样本还在累积，命中水平暂无法核对；概率只表示算法倾向，不构成任何投注建议。';
      }
    }
    box.innerHTML = short + '<button class="help-q" type="button" data-q-for="qForecastCaveat" aria-label="预测口径说明">?</button>';
    var q = $('qForecastCaveat');
    if (q) q.textContent = full;
    bindQTexts();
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
    // 六路样本外实测只算一次，标题右侧 / 口径声明 / 准确率卡共用同一份结果
    var laneData = null;
    try {
      laneData = global.Lanes ? global.Lanes.compute(state.records, function () {
        try { renderForecast(f, settled, source); } catch (e) { console.warn('lanes ready render failed', e); }
      }) : null;
    } catch (e) { laneData = null; }
    // 「规律强度」是各算法分布集中度与首位一致度的合成值，容易被读成「预测有多准」，
    // 但它跟命中率无关。改为显示真正有验证含义的数字（第二步统一口径）。
    var strengthEl = $('forecastStrength');
    if (strengthEl) {
      if (source === 'ai') {
        // 样本外逐期实测（与算力预测同口径）；模型未就绪时才显示就绪状态
        var wfS = AIPredict ? AIPredict.walkforward(state) : null;
        if (wfS && wfS.n > 0) {
          strengthEl.textContent = '实测 ' + (wfS.rate * 100).toFixed(1) + '% · 基线 ' +
            (wfS.baseRate != null ? (wfS.baseRate * 100).toFixed(1) + '%' : '50.0%') +
            ' · ' + wfS.n + ' 期';
        } else {
          var mi = AIPredict ? AIPredict.modelInfo() : null;
          strengthEl.textContent = (mi && mi.ready) ? '样本累计中' : '模型未就绪';
        }
      } else {
        strengthEl.textContent = (laneData && laneData.combo && laneData.combo.n)
          ? '实测 ' + (laneData.combo.rate * 100).toFixed(1) + '% · 基线 50.0% · ' + laneData.combo.n + ' 期'
          : '样本累计中 · ' + (f.samples || 0) + ' 期';
      }
    }
    // 三块预测卡共用同一组算法：命中水平统一在卡片上方说一次
    renderForecastCaveat(source, laneData);

    // 方法明细只在「算力预测」下展示；AI tab 的内容已由大小/单双/终极6 三块完整表达，
    // 再列 4 张「XGBoost xx%」卡是重复噪音，用户要求去掉。
    var methodsBox = $('forecastMethods');
    if (methodsBox) methodsBox.hidden = (source === 'ai');
    if (methodsBox && !methodsBox.hidden) {
      // 剔除说明单独成行，不能被塞进 3 列网格里占掉一个格子。
      // v1.71：长句收进问号气泡，页面只留一行短提示。
      var audit = f.patternAudit;
      var offHint = (audit && !audit.passed)
        ? '<p class="hint small" style="margin:0 0 7px;">序列模式一路未通过样本外验证，已剔除' +
          '<button class="help-q" type="button" data-q-for="qPatternAudit" aria-label="序列模式剔除说明">?</button></p>'
        : '';
      var offHintFull = (audit && !audit.passed)
        ? '序列模式这一路未通过样本外验证（' + audit.note + '），已从综合概率中剔除。'
        : '';
      var qAudit = $('qPatternAudit');
      if (qAudit) qAudit.textContent = offHintFull;
      // 每张卡上的百分数是「它给这一类的权重」，不是准确率。旁边配上该路的样本外
      // 实测命中率，避免把 48% 这类权重读成「只有 48% 准」或「48% 会中」。
      var laneMap = {};
      if (laneData && laneData.lanes) {
        laneData.lanes.forEach(function (l) { laneMap[l.name] = l; });
      }
      methodsBox.innerHTML =
        (offHint ? '<div style="grid-column:1 / -1;">' + offHint + '</div>' : '') +
        f.methods.map(function (m) {
          var cls = m.top === 'redBig' || m.top === 'ultimate6' ? 'red'
            : (m.top === 'blueBig' ? 'blue' : 'tie');
          var L = laneMap[m.name];
          var accTxt = L && L.n ? '实测 ' + (L.rate * 100).toFixed(1) + '%' : '';
          // 命中率单独占一行：三列网格里 note 是单行省略号，塞进去会被截断
          return '<div class="forecast-method ' + cls + '" title="' + escapeHtml(m.name + ' · ' + m.note + ' · ' + m.samples + '样本' +
              (accTxt ? ' · 样本外 ' + L.n + ' 期' + accTxt : '')) + '">' +
            '<div class="fm-top"><span>' + escapeHtml(m.name) + '</span><b>' + (m.prob * 100).toFixed(0) + '%</b></div>' +
            '<div class="fm-note">' + escapeHtml(m.note) + ' · ' + Stats.RESULT[m.top].label + '</div>' +
            (accTxt ? '<div class="fm-acc">' + accTxt + '</div>' : '') +
            '</div>';
        }).join('');
      bindQTexts();
    }

    // 单双（奇偶）六算法推测：随主预测缓存，和局时一并沿用
    if (f.parity) renderParity(f.parity);
    // 终极6：概率过半时红色闪动
    if (f.ultimate) renderUltimate(f.ultimate);

    // 实测命中率 vs 基线：左侧是这套算法样本外/逐期回测的真实水平，右侧是对照基线。
    // 这个对照是诚实的核心——两个数字并排，用户一眼能看出「有没有真本事」。
    var acc = source === 'ai' ? (AIPredict ? AIPredict.accuracy(state) : { rate: 0, correct: 0, total: 0 })
                              : Predict.accuracy(state);
    // AI 页签与算力预测同口径：样本外逐期回放（每期只用此前数据预测之后那期），
    // 显示「命中 X / Y 期」；基线是同窗口恒猜多数侧（与算力预测的对照一致）。
    var aiWF = null;
    if (source === 'ai' && AIPredict) {
      aiWF = AIPredict.walkforward(state);
    }

    var live = (source === 'ai')
      ? (aiWF && aiWF.n > 0
          ? { rate: aiWF.rate, hit: aiWF.hit, n: aiWF.n, lo: null, hi: null,
              base: aiWF.baseRate != null ? aiWF.baseRate : 0.5, p: null, verdict: '' }
          : null)
      : (laneData && laneData.combo && laneData.combo.n > 0 ? laneData.combo : null);
    if (live) {
      $('forecastAcc').textContent = (live.rate * 100).toFixed(1) + '%';
      $('forecastAccCount').textContent = '命中 ' + live.hit + ' / ' + live.n + ' 期';
      var accBar = $('forecastAccBar');
      // 条长 = 真实比例（50% 刻度线就画在轨道中间，肉眼可对位）
      if (accBar) accBar.style.width = (live.rate * 100).toFixed(1) + '%';
      var note = $('forecastAccNote');
      // 文案压到一行内（栏宽只有半张卡）：口径 + 窗口说明
      if (note) {
        note.textContent = (source === 'ai')
          ? 'AI 样本外逐期回放'
          : live.n + ' 期 · 95% 区间 ' + (live.lo * 100).toFixed(1) + '–' + (live.hi * 100).toFixed(1) + '%';
      }
      var baseBar0 = $('baselineAccBar');
      if (baseBar0) baseBar0.style.width = ((live.base != null ? live.base : 0.5) * 100) + '%';
      var baseVal = $('baselineAcc');
      if (baseVal) baseVal.textContent = (live.base != null ? (live.base * 100).toFixed(1) : '50.0') + '%';
      var baseNote0 = $('baselineAccNote');
      if (baseNote0) {
        baseNote0.textContent = (source === 'ai') ? '同窗口恒猜多数侧'
          : (laneData && laneData.prior && laneData.prior.rate
              ? '猜多数侧 ' + (laneData.prior.rate * 100).toFixed(1) + '%' : '两侧等概率即 50%');
      }
    } else if (source === 'ai') {
      // AI 样本不足：显示本机逐期校验累计（与算力预测的 fallback 一致）
      $('forecastAcc').textContent = (acc.rate * 100).toFixed(1) + '%';
      $('forecastAccCount').textContent = '命中 ' + acc.correct + ' / ' + acc.total + ' 期';
      var abAI = $('forecastAccBar');
      if (abAI) abAI.style.width = (acc.rate * 100).toFixed(1) + '%';
      var nAI = $('forecastAccNote');
      if (nAI) nAI.textContent = '样本不足，暂用本机校验';
      var baseValAI = $('baselineAcc');
      if (baseValAI) baseValAI.textContent = '50.0%';
      var baseNoteAI = $('baselineAccNote');
      if (baseNoteAI) baseNoteAI.textContent = '两侧等概率即 50%';
      var baseBarAI = $('baselineAccBar');
      if (baseBarAI) baseBarAI.style.width = '50%';
    } else {
      $('forecastAcc').textContent = (acc.rate * 100).toFixed(1) + '%';
      $('forecastAccCount').textContent = '命中 ' + acc.correct + ' / ' + acc.total + ' 期';
      var ab2 = null;
      if (ab2) ab2.style.width = '0%';
      var n2 = $('forecastAccNote');
      if (n2) n2.textContent = '样本不足，暂用本机校验';
      var baseVal2 = $('baselineAcc');
      if (baseVal2) baseVal2.textContent = '50.0%';
      var baseNote2 = $('baselineAccNote');
      if (baseNote2) baseNote2.textContent = '两侧等概率即 50%';
      var baseBar2 = $('baselineAccBar');
      if (baseBar2) baseBar2.style.width = '50%';
    }

    renderAccVerdict(laneData, source, aiWF);

    var hist = (pv && pv.history) || [];
    // 桌面实时悬浮窗：把当前倾向、概率与命中记录推给原生，后台采集时同步刷新
    pushDesktopForecast(f, source, hist);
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
            '<span' + actualCls + '>实际 ' + actualName + '<span class="fh-score">（<b class="hist-num-blue">' + h.blue + '</b>·<b class="hist-num-red">' + h.red + '</b>）</span></span>' +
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
      // 胜出方（预测倾向）高亮放大，另一方弱化，形成一眼可读的主次对决
      if (box.classList) box.classList.toggle('win', side === f.pick);
      var p = Math.max(0, Math.min(100, (sp[side] || 0) * 100));
      var b = box.querySelector('.duel-pct b');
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

  /** 渲染终极6横幅：概率、红号规律、是否触发红色闪动 + 四边淡淡红光 */
  function renderUltimate(u) {
    var box = $('u6Box');
    if (!box || !u) return;
    var glow = $('u6EdgeGlow');
    if (glow) glow.classList.toggle('on', !!u.hot);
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

  /**
   * 整页重绘。defer 为 true 时（仅首屏调用）把最重的预测段推到下一帧：
   * 用户先看到统计与图表、能立刻点导航，预测在几十毫秒后补上。
   * 其余场景（新数据到达、导入、切页）必须同步出结果，保持原行为。
   */
  function renderAll(defer) {
    renderLatest();
    renderStatsCards();
    if (Chart) { try { Chart.draw(Store.state.records); } catch (e) { console.warn('chart draw failed', e); } }
    if (!defer) { renderPrediction(); return; }
    // 首屏拆成「先出画面、再出预测」两拍。用 rAF 保证第一帧真的提交之后再算，
    // 否则计算会把首帧一起拖住，用户看到的还是白屏。
    requestAnimationFrame(function () {
      setTimeout(function () {
        try { renderPredictionChunked(); } catch (e) { console.warn('deferred prediction failed', e); }
      }, 0);
    });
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
      var srcLabel = ({ screen: '屏幕', manual: '手动' })[r.source] || r.source || '-';
      var rid = escapeHtml(r.id || '');
      return '<tr>' +
        '<td>' + escapeHtml(r.issue || '-') + '</td>' +
        '<td>' + Engine.fmtTime(r.time) + '</td>' +
        '<td class="b-num">' + r.blue + '</td>' +
        '<td class="r-num">' + r.red + '</td>' +
        '<td><span class="tag ' + resCls + '">' + resLabel + '</span></td>' +
        '<td>' + srcLabel + '</td>' +
        '<td>' + (r.abnormal ? '<span class="tag abnormal">需核对</span>' : '<span class="tag ok">正常</span>') + '</td>' +
        '<td><div class="hist-ops">' +
          '<button class="hist-op" type="button" data-op="edit" data-rid="' + rid + '">编辑</button>' +
          '<button class="hist-op danger" type="button" data-op="del" data-rid="' + rid + '">删除</button>' +
        '</div></td>' +
        '</tr>';
    }).join('') || '<tr><td colspan="8"><div class="history-empty">' +
      '<img class="he-avatar" src="assets/cast/action.png" alt="" aria-hidden="true">' +
      '<div class="he-title">还没有收集到记录</div>' +
      '<p class="he-desc">先框选目标数字、点「开始」，采到第一期就会自动出现在这里。</p>' +
      '<div class="he-actions">' +
      '<button class="btn btn-primary" type="button" data-he="go">去开始采集</button>' +
      '<button class="btn btn-ghost" type="button" data-he="help">使用方法</button>' +
      '</div></div></td></tr>';

    var st = Stats.computeStats(state.records);
    var abn = st.skipped;
    $('historySummary').innerHTML = '共 <b>' + st.rawTotal + '</b> 期 · 有效 <b>' + st.total + '</b> 期 · 红大 <b>' + st.counts.redBig +
      '</b> · 蓝大 <b>' + st.counts.blueBig + '</b> · 和局 <b>' + st.counts.tie +
      '</b> · 终极6 <b>' + st.counts.ultimate6 + '</b> · 异常 <b>' + abn + '</b>';
    $('btnLoadMore').style.display = recs.length > historyLimit ? '' : 'none';
  }

  /* ---------------- 历史记录：编辑 / 删除 / 补录 / 撤销 ---------------- */
  var recEditState = { mode: 'edit', rid: '' };
  var undoState = null, undoTimer = 0;

  /** 旧数据 / 外部导入可能没有 id：补一个，供行内编辑、删除定位用 */
  function ensureRecordIds() {
    var recs = Store.state.records || [];
    var changed = false;
    recs.forEach(function (r) {
      if (r && !r.id) {
        r.id = 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        changed = true;
      }
    });
    if (changed) Store.save();
  }

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  /** 时间戳 → datetime-local 输入框值（本地时区） */
  function toLocalInput(ms) {
    var d = new Date(ms || Date.now());
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      'T' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }

  /** datetime-local 输入框值 → 时间戳（按本地时区解析，无效返回 NaN） */
  function fromLocalInput(v) {
    var m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/);
    if (!m) return NaN;
    var d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
    var t = d.getTime();
    return isFinite(t) ? t : NaN;
  }

  function fillDigitOptions() {
    var b = $('recEditBlue'), r = $('recEditRed');
    if (!b || !r || b.options.length) return;
    var html = '';
    for (var i = 0; i <= 9; i++) html += '<option value="' + i + '">' + i + '</option>';
    b.innerHTML = html;
    r.innerHTML = html;
  }

  /** 插入记录后，两套预测的 pending.afterIndex 若在插入点之后则顺延，避免结算错位 */
  function adjustPendingForInsert(idx) {
    ['prediction', 'aiPrediction'].forEach(function (k) {
      var p = Store.state[k] && Store.state[k].pending;
      if (p && typeof p.afterIndex === 'number' && idx <= p.afterIndex) p.afterIndex++;
    });
  }

  /** 删除记录后：目标在待结算记录之前时下标前移；删的正是待结算记录本身则下标不动（下一条顶上） */
  function adjustPendingForDelete(idx) {
    ['prediction', 'aiPrediction'].forEach(function (k) {
      var p = Store.state[k] && Store.state[k].pending;
      if (p && typeof p.afterIndex === 'number' && idx < p.afterIndex) p.afterIndex--;
    });
  }

  /** 命中记录（prediction/aiPrediction.history 条目）是否属于某条历史记录：
   *  期号数字相同即视为同一期；两边都没期号时退回红蓝数字比对。 */
  function hitEntryMatchesRecord(entry, rec) {
    if (!entry || !rec) return false;
    var rm = String(rec.issue == null ? '' : rec.issue).match(/\d+/);
    var em = String(entry.issue == null ? '' : entry.issue).match(/\d+/);
    if (rm && em) return parseInt(rm[0], 10) === parseInt(em[0], 10);
    if (!rm && !em) return entry.red === rec.red && entry.blue === rec.blue;
    return false;
  }

  /**
   * 删除历史记录时，同步删除两套预测（算力 / AI）里对应的命中记录。
   * 非和局条目同时回退 accuracy 的 total/correct；返回被删条目与计数备份，供「撤销」原样恢复。
   */
  function removeHitRecordsForRecord(rec) {
    var removed = [];
    ['prediction', 'aiPrediction'].forEach(function (k) {
      var box = Store.state[k];
      if (!box || !Array.isArray(box.history) || !box.history.length) return;
      var recHasIssue = String(rec.issue == null ? '' : rec.issue).match(/\d+/);
      for (var i = box.history.length - 1; i >= 0; i--) {
        var h = box.history[i];
        if (!hitEntryMatchesRecord(h, rec)) continue;
        box.history.splice(i, 1);
        var isTie = h.isTie === true || h.actual === 'tie' || h.actualLabel === 'tie';
        var item = { key: k, idx: i, entry: h, total: 0, correct: 0 };
        if (!isTie) {
          item.total = 1;
          item.correct = h.hit ? 1 : 0;
          box.total = Math.max(0, (box.total || 0) - 1);
          if (h.hit) box.correct = Math.max(0, (box.correct || 0) - 1);
        }
        removed.push(item);
        // 无期号记录只能按红蓝匹配，最多删一条（最新那条），避免误删别的同期无号条目
        if (!recHasIssue) break;
      }
    });
    return removed;
  }

  /** 撤销删除：把 removeHitRecordsForRecord 备份的命中记录与 accuracy 计数原样放回 */
  function restoreHitRecords(removed) {
    if (!removed || !removed.length) return;
    removed.slice().sort(function (a, b) { return a.idx - b.idx || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0); }).forEach(function (d) {
      var box = Store.state[d.key];
      if (!box) box = Store.state[d.key] = { correct: 0, total: 0, history: [], pending: null };
      if (!Array.isArray(box.history)) box.history = [];
      var exists = box.history.indexOf(d.entry) >= 0;
      if (!exists) {
        var at = Math.min(d.idx, box.history.length);
        box.history.splice(at, 0, d.entry);
      }
      if (d.total) {
        box.total = (box.total || 0) + d.total;
        if (d.correct) box.correct = (box.correct || 0) + d.correct;
      }
    });
  }

  /**
   * v2.22：编辑历史记录时，把两套预测（算力 / AI）里同期的命中记录一并改对。
   * 必须在修改 rec 本身之前调用（匹配依赖编辑前的期号 / 红蓝）。
   *   - 命中条目的红蓝数字 / 期号 / 实际结果 / 实际标签同步为新值，命中按原预测方向重算；
   *   - 计数回退旧的贡献、再加回新的贡献（和局条目只改展示、不计入准确率，与结算口径一致）；
   *   - 改成「异常」的记录等同删除处理：移除命中条目并回退计数。
   * 返回 { updated, removed } 供操作日志注明条数。
   */
  function syncHitRecordsForEdit(rec, next) {
    var res = { updated: 0, removed: 0 };
    ['prediction', 'aiPrediction'].forEach(function (k) {
      var box = Store.state[k];
      if (!box || !Array.isArray(box.history) || !box.history.length) return;
      var recHasIssue = String(rec.issue == null ? '' : rec.issue).match(/\d+/);
      for (var i = box.history.length - 1; i >= 0; i--) {
        var h = box.history[i];
        if (!hitEntryMatchesRecord(h, rec)) continue;
        var wasTie = h.isTie === true || h.actual === 'tie' || h.actualLabel === 'tie';
        if (!wasTie) {
          box.total = Math.max(0, (box.total || 0) - 1);
          if (h.hit) box.correct = Math.max(0, (box.correct || 0) - 1);
        }
        if (next.abnormal) {
          box.history.splice(i, 1);
          res.removed++;
          if (!recHasIssue) break;
          continue;
        }
        h.red = next.red;
        h.blue = next.blue;
        h.issue = next.issue || '';
        if (next.result === 'tie') {
          h.actual = 'tie';
          h.actualLabel = 'tie';
          h.isTie = true;
          delete h.hit;
        } else {
          var side = next.result === 'redBig' || next.result === 'ultimate6' ? 'red' : 'blue';
          h.actual = side;
          h.actualLabel = next.result;
          delete h.isTie;
          h.hit = (side === h.pick);
          box.total = (box.total || 0) + 1;
          if (h.hit) box.correct = (box.correct || 0) + 1;
        }
        res.updated++;
        if (!recHasIssue) break;
      }
    });
    return res;
  }

  function refreshRulesIfActive() {
    var rv = $('view-rules');
    if (rv && rv.classList.contains('active')) {
      try { renderPatterns(); } catch (e) { console.warn('renderPatterns after edit failed', e); }
    }
  }

  function closeRecordEdit() {
    var ov = $('recordEditOverlay');
    if (ov) ov.hidden = true;
    BackNav.remove('recordEdit');
  }

  /** 打开编辑弹层：rec 为空 = 补录模式，否则编辑该条记录 */
  function openRecordEdit(rec) {
    fillDigitOptions();
    var ov = $('recordEditOverlay');
    if (!ov) return;
    if (rec) {
      recEditState = { mode: 'edit', rid: rec.id || '' };
      $('recordEditTitle').textContent = '编辑记录';
      $('recordEditSub').textContent = '保存后自动重算判定结果并刷新统计；同期命中记录与准确率一并改对';
      $('recEditIssue').value = rec.issue || '';
      $('recEditTime').value = toLocalInput(rec.time || Date.now());
      $('recEditBlue').value = String(rec.blue);
      $('recEditRed').value = String(rec.red);
      $('recEditAbnormal').checked = !!rec.abnormal;
      $('recEditNote').value = rec.note || '';
    } else {
      recEditState = { mode: 'add', rid: '' };
      $('recordEditTitle').textContent = '补录记录';
      $('recordEditSub').textContent = '手动补录一条漏采或未识别到的记录，保存后纳入统计与推测';
      $('recEditIssue').value = '';
      $('recEditTime').value = toLocalInput(Date.now());
      $('recEditBlue').value = '0';
      $('recEditRed').value = '0';
      $('recEditAbnormal').checked = false;
      $('recEditNote').value = '';
    }
    ov.hidden = false;
    BackNav.push('recordEdit', closeRecordEdit);
  }

  function saveRecordEdit() {
    var red = parseInt($('recEditRed').value, 10);
    var blue = parseInt($('recEditBlue').value, 10);
    if (!(red >= 0 && red <= 9 && blue >= 0 && blue <= 9)) { toast('红蓝数值需为 0–9 的整数'); return; }
    var ts = fromLocalInput($('recEditTime').value);
    if (!isFinite(ts)) { toast('时间格式不正确'); return; }
    var issue = $('recEditIssue').value.trim();
    var abnormal = !!$('recEditAbnormal').checked;
    var note = $('recEditNote').value.trim();
    var result = Stats.judge(red, blue);
    var recs = Store.state.records;

    if (recEditState.mode === 'edit') {
      var rec = null, idx = -1;
      for (var i = 0; i < recs.length; i++) {
        if (recs[i] && recs[i].id === recEditState.rid) { rec = recs[i]; idx = i; break; }
      }
      if (!rec) { toast('记录不存在，可能已被删除'); closeRecordEdit(); return; }
      // v2.22：在改 rec 之前同步同期的命中记录（匹配依赖编辑前的期号 / 红蓝）
      var synced = syncHitRecordsForEdit(rec, { issue: issue, red: red, blue: blue, result: result, abnormal: abnormal });
      rec.issue = issue;
      rec.time = ts;
      rec.red = red;
      rec.blue = blue;
      rec.result = result;
      rec.abnormal = abnormal;
      rec.note = note;
      Store.log('编辑记录：' + (issue || '第 ' + (idx + 1) + ' 条') + ' → 红' + red + '·蓝' + blue + '（' + Stats.RESULT[result].label + '）' +
        (synced.updated || synced.removed ? '（同步命中记录 ' + (synced.updated + synced.removed) + ' 条）' : ''));
      Store.save();
      closeRecordEdit();
      renderAll(); renderHistory(); syncDesktopForecast(); refreshRulesIfActive();
      toast('记录已更新');
    } else {
      var item = {
        id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        issue: issue,
        time: ts,
        red: red,
        blue: blue,
        result: result,
        source: 'manual',
        abnormal: abnormal,
        note: note || '手动补录'
      };
      // 按时间插入到序列中的正确位置（预测/模式按记录顺序计算，不能一股脑追加到末尾）
      var ins = recs.length;
      while (ins > 0 && (recs[ins - 1].time || 0) > ts) ins--;
      recs.splice(ins, 0, item);
      adjustPendingForInsert(ins);
      Store.syncNextIssue();
      Store.save();
      closeRecordEdit();
      Store.log('补录记录：' + (issue || '无期号') + ' 红' + red + '·蓝' + blue);
      renderAll(); renderHistory(); syncDesktopForecast(); refreshRulesIfActive();
      toast('已补录 1 条记录');
    }
  }

  function showUndo(text, onUndo) {
    var bar = $('undoBar');
    if (!bar) return;
    clearTimeout(undoTimer);
    undoState = onUndo;
    $('undoText').textContent = text;
    bar.hidden = false;
    undoTimer = setTimeout(function () {
      bar.hidden = true;
      undoState = null;
    }, 6000);
  }

  function deleteRecord(rid) {
    var recs = Store.state.records;
    var idx = -1;
    for (var i = 0; i < recs.length; i++) {
      if (recs[i] && recs[i].id === rid) { idx = i; break; }
    }
    if (idx < 0) { toast('记录不存在'); return; }
    var removed = recs.splice(idx, 1)[0];
    adjustPendingForDelete(idx);
    // 对应命中记录（算力/AI 两套）一并删除，准确率计数同步回退
    var removedHits = removeHitRecordsForRecord(removed);
    Store.save();
    Store.log('删除记录：' + (removed.issue || '无期号') + ' 红' + removed.red + '·蓝' + removed.blue
      + (removedHits.length ? '（同步删除命中记录 ' + removedHits.length + ' 条）' : ''));
    renderAll(); renderHistory(); syncDesktopForecast(); refreshRulesIfActive();
    showUndo('已删除 1 条记录' + (removedHits.length ? '（含命中记录）' : ''), function () {
      var cur = Store.state.records;
      var at = Math.min(idx, cur.length);
      cur.splice(at, 0, removed);
      adjustPendingForInsert(at);
      restoreHitRecords(removedHits);
      Store.save();
      Store.log('撤销删除：' + (removed.issue || '无期号') + (removedHits.length ? '（含命中记录 ' + removedHits.length + ' 条）' : ''));
      renderAll(); renderHistory(); syncDesktopForecast(); refreshRulesIfActive();
      toast('已恢复该记录');
    });
  }

  /* ---------------- 复盘分享卡片（v2.04：金银满堂白底皮肤，canvas → PNG） ----------------
   * 白底 + 金币 / 金元宝铺底；双引擎准确率主视觉（算力金色 / AI 银色）。
   * 已去掉「实时比分（期号 / 蓝红 / 结果）」与「下一期统计推测」，只保留复盘数据。
   */
  function _cardRR(ctx, x, y, w, h, r) {
    var rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function _cardText(ctx, text, x, y, font, color, align) {
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textAlign = align || 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(text, x, y);
  }

  function _cardLin(ctx, x1, y1, x2, y2, stops) {
    var g = ctx.createLinearGradient(x1, y1, x2, y2);
    stops.forEach(function (s) { g.addColorStop(s[0], s[1]); });
    return g;
  }

  /** 金币（方孔圆钱） */
  function _cardGoldCoin(ctx, cx, cy, r, rot, alpha) {
    ctx.save();
    ctx.translate(cx, cy); ctx.rotate(rot || 0); ctx.globalAlpha = alpha == null ? 1 : alpha;
    ctx.save();
    ctx.shadowColor = 'rgba(120,80,10,.35)'; ctx.shadowBlur = r * 0.28; ctx.shadowOffsetY = r * 0.1;
    ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fillStyle = _cardLin(ctx, -r, -r, r, r, [[0, '#fff4c2'], [.35, '#ffd75e'], [.7, '#e9a91b'], [1, '#b97a0a']]);
    ctx.fill();
    ctx.restore();
    ctx.beginPath(); ctx.arc(0, 0, r - 1, 0, Math.PI * 2);
    ctx.strokeStyle = '#a86c08'; ctx.lineWidth = Math.max(2, r * 0.07); ctx.stroke();
    ctx.beginPath(); ctx.arc(0, 0, r * 0.78, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,250,220,.7)'; ctx.lineWidth = Math.max(1.5, r * 0.055); ctx.stroke();
    ctx.beginPath(); ctx.arc(0, 0, r * 0.7, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(150,95,8,.35)'; ctx.lineWidth = Math.max(1, r * 0.035); ctx.stroke();
    var s = r * 0.3;
    _cardRR(ctx, -s, -s, s * 2, s * 2, r * 0.09);
    ctx.fillStyle = '#8a5a06'; ctx.fill();
    _cardRR(ctx, -s, -s, s * 2, s * 2, r * 0.09);
    ctx.strokeStyle = 'rgba(255,240,190,.6)'; ctx.lineWidth = Math.max(1.2, r * 0.045); ctx.stroke();
    ctx.beginPath(); ctx.arc(0, 0, r * 0.86, Math.PI * 1.08, Math.PI * 1.46);
    ctx.strokeStyle = 'rgba(255,255,255,.7)'; ctx.lineWidth = Math.max(1.6, r * 0.07); ctx.lineCap = 'round'; ctx.stroke();
    ctx.restore();
  }

  /** 元宝（按参考图重制）：宽扁大碗 + 两端外翻厚圆唇 + 巨大馒头鼓包 + 碗口暗影 + 缎面高光
   *  silver=true → 银元宝（冷白金属），否则金元宝；签名与旧版一致，调用点无需改。 */
  function _cardIngot(ctx, cx, cy, w, rot, alpha, silver) {
    var PAL = silver ? {
      body: [[0, '#ffffff'], [.22, '#f7fbff'], [.52, '#dbe5f0'], [.80, '#b3c1d2'], [1, '#8a99ab']],
      dome: [[0, '#ffffff'], [.30, '#f8fbff'], [.62, '#d5e0ec'], [.88, '#aebdce'], [1, '#8d9cad']],
      line: '#71808f', rim: '#ffffff',
      mouth: 'rgba(48,62,82,.50)', dark: 'rgba(62,78,100,.26)',
      shadow: 'rgba(60,74,94,.26)', base: 'rgba(80,96,118,.5)',
      spec: 'rgba(255,255,255,.98)', warm: 'rgba(226,238,252,.72)'
    } : {
      body: [[0, '#fffbe0'], [.20, '#ffe98f'], [.48, '#f7c93f'], [.76, '#e2a017'], [1, '#a86b06']],
      dome: [[0, '#fffdf0'], [.26, '#fff0a8'], [.58, '#f8cd4d'], [.85, '#e0a015'], [1, '#a86b06']],
      line: '#96600a', rim: '#fffbe6',
      mouth: 'rgba(120,74,4,.58)', dark: 'rgba(150,92,6,.30)',
      shadow: 'rgba(140,90,10,.30)', base: 'rgba(140,90,10,.44)',
      spec: 'rgba(255,255,255,.98)', warm: 'rgba(255,238,158,.80)'
    };
    ctx.save();
    ctx.translate(cx, cy); ctx.rotate(rot || 0); ctx.globalAlpha = alpha == null ? 1 : alpha;
    var hw = w / 2, h = w * 0.60;

    // ── 地面柔影
    ctx.save();
    ctx.globalAlpha = (alpha == null ? 1 : alpha) * 0.18;
    ctx.beginPath();
    ctx.ellipse(0, h * 0.46, hw * 0.90, hw * 0.10, 0, 0, Math.PI * 2);
    ctx.fillStyle = PAL.base; ctx.fill();
    ctx.restore();

    // ── 碗体轮廓（外轮廓；上沿为开口，被鼓包与唇尖覆盖）
    function bowl() {
      ctx.beginPath();
      ctx.moveTo(-hw * 0.90, -h * 0.34);
      // 左唇：外翻厚圆唇（先向外探出，再圆滑收回）
      ctx.bezierCurveTo(-hw * 1.03, -h * 0.42, -hw * 1.05, -h * 0.14, -hw * 0.97, -h * 0.08);
      // 左外墙下探
      ctx.bezierCurveTo(-hw * 0.93, h * 0.16, -hw * 0.78, h * 0.36, -hw * 0.50, h * 0.44);
      // 圆底
      ctx.bezierCurveTo(-hw * 0.18, h * 0.51, hw * 0.18, h * 0.51, hw * 0.50, h * 0.44);
      // 右外墙
      ctx.bezierCurveTo(hw * 0.78, h * 0.36, hw * 0.93, h * 0.16, hw * 0.97, -h * 0.08);
      // 右唇
      ctx.bezierCurveTo(hw * 1.05, -h * 0.14, hw * 1.03, -h * 0.42, hw * 0.90, -h * 0.34);
      // 内沿回落至中央（开口内缘）
      ctx.bezierCurveTo(hw * 0.78, -h * 0.16, hw * 0.52, -h * 0.06, hw * 0.20, -h * 0.03);
      ctx.lineTo(-hw * 0.20, -h * 0.03);
      ctx.bezierCurveTo(-hw * 0.52, -h * 0.06, -hw * 0.78, -h * 0.16, -hw * 0.90, -h * 0.34);
      ctx.closePath();
    }

    // ── ① 碗体主形
    ctx.save();
    ctx.shadowColor = PAL.shadow; ctx.shadowBlur = w * 0.10; ctx.shadowOffsetY = w * 0.05;
    bowl();
    ctx.fillStyle = _cardLin(ctx, 0, -h * 0.46, 0, h * 0.50, PAL.body);
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = PAL.line; ctx.lineWidth = Math.max(1.8, w * 0.022);
    ctx.lineJoin = 'round'; ctx.stroke();

    // ── ② 碗口内暗影（鼓包两侧的深色内壁）
    ctx.save();
    bowl(); ctx.clip();
    var mg = ctx.createRadialGradient(0, h * 0.10, hw * 0.10, 0, h * 0.10, hw * 0.78);
    mg.addColorStop(0, PAL.mouth);
    mg.addColorStop(.55, PAL.dark);
    mg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.beginPath();
    ctx.ellipse(0, h * 0.02, hw * 0.86, h * 0.26, 0, 0, Math.PI * 2);
    ctx.fillStyle = mg; ctx.fill();
    // 碗底反光带
    ctx.beginPath();
    ctx.moveTo(-hw * 0.40, h * 0.40);
    ctx.quadraticCurveTo(0, h * 0.47, hw * 0.40, h * 0.40);
    ctx.strokeStyle = PAL.warm; ctx.lineWidth = Math.max(1.4, w * 0.018);
    ctx.lineCap = 'round'; ctx.stroke();
    ctx.restore();

    // ── ③ 上沿棱线（开口边缘细亮线，贴着鼓包两侧）
    [-1, 1].forEach(function (m) {
      ctx.beginPath();
      ctx.moveTo(m * hw * 0.88, -h * 0.33);
      ctx.bezierCurveTo(m * hw * 0.74, -h * 0.15, m * hw * 0.50, -h * 0.05, m * hw * 0.22, -h * 0.02);
      ctx.strokeStyle = PAL.rim; ctx.globalAlpha = (alpha == null ? 1 : alpha) * 0.78;
      ctx.lineWidth = Math.max(1.6, w * 0.018); ctx.lineCap = 'round'; ctx.stroke();
      ctx.globalAlpha = (alpha == null ? 1 : alpha);
    });

    // ── ④ 中央馒头鼓包（宽而高，压在开口上）
    var dR = hw * 0.52, dRy = h * 0.40;
    ctx.beginPath();
    ctx.ellipse(0, h * 0.05, dR, dRy, 0, Math.PI, Math.PI * 2);
    ctx.bezierCurveTo(dR * 0.98, h * 0.16, dR * 0.62, h * 0.21, 0, h * 0.21);
    ctx.bezierCurveTo(-dR * 0.62, h * 0.21, -dR * 0.98, h * 0.16, -dR, h * 0.05);
    ctx.closePath();
    ctx.save();
    ctx.shadowColor = PAL.shadow; ctx.shadowBlur = w * 0.06; ctx.shadowOffsetY = w * 0.03;
    var dg = ctx.createRadialGradient(-dR * 0.30, h * 0.05 - dRy * 0.62, 2, -dR * 0.30, h * 0.05 - dRy * 0.62, dR * 1.30);
    PAL.dome.forEach(function (c) { dg.addColorStop(c[0], c[1]); });
    ctx.fillStyle = dg; ctx.fill();
    ctx.restore();
    ctx.strokeStyle = PAL.line; ctx.lineWidth = Math.max(1.4, w * 0.018); ctx.lineJoin = 'round'; ctx.stroke();

    // 鼓包右侧暗面（体积感）
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(0, h * 0.05, dR, dRy, 0, Math.PI, Math.PI * 2);
    ctx.bezierCurveTo(dR * 0.98, h * 0.16, dR * 0.62, h * 0.21, 0, h * 0.21);
    ctx.bezierCurveTo(-dR * 0.62, h * 0.21, -dR * 0.98, h * 0.16, -dR, h * 0.05);
    ctx.closePath(); ctx.clip();
    var sg = ctx.createLinearGradient(-dR * 0.2, -dRy * 0.6, dR * 1.05, dRy * 0.4);
    sg.addColorStop(0, 'rgba(0,0,0,0)');
    sg.addColorStop(.62, 'rgba(0,0,0,0)');
    sg.addColorStop(1, PAL.dark);
    ctx.fillStyle = sg;
    ctx.fillRect(-dR, -dRy, dR * 2, dRy * 2);
    ctx.restore();

    // ── ⑤ 缎面高光：左上弧形亮带（参考图最标志性的一道）
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(0, h * 0.05, dR, dRy, 0, Math.PI, Math.PI * 2);
    ctx.closePath(); ctx.clip();
    ctx.beginPath();
    ctx.moveTo(-dR * 0.66, dRy * 0.02);
    ctx.bezierCurveTo(-dR * 0.52, -dRy * 0.96, dR * 0.16, -dRy * 1.02, dR * 0.34, -dRy * 0.52);
    ctx.strokeStyle = PAL.spec;
    ctx.globalAlpha = (alpha == null ? 1 : alpha) * 0.86;
    ctx.lineWidth = Math.max(2.2, w * 0.038); ctx.lineCap = 'round'; ctx.stroke();
    // 次级细高光
    ctx.beginPath();
    ctx.moveTo(-dR * 0.46, -dRy * 0.10);
    ctx.bezierCurveTo(-dR * 0.34, -dRy * 0.72, dR * 0.04, -dRy * 0.80, dR * 0.20, -dRy * 0.56);
    ctx.strokeStyle = PAL.warm;
    ctx.globalAlpha = (alpha == null ? 1 : alpha) * 0.55;
    ctx.lineWidth = Math.max(1.4, w * 0.018); ctx.stroke();
    ctx.restore();
    ctx.globalAlpha = (alpha == null ? 1 : alpha);

    // ── ⑥ 两端唇尖高光（厚唇受光面）
    [-1, 1].forEach(function (m) {
      ctx.beginPath();
      ctx.moveTo(m * hw * 0.86, -h * 0.30);
      ctx.quadraticCurveTo(m * hw * 0.99, -h * 0.34, m * hw * 0.96, -h * 0.13);
      ctx.strokeStyle = PAL.spec;
      ctx.globalAlpha = (alpha == null ? 1 : alpha) * 0.72;
      ctx.lineWidth = Math.max(1.8, w * 0.022); ctx.lineCap = 'round'; ctx.stroke();
      ctx.globalAlpha = (alpha == null ? 1 : alpha);
      // 唇根暗部
      ctx.beginPath();
      ctx.moveTo(m * hw * 0.78, -h * 0.10);
      ctx.quadraticCurveTo(m * hw * 0.90, h * 0.02, m * hw * 0.84, h * 0.16);
      ctx.strokeStyle = PAL.dark; ctx.lineWidth = Math.max(1.2, w * 0.014);
      ctx.stroke();
    });

    ctx.restore();
  }

  /** 金元宝（兼容旧调用名） */
  function _cardGoldIngot(ctx, cx, cy, w, rot, alpha) {
    _cardIngot(ctx, cx, cy, w, rot, alpha, false);
  }

  /** 银元宝（同造型，银白金属） */
  function _cardSilverIngot(ctx, cx, cy, w, rot, alpha) {
    _cardIngot(ctx, cx, cy, w, rot, alpha, true);
  }

  /** 白底卡片：金 / 银渐变描边 + 柔和暖阴影（silver=true 走银灰描边） */
  function _cardWhitePanel(ctx, x, y, w, h, r, silver) {
    var edge = silver
      ? _cardLin(ctx, x, y, x + w, y + h, [[0, '#f1f5f9'], [.45, '#94a3b8'], [1, '#e2e8f0']])
      : _cardLin(ctx, x, y, x + w, y + h, [[0, '#f3d27a'], [.45, '#d99a0b'], [1, '#f7e3a8']]);
    ctx.save();
    ctx.shadowColor = silver ? 'rgba(71,85,105,.18)' : 'rgba(180,120,20,.20)';
    ctx.shadowBlur = 22; ctx.shadowOffsetY = 8;
    _cardRR(ctx, x, y, w, h, r);
    ctx.fillStyle = silver ? 'rgba(251,252,255,.94)' : 'rgba(255,253,246,.95)';
    ctx.fill();
    ctx.restore();
    _cardRR(ctx, x, y, w, h, r);
    ctx.strokeStyle = edge; ctx.lineWidth = 2.5; ctx.stroke();
  }

  /**
   * 预测引擎准确率主面板（金银版）：
   * 环形进度 + 超大百分数（渐变）+ 跑赢基线标签 + 最近 10 期命中方块。
   * o: { name, sub, accent, accent2, g1, numFrom, numTo, rgb, rate, hit, n, mode, hist, lead, silver }
   */
  function _cardEnginePanel(ctx, px, py, w, h, o) {
    var NUMF = '"DIN Alternate", "Arial Black", "Microsoft YaHei", sans-serif';
    var YAHEI = '"Microsoft YaHei", "PingFang SC", sans-serif';
    var rgb = o.rgb, accent = o.accent, accent2 = o.accent2;
    var cx = px + w / 2;
    var has = o.n > 0;
    var rate = has ? Math.max(0, Math.min(1, o.rate)) : 0;

    _cardWhitePanel(ctx, px, py, w, h, 26, !!o.silver);
    // 面板内淡纹水印：统一金元宝（皮肤里不再出现银锭 / 银币）
    ctx.save(); _cardRR(ctx, px, py, w, h, 26); ctx.clip();
    _cardGoldIngot(ctx, px + w - 46, py + h - 42, 106, 0.12, .11);
    ctx.restore();

    // 顶部引擎名标签
    ctx.font = '800 20px ' + YAHEI;
    var nameW = ctx.measureText(o.name).width;
    var pillW = nameW + 34, pillH = 36;
    var pillX = px + 18, pillY = py + 18;
    ctx.save();
    ctx.shadowColor = 'rgba(' + rgb + ',.45)'; ctx.shadowBlur = 12; ctx.shadowOffsetY = 2;
    _cardRR(ctx, pillX, pillY, pillW, pillH, 18);
    ctx.fillStyle = _cardLin(ctx, pillX, pillY, pillX + pillW, pillY + pillH, [[0, accent], [1, accent2]]);
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = '#ffffff'; ctx.font = '800 20px ' + YAHEI;
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(o.name, pillX + 17, pillY + pillH / 2 + 1);
    ctx.font = '600 14px ' + YAHEI; ctx.fillStyle = '#a1885a';
    ctx.textAlign = 'right'; ctx.textBaseline = 'alphabetic';
    ctx.fillText(o.sub, px + w - 18, py + 42);

    if (o.lead) {
      var rt = '领先', rfs = 15;
      ctx.font = '800 ' + rfs + 'px ' + YAHEI;
      var rw = ctx.measureText(rt).width + 28;
      var rx = cx - rw / 2, ry = py - 14, rh = 28;
      ctx.save();
      ctx.shadowColor = 'rgba(245,158,11,.6)'; ctx.shadowBlur = 16;
      _cardRR(ctx, rx, ry, rw, rh, 14);
      ctx.fillStyle = _cardLin(ctx, rx, ry, rx + rw, ry + rh, [[0, '#fde68a'], [.5, '#fbbf24'], [1, '#f59e0b']]);
      ctx.fill();
      ctx.restore();
      ctx.fillStyle = '#422006'; ctx.font = '800 ' + rfs + 'px ' + YAHEI;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(rt, cx, ry + rh / 2 + 1);
    }

    // 环心光晕
    var ringR = 100, ringLW = 14;
    var cy = py + 208;
    var rg = ctx.createRadialGradient(cx, cy, 8, cx, cy, 150);
    rg.addColorStop(0, 'rgba(' + rgb + ',.22)');
    rg.addColorStop(.55, 'rgba(' + rgb + ',.08)');
    rg.addColorStop(1, 'rgba(' + rgb + ',0)');
    ctx.fillStyle = rg;
    ctx.beginPath(); ctx.arc(cx, cy, 150, 0, Math.PI * 2); ctx.fill();

    // 外圈刻度
    for (var ti = 0; ti < 48; ti++) {
      var ang = -Math.PI / 2 + ti * (Math.PI * 2 / 48);
      var major = ti % 4 === 0;
      var r1 = ringR + 20, r2 = r1 + (major ? 7 : 4);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
      ctx.lineTo(cx + Math.cos(ang) * r2, cy + Math.sin(ang) * r2);
      ctx.strokeStyle = 'rgba(' + rgb + ',' + (major ? '0.50' : '0.22') + ')';
      ctx.lineWidth = major ? 2.4 : 1.6;
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    // 轨道
    ctx.beginPath(); ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(15,23,42,.08)'; ctx.lineWidth = ringLW; ctx.stroke();

    // 进度弧
    if (has && rate > 0) {
      var endAng = -Math.PI / 2 + Math.PI * 2 * rate;
      var ag = _cardLin(ctx, cx - ringR, cy - ringR, cx + ringR, cy + ringR, [[0, o.g1], [.5, accent], [1, accent2]]);
      ctx.save();
      ctx.shadowColor = 'rgba(' + rgb + ',.55)'; ctx.shadowBlur = 18;
      ctx.beginPath(); ctx.arc(cx, cy, ringR, -Math.PI / 2, endAng);
      ctx.strokeStyle = ag; ctx.lineWidth = ringLW; ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();
      ctx.save();
      ctx.globalAlpha = .45;
      ctx.beginPath(); ctx.arc(cx, cy, ringR, -Math.PI / 2, endAng);
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2.5; ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();
    }

    // 环心超大百分数（自动缩放到环内）
    if (has) {
      var txt = (rate * 100).toFixed(1);
      var maxW = (ringR - ringLW) * 2;
      var fs = 86;
      while (fs > 40) {
        ctx.font = '900 ' + fs + 'px ' + NUMF;
        var nw = ctx.measureText(txt).width;
        ctx.font = '900 ' + Math.round(fs * 0.42) + 'px ' + NUMF;
        var pw = ctx.measureText('%').width;
        if (nw + 2 + pw <= maxW) break;
        fs -= 2;
      }
      var nFont = '900 ' + fs + 'px ' + NUMF;
      var pFont = '900 ' + Math.round(fs * 0.42) + 'px ' + NUMF;
      ctx.font = nFont; var nw2 = ctx.measureText(txt).width;
      ctx.font = pFont; var pw2 = ctx.measureText('%').width;
      var totalW = nw2 + 2 + pw2;
      var sx = cx - totalW / 2;
      var ng = _cardLin(ctx, 0, cy - fs * 0.55, 0, cy + fs * 0.45, [[0, o.numFrom], [.55, accent], [1, accent2]]);
      ctx.save();
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(' + rgb + ',.38)'; ctx.shadowBlur = 16;
      ctx.font = nFont; ctx.fillStyle = ng;
      ctx.fillText(txt, sx, cy + 2);
      ctx.font = pFont; ctx.fillStyle = accent2;
      ctx.fillText('%', sx + nw2 + 2, cy + fs * 0.16);
      ctx.restore();
    } else {
      ctx.save();
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = '900 78px ' + NUMF;
      ctx.fillStyle = 'rgba(43,28,6,.28)';
      ctx.fillText('—', cx, cy + 2);
      ctx.restore();
    }

    // 跑赢 / 低于基线标签
    var diff = (rate - 0.5) * 100;
    var badgeTxt = !has ? '等待首期校验'
      : ((diff >= 0 ? '跑赢基线 +' : '低于基线 ') + diff.toFixed(1) + 'pt');
    ctx.font = '800 18px ' + YAHEI;
    var bw = ctx.measureText(badgeTxt).width + 34;
    var bh = 34, bx = cx - bw / 2, by = py + 343;
    var good = has && diff >= 0;
    ctx.save();
    if (good) {
      ctx.shadowColor = 'rgba(' + rgb + ',.45)'; ctx.shadowBlur = 12;
      _cardRR(ctx, bx, by, bw, bh, 17);
      ctx.fillStyle = _cardLin(ctx, bx, by, bx + bw, by + bh, [[0, o.g1], [.55, accent], [1, accent2]]);
      ctx.fill();
    } else {
      _cardRR(ctx, bx, by, bw, bh, 17);
      ctx.fillStyle = 'rgba(15,23,42,.06)';
      ctx.fill();
    }
    ctx.restore();
    ctx.fillStyle = good ? (o.silver ? '#ffffff' : '#3b2603') : '#6b4a12';
    ctx.font = '800 18px ' + YAHEI; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(badgeTxt, cx, by + bh / 2 + 1);

    // 命中期数
    var countTxt = has ? ('命中 ' + o.hit + ' / ' + o.n + ' 期 · ' + o.mode) : '尚无命中记录';
    _cardText(ctx, countTxt, cx, py + 406, '700 18px ' + YAHEI,
      has ? '#2b1c06' : '#a1885a', 'center');

    // 最近 10 期命中方块
    var tsz = 22, tgap = 5, tAll = 10 * tsz + 9 * tgap;
    var tx0 = cx - tAll / 2, ty = py + 424;
    for (var i = 0; i < 10; i++) {
      var hh = o.hist && o.hist[i];
      var tx = tx0 + i * (tsz + tgap);
      if (hh) {
        var isTie = hh.isTie === true || hh.actual === 'tie' || hh.actualLabel === 'tie' || hh.hit === null;
        var col = isTie ? '#94a3b8' : (hh.hit ? '#ef4444' : '#16a34a');
        _cardRR(ctx, tx, ty, tsz, tsz, 6);
        ctx.fillStyle = col; ctx.fill();
        ctx.fillStyle = '#ffffff'; ctx.font = '700 13px ' + YAHEI;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(isTie ? '和' : (hh.hit ? '中' : '错'), tx + tsz / 2, ty + tsz / 2 + 1);
      } else {
        _cardRR(ctx, tx, ty, tsz, tsz, 6);
        ctx.fillStyle = 'rgba(15,23,42,.07)'; ctx.fill();
      }
    }

    // 图例
    var items = [['#ef4444', '命中'], ['#16a34a', '未命中'], ['#94a3b8', '和局']];
    var lfs = 13, lsw = 11, lgap = 14;
    ctx.font = '600 ' + lfs + 'px ' + YAHEI;
    var lws = items.map(function (it) { return lsw + 5 + ctx.measureText(it[1]).width; });
    var ltotal = lws[0] + lws[1] + lws[2] + lgap * 2;
    var lx = cx - ltotal / 2, ly = py + 466;
    for (var li = 0; li < items.length; li++) {
      _cardRR(ctx, lx, ly, lsw, lsw, 3);
      ctx.fillStyle = items[li][0]; ctx.fill();
      ctx.fillStyle = '#6b4a12'; ctx.font = '600 ' + lfs + 'px ' + YAHEI;
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(items[li][1], lx + lsw + 5, ly + lsw / 2 + 1);
      lx += lws[li] + lgap;
    }
  }

  /** 皮肤「金币元宝」：方孔钱暗纹铺底（极淡，只做肌理不抢字） */
  function _cardCoinWatermark(ctx, W, H) {
    ctx.save();
    ctx.globalAlpha = 0.055;
    ctx.translate(W / 2, H / 2); ctx.rotate(-Math.PI / 12);
    ctx.strokeStyle = '#b8860b'; ctx.lineWidth = 2;
    var step = 96;
    for (var gy = -H; gy <= H; gy += step) {
      for (var gx = -W; gx <= W; gx += step) {
        var off = (Math.round(gy / step) % 2) ? step / 2 : 0;
        ctx.beginPath();
        ctx.arc(gx + off, gy, 18, 0, Math.PI * 2); ctx.stroke();
        var s = 7;
        ctx.beginPath(); ctx.rect(gx + off - s / 2, gy - s / 2, s, s); ctx.stroke();
      }
    }
    ctx.restore();
  }

  /** 皮肤「金币元宝」：外框金线 + 四角元宝（卡片的收边，像一张礼券） */
  function _cardFrame(ctx, W, H) {
    // 双线描边
    ctx.save();
    _cardRR(ctx, 14, 14, W - 28, H - 28, 26);
    ctx.strokeStyle = _cardLin(ctx, 0, 0, W, H, [[0, '#f0cf7a'], [.3, '#d99a0b'], [.62, '#f7e3a8'], [1, '#b8860b']]);
    ctx.lineWidth = 3.5; ctx.stroke();
    _cardRR(ctx, 22, 22, W - 44, H - 44, 20);
    ctx.strokeStyle = 'rgba(184,134,11,.28)'; ctx.lineWidth = 1.2; ctx.stroke();
    ctx.restore();

    // 四角元宝（斜放，压在框线上）
    _cardGoldIngot(ctx, 30, 30, 68, -0.42, .95);
    _cardGoldIngot(ctx, W - 30, 30, 68, 0.42, .95);
    _cardGoldIngot(ctx, 30, H - 30, 68, 0.42, .95);
    _cardGoldIngot(ctx, W - 30, H - 30, 68, -0.42, .95);
  }

  /** 皮肤「金币元宝」：底部金币元宝齿边（一排压箱底的小金） */
  function _cardCoinFrieze(ctx, W, H) {
    var y = H - 52;
    [[86, 26, -0.2], [172, 21, 0.3], [258, 24, -0.34], [344, 20, 0.16],
     [430, 25, -0.26], [516, 21, 0.34], [602, 26, -0.18]].forEach(function (c) {
      _cardGoldCoin(ctx, c[0], y, c[1], c[2], .9);
    });
    _cardGoldIngot(ctx, 215, y + 4, 62, 0.22, .9);
    _cardGoldIngot(ctx, 388, y + 4, 58, -0.26, .9);
    _cardGoldIngot(ctx, 562, y + 4, 62, 0.18, .9);
  }

  function buildShareCardCanvas(laneData) {
    var state = Store.state;
    var recs = state.records || [];
    if (!recs.length) return null;
    var st = Stats.computeStats(recs);
    var W = 720, H = 1080;
    var cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    var ctx = cv.getContext('2d');
    var YAHEI = '"Microsoft YaHei", "PingFang SC", sans-serif';
    var NUMF = '"DIN Alternate", "Arial Black", "Microsoft YaHei", sans-serif';

    // ===== 背景：暖白宣纸底 + 金色光晕 =====
    ctx.fillStyle = _cardLin(ctx, 0, 0, 0, H, [[0, '#fffdf4'], [.42, '#fffaf0'], [.74, '#fff6e2'], [1, '#ffefd2']]);
    ctx.fillRect(0, 0, W, H);
    [[360, -30, 560, '255,196,84', .28], [30, 520, 420, '246,206,110', .18], [700, 700, 430, '255,206,110', .22], [360, 1160, 440, '246,206,110', .26]].forEach(function (b) {
      var rg = ctx.createRadialGradient(b[0], b[1], 0, b[0], b[1], b[2]);
      rg.addColorStop(0, 'rgba(' + b[3] + ',' + b[4] + ')');
      rg.addColorStop(1, 'rgba(' + b[3] + ',0)');
      ctx.fillStyle = rg; ctx.fillRect(b[0] - b[2], b[1] - b[2], b[2] * 2, b[2] * 2);
    });
    // 斜向光带（缎面质感）
    ctx.save();
    ctx.translate(W / 2, H / 2); ctx.rotate(-Math.PI / 7);
    [[-500, 44, '255,255,255', .52], [-250, 26, '255,230,150', .26], [120, 70, '255,255,255', .34], [360, 24, '255,214,120', .26]].forEach(function (s) {
      ctx.fillStyle = 'rgba(' + s[2] + ',' + s[3] + ')';
      ctx.fillRect(-1400, s[0], 2800, s[1]);
    });
    ctx.restore();
    // 方孔钱暗纹（肌理层，压在手绘底之上、面板之下）
    _cardCoinWatermark(ctx, W, H);

    // ===== 背景：金币 + 金元宝（避开面板区，只在页眉与底部成堆） =====
    // 页眉右侧一小簇
    _cardGoldIngot(ctx, 470, 32, 70, 0.10, .95);
    _cardGoldCoin(ctx, 556, 33, 19, -0.22, .95);
    _cardGoldCoin(ctx, 604, 26, 13, 0.30, .9);
    _cardGoldCoin(ctx, 396, 26, 12, 0.18, .9);
    // 面板与统计条之间的窄缝
    _cardGoldCoin(ctx, 700, 670, 15, -0.3, .85);
    _cardGoldCoin(ctx, 22, 670, 13, 0.25, .85);
    // 底部成堆（金色散落，营造「满堂」）
    _cardGoldIngot(ctx, 96, 986, 128, 0.04, .95);
    _cardGoldIngot(ctx, 236, 1002, 96, -0.10, .92);
    _cardGoldCoin(ctx, 340, 992, 34, -0.20, .95);
    _cardGoldIngot(ctx, 470, 1000, 104, 0.08, .93);
    _cardGoldCoin(ctx, 574, 986, 28, 0.26, .92);
    _cardGoldIngot(ctx, 650, 1000, 88, -0.14, .92);
    _cardGoldCoin(ctx, 42, 1004, 24, 0.18, .9);
    _cardGoldCoin(ctx, 178, 1030, 18, -0.28, .85);
    _cardGoldCoin(ctx, 402, 1030, 16, 0.34, .85);
    _cardGoldCoin(ctx, 540, 1026, 14, -0.2, .82);
    [[300, 964, 9], [448, 966, 8], [636, 964, 8], [130, 1042, 7], [612, 1042, 7]].forEach(function (d) {
      _cardGoldCoin(ctx, d[0], d[1], d[2], .4, .8);
    });

    // ===== 顶部品牌行 =====
    ctx.save();
    ctx.font = '900 30px ' + YAHEI;
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = _cardLin(ctx, 52, 44, 232, 78, [[0, '#b8860b'], [.5, '#f59e0b'], [1, '#a16207']]);
    ctx.shadowColor = 'rgba(184,134,11,.35)'; ctx.shadowBlur = 10; ctx.shadowOffsetY = 2;
    ctx.fillText('预测系统', 52, 72);
    ctx.restore();
    _cardText(ctx, '复盘卡片', 190, 72, '600 21px ' + YAHEI, '#8a6a2a');
    var now = new Date();
    _cardText(ctx, now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate()) + ' ' + pad2(now.getHours()) + ':' + pad2(now.getMinutes()),
      W - 52, 72, '600 19px ' + YAHEI, '#a1885a', 'right');

    // ===== 实测命中率标题 =====
    _cardRR(ctx, 46, 108, 6, 30, 3);
    ctx.fillStyle = _cardLin(ctx, 0, 108, 0, 138, [[0, '#f3d27a'], [.5, '#d99a0b'], [1, '#b97a0a']]);
    ctx.fill();
    _cardText(ctx, '实测命中率', 64, 133, '900 32px ' + YAHEI, '#3b2603');
    _cardText(ctx, '对比随机基线 50%', W - 46, 131, '600 17px ' + YAHEI, '#a1885a', 'right');

    // ===== 双引擎准确率面板（准确率高的一侧金色，另一侧银色） =====
    var calcLocal = state.prediction || { correct: 0, total: 0 };
    var calcLive = (laneData && laneData.combo && laneData.combo.n > 0) ? laneData.combo : null;
    var calcN, calcHit, calcRate, calcMode;
    if (calcLive) {
      calcN = calcLive.n; calcHit = calcLive.hit; calcRate = calcLive.rate; calcMode = '样本外回放';
    } else {
      calcN = calcLocal.total || 0; calcHit = calcLocal.correct || 0;
      calcRate = calcN ? calcHit / calcN : 0; calcMode = '本机校验';
    }
    var aiLocal = state.aiPrediction || { correct: 0, total: 0 };
    var aiWF = null;
    try {
      if (global.AIPredict && AIPredict.walkforward) aiWF = AIPredict.walkforward(state);
    } catch (e) { aiWF = null; }
    var aiN, aiHit, aiRate, aiMode;
    if (aiWF && aiWF.n > 0) {
      aiN = aiWF.n; aiHit = aiWF.hit; aiRate = aiWF.rate; aiMode = '样本外回放';
    } else {
      aiN = aiLocal.total || 0; aiHit = aiLocal.correct || 0;
      aiRate = aiN ? aiHit / aiN : 0; aiMode = '本机校验';
    }
    var lead = (calcN > 0 && aiN > 0 && Math.abs(calcRate - aiRate) > 0.0005);
    // 准确率高的一侧用金色面板，另一侧用银色；平局 / 无法对比时算力保持金色
    var calcGold = !lead || calcRate > aiRate;
    var GOLD_PAL = { accent: '#d99a0b', accent2: '#f97316', g1: '#fde68a', numFrom: '#3b2603', numTo: '#c2740a', rgb: '217,154,11' };
    var SILVER_PAL = { accent: '#64748b', accent2: '#3b82f6', g1: '#e2e8f0', numFrom: '#1e293b', numTo: '#64748b', rgb: '100,116,139' };
    var calcPal = calcGold ? GOLD_PAL : SILVER_PAL;
    var aiPal = calcGold ? SILVER_PAL : GOLD_PAL;

    _cardEnginePanel(ctx, 40, 158, 312, 500, {
      name: '算力预测', sub: '六算法加权',
      accent: calcPal.accent, accent2: calcPal.accent2, g1: calcPal.g1,
      numFrom: calcPal.numFrom, numTo: calcPal.numTo, rgb: calcPal.rgb,
      rate: calcRate, hit: calcHit, n: calcN, mode: calcMode,
      hist: (calcLocal && calcLocal.history) || [],
      lead: lead && calcRate > aiRate, silver: !calcGold
    });
    _cardEnginePanel(ctx, 368, 158, 312, 500, {
      name: 'AI 预测', sub: 'XGBoost 模型',
      accent: aiPal.accent, accent2: aiPal.accent2, g1: aiPal.g1,
      numFrom: aiPal.numFrom, numTo: aiPal.numTo, rgb: aiPal.rgb,
      rate: aiRate, hit: aiHit, n: aiN, mode: aiMode,
      hist: (aiLocal && aiLocal.history) || [],
      lead: lead && aiRate > calcRate, silver: calcGold
    });

    // ===== 统计条：全部历史 / 四项概率 =====
    _cardWhitePanel(ctx, 40, 690, W - 80, 154, 24, false);
    ctx.save(); _cardRR(ctx, 40, 690, W - 80, 154, 24); ctx.clip();
    _cardGoldCoin(ctx, 656, 714, 50, 0.2, .07);
    _cardGoldIngot(ctx, 78, 826, 96, -0.1, .07);
    ctx.restore();
    var cols = [
      { label: '全部历史', val: st.total + ' 期', color: '#2b1c06' },
      { label: '红大', val: (st.prob.redBig * 100).toFixed(1) + '%', color: '#c21b1b' },
      { label: '蓝大', val: (st.prob.blueBig * 100).toFixed(1) + '%', color: '#1d4ed8' },
      { label: '和局', val: (st.prob.tie * 100).toFixed(1) + '%', color: '#047857' },
      { label: '终极6', val: (st.prob.ultimate6 * 100).toFixed(1) + '%', color: '#b45309' }
    ];
    var colW = (W - 80) / cols.length;
    cols.forEach(function (c, i) {
      var ccx = 40 + colW * i + colW / 2;
      _cardText(ctx, c.label, ccx, 744, '600 20px ' + YAHEI, '#a1885a', 'center');
      _cardText(ctx, c.val, ccx, 806, '900 32px ' + NUMF, c.color, 'center');
    });

    // ===== 脚注 =====
    _cardText(ctx, '实测命中率 = 命中期数 ÷ 校验期数；仅作统计复盘，不构成任何预测或决策建议。',
      W / 2, 886, '600 15px ' + YAHEI, '#a1885a', 'center');
    _cardText(ctx, '预测系统 v' + APP_VERSION + ' · 生成于 ' + now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate()),
      W / 2, 920, '600 17px ' + YAHEI, '#a1885a', 'center');

    // ===== 收边：双线金框 + 四角元宝 =====
    _cardFrame(ctx, W, H);

    // ===== 细碎金屑（点缀，压在最上层） =====
    [[214, 96, 5], [586, 104, 4], [128, 676, 4], [640, 676, 5], [360, 862, 4], [286, 946, 4], [452, 946, 3]].forEach(function (p) {
      ctx.save();
      ctx.translate(p[0], p[1]); ctx.rotate(Math.PI / 4);
      ctx.fillStyle = 'rgba(255,196,84,.8)'; ctx.fillRect(-p[2], -p[2], p[2] * 2, p[2] * 2);
      ctx.restore();
    });

    return cv;
  }

  var shareCardBusy = false;
  var cardPreview = { dataUrl: '', b64: '', name: '', w: 0, h: 0 };

  function shareCardFileName(rec) {
    var d = new Date((rec && rec.time) || Date.now());
    var stamp = d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate());
    var issuePart = rec && rec.issue ? String(rec.issue).replace(/[^\w\u4e00-\u9fa5-]/g, '') + '_' : '';
    return '复盘卡片_' + issuePart + stamp + '.png';
  }

  function closeCardPreview() {
    var ov = $('cardPreviewOverlay');
    if (ov) ov.hidden = true;
    BackNav.remove('cardPreview');
  }

  /** 生成后先弹出预览：可直接「转发」（系统分享面板）或「下载」（保存为 PNG） */
  function openCardPreview(cv) {
    var recs = Store.state.records || [];
    var rec = recs[recs.length - 1] || {};
    var dataUrl = cv.toDataURL('image/png');
    cardPreview.dataUrl = dataUrl;
    cardPreview.b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    cardPreview.name = shareCardFileName(rec);
    cardPreview.w = cv.width;
    cardPreview.h = cv.height;
    var img = $('cardPreviewImg');
    if (img) img.src = dataUrl;
    var sub = $('cardPreviewSub');
    if (sub) sub.textContent = cv.width + '×' + cv.height + ' PNG · 可长按图片保存，或点下方按钮转发 / 下载';
    var ov = $('cardPreviewOverlay');
    if (ov) ov.hidden = false;
    // 预览已出，收起「正在生成」提示，避免盖住底部按钮
    if ($('toast')) {
      clearTimeout(toastTimer);
      $('toast').classList.remove('show');
    }
    BackNav.push('cardPreview', closeCardPreview);
    Store.log('生成复盘卡片预览');
  }

  function downloadShareCard() {
    if (!cardPreview.b64) return;
    var btn = $('btnCardDownload');
    if (btn) btn.disabled = true;
    toast('正在打开保存界面…', 1600);
    return Native.exportFile(cardPreview.b64, cardPreview.name, 'image/png', { base64: true }).then(function () {
      Store.log('下载复盘分享卡片：' + cardPreview.name);
      toast('复盘卡片已保存', 2200);
    }).catch(function (err) {
      var msg = (err && err.message) || String(err);
      if (msg.indexOf('取消') < 0) toast('保存卡片失败：' + msg, 3200);
    }).then(function () {
      if (btn) btn.disabled = false;
    });
  }

  function forwardShareCard() {
    if (!cardPreview.b64) return;
    var btn = $('btnCardShare');
    if (btn) btn.disabled = true;
    return Native.shareFile(cardPreview.b64, cardPreview.name, 'image/png', {
      base64: true, title: '转发复盘卡片', text: '预测系统 · 复盘卡片'
    }).then(function () {
      Store.log('转发复盘分享卡片：' + cardPreview.name);
    }).catch(function (err) {
      var msg = (err && err.message) || String(err);
      if (msg.indexOf('取消') < 0) toast('转发失败：' + msg, 3200);
    }).then(function () {
      if (btn) btn.disabled = false;
    });
  }

  function buildPreviewCard(laneData) {
    var cv;
    try { cv = buildShareCardCanvas(laneData); }
    catch (e) { console.warn('build share card failed', e); toast('生成卡片失败：' + ((e && e.message) || e)); return; }
    if (!cv) return;
    openCardPreview(cv);
  }

  function shareCard() {
    var recs = Store.state.records || [];
    if (!recs.length) { toast('暂无记录，先采集或补录一期再生成复盘卡片'); return; }
    if (shareCardBusy) return;
    shareCardBusy = true;
    toast('正在生成复盘卡片…', 1600);
    var finished = false;
    var watchdog = setTimeout(function () { finish(null); }, 5000);
    function finish(laneData) {
      if (finished) return;
      finished = true;
      clearTimeout(watchdog);
      shareCardBusy = false;
      buildPreviewCard(laneData);
    }
    var laneData = null;
    try {
      laneData = global.Lanes ? global.Lanes.compute(recs, function (res) { finish(res); }) : null;
    } catch (e) { laneData = null; }
    if (laneData) finish(laneData);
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

  /** 渲染隔期/连续/交替三类数字序列模式（是否参与预测由样本外验证决定） */
  function renderPatterns() {
    var box = $('patternGroups');
    if (!box) return;
    if (!global.Patterns) { box.innerHTML = '<p class="hint small">模式模块未加载</p>'; return; }
    var groups;
    try { groups = global.Patterns.mine(Store.state.records, 6); }
    catch (e) { box.innerHTML = '<p class="hint small">模式挖掘失败</p>'; return; }

    // 先渲染样本外验证结论：未通过时把下面的模式列表整体压暗，避免看起来像可用信号
    var auditBox = $('patternAudit');
    var audit = null;
    try { audit = global.Patterns.verify(Store.state.records); } catch (e) { audit = null; }
    var muted = false;
    if (auditBox) {
      if (!audit) {
        auditBox.innerHTML = '';
      } else {
        var cls = audit.passed ? 'pass' : 'fail';
        muted = !audit.passed;
        var icon = audit.passed ? '已通过' : audit.verdict;
        auditBox.innerHTML =
          '<div class="pat-audit ' + cls + '">' +
            '<span class="pa-dot"></span>' +
            '<div class="pa-main">' +
              '<div class="pa-title">样本外验证 · ' + escapeHtml(icon) + '</div>' +
              '<div class="pa-note">' + escapeHtml(audit.note) + '</div>' +
              '<div class="pa-hint">' + escapeHtml(audit.hint || '') +
                '（逐期滚动回放 ' + audit.samples + ' 期，只用历史建规则）</div>' +
            '</div>' +
          '</div>';
      }
    }
    box.className = muted ? 'pat-muted' : '';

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

  /* ---------------- 渲染：实测命中率 vs 基线 ---------------- */

  /** 一句话结论：本系统比随机基线强还是弱，有没有达到统计显著。
   *  v1.71：判定句保留一行短结论 + 问号按钮，完整解释（p 值含义、显著性口径）放进气泡。 */
  function renderAccVerdict(d, source, aiWF) {
    var box = $('accVerdict');
    if (!box) return;
    if (source === 'ai') {
      if (!aiWF || !aiWF.n) {
        box.innerHTML = '样本还在累积，暂无法核对 AI 预测的实测水平。';
        return;
      }
      var ab = aiWF.baseRate != null ? aiWF.baseRate : 0.5;
      var ad = (aiWF.rate - ab) * 100;
      var aShort = '比基线 <b>' + (ad >= 0 ? '+' : '') + ad.toFixed(1) + 'pp</b> · ' +
        (ad >= 0 ? '<span class="ok">略高于直接猜</span>' : '<span class="warn">低于直接猜</span>') +
        '<button class="help-q" type="button" data-q-for="qAccVerdict" aria-label="判定说明">?</button>';
      var aFull = '样本外回放命中 ' + (aiWF.rate * 100).toFixed(1) + '%' +
        (aiWF.baseRate != null ? '，同窗口恒猜多数侧 ' + (ab * 100).toFixed(1) + '%' : '，随机基线 50.0%') +
        '（' + (ad >= 0 ? '+' : '') + ad.toFixed(1) + 'pp）' +
        (ad >= 0 ? '，略高于直接猜，但幅度极小。' : '，低于直接猜，等于没有学到东西。') +
        '「pp」是百分点差：命中率减去基线，正数表示比基线高。';
      box.innerHTML = aShort;
      var qa = $('qAccVerdict');
      if (qa) qa.textContent = aFull;
      bindQTexts();
      return;
    }
    if (!d || !d.combo || !d.combo.n) {
      box.innerHTML = '样本不足，还看不出本系统与随机基线的差别。';
      return;
    }
    var c = d.combo;
    var diff = (c.rate - 0.5) * 100;
    var sign = diff >= 0 ? '+' : '';
    var strong = c.p < 0.05 && c.rate > 0.5;
    var verdict;
    if (strong) {
      verdict = '<span class="ok">已达到统计显著</span>';
    } else if (c.rate > 0.5) {
      verdict = '<span class="warn">差异在随机波动范围内</span>';
    } else {
      verdict = '<span class="warn">没跑赢随机</span>';
    }
    box.innerHTML = '比基线 <b>' + sign + diff.toFixed(1) + 'pp</b> · ' + verdict +
      '<button class="help-q" type="button" data-q-for="qAccVerdict" aria-label="判定说明">?</button>';
    var full = '比随机基线 ' + sign + diff.toFixed(1) + 'pp（样本外 ' + c.n + ' 期，p=' + c.p.toFixed(3) + '）';
    if (strong) {
      full += '，已达到统计显著。';
    } else if (c.rate > 0.5) {
      full += '，差异在随机波动范围内，不算有本事。';
    } else {
      full += '，没跑赢随机，等于抛硬币。';
    }
    if (d.passedCount === 0 && d.lanes.length) {
      full += ' ' + d.lanes.length + ' 路算法全部未通过显著性检验。';
    }
    full += ' 「pp」是百分点差：命中率减去 50% 基线，正数表示高于基线；p<0.05 才算统计显著。';
    var qv = $('qAccVerdict');
    if (qv) qv.textContent = full;
    bindQTexts();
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
    updateEvidenceBadge();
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

  /**
   * 桌面实时悬浮窗数据推送：
   * 当前倾向方向 + 概率 + 上一期命中结果 + 最新一期实际比分（左蓝右红）
   */
  function pushDesktopForecast(f, source, hist) {
    if (!isNativeMode || !Native || !Native.updateDesktopForecast) return;
    if (!f || !f.sideProb) return;
    var pick = f.pick === 'blue' ? 'blue' : 'red';
    var other = pick === 'red' ? 'blue' : 'red';
    var sp = f.sideProb;
    var clamp = function (v) { v = +v || 0; return Math.max(0, Math.min(1, v)); };
    // 上一期（最近一次已结算）命中结果：命中红 / 未中绿 / 和局金；无历史则不显示
    var last = hist && hist[0];
    var lastResult = '', lastActual = '';
    var lastBlue = -1, lastRed = -1, lastIssue = '';
    if (last) {
      if (last.blue != null && last.red != null) {
        lastBlue = +last.blue;
        lastRed = +last.red;
        if (!isFinite(lastBlue) || !isFinite(lastRed)) { lastBlue = -1; lastRed = -1; }
        lastIssue = last.issue || '';
      }
      var isTie = last.isTie === true || last.actual === 'tie' || last.actualLabel === 'tie' || last.hit === null;
      if (isTie) {
        lastResult = 'tie';
      } else {
        lastResult = last.hit ? 'hit' : 'miss';
        lastActual = last.actual === 'red' ? '红大' : (last.actual === 'blue' ? '蓝大' : '');
      }
    }
    // 悬浮窗标题上的「最新一期期号」：优先取最新一条记录的实际期号
    var recsNow = Store.state.records || [];
    var latestRec = recsNow.length ? recsNow[recsNow.length - 1] : null;
    var latestIssue = (latestRec && latestRec.issue) ? String(latestRec.issue) : lastIssue;
    // 悬浮窗底部「前六期命中记录」：期号 / 比分（蓝:红）/ 是否命中（v2.14 起 5→6 条）
    var recentHits = [];
    for (var hi = 0; hi < (hist || []).length && recentHits.length < 6; hi++) {
      var hh = hist[hi];
      if (!hh) continue;
      var hhTie = hh.isTie === true || hh.actual === 'tie' || hh.actualLabel === 'tie' || hh.hit === null;
      recentHits.push({
        issue: hh.issue || '',
        blue: hh.blue,
        red: hh.red,
        hit: hhTie ? 'tie' : (hh.hit ? 'hit' : 'miss')
      });
    }
    // 悬浮窗左侧缩小版实时趋势图：最近 60 期结果序列（新→旧，最新在末尾）
    // 编码与原生 TrendView 对齐：R 红大 / B 蓝大 / 6 终极6 / T 和局
    var trendSeq = [];
    (function () {
      var recs = Store.state.records || [];
      var from = Math.max(0, recs.length - 60);
      for (var i = from; i < recs.length; i++) {
        var r = recs[i];
        if (!r || r.abnormal) continue;
        var res = r.result;
        if (res === 'ultimate6') trendSeq.push('6');
        else if (res === 'redBig') trendSeq.push('R');
        else if (res === 'blueBig') trendSeq.push('B');
        else if (res === 'tie') trendSeq.push('T');
      }
    })();
    // 悬浮窗四边红光：取「算力预测」的终极6 概率（与首页 renderUltimate 同源同口径，
    // hot = prob > 0.5）。无论悬浮窗当前显示哪个引擎，红光都跟算力预测的终极6 走。
    var u6prob = 0;
    (function () {
      try {
        var cf = (source === 'calc' && f && f.ultimate) ? f : Predict.currentForecast(Store.state);
        if (cf && cf.ultimate && typeof cf.ultimate.prob === 'number') {
          u6prob = clamp(cf.ultimate.prob);
        }
      } catch (eU6) { u6prob = 0; }
    })();
    var payload = {
      pick: pick,
      pickLabel: pick === 'red' ? '红大' : '蓝大',
      pickProb: +(clamp(sp[pick]) * 100).toFixed(1),
      otherLabel: other === 'red' ? '红大' : '蓝大',
      otherProb: +(clamp(sp[other]) * 100).toFixed(1),
      sourceLabel: source === 'ai' ? 'AI预测' : '算力预测',
      lastResult: lastResult,
      lastActual: lastActual,
      lastBlue: lastBlue,
      lastRed: lastRed,
      lastIssue: latestIssue,
      recentHits: JSON.stringify(recentHits),
      trend: JSON.stringify(trendSeq),
      u6prob: +(u6prob * 100).toFixed(1),
      time: Date.now()
    };
    // 同内容短时间内不重复跨桥（渲染里推一次、handleNewData 兜底再推一次，只发一次）
    var sig = [payload.pick, payload.pickProb, payload.sourceLabel, payload.lastResult,
      payload.lastBlue, payload.lastRed, payload.lastIssue, payload.recentHits,
      trendSeq.join(''), payload.u6prob].join('|');
    if (sig === lastDesktopSig && payload.time - lastDesktopSentAt < 20000 && !forceDesktopPush) return;
    lastDesktopSig = sig;
    lastDesktopSentAt = payload.time;
    forceDesktopPush = false;
    try {
      Native.updateDesktopForecast(payload).then(function (r) {
        if (r && r.ok === false) {
          var nowMs = Date.now();
          if (nowMs - lastPushFailLogAt > 60000) {
            lastPushFailLogAt = nowMs;
            try {
              Store.log('悬浮窗推送未生效：' + (r.reason || '未知原因') + '（原生未写入，悬浮窗可能停在旧数据）');
              renderLog();
            } catch (e2) {}
          }
        }
      }).catch(function () {});
    } catch (e) {}
  }
  var lastDesktopSig = '', lastDesktopSentAt = 0, forceDesktopPush = false, lastPushFailLogAt = 0;

  /**
   * 悬浮窗推送的独立入口（v1.86）：
   * 直接从 Store.state 取「当前预测 + 命中历史」推给原生，不依赖任何视图渲染是否成功。
   * 三条触发路径：新数据到达（handleNewData）、5 秒心跳、原生看门狗 dm-overlay-resync。
   */
  function syncDesktopForecast(force) {
    if (!isNativeMode || !Native || !Native.updateDesktopForecast) return;
    var state = Store.state;
    var tab = (state.settings.forecastTab === 'ai') ? 'ai' : 'calc';
    var f = null, source = 'calc';
    if (tab === 'ai' && AIPredict && AIPredict.isReady && AIPredict.isReady()) {
      try { f = AIPredict.currentForecast(state); source = 'ai'; } catch (e) { f = null; }
    }
    if (!f || !f.sideProb) {
      try { f = Predict.currentForecast(state); source = 'calc'; } catch (e2) { f = null; }
    }
    if (!f || !f.sideProb) return;
    var pv = source === 'ai' ? state.aiPrediction : state.prediction;
    var hist = (pv && pv.history) || [];
    if (force) forceDesktopPush = true;
    pushDesktopForecast(f, source, hist);
  }

  /* ---------------- 桌面显示（实时悬浮窗） ---------------- */
  var desktopState = { overlayGranted: false, overlayEnabled: false, overlayShowing: false, overlayOpacity: 100 };

  function renderDesktop() {
    var badge = $('desktopBadge');
    var note = $('overlayFloatNote'), btn = $('btnFloatOverlay');
    if (!note || !btn) return;
    if (!isNativeMode || !Native || !Native.getDesktopStatus) {
      note.textContent = '仅安装 Android 版可用：开启后在其他应用上层实时显示当前倾向和概率，白色半透明背景、单击顶部三个黑点回到本应用（拖动三个黑点可移动）、右上角「×」关闭，其余区域触摸穿透。';
      btn.hidden = true;
      if (badge) badge.textContent = '仅安装版';
      return;
    }
    btn.hidden = false;
    if (badge) badge.textContent = desktopState.overlayEnabled ? '悬浮窗已开启' : '未开启';
    if (desktopState.overlayEnabled && desktopState.overlayGranted) {
      note.textContent = '已开启：切到其他应用或桌面时，白色半透明悬浮显示当前倾向与概率（如 红大 62.3%），第一行是「算力预测 / AI预测 · 最新一期期号」，第二行只显示概率大的一侧，底部显示前五期命中记录（期号 · 比分 · 是否命中，命中红色、未中绿色），随采集实时刷新；单击顶部三个黑点可回到本应用，直接在三个黑点上滑动即可拖动（无需长按），右上角黑色「×」只关闭悬浮窗（不退出本应用），其余区域全部触摸穿透下层应用。通知栏会有一条最低优先级的「悬浮窗运行中」，关掉悬浮窗即消失。';
      btn.textContent = '关闭悬浮窗';
    } else if (!desktopState.overlayGranted) {
      note.textContent = '开启后切到其他应用（或桌面）会白色半透明悬浮显示当前倾向与概率及前五期命中记录，随采集实时刷新；单击顶部三个黑点回到本应用、拖动三个黑点即可移动，右上角「×」关闭、其余区域穿透。需先允许系统「显示在其他应用上层」权限。';
      btn.textContent = '开启悬浮窗（需授权）';
    } else {
      note.textContent = '开启后切到其他应用（或桌面）会白色半透明悬浮显示当前倾向与概率及前五期命中记录，随采集实时刷新；单击顶部三个黑点回到本应用、有拖动动作即可移动，右上角黑色「×」关闭悬浮窗，其余区域全部触摸穿透下层应用。';
      btn.textContent = '开启悬浮窗';
    }
  }

  /** 设置页滑块显示（原生持久化值优先） */
  function renderOpacityControl(v) {
    var range = $('overlayOpacityRange'), label = $('overlayOpacityVal');
    var n = Number(v);
    n = (isFinite(n) && n >= 20 && n <= 100) ? Math.round(n) : 100;
    if (range && Number(range.value) !== n) range.value = String(n);
    if (label) label.textContent = n + '%';
  }

  /** 悬浮窗整体透明度滑块：20–100%，默认 100%，实时生效并持久化 */
  function bindOpacityControl() {
    var range = $('overlayOpacityRange');
    if (!range) return;
    renderOpacityControl(Store.state.settings.overlayOpacity);
    range.addEventListener('input', function () {
      var n = Number(range.value);
      n = (isFinite(n) && n >= 20 && n <= 100) ? Math.round(n) : 100;
      renderOpacityControl(n);
      Store.state.settings.overlayOpacity = n;
      Store.save();
      if (isNativeMode && Native && Native.setOverlayOpacity) Native.setOverlayOpacity(n);
    });
  }

  /** 向原生查询悬浮窗权限/开关，刷新设置页显示 */
  function refreshDesktopStatus() {
    if (!isNativeMode || !Native || !Native.getDesktopStatus) { renderDesktop(); return; }
    Native.getDesktopStatus().then(function (r) {
      desktopState = {
        overlayGranted: !!(r && r.overlayGranted),
        overlayEnabled: !!(r && r.overlayEnabled),
        overlayShowing: !!(r && r.overlayShowing),
        overlayOpacity: (r && isFinite(Number(r.overlayOpacity))) ? Number(r.overlayOpacity) : Store.state.settings.overlayOpacity
      };
      Store.state.settings.overlayOpacity = desktopState.overlayOpacity;
      renderOpacityControl(desktopState.overlayOpacity);
      renderDesktop();
    }).catch(function () { renderDesktop(); });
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

  /* ---------------- 采集健康面板（设置页诊断） ----------------
   *
   * 把散在日志 / 时间线里的链路状态集中到一屏：投影授权、OCR 引擎、
   * 连续无帧 / 连续失败、最近一次原生错误、本次采集心跳。
   * 用户报问题时截这一页即可远程定位。
   */
  function diagLine(label, value, bad) {
    return '<div class="diag-line' + (bad ? ' bad' : '') + '"><span>' + escapeHtml(label) + '</span><b>' +
      escapeHtml(value) + '</b></div>';
  }

  function renderCaptureDiag(fromClick) {
    var box = $('captureDiagBody');
    if (!box) return;
    var btn = $('btnRefreshDiag');
    var badge = $('captureDiagBadge');
    var now = Date.now();
    var stamp = new Date(now).toLocaleTimeString('zh-CN', { hour12: false });
    function setBtn(busy) {
      if (!btn) return;
      btn.disabled = !!busy;
      btn.textContent = busy ? '刷新中…' : '刷新诊断';
    }
    if (!isNativeMode) {
      box.innerHTML = diagLine('诊断', '仅安装版可用', true) + diagLine('最近刷新', stamp, false);
      if (badge) badge.textContent = '仅安装版';
      setBtn(false);
      if (fromClick) toast('浏览器预览仅显示降级信息，完整诊断请在安装版查看', 2800);
      return;
    }
    setBtn(true);
    if (badge) badge.textContent = '读取中…';
    function fmtDur(ms) {
      if (!ms || ms < 0) return '—';
      var s = Math.floor(ms / 1000);
      if (s < 90) return s + ' 秒前';
      var m = Math.floor(s / 60);
      if (m < 90) return m + ' 分钟前';
      return Math.floor(m / 60) + ' 小时前';
    }
    Native.getDiag().then(function (d) {
      d = d || {};
      // v2.35：诊断页取到的引擎状态同步给首页「采集引擎」旁的引擎名
      nativeDiag.ppOcrReady = !!d.ppOcrReady;
      nativeDiag.ppOcrError = d.ppOcrError || '';
      nativeDiag.mlKitReady = !!d.mlKitReady;
      var en0 = $('engineName');
      if (en0) {
        var nm0 = engineNameText();
        en0.textContent = nm0;
        en0.title = '当前离线数字识别引擎：' + nm0;
      }
      // 诊断（v1.87）：后台期间页面被系统回收 → 悬浮窗改由原生兜底续读、回页面后补发队列数据。
      // 只在计数变化时记一条日志，方便确认「悬浮窗停更」到底是不是页面被回收导致的。
      try {
        var rc = d.pageReclaimed || 0, pf = d.pendingFlushed || 0;
        var seenRc = parseInt(localStorage.getItem('dm.reclaimLogged') || '0', 10) || 0;
        if (rc > seenRc) {
          localStorage.setItem('dm.reclaimLogged', String(rc));
          Store.log('后台期间页面被系统回收 ' + rc + ' 次（悬浮窗已由原生兜底续读，回页面后累计补发 ' + pf + ' 期）');
          renderLog();
        }
      } catch (e) {}
      var html = '';
      html += diagLine('投影授权', d.ready ? '正常' : '未授权 / 已失效', !d.ready);
      html += diagLine('采集服务', d.running ? '运行中' : (nativeDiag.running ? '界面在采集但服务未运行' : '未运行'),
        !d.running && nativeDiag.running);
      html += diagLine('离线 OCR 主引擎',
        d.ppOcrReady ? 'PP-OCRv6 small 就绪'
          : (d.ppOcrError ? '未就绪：' + String(d.ppOcrError).slice(0, 60) : '正在加载…（启动后自动预热，未就绪时回退 ML Kit）'),
        !d.ppOcrReady && !!d.ppOcrError);
      html += diagLine('ML Kit 引擎（备用）', d.mlKitReady ? '就绪' : '不可用（Tesseract 兜底）', !d.mlKitReady);
      // 悬浮窗刷新链路（v1.88）：一眼看出「停更」卡在哪一环——
      // 推送次数不涨 = JS 没推/没到；推送在涨但视图刷新不涨 = 原生视图更新失败；原生续读在涨 = 兜底在跑
      if (typeof d.overlayPushCount === 'number') {
        var ago = d.overlayPushAgoMs;
        var agoTxt = (ago != null && ago >= 0) ? fmtDur(ago) : '从未';
        html += diagLine('悬浮窗刷新',
          'JS 推送 ' + (d.overlayPushCount || 0) + ' 次（最后 ' + agoTxt + '）· 原生续读 ' + (d.overlayLiveCount || 0) +
          ' 次 · 视图刷新 ' + (d.overlayApplyCount || 0) + ' 次' + (d.overlayShowing ? '' : ' · 窗口未挂载'),
          !!d.overlayErr);
        if (d.overlayErr) html += diagLine('悬浮窗错误', String(d.overlayErr).slice(0, 160), true);
      }
      var lastErr = d.lastError || '';
      html += diagLine('最近原生错误', lastErr ? lastErr : '无', !!lastErr);
      if (nativeDiag.running) {
        html += diagLine('最近帧事件', nativeDiag.lastEventAt ? fmtDur(now - nativeDiag.lastEventAt) : '尚未收到', false);
        html += diagLine('本次抓帧 / 识别', nativeDiag.frames + ' 帧 / ' + nativeDiag.recognized + ' 保存 / ' +
          nativeDiag.failed + ' 失败', false);
        if (nativeDiag.issueEnabled) {
          html += diagLine('期号判定', '按期号写入 ' + nativeDiag.issueSaves, false);
        }
      } else {
        var started = nativeDiag.startedAt;
        if (started) html += diagLine('上次采集结束于', fmtDur(now - started), false);
      }
      if (d.pageReclaimed || d.pendingFlushed) {
        html += diagLine('后台页面回收', '回收 ' + (d.pageReclaimed || 0) + ' 次 · 补发 ' + (d.pendingFlushed || 0) + ' 期', false);
      }
      html += diagLine('最近刷新', stamp, false);
      box.innerHTML = html;
      setBtn(false);
      if (badge) badge.textContent = d.ready ? '正常' : '授权失效';
      if (fromClick) toast('诊断已刷新（' + stamp + '）', 2200);
    }).catch(function (e) {
      var msg = (e && e.message) || String(e);
      box.innerHTML = diagLine('诊断', '读取失败：' + msg, true) + diagLine('最近刷新', stamp, false);
      setBtn(false);
      if (badge) badge.textContent = '读取失败';
      if (fromClick) toast('诊断读取失败：' + msg, 3000);
    });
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
  /** v2.35：首页「采集引擎」旁的当前离线识别引擎名称 */
  function engineNameText() {
    if (!isNativeMode) return '演示识别';
    if (nativeDiag.ppOcrReady) return 'PP-OCRv6 small';
    if (nativeDiag.ppOcrError) return nativeDiag.mlKitReady ? 'ML Kit（回退）' : 'Tesseract';
    return '检测中…';
  }
  /** 拉一次原生诊断更新引擎就绪状态；启动预热未完成时短暂轮询几次 */
  var engineProbeTries = 0;
  function refreshEngineStatus() {
    if (!isNativeMode || !Native || !Native.getDiag) return;
    Native.getDiag().then(function (d) {
      if (!d) return;
      nativeDiag.ppOcrReady = !!d.ppOcrReady;
      nativeDiag.ppOcrError = d.ppOcrError || '';
      nativeDiag.mlKitReady = !!d.mlKitReady;
      renderCapture(nativeDiag);
      if (!nativeDiag.ppOcrReady && !nativeDiag.ppOcrError && engineProbeTries < 6) {
        engineProbeTries++;
        setTimeout(refreshEngineStatus, 1200);
      }
    }).catch(function () {});
  }
  function renderCapture(d) {
    if (!d) d = currentDiag();
    if (!d) return;
    var badge = $('engineBadge');
    badge.className = 'engine-badge' + (d.running ? ' running' : (d.hasRegion ? ' ready' : ''));
    badge.textContent = d.running
      ? (d.countdownEnabled && d.capturePhase === 'countdown' ? '倒计时中' : '采集中')
      : (d.hasRegion ? '已就绪' : '未就绪');
    var en = $('engineName');
    if (en) {
      var name = engineNameText();
      en.textContent = name;
      en.title = '当前离线数字识别引擎：' + name;
    }

    // v1.82：「基准图」行已从界面隐藏（诊断信息不再展示），有该节点时才更新
    if ($('capBaseline')) $('capBaseline').textContent = d.baselineReady ? d.baselineHash : '未建立';
    $('capInterval').textContent = ((d.intervalMs || 10000) / 1000) + ' 秒/帧';
    if ($('capCountdown')) {
      var cdEl = $('capCountdown');
      cdEl.classList.toggle('cd-live', !!(d.running && d.countdownEnabled && d.capturePhase === 'countdown'));
      if (!d.countdownEnabled) {
        cdEl.textContent = '未启用';
      } else if (d.capturePhase === 'recognize') {
        cdEl.textContent = '识别中 · 2 秒/帧'
          + (d.cdRetryStreak ? '（重试 ' + d.cdRetryStreak + ' 次）' : '');
      } else if (!d.running) {
        cdEl.textContent = '已框选 · 待开始';
      } else if (d.countdownSec !== null && d.countdownSec !== undefined) {
        cdEl.textContent = '倒计时 ' + d.countdownSec + ' 秒 · 等待结束';
      } else {
        cdEl.textContent = '等待读秒…';
      }
    }
    if ($('capIssue')) {
      var issueOn = d.issueEnabled || d.recogIssue || d.lastIssue || d.issueSaves;
      var issueMain;
      if (!issueOn) {
        issueMain = '未启用（不读期号）';
      } else if (d.recogIssue !== null && d.recogIssue !== undefined) {
        // 与抓帧实拍里的期号数字始终一致；并标注是否已写入，避免「识别出却没判定」的错觉
        var saved = d.savedIssue !== null && d.savedIssue !== undefined ? d.savedIssue : null;
        issueMain = '期 ' + d.recogIssue + (d.dupIssue === d.recogIssue ? ' · 已存在，未新增'
          : (saved === d.recogIssue ? ' · 已写入' : ' · 判定中'));
      } else if (d.issueUnread) {
        issueMain = '本帧未读出 · 需复核';
      } else {
        issueMain = (d.lastIssue || '等待读出') + ' · 期号未读出';
      }
      $('capIssue').textContent = issueMain;
    }
    if ($('capIssueCounters')) {
      // v1.79：期号计数格并入同一行四列（第 2 位）；启用期号时给容器加 has-issue 变 4 列，
      // 未启用时隐藏该格并回 3 列（抓帧 / 识别保存 / 识别失败）
      var box = $('capIssueCounters');
      var counters = box.parentNode;
      var show = !!(d.issueEnabled || d.lastIssue || d.issueSaves);
      box.hidden = !show;
      if (counters && counters.classList) counters.classList.toggle('has-issue', show);
      if (show) {
        $('cntIssueSaves').textContent = d.issueSaves || 0;
      }
    }

    $('cntFrames').textContent = d.frames;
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
    frames: 0, recognized: 0, failed: 0, timeline: [],
    // 采集心跳：最近一次收到原生事件的时间、本次采集开始时间（看门狗据此判断链路是否还活着）
    startedAt: 0, lastEventAt: 0,
    // 期号相关统计（界面展示 + 核对）
    // lastIssue 记「已写入」期号；recogIssue 记「本帧抓帧识别」期号，
    // 两者分开存，保证「期号判定」与抓帧格数字同步。
    issueEnabled: false, lastIssue: null, recogIssue: null, savedIssue: null, dupIssue: null, lastIssueFrame: null,
    issueUnread: false,
    // 最近一次识别/写入的蓝、红数字：倒计时读秒阶段抓帧实拍表头直接显示这两个数字，
    // 不再显示「倒计时中」（v1.82）
    lastBlue: null, lastRed: null,
    // v2.04：最近一帧「识别纠错证据」——原生实拍三图 + 识别依据 + 识别数字/记录 id
    frameEvidence: null,
    // v2.21：抓帧证据帧缓存与「入库帧绑定」。
    // 期 82866 事故：入库帧（蓝6）之后画面滚到了历史行（期号 82841 蓝4），最新帧的实拍/依据
    // 与 fe.recognized（入库帧的识别值）错配，证据里「识别 蓝6 / 实拍 蓝4」互相矛盾。
    // frameHistory 存最近 6 个非倒计时帧（含期号），pendingSave 由 onData 写入、由下一帧
    // previewPair 绑定（原生同帧先 onData 后 previewPair），保证「识别值 ↔ 实拍」绝对同帧。
    frameHistory: [], pendingSave: null,
    issueSaves: 0, issueReview: 0,
    // 倒计时选区：enabled 表示已框倒计时框，phase 由原生同步（countdown / recognize），
    // countdownSec 为当前读到的秒数，cdRetryStreak 为识别阶段 2 秒重试次数
    countdownEnabled: false, countdownSec: null, capturePhase: null, cdRetryStreak: 0
  };
  var isNativeMode = !!(Native && Native.isNative);
  /** 悬浮倒计时权限的缓存（未知时按已开启处理，避免误报） */
  var overlayGranted = true;

  /* ---- 选区记忆：把蓝/红（以及可选的期号、倒计时）归一化矩形存进 settings.regions，重启后仍沿用 ---- */
  function savedRegions() {
    var r = Store.state.settings.regions;
    if (!r || !r.blue || !r.red) return null;
    function ok(v) {
      return v && isFinite(v.x) && isFinite(v.y) && isFinite(v.w) && isFinite(v.h) && v.w > 0 && v.h > 0;
    }
    if (!ok(r.blue) || !ok(r.red)) return null;
    var out = { blue: r.blue, red: r.red };
    if (r.issue && ok(r.issue)) out.issue = r.issue;
    if (r.countdown && ok(r.countdown)) out.countdown = r.countdown;
    return out;
  }
  function rememberRegions(pair) {
    if (!pair) { Store.state.settings.regions = null; }
    else {
      var rec = {
        blue: { x: pair.blue.x, y: pair.blue.y, w: pair.blue.w, h: pair.blue.h },
        red:  { x: pair.red.x,  y: pair.red.y,  w: pair.red.w,  h: pair.red.h }
      };
      if (pair.issue && pair.issue.w > 0 && pair.issue.h > 0) {
        rec.issue = { x: pair.issue.x, y: pair.issue.y, w: pair.issue.w, h: pair.issue.h };
      }
      if (pair.countdown && pair.countdown.w > 0 && pair.countdown.h > 0) {
        rec.countdown = { x: pair.countdown.x, y: pair.countdown.y, w: pair.countdown.w, h: pair.countdown.h };
      }
      Store.state.settings.regions = rec;
    }
    Store.save();
    renderRegionSetting();
  }
  function regionPairText(pair) {
    function fmt(r) { return 'x' + r.x.toFixed(2) + ' y' + r.y.toFixed(2) + ' ' + r.w.toFixed(2) + '×' + r.h.toFixed(2); }
    if (!pair) return '';
    var s = '蓝 ' + fmt(pair.blue) + ' · 红 ' + fmt(pair.red);
    if (pair.issue) s += ' · 期号 ' + fmt(pair.issue);
    if (pair.countdown) s += ' · 倒计时 ' + fmt(pair.countdown);
    return s;
  }
  /** 把选区装进诊断镜像，让「开始」和状态栏立刻可用 */
  function applyRegions(pair) {
    if (!pair) return;
    Capture.setRegion(pair.blue);       // 复用现有 region 存储，保证 Engine/UI 一致
    nativeDiag.hasRegion = true;
    nativeDiag.region = pair.blue;
    nativeDiag.regions = pair;
    nativeDiag.issueEnabled = !!(pair.issue && pair.issue.w > 0 && pair.issue.h > 0);
    nativeDiag.countdownEnabled = !!(pair.countdown && pair.countdown.w > 0 && pair.countdown.h > 0);
    nativeDiag.countdownSec = null;
    nativeDiag.capturePhase = nativeDiag.countdownEnabled ? 'countdown' : null;
    nativeDiag.cdRetryStreak = 0;
    var fcell = $('frameIssueCell');
    if (fcell) fcell.hidden = !nativeDiag.issueEnabled;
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

  /* 抓帧实拍：期号格直接显示识别数字，蓝/红格显示选区截图，同一行三列并排（期号未启用时隐藏其格子） */
  function parseIssueNum(caption, num) {
    if (typeof num === 'number' && num > 0) return num;
    var m = typeof caption === 'string' && caption.match(/期号\s*(\d{2,8})/);
    return m ? parseInt(m[1], 10) : null;
  }
  /* 蓝/红格表头已经有粗体「蓝」「红」，原生回传的标注又带「蓝：」「红：」或「蓝 6 · …」
     前缀，原样显示会重复成「蓝 蓝：倒计时中」。展示前统一剥掉开头的颜色标签（只剥一次）。 */
  function stripSideLabel(text) {
    return String(text || '').replace(/^\s*(?:蓝|红)(?:[：:]\s*|\s+)/, '');
  }
  /** 从原生 caption（如「蓝 6 · 单字直读+字形一致 三次结果 6/6/6」）里取出识别出的数字；
      倒计时阶段的「蓝：倒计时中」、失败帧「蓝：三次结果 ?/?/? · 需复核」等无数字 → null */
  function parseSideDigit(text) {
    var s = stripSideLabel(text);
    var m = s.match(/^\s*([0-9])(?:\s|$|[·：:，,])/);
    return m ? m[1] : null;
  }
  /** 把原生回传的蓝/红值规整成 0-9 的字符串，无效值返回 null */
  function normSideDigit(v) {
    if (typeof v === 'number' && v >= 0 && v <= 9 && Math.floor(v) === v) return String(v);
    if (typeof v === 'string' && /^[0-9]$/.test(v.trim())) return v.trim();
    return null;
  }
  /** 蓝/红格表头统一写数字（v1.82：不再显示「倒计时中」等过程文案；无数字时用占位「—」） */
  function setSideNote(id, digit) {
    var el = $(id);
    if (!el) return;
    var has = digit !== null && digit !== undefined && digit !== '';
    el.textContent = has ? String(digit) : '—';
    el.classList.toggle('side-num', has);
  }
  function renderFramePreview(blueUrl, redUrl, blueCaption, redCaption, issueUrl, issueCaption, issueNumber, savedIssue) {
    var issueCell = $('frameIssueCell');
    var issueEnabled = !!(nativeDiag.issueEnabled || issueUrl || issueCaption);
    if (issueCell) issueCell.hidden = !issueEnabled;
    var pairs = [
      ['frameBlueImg', 'frameBlueEmpty', 'frameBlueNote', blueUrl, blueCaption],
      ['frameRedImg', 'frameRedEmpty', 'frameRedNote', redUrl, redCaption]
    ];
    pairs.forEach(function (p, idx) {
      var img = $(p[0]), empty = $(p[1]), note = $(p[2]);
      // 互斥切换：有新图 → 显示图、隐藏占位；没有新图 → 隐藏旧图（绝不残留叠加）、
      // 只有「未开始采集」才显示占位文字，采集中没有图时保持格子稳定不塌缩。
      if (img) {
        if (p[3]) { img.src = p[3]; img.hidden = false; }
        else img.hidden = true;
      }
      if (empty) empty.hidden = !!(p[3] || nativeDiag.running);
      // v1.82：蓝/红格表头直接显示识别出来的数字，不再显示「倒计时中」；
      // 倒计时读秒阶段原生只回「倒计时中」（无数字），沿用上一期识别/写入的数字。
      var digit = parseSideDigit(p[4]);
      if (digit !== null) {
        if (idx === 0) nativeDiag.lastBlue = digit; else nativeDiag.lastRed = digit;
      }
      var sideDigit = idx === 0 ? nativeDiag.lastBlue : nativeDiag.lastRed;
      if (note) {
        note.textContent = stripSideLabel(p[4]);
        note.classList.remove('side-num');
        // 只显示数字：本帧识别出的 → 缓存的上一次识别/写入数字 → 都没有时用「—」占位；
        // 「倒计时中」这类过程文案一律不出现在表头
        if (digit !== null) {
          note.textContent = digit;
          note.classList.add('side-num');
        } else if (sideDigit !== null && sideDigit !== undefined) {
          note.textContent = String(sideDigit);
          note.classList.add('side-num');
        } else {
          note.textContent = '—';
        }
      }
    });
    // 期号格：采集前「等待抓帧」，采集中显示本帧识别出的数字；倒计时读秒、单帧未读出
    // 等暂无新期号的阶段，保留上一帧识别/已写入数字（不切回 10px 小字「等待抓帧」，
    // 避免格子塌缩变形）。recogIssue 只在采集期间被赋值，重置时已显式清空，
    // 所以这里直接沿用它即可区分「从未采集」与「采集间隙」。
    var num = issueEnabled ? parseIssueNum(issueCaption, issueNumber) : null;
    var saved = (typeof savedIssue === 'number' && savedIssue > 0) ? savedIssue : null;
    if (num !== null) nativeDiag.recogIssue = num;
    if (saved !== null) nativeDiag.savedIssue = saved;
    // v2.36：期号已经抓帧识别但没读出时，不能再显示成「等待抓帧」——
    // 区分三种无数字状态：本帧未读出（明确失败）/ 倒计时等待新一期 / 从未采集
    var issueUnread = !!(issueEnabled && /未读出|矛盾|裁剪失败|识别异常/.test(String(issueCaption || '')));
    var issueWaitingNew = !!(issueCaption && issueCaption.indexOf('等待新一期') >= 0);
    if (num !== null) nativeDiag.issueUnread = false;
    else if (issueUnread) nativeDiag.issueUnread = true;
    else if (issueWaitingNew) nativeDiag.issueUnread = false;
    var numEl = $('frameIssueNum');
    if (numEl) {
      var shown = num || nativeDiag.recogIssue || saved;
      var emptyText = issueUnread ? '未读出' : (issueWaitingNew ? '等待新一期' : '等待抓帧');
      numEl.textContent = shown ? String(shown) : emptyText;
      numEl.classList.toggle('waiting', !shown);
    }
    var noteEl = $('frameIssueNote');
    if (noteEl) {
      var noteText;
      if (num) {
        if (nativeDiag.dupIssue === num) noteText = '已存在';
        else noteText = (saved === num || nativeDiag.lastIssue === '期 ' + num) ? '已写入' : '识别中';
      } else if (issueCaption && issueCaption.indexOf('未启用') >= 0) {
        noteText = '未启用选区';
      } else if (issueCaption && issueCaption.indexOf('等待新一期') >= 0) {
        // v1.82：倒计时读秒阶段不再写「倒计时中」，直接沿用上一期识别/已写入的期号状态
        var prevIssue = nativeDiag.recogIssue || saved;
        if (prevIssue) {
          if (nativeDiag.dupIssue === prevIssue) noteText = '已存在';
          else if (saved === prevIssue || nativeDiag.lastIssue === '期 ' + prevIssue) noteText = '已写入';
          else if (nativeDiag.recogIssue === prevIssue) noteText = '识别中';
          else noteText = '上一期 ' + prevIssue;
        } else noteText = '等待新一期…';
      } else if (nativeDiag.recogIssue || saved) {
        noteText = '上一期 ' + (nativeDiag.recogIssue || saved);
      } else if (issueUnread) {
        noteText = '本帧未读出 · 需复核';
      } else if (issueWaitingNew) {
        noteText = '等待新一期…';
      } else {
        noteText = '等待抓帧…';
      }
      noteEl.textContent = noteText;
    }
    // v2.04：识别帧的三张实拍与识别依据缓存为纠错证据底料；
    // 倒计时读秒帧不覆盖已识别帧，避免点「一键纠正」拿到的是无数字的倒计时画面。
    if (!isCountdownCaption(blueCaption) && !isCountdownCaption(redCaption) &&
        !isCountdownCaption(issueCaption) &&
        (blueUrl || redUrl || issueUrl || blueCaption || redCaption)) {
      var fe = nativeDiag.frameEvidence || {};
      var frameAt = Date.now();
      // 与上一帧间隔超过 45 秒视为新一轮，避免图片与数字错配
      if (!fe.frameAt || frameAt - fe.frameAt > 45000) fe = { recognized: null, recordId: '' };
      fe.images = { issue: issueUrl || '', blue: blueUrl || '', red: redUrl || '' };
      fe.captions = { issue: issueCaption || '', blue: blueCaption || '', red: redCaption || '' };
      fe.issueNumber = (typeof issueNumber === 'number' && issueNumber > 0) ? issueNumber : null;
      fe.savedIssue = (typeof savedIssue === 'number' && savedIssue > 0) ? savedIssue : null;
      fe.frameAt = frameAt;
      nativeDiag.frameEvidence = fe;
      // v2.21：帧进历史缓存；若 onData 刚写入过 pendingSave（同帧先 onData 后 previewPair），
      // 把入库信息绑到这一帧上，「识别值 ↔ 实拍/依据」从此配对，后续帧不再混淆。
      var entry = {
        frameAt: frameAt,
        issueNumber: fe.issueNumber,
        images: fe.images,
        captions: fe.captions,
        saved: null
      };
      if (nativeDiag.pendingSave && frameAt - nativeDiag.pendingSave.at < 8000) {
        entry.saved = nativeDiag.pendingSave;
        nativeDiag.pendingSave = null;
      } else {
        nativeDiag.pendingSave = null;
      }
      nativeDiag.frameHistory.push(entry);
      if (nativeDiag.frameHistory.length > 6) nativeDiag.frameHistory.shift();
    }
    updateCorrectButton();
    nativeDiag.regionImage = blueUrl || redUrl || null;
    renderCapture(nativeDiag);
  }
  function isCountdownCaption(text) {
    return /倒计时中|等待新一期|未启用/.test(String(text || ''));
  }
  function resetFramePreview() {
    ['frameBlueImg', 'frameRedImg'].forEach(function (id) {
      var img = $(id);
      if (img) { img.hidden = true; img.removeAttribute('src'); }
    });
    ['frameBlueEmpty', 'frameRedEmpty'].forEach(function (id) {
      var el = $(id); if (el) el.hidden = false;
    });
    ['frameIssueNote', 'frameBlueNote', 'frameRedNote'].forEach(function (id) {
      var el = $(id); if (el) el.textContent = '等待抓帧…';
    });
    ['frameBlueNote', 'frameRedNote'].forEach(function (id) {
      var el = $(id); if (el) el.classList.remove('side-num');
    });
    nativeDiag.recogIssue = null;
    nativeDiag.dupIssue = null;
    nativeDiag.issueUnread = false;
    nativeDiag.lastBlue = null; nativeDiag.lastRed = null;
    nativeDiag.frameEvidence = null;
    nativeDiag.frameHistory = []; nativeDiag.pendingSave = null;
    updateCorrectButton();
    var numEl = $('frameIssueNum');
    if (numEl) { numEl.textContent = '等待抓帧'; numEl.classList.add('waiting'); }
    var cell = $('frameIssueCell');
    if (cell) cell.hidden = !nativeDiag.issueEnabled;
    renderCapture(nativeDiag);
  }
  /**
   * 采集被系统停止 / 链路失效时的统一收尾：复位界面状态、写日志、提示重新授权。
   * 只在「确实处于采集中」时执行一次，避免 stop 事件重复提示。
   */
  function handleCaptureStopped(text, detail) {
    if (!nativeDiag.running && !Native.isCapturing()) return;
    nativeDiag.running = false;
    nativeDiag.lastEventAt = 0;
    nativeDiag.countdownSec = null;
    nativeDiag.capturePhase = null;
    nativeDiag.cdRetryStreak = 0;
    Native.setCapturing(false);
    var t = text || '屏幕采集已停止';
    nativePushTimeline('fail', t, detail || '');
    Store.log(t + (detail ? ' · ' + detail : ''));
    renderStatus(); renderCapture(nativeDiag); renderLog();
    toast(t + (detail ? '，' + detail : '，请重新点「开始」授权'), 5200);
  }

  /* ---------------- v2.04：抓帧一键纠正 + 识别错误证据留存 ----------------
   * 识别错误时把「三格实拍 + 原生识别依据 + 识别值 vs 正确值 + 版本/时间/时间线」
   * 打包成自包含证据，用户导出/转发给开发者即可还原现场、修复识别 bug。
   */
  var CE = global.CorrectionEvidence;
  var correctState = { blue: null, red: null, issue: '', evidence: null };
  var currentEvidence = null;      // 证据详情弹层当前查看的证据

  /** v2.21：挑证据帧 —— ① 与入库帧绑定的条目（识别值与实拍绝对同帧）→
   *  ② 期号与识别结果一致的最近帧 → ③ 都没有时退回最新帧（并标记期号不一致） */
  function pickEvidenceFrame(issueNo) {
    var hist = nativeDiag.frameHistory || [];
    for (var i = hist.length - 1; i >= 0; i--) {
      if (hist[i] && hist[i].saved) return { entry: hist[i], matched: true };
    }
    if (issueNo > 0) {
      for (var j = hist.length - 1; j >= 0; j--) {
        if (hist[j] && hist[j].issueNumber === issueNo) return { entry: hist[j], matched: true };
      }
    }
    return { entry: null, matched: false };
  }

  function currentFrameEvidence() {
    var fe = nativeDiag.frameEvidence || {};
    var pick = pickEvidenceFrame(0);
    var entry = pick.entry;
    // 识别值优先取「入库帧」条目里绑定的那份（onData 可能在首帧实拍之前到达，
    // fe.recognized 会缺；pendingSave 一定带全），其次才是 fe.recognized / 表头缓存
    var rec = (entry && entry.saved && entry.saved.recognized) || fe.recognized || null;
    var issueNum = (rec && rec.issue) || nativeDiag.recogIssue || nativeDiag.savedIssue || '';
    var blue = (rec && rec.blue !== undefined && rec.blue !== null) ? rec.blue : nativeDiag.lastBlue;
    var red = (rec && rec.red !== undefined && rec.red !== null) ? rec.red : nativeDiag.lastRed;
    blue = (blue === null || blue === undefined || blue === '') ? null : Number(blue);
    red = (red === null || red === undefined || red === '') ? null : Number(red);
    var recIssueNo = parseInt(String(issueNum || '').replace(/[^\d]/g, ''), 10);
    if (!(recIssueNo > 0)) recIssueNo = 0;
    if (!entry || (!entry.saved && recIssueNo > 0 && entry.issueNumber !== recIssueNo)) {
      // 绑定帧不存在或期号对不上时，按识别结果期号重新选帧（① saved → ② 期号一致 → ③ 最新）
      var repick = pickEvidenceFrame(recIssueNo);
      if (repick.entry) { entry = repick.entry; pick = repick; }
    }
    var frameIssue = entry ? entry.issueNumber : (fe.issueNumber || null);
    // 实拍帧期号与识别结果期号都能读出来且不一致 → 明确标记，证据里要提示
    var frameMatched = pick.matched ||
      !!(frameIssue > 0 && recIssueNo > 0 && frameIssue === recIssueNo);
    return {
      recognized: { issue: String(issueNum || ''), blue: blue, red: red },
      images: entry ? entry.images : (fe.images || { issue: '', blue: '', red: '' }),
      captions: entry ? entry.captions : (fe.captions || { issue: '', blue: '', red: '' }),
      recordId: (entry && entry.saved && entry.saved.recordId) || fe.recordId || '',
      frameTime: (entry && entry.saved && entry.saved.frameTime) || fe.frameTime || (fe.frameAt || 0),
      recordTime: (entry && entry.saved && entry.saved.recordTime) || fe.recordTime || 0,
      frameIssue: frameIssue > 0 ? frameIssue : null,
      frameIssueMatched: frameMatched,
      source: 'screen'
    };
  }

  function updateCorrectButton() {
    var btn = $('btnCorrectFrame');
    if (!btn) return;
    var ev = currentFrameEvidence();
    var has = ev.recognized.blue !== null && ev.recognized.blue !== undefined ||
      ev.recognized.red !== null && ev.recognized.red !== undefined ||
      !!(ev.images.blue || ev.images.red || ev.images.issue);
    btn.disabled = !has;
  }

  function renderDigitPickers() {
    ['correctBluePick', 'correctRedPick'].forEach(function (id) {
      var box = $(id);
      if (!box) return;
      var side = id === 'correctBluePick' ? 'blue' : 'red';
      var html = '';
      for (var i = 0; i <= 9; i++) {
        html += '<button type="button" data-side="' + side + '" data-digit="' + i + '"' +
          (String(correctState[side]) === String(i) ? ' class="active"' : '') + '>' + i + '</button>';
      }
      box.innerHTML = html;
    });
  }

  /** v2.21：实拍帧期号与识别结果期号不一致时的警示文案（null = 一致或无法判断） */
  function frameMismatchWarning(ev) {
    if (!ev) return null;
    var recNo = parseInt(String((ev.recognized && ev.recognized.issue) || '').replace(/[^\d]/g, ''), 10);
    if (!(recNo > 0)) return null;
    if (ev.frameIssueMatched) return null;
    if (!(ev.frameIssue > 0)) return null;
    if (ev.frameIssue === recNo) return null;
    return '注意：抓帧实拍显示的是期号 ' + ev.frameIssue +
      ' 的画面（可能已滚动到历史行），与本期记录期号 ' + recNo +
      ' 不一致，实拍图与识别依据可能不是本期的。已自动改用与期号 ' + recNo +
      ' 匹配的帧；若仍不一致，请以本期记录为准核对。';
  }

  function renderEvidenceGrid(images, captions, recognized, warn) {
    var grid = $('correctEvidenceGrid');
    if (grid) {
      var items = [
        ['issue', '期号实拍', images.issue],
        ['blue', '蓝区实拍', images.blue],
        ['red', '红区实拍', images.red]
      ];
      grid.innerHTML = items.map(function (it) {
        return '<div class="correct-ev-grid-item"><span class="lab">' + it[1] + '</span>' +
          '<div class="pic">' + (it[2]
            ? '<img src="' + it[2] + '" alt="' + it[1] + '">'
            : '<span class="none">无实拍图</span>') + '</div></div>';
      }).join('');
    }
    var capBox = $('correctCaptions');
    if (capBox) {
      var lines = [];
      if (warn) lines.push(['', '<div class="cap-line cap-warn">' + escapeHtml(warn) + '</div>']);
      ['issue', 'blue', 'red'].forEach(function (k) {
        if (captions[k]) lines.push([k, captions[k]]);
      });
      lines = lines.filter(function (x) { return !!x[1]; }).map(function (x) {
        return x[0] === ''
          ? x[1]
          : '<div class="cap-line"><b>' + (x[0] === 'issue' ? '期号' : x[0] === 'blue' ? '蓝' : '红') + '依据：</b>' + escapeHtml(x[1]) + '</div>';
      });
      capBox.innerHTML = lines.length
        ? lines.join('')
        : '<div class="cap-line">本次抓帧未回传识别依据（可在原生实拍三格旁核对）</div>';
    }
    var recBox = $('correctRecognized');
    if (recBox) {
      recBox.innerHTML = '识别为：<b>期 ' + escapeHtml(recognized.issue || '?') +
        ' · 蓝 ' + (recognized.blue === null || recognized.blue === undefined ? '?' : recognized.blue) +
        ' · 红 ' + (recognized.red === null || recognized.red === undefined ? '?' : recognized.red) + '</b>' +
        '（请选对正确的蓝 / 红数字，期号不对也可直接改）';
    }
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function closeCorrectDialog() {
    var ov = $('correctOverlay');
    if (ov) ov.hidden = true;
    BackNav.remove('correct');
  }

  function openCorrectDialog() {
    var ev = currentFrameEvidence();
    if (!CE) { toast('纠错证据模块未加载'); return; }
    var hasAny = ev.recognized.blue !== null || ev.recognized.red !== null ||
      !!(ev.images.blue || ev.images.red || ev.images.issue);
    if (!hasAny) { toast('还没有可纠正的抓帧，先开始采集并识别一期'); return; }
    correctState.evidence = ev;
    correctState.issue = ev.recognized.issue || '';
    correctState.blue = ev.recognized.blue === null || ev.recognized.blue === undefined ? 0 : Number(ev.recognized.blue);
    correctState.red = ev.recognized.red === null || ev.recognized.red === undefined ? 0 : Number(ev.recognized.red);
    renderEvidenceGrid(ev.images, ev.captions, ev.recognized, frameMismatchWarning(ev));
    renderDigitPickers();
    if ($('correctIssue')) $('correctIssue').value = correctState.issue;
    if ($('correctNote')) $('correctNote').value = '';
    var ov = $('correctOverlay');
    if (ov) ov.hidden = false;
    BackNav.push('correct', closeCorrectDialog);
  }

  /** 找到本帧对应的历史记录：优先本帧入库 id → 最近 2 期同号 → 最新一条 */
  function findRecordForCorrection(ev) {
    var recs = Store.state.records || [];
    if (!recs.length) return null;
    if (ev.recordId) {
      for (var i = 0; i < recs.length; i++) if (recs[i] && recs[i].id === ev.recordId) return recs[i];
    }
    var issueNo = parseInt(String(ev.recognized.issue || '').replace(/[^\d]/g, ''), 10);
    if (issueNo > 0) {
      var start = Math.max(0, recs.length - 2);
      for (var j = recs.length - 1; j >= start; j--) {
        if (recs[j] && Store.issueNumber(recs[j].issue) === issueNo) return recs[j];
      }
    }
    return recs[recs.length - 1];
  }

  function saveCorrection() {
    if (!correctState.evidence || !CE) return;
    var issueRaw = ($('correctIssue') && $('correctIssue').value || '').trim();
    var issueNo = issueRaw ? parseInt(issueRaw.replace(/[^\d]/g, ''), 10) : NaN;
    var issueText = issueNo > 0 ? ('期 ' + issueNo) : '';
    var blue = correctState.blue, red = correctState.red;
    if (!(blue >= 0 && blue <= 9 && red >= 0 && red <= 9)) { toast('请选择正确的蓝 / 红数字（0–9）'); return; }
    if (issueRaw && !(issueNo > 0)) { toast('期号格式不正确'); return; }
    var note = ($('correctNote') && $('correctNote').value || '').trim();
    var evIn = correctState.evidence;
    var rec = findRecordForCorrection(evIn);
    var before = rec ? { issue: rec.issue, red: rec.red, blue: rec.blue } : null;

    if (rec) {
      rec.red = red;
      rec.blue = blue;
      rec.result = Stats.judge(red, blue);
      if (issueText) rec.issue = issueText;
      Store.syncNextIssue();
      Store.save();
    }
    Store.log('识别纠错：' + (before ? ('期 ' + (before.issue || '?') + ' 蓝' + before.blue + '红' + before.red) : '无对应记录') +
      ' → ' + (issueText || '期 ?') + ' 蓝' + blue + '红' + red + ' · 已留存原图与识别依据');

    CE.buildEvidence({
      appVersion: APP_VERSION,
      recognized: evIn.recognized,
      corrected: { issue: issueNo > 0 ? issueNo : '', blue: blue, red: red },
      images: evIn.images,
      captions: evIn.captions,
      note: note,
      recordId: rec ? rec.id : '',
      frameTime: evIn.frameTime,
      recordTime: rec ? rec.time : 0,
      frameIssue: evIn.frameIssue || null,
      frameIssueMatched: !!evIn.frameIssueMatched,
      timeline: nativeDiag.timeline,
      region: nativeDiag.region || '',
      source: 'screen'
    }, function (evidence) {
      var res = CE.addEvidence(evidence);
      var ovc = $('correctOverlay');
      if (ovc) ovc.hidden = true;
      renderAll(); renderHistory(); renderCapture(nativeDiag); updateCorrectButton(); updateEvidenceBadge();
      if (!res.ok) {
        // 证据没存下来：留在纠错弹层外单独提示，不进入「已留存」的详情，避免误导
        BackNav.remove('correct');
        toast('数字已纠正，但证据保存失败：' + res.error + '（可重试或先导出备份）', 5200);
        return;
      }
      // 先压入详情再摘掉纠错层，避免返回栈瞬间清空触发 history.back() 竞态
      openEvidenceDetail(evidence.id);
      BackNav.remove('correct');
      // 收起提示，避免盖住详情底部的下载 / 删除按钮
      if ($('toast')) {
        clearTimeout(toastTimer);
        $('toast').classList.remove('show');
      }
      if (!rec && $('evidenceDetailSub')) {
        $('evidenceDetailSub').textContent = '本机没有对应记录，仅留存证据；可下载证据包发给开发者定位识别 bug';
      }
    });
  }

  function updateEvidenceBadge() {
    var badge = $('evidenceBadge');
    if (badge) badge.textContent = (CE ? CE.loadEvidence().length : 0) + ' 条';
  }

  function closeEvidenceList() {
    var ov = $('evidenceOverlay');
    if (ov) ov.hidden = true;
    BackNav.remove('evidence-list');
  }

  function openEvidenceList() {
    if (!CE) return;
    renderEvidenceList();
    var ov = $('evidenceOverlay');
    if (ov) ov.hidden = false;
    BackNav.push('evidence-list', closeEvidenceList);
  }

  function renderEvidenceList() {
    var box = $('evidenceList');
    if (!box) return;
    var list = CE.loadEvidence();
    var sub = $('evidenceSub');
    if (sub) sub.textContent = list.length
      ? ('共 ' + list.length + ' 条 · 点任意一条查看原图、识别依据并导出证据包')
      : '暂无纠错证据。发现识别错误时，在首页「抓帧实拍」旁点「本期不准？一键纠正」';
    if (!list.length) {
      box.innerHTML = '<div class="evidence-empty">还没有留存的纠错证据<br>识别错误时点「本期不准？一键纠正」，原图与识别依据会自动保存在这里</div>';
      return;
    }
    box.innerHTML = list.map(function (ev) {
      var imgs = ['issue', 'blue', 'red'].filter(function (k) { return !!(ev.images && ev.images[k]); }).length;
      return '<button class="evidence-item" type="button" data-evidence-id="' + escapeHtml(ev.id) + '">' +
        '<div class="evidence-item-main">' +
        '<div class="evidence-item-title">期 ' + escapeHtml(ev.corrected && ev.corrected.issue || ev.recognized && ev.recognized.issue || '?') +
        ' · 蓝 ' + (ev.corrected ? ev.corrected.blue : '?') + ' / 红 ' + (ev.corrected ? ev.corrected.red : '?') + '</div>' +
        '<div class="evidence-item-diff">' + escapeHtml((ev.diffs || []).join('；') || '无差异') + '</div>' +
        '<div class="evidence-item-meta">' + escapeHtml(ev.createdText || '') + ' · v' + escapeHtml(ev.appVersion || '?') +
        ' · ' + imgs + '/3 张原图' + '</div>' +
        '</div><span class="evidence-item-arrow">›</span></button>';
    }).join('');
  }

  function closeEvidenceDetail() {
    var ov = $('evidenceDetailOverlay');
    if (ov) ov.hidden = true;
    BackNav.remove('evidence-detail');
    currentEvidence = null;
  }

  function openEvidenceDetail(id) {
    if (!CE) return;
    var ev = CE.getEvidence(id);
    if (!ev) { toast('证据不存在或已删除'); return; }
    currentEvidence = ev;
    if ($('evidenceDetailSub')) $('evidenceDetailSub').textContent = 'JSON 含三格原图与识别依据，直接发给开发者即可还原现场';
    var body = $('evidenceDetailBody');
    if (body) {
      var grid = '<div class="correct-evidence-grid">' +
        [['issue', '期号实拍', ev.images && ev.images.issue],
         ['blue', '蓝区实拍', ev.images && ev.images.blue],
         ['red', '红区实拍', ev.images && ev.images.red]].map(function (it) {
          return '<div class="correct-ev-grid-item"><span class="lab">' + it[1] + '</span>' +
            '<div class="pic">' + (it[2] ? '<img src="' + it[2] + '" alt="' + it[1] + '">' : '<span class="none">无实拍图</span>') +
            '</div></div>';
        }).join('') + '</div>';
      var caps = ['issue', 'blue', 'red'].filter(function (k) { return ev.captions && ev.captions[k]; }).map(function (k) {
        return '<div class="cap-line"><b>' + (k === 'issue' ? '期号' : k === 'blue' ? '蓝' : '红') + '依据：</b>' +
          escapeHtml(ev.captions[k]) + '</div>';
      }).join('');
      var warn = frameMismatchWarning(ev);
      body.innerHTML = grid +
        (warn ? '<div class="cap-line cap-warn" style="margin-top:8px">' + escapeHtml(warn) + '</div>' : '') +
        '<div class="correct-captions">' + (caps || '<div class="cap-line">无识别依据文本</div>') + '</div>' +
        '<div class="evidence-detail-summary">' + escapeHtml(CE.buildEvidenceSummary(ev)) + '</div>';
    }
    var ov = $('evidenceDetailOverlay');
    if (ov) ov.hidden = false;
    BackNav.push('evidence-detail', closeEvidenceDetail);
  }

  function downloadEvidenceJson() {
    if (!currentEvidence || !CE) return;
    var json = CE.buildEvidenceJson(currentEvidence);
    var name = currentEvidence.fileName || ('识别证据_' + currentEvidence.id + '.json');
    return Native.exportFile(json, name, 'application/json').then(function () {
      Store.log('下载识别纠错证据包：' + name);
      toast('证据包已保存，把该文件发给我即可定位识别 bug', 3200);
    }).catch(function (e) {
      toast('保存证据包失败：' + ((e && e.message) || e), 3200);
    });
  }

  function downloadEvidenceImage() {
    if (!currentEvidence || !CE) return;
    toast('正在生成证据图…', 1400);
    CE.buildEvidenceImage(currentEvidence, function (dataUrl) {
      if (!dataUrl) { toast('证据图生成失败，请改用「下载证据包」'); return; }
      var b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
      var name = (currentEvidence.fileName || ('识别证据_' + currentEvidence.id + '.json')).replace(/\.json$/i, '') + '.png';
      Native.exportFile(b64, name, 'image/png', { base64: true }).then(function () {
        Store.log('下载识别纠错证据图：' + name);
        toast('证据图已保存', 2200);
      }).catch(function (e) {
        toast('保存证据图失败：' + ((e && e.message) || e), 3200);
      });
    });
  }

  function deleteCurrentEvidence() {
    if (!currentEvidence || !CE) return;
    var id = currentEvidence.id;
    CE.removeEvidence(id);
    renderEvidenceList(); updateEvidenceBadge();
    // 先压入列表再摘掉详情，保持返回栈非空（避免 history.back() 退到空白页）
    openEvidenceList();
    closeEvidenceDetail();
    toast('已删除该条证据');
  }

  if (Native) {
    Native.init({
      onEvent: function (type, text, detail) {
        // 系统停止了投影会话（锁屏 / 其他录屏抢占 / 系统回收）：复位为未采集并引导重新授权
        if (type === 'stop') {
          handleCaptureStopped(text, detail);
          return;
        }
        nativeDiag.running = Native.isCapturing();
        nativeDiag.lastEventAt = Date.now();
        if (type === 'frame') nativeDiag.frames++;
        else if (type === 'fail') {
          nativeDiag.frames++; nativeDiag.failed++;
          if (detail && /期号|需复核/.test(detail)) nativeDiag.issueReview++;
          // 原生连续多帧抓不到画面 / 识别不出数字时主动上报一次：让用户看见链路已失效
          if (text && text.indexOf('连续') >= 0) {
            nativePushTimeline('fail', text, detail || '');
            Store.log(text + (detail ? ' · ' + detail : ''));
            toast(text + (detail ? '（' + detail + '）' : ''), 4600);
          }
        }
        else if (type === 'ok') {
          nativeDiag.frames++; nativeDiag.recognized++; nativeDiag.baselineReady = true; nativeDiag.baselineHash = '基准已建立';
          nativePushTimeline('ok', text, detail);
        }
        nativeDiag.intervalMs = (parseInt(Store.state.settings.captureInterval, 10) || 10) * 1000;
        renderCapture(nativeDiag);
        renderLog();
      },
      onData: function (red, blue, time, issue) {
        // 原生侧每帧识别成功都会回传；同一期号是否重复由 Engine.pushRecord 在保存前判断
        //（期号已存在则不再新增记录，返回 null，只在首次重复时记一条操作日志）
        nativeDiag.lastEventAt = Date.now();
        var issueText = issue ? String(issue) : '';
        var num = null;
        if (issueText) {
          num = global.IssueTrack && global.IssueTrack.normalizeIssue
            ? global.IssueTrack.normalizeIssue(issueText) : null;
          nativeDiag.issueEnabled = true;
          nativeDiag.lastIssue = '期 ' + (num !== null ? num : issueText.replace(/[^0-9]/g, ''));
        }
        nativeDiag.lastIssueFrame = { time: time || Date.now(), issue: issueText || null, blue: blue, red: red };
        // v1.82：缓存本期识别/写入的蓝、红数字，倒计时读秒阶段表头直接显示这两个数字
        var bv = normSideDigit(blue), rv = normSideDigit(red);
        if (bv !== null) nativeDiag.lastBlue = bv;
        if (rv !== null) nativeDiag.lastRed = rv;
        if (nativeDiag.running) {
          if (bv !== null) setSideNote('frameBlueNote', nativeDiag.lastBlue);
          if (rv !== null) setSideNote('frameRedNote', nativeDiag.lastRed);
        }
        var savedRec = Engine.pushRecord({
          red: red, blue: blue, time: time || Date.now(),
          issue: issueText || null,
          source: 'screen',
          note: issueText ? ('系统选区 · 离线识别 · ' + issueText) : '系统选区 · 离线识别（期号未读出）'
        });
        // v2.04：把本帧识别数字与入库 id 关联到实拍证据，供「一键纠正」改对记录并留证
        if (nativeDiag.frameEvidence) {
          var fe = nativeDiag.frameEvidence;
          fe.recognized = {
            issue: num !== null ? num : (issueText ? issueText.replace(/[^0-9]/g, '') : ''),
            blue: bv, red: rv
          };
          fe.recordId = (savedRec && savedRec.id) || fe.recordId || '';
          fe.frameTime = time || Date.now();
          fe.recordTime = savedRec ? savedRec.time : 0;
        }
        // v2.21：入库信息先挂 pendingSave，由同一帧稍后到达的 previewPair 绑定成
        // 「入库帧」条目（原生同帧回调顺序固定为 onData → previewPair）。
        // 之后哪怕画面滚到别的行、期号变了，证据也会用入库帧自己的实拍与依据。
        nativeDiag.pendingSave = {
          at: Date.now(),
          recognized: {
            issue: num !== null ? num : (issueText ? issueText.replace(/[^0-9]/g, '') : ''),
            blue: bv, red: rv
          },
          recordId: (savedRec && savedRec.id) || '',
          frameTime: time || Date.now(),
          recordTime: savedRec ? savedRec.time : 0
        };
        updateCorrectButton();
        if (issueText) {
          if (savedRec) {
            if (num !== null) nativeDiag.savedIssue = num;
            nativeDiag.dupIssue = null;
            nativeDiag.issueSaves++;
            if (num !== null && nativeDiag.recogIssue === num) {
              var fn = $('frameIssueNote');
              if (fn) fn.textContent = '已写入';
            }
          } else if (num !== null) {
            // 期号已存在：本帧重复，未新增记录（界面上标出「已存在」而不是「已写入」）
            nativeDiag.dupIssue = num;
            nativePushTimeline('ok', '期号 ' + num + ' 已存在 · 未新增',
              '与最近 2 期同号且 5 分钟内，本帧不重复保存（蓝 ' + blue + ' / 红 ' + red + '）');
            var fn2 = $('frameIssueNote');
            if (fn2 && nativeDiag.recogIssue === num) fn2.textContent = '已存在';
          }
        }
        renderCapture(nativeDiag);
      },
      onPreviewPair: function (blueUrl, redUrl, blueCaption, redCaption, issueUrl, issueCaption, issueNumber, savedIssue) {
        renderFramePreview(blueUrl, redUrl, blueCaption, redCaption, issueUrl, issueCaption, issueNumber, savedIssue);
      },
      onCountdown: function (seconds, phase, retryStreak) {
        nativeDiag.countdownEnabled = true;
        nativeDiag.countdownSec = phase === 'countdown' && seconds >= 0 ? seconds : null;
        nativeDiag.capturePhase = phase === 'recognize' ? 'recognize' : 'countdown';
        nativeDiag.cdRetryStreak = retryStreak || 0;
        nativeDiag.lastEventAt = Date.now();
        renderCapture(nativeDiag);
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
    // v1.76：「屏幕采集 / 未采集」控制条已移除，状态只由顶栏按钮的文案与禁用态表达
    $('btnStart').disabled = running;
    $('btnStart').classList.toggle('is-running', running);
    $('btnStop').disabled = !running;
    $('btnStart').title = running ? '采集中' : (Capture.hasRegion() ? '按选区链路采集' : '未选区，使用模拟数据');
    $('headerSub').textContent = running
      ? (isNativeMode ? '采集中 · 系统选区识别' : (Capture.hasRegion() ? '采集中 · 选区识别' : '采集中 · 屏幕采集'))
      : '历史统计 · 趋势追踪';
  }

  /* ---------------- 新数据到来 ---------------- */
  /** 渲染异常只记一次日志，避免每期刷同一条；绝不让它冒泡中断后续流程 */
  var renderErrSeen = {};
  function reportRenderError(where, e) {
    var msg = (e && (e.message || String(e))) || 'unknown';
    var key = where + '|' + msg;
    if (renderErrSeen[key]) return;
    renderErrSeen[key] = 1;
    try { console.warn(where + ' failed', e); } catch (e2) {}
    try {
      Store.log('界面渲染异常 ' + where + '：' + msg + '（已跳过该视图，采集与悬浮窗继续）');
      renderLog();
    } catch (e3) {}
  }

  function handleNewData(rec, meta) {
    if (rec) {
      // v1.86：渲染与「悬浮窗推送」彻底解耦。
      // 之前 pushDesktopForecast 只在 renderForecast 末尾调用，一旦某个视图渲染抛异常
      // （历史表、图表、预测卡任一环），整条调用栈断在这里，数据照常入库但悬浮窗再也不刷新，
      // 表现就是「悬浮窗跑了几期就停在旧数据」。现在各段独立 try/catch，推送单独兜底。
      try { renderAll(); } catch (e) { reportRenderError('renderAll', e); }
      try { renderHistory(); } catch (e) { reportRenderError('renderHistory', e); }
      // 悬浮窗数据兜底：无论上面渲染是否出错，都把最新倾向 / 概率 / 前五期记录推给原生
      try { syncDesktopForecast(); } catch (e) { reportRenderError('syncDesktopForecast', e); }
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
      if (rulesView && rulesView.classList.contains('active')) {
        try { renderPatterns(); } catch (e) { reportRenderError('renderPatterns', e); }
      }
    }
    if (meta) {
      if (meta.error) toast(meta.error, 3200);
      if (meta.stopped) { renderStatus(); }
    }
  }
  Engine.onNewData(handleNewData);
  Engine.onLog(function () { renderLog(); });

  /* ---------------- 返回键 / 全面屏侧滑：统一返回栈 ----------------
   *
   * 面层（弹窗、关于页子页）打开后，系统返回键与全面屏侧滑只该关掉最上面这一层，
   * 而不是把整个 App 退掉。原生侧原本没有任何返回键接管（BridgeActivity 未覆写
   * onBackPressed），所以点开「检查更新」后按返回会直接退出。
   *
   * 两个通道各管一段：
   *   1) Web 自己压一条占位 history 记录 —— 浏览器 / PWA 与 WebView 内置后退
   *      都靠它触发 popstate，全面屏侧滑手势天然生效；
   *   2) 原生 MainActivity 覆写返回键：`WebView.canGoBack()` 是同步 API，正好能
   *      反映「Web 是否压着占位记录」——有记录就 goBack() 让 Web 关掉一层并拦住
   *      不退 App，没有就放行退出。不必用 bridge.eval 反查（它是 Handler.post +
   *      evaluateJavascript，没有同步返回值）。
   *
   * 只压一条占位记录（不是每层一条）：关闭后立刻重新压一条，任一层关闭都只需一次
   * 手势；层全部关掉时把占位记录弹回，避免停在一条空记录上「按一次没反应」。
   */
  var BackNav = (function () {
    var stack = [];      // [{ id, close }]，栈顶是最后打开的那层
    var armed = false;   // 是否已压入占位 history 记录
    var ignore = 0;      // 自己调 history.back() 时，忽略随之而来的 popstate

    function arm() {
      if (armed) return;
      armed = true;
      try { history.pushState({ dmBack: 1 }, ''); }
      catch (e) { armed = false; }
    }

    function disarm() {
      if (!armed) return;
      armed = false;
      ignore++;
      try { history.back(); }
      catch (e) { ignore = Math.max(0, ignore - 1); }
    }

    function settle() {
      if (stack.length) arm(); else disarm();
    }

    function indexOf(id) {
      for (var i = stack.length - 1; i >= 0; i--) if (stack[i].id === id) return i;
      return -1;
    }

    function push(id, closeFn) {
      var i = indexOf(id);
      if (i >= 0) { stack[i].close = closeFn; settle(); return; }
      stack.push({ id: id, close: closeFn });
      settle();
    }

    /** 只摘掉、不动 history：close() 内部自己收尾时用，避免 back/push 交错 */
    function drop(id) {
      var i = indexOf(id);
      if (i >= 0) stack.splice(i, 1);
      return i >= 0;
    }

    function remove(id) {
      drop(id);
      settle();
    }

    function removePrefix(prefix) {
      for (var i = stack.length - 1; i >= 0; i--) {
        if (stack[i].id.indexOf(prefix) === 0) stack.splice(i, 1);
      }
      settle();
    }

    /**
     * 关掉栈顶一层。
     * 返回 true = 这次返回已被消费（关掉了，或这层拒绝关闭如「正在下载」），
     * 返回 false = 栈已空、真的到底了（原生据此才退出 App）。
     */
    function closeTop() {
      if (!stack.length) { settle(); return false; }
      var top = stack[stack.length - 1];
      var ok = true;
      try { ok = top.close() !== false; } catch (e) { ok = true; }
      if (ok !== false) drop(top.id);                  // close 内部一般已摘，幂等
      settle();
      return true;                                     // 已消费这次返回，不退 App
    }

    function onPopState() {
      if (ignore > 0) { ignore--; return; }
      armed = false;            // 这条占位记录已被浏览器弹掉
      if (!stack.length) return;
      closeTop();
    }

    global.addEventListener('popstate', onPopState);

    return {
      push: push, drop: drop, remove: remove, removePrefix: removePrefix,
      closeTop: closeTop, settle: settle,
      count: function () { return stack.length; }
    };
  })();

  /** 原生返回键入口：true=已消费（别退 App）；false=到底了（可退出） */
  global.__dmBackHandle = function () {
    return BackNav.closeTop();
  };
  global.__dmBackCount = function () { return BackNav.count(); };

  /* ---------------- 事件绑定 ---------------- */
  /** 纯渲染：只切视图、跑该页需要的渲染，不碰返回栈 */
  function paintView(name) {
    document.querySelectorAll('.view').forEach(function (v) { v.classList.remove('active'); });
    $('view-' + name).classList.add('active');
    // 关于页是「我的」的子页：底部导航仍高亮「我的」
    var navName = (name === 'about' || name === 'about-features' || name === 'about-changelog')
      ? 'settings' : name;
    document.querySelectorAll('.nav-item').forEach(function (b) {
      b.classList.toggle('active', b.dataset.view === navName);
    });
    if (name === 'history') renderHistory();
    if (name === 'rules') { renderRules(); renderMining(); renderPatterns(); }
    if (name === 'settings') { renderSettings(); refreshDesktopStatus(); renderCaptureDiag(); renderBackupPanel(); }
    if (name === 'about') renderAbout();
    if (name === 'about-changelog') renderChangelog();
    if (name === 'monitor') Chart.draw(Store.state.records);
    try { window.scrollTo(0, 0); } catch (e) {}
    // 通知「火箭返回顶部」模块：视图已切换，按新页重新判定显隐（首页/历史/规律可见，其余隐藏）
    try {
      window.dispatchEvent(new CustomEvent('dm-view-change', { detail: { view: name } }));
    } catch (e) {}
  }

  var ABOUT_PARENT = { 'about': 'settings', 'about-features': 'about', 'about-changelog': 'about' };

  /**
   * 切视图 + 维护返回栈。
   * 关于页的三个页算「下一层」：我的 → 关于 → 功能介绍 / 版本记录，逐层退。
   * 底部导航的四个主视图是「根」，切过去就把关于页的层全清掉。
   * fromBack=true 表示这次是返回键/侧滑触发的（BackNav 已处理过栈），只导航、不再压栈。
   */
  function switchView(name, fromBack) {
    paintView(name);
    if (fromBack) return;
    if (name === 'about-features' || name === 'about-changelog') {
      // 祖先层：push 对同 id 是「更新关闭函数」，不会重复入栈
      BackNav.push('about:about', function () { switchView('settings', true); });
      BackNav.push('about:' + name, function () { switchView('about', true); });
    } else if (name === 'about') {
      BackNav.push('about:about', function () { switchView('settings', true); });
      // 从子页上的返回按钮回到「关于」时，把更深那层摘掉，避免多按一次
      BackNav.remove('about:about-features');
      BackNav.remove('about:about-changelog');
    } else {
      BackNav.removePrefix('about:');
    }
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
    // 进返回栈：返回键 / 全面屏侧滑只关选区面板
    BackNav.push('select', closeSelector);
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
    BackNav.remove('select');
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
      // 把上次坐标交给原生：框选界面里各框直接出现在旧位置，不必从零画起
      var initialRect = last
        ? (Native.formatRegionPair ? Native.formatRegionPair(last)
          : ([last.blue.x, last.blue.y, last.blue.w, last.blue.h].join(',') + ';' +
             [last.red.x, last.red.y, last.red.w, last.red.h].join(',')))
        : '';
      return Native.selectRegion({ delayMs: delayMs, initialRect: initialRect });
    }).then(function (pair) {
      if (!pair || !pair.blue || !pair.red) return;
      rememberRegions(pair);
      applyRegions(pair);
      resetNativeCounters();
      renderCapture(nativeDiag);
      toast('蓝、红' + (pair.issue ? '、期号' : '') + (pair.countdown ? '、倒计时' : '')
        + '选区已框好并记住；点「开始」可直接采集'
        + (pair.countdown ? '（先读倒计时，结束后再抓期号和红蓝）' : ''), 3200);
      Store.log('系统选区完成 · ' + regionPairText(pair));
      renderLog();
    }).catch(function (err) {
      var msg = (err && err.message) ? err.message : String(err);
      if (msg.indexOf('取消') < 0) toast('选区失败：' + msg, 3200);
    });
  }

  function nativeStart() {
    var s = Store.state.settings;
    var rg = nativeDiag.regions || {};
    var missing = [];
    if (!rg.blue) missing.push('蓝');
    if (!rg.red) missing.push('红');
    if (!rg.issue) missing.push('期号');
    if (!rg.countdown) missing.push('倒计时');
    if (missing.length) {
      toast('请先框选全部四个选区（还缺：' + missing.join('、') + '）');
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

  function resetNativeCounters() {
    nativeDiag.frames = 0;
    nativeDiag.recognized = 0; nativeDiag.failed = 0; nativeDiag.timeline = [];
    nativeDiag.lastIssue = null; nativeDiag.recogIssue = null; nativeDiag.savedIssue = null;
    nativeDiag.dupIssue = null;
    nativeDiag.lastIssueFrame = null;
    nativeDiag.lastBlue = null; nativeDiag.lastRed = null;
    nativeDiag.issueUnread = false;
    nativeDiag.issueSaves = 0;
    nativeDiag.issueReview = 0;
    nativeDiag.countdownSec = null;
    nativeDiag.capturePhase = nativeDiag.countdownEnabled ? 'countdown' : null;
    nativeDiag.cdRetryStreak = 0;
    nativeDiag.lastEventAt = 0;
  }

  /**
   * 采集心跳自检（看门狗）：长时间收不到原生事件，或原生报告投影已失效时，
   * 主动把界面复位为「未采集」并提示重新授权。
   * 背景：Android 会因锁屏 / 其他录屏抢占 / 系统回收停止 MediaProjection，
   * 过去这种情况原生不发任何事件、JS 也不检查，界面会一直显示「采集中」但永远没数据。
   */
  var captureWatchdogBusy = false;
  function checkCaptureHealth() {
    if (!isNativeMode || !Native || !Native.getStatus) return;
    if (!nativeDiag.running || captureWatchdogBusy) return;
    var now = Date.now();
    var interval = nativeDiag.intervalMs || ((parseInt(Store.state.settings.captureInterval, 10) || 10) * 1000);
    // 刚点开始的一小段时间内允许还没收到第一帧（授权/建通道需要时间）
    var sinceStart = now - (nativeDiag.startedAt || now);
    var sinceEvent = nativeDiag.lastEventAt ? (now - nativeDiag.lastEventAt) : sinceStart;
    if (sinceEvent < interval * 3 + 20000) return;
    captureWatchdogBusy = true;
    Native.getStatus().then(function (s) {
      captureWatchdogBusy = false;
      if (!nativeDiag.running) return;   // 等待期间用户已手动停止
      if (!s || !s.ready) {
        handleCaptureStopped('屏幕采集已失效（授权被系统收回）', '请重新点击「开始」或「选区」授权');
      } else if (!s.running) {
        handleCaptureStopped('屏幕采集服务已停止', '请重新点击「开始」恢复采集');
      } else if (nativeDiag.lastEventAt && Date.now() - nativeDiag.lastEventAt > interval * 3 + 20000) {
        // 服务说还在跑，但很久没有任何帧事件：原生侧识别线程可能卡死
        nativeDiag.lastEventAt = Date.now();   // 避免每轮都刷同一条提示
        nativePushTimeline('fail', '识别链路疑似卡住 · 仍在采集', '长时间没有新的帧结果，可尝试停止后重新开始');
        Store.log('警告：长时间未收到抓帧结果，识别链路可能卡住');
        renderCapture(nativeDiag); renderLog();
        toast('长时间没有新的抓帧结果，识别可能卡住；若持续无数据请停止后重新开始', 5200);
      }
    }).catch(function () { captureWatchdogBusy = false; });
  }
  if (isNativeMode) {
    // 15 秒轮询一次；是否真正自检由 checkCaptureHealth 内的「多久没事件」判断
    setInterval(checkCaptureHealth, 15000);
  }
  // 供自动化测试直接触发一次心跳自检
  global.__dmCaptureHealth = checkCaptureHealth;

  function startCaptureNow(s) {
    // 点「开始」属于用户手势，此时解锁 Web Audio，保证后台命中时 0.5s 后的提示音能正常响
    if (global.Celebrate && global.Celebrate.unlockAudio) {
      try { global.Celebrate.unlockAudio(); } catch (e) { /* 音频不可用不影响采集 */ }
    }
    nativeDiag.running = true;
    nativeDiag.intervalMs = (parseInt(s.captureInterval, 10) || 10) * 1000;
    resetNativeCounters();
    // resetNativeCounters 会清掉 lastEventAt，所以心跳时间在它之后设置
    nativeDiag.startedAt = Date.now();
    nativeDiag.lastEventAt = Date.now();
    resetFramePreview();
    Native.setCapturing(true);
    renderStatus(); renderCapture(nativeDiag);
    var hasIssue = !!(nativeDiag.regions && nativeDiag.regions.issue);
    var hasCountdown = !!(nativeDiag.regions && nativeDiag.regions.countdown);
    Store.log('开始系统级采集（每 ' + (nativeDiag.intervalMs / 1000) + ' 秒一帧，蓝/红分别识别'
      + (hasIssue ? '，以期号为主判断换期' : '，按画面变化判断换期')
      + (hasCountdown ? '，启用倒计时选区（读秒结束才抓期号/红蓝，识别不出每 2 秒重试）' : '') + '）');
    renderLog();
    var opts = {
      blueRegion: nativeDiag.regions.blue,
      redRegion: nativeDiag.regions.red,
      intervalMs: nativeDiag.intervalMs,
      algo: s.hashAlgo || 'dhash'
    };
    if (hasIssue) opts.issueRegion = nativeDiag.regions.issue;
    if (hasCountdown) opts.countdownRegion = nativeDiag.regions.countdown;
    Native.startCapture(opts).catch(function (err) {
      nativeDiag.running = false; Native.setCapturing(false);
      renderStatus(); renderCapture(nativeDiag);
      toast('启动采集失败：' + ((err && err.message) || err), 3200);
    });
  }

  function nativeStop() {
    Native.stopCapture().then(function () {
      nativeDiag.running = false; Native.setCapturing(false);
      nativeDiag.countdownSec = null; nativeDiag.capturePhase = null; nativeDiag.cdRetryStreak = 0;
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

    // 我的 → 关于预测系统 → 功能介绍 / 版本更新记录 / 检查更新
    if ($('btnAbout')) $('btnAbout').addEventListener('click', function () { switchView('about'); });
    if ($('btnAboutBack')) $('btnAboutBack').addEventListener('click', function () { switchView('settings'); });
    if ($('btnFeatures')) $('btnFeatures').addEventListener('click', function () { switchView('about-features'); });
    if ($('btnFeaturesBack')) $('btnFeaturesBack').addEventListener('click', function () { switchView('about'); });
    if ($('btnChangelog')) $('btnChangelog').addEventListener('click', function () { switchView('about-changelog'); });
    if ($('btnChangelogBack')) $('btnChangelogBack').addEventListener('click', function () { switchView('about'); });
    if ($('btnCheckUpdate')) $('btnCheckUpdate').addEventListener('click', checkUpdate);
    if ($('btnWifiOnlyUpdate')) $('btnWifiOnlyUpdate').addEventListener('click', function () {
      var st = Store.state.settings;
      st.wifiOnlyUpdate = (st.wifiOnlyUpdate === false);
      Store.save();
      renderUpdateDots();
      toast(st.wifiOnlyUpdate ? '更新包仅在 Wi-Fi 下下载' : '已允许移动网络下载更新包');
    });
    // 发现新版本弹窗
    if ($('btnUpdateLater')) $('btnUpdateLater').addEventListener('click', closeUpdateDialog);
    if ($('btnUpdateClose')) $('btnUpdateClose').addEventListener('click', closeUpdateDialog);
    if ($('btnUpdateNow')) $('btnUpdateNow').addEventListener('click', startUpdateDownload);
    if ($('updateOverlay')) {
      $('updateOverlay').addEventListener('click', function (e) {
        if (e.target === this) closeUpdateDialog();
      });
    }

    // 算力预测 / AI预测 切换
    document.querySelectorAll('#forecastTabs .ftab').forEach(function (b) {
      b.addEventListener('click', function () {
        var tab = b.dataset.ftab === 'ai' ? 'ai' : 'calc';
        Store.state.settings.forecastTab = tab;
        Store.save();
        renderProbAndPrediction();
      });
    });

    // 本机文件选择弹层（导入模型 / 备份兜底）
    bindFilePickModal();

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

    // 桌面显示：实时悬浮窗开关
    if ($('btnFloatOverlay')) $('btnFloatOverlay').addEventListener('click', function () {
      if (!isNativeMode || !Native || !Native.setOverlayEnabled) { toast('仅安装 Android 版可用'); return; }
      if (desktopState.overlayEnabled) {
        Native.setOverlayEnabled(false).then(function () {
          refreshDesktopStatus();
          Store.log('关闭实时悬浮窗');
          toast('已关闭实时悬浮窗');
        });
        return;
      }
      Native.setOverlayEnabled(true).then(function (r) {
        if (r && r.needPermission) {
          toast('请先允许「显示在其他应用上层」，返回后再点一次开启', 3800);
          if (Native.openOverlaySettings) Native.openOverlaySettings();
          return;
        }
        if (r && r.ok === false) { toast('开启失败：' + ((r && r.error) || '未知原因')); return; }
        refreshDesktopStatus();
        Store.log('开启实时悬浮窗');
        toast('已开启：切到其他应用或桌面即可看到实时倾向', 3000);
      }).catch(function (e) { toast('开启失败：' + ((e && e.message) || e)); });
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
      function closeHelp() {
        helpOverlay.hidden = true;
        BackNav.remove('help');
      }
      $('btnHelp').addEventListener('click', function () {
        helpOverlay.hidden = false;
        BackNav.push('help', closeHelp);   // 返回键 / 侧滑只关说明弹窗
      });
      ['btnHelpClose', 'btnHelpOk'].forEach(function (id) {
        var el = $(id);
        if (el) el.addEventListener('click', closeHelp);
      });
      helpOverlay.addEventListener('click', function (e) {
        if (e.target === helpOverlay) closeHelp();
      });
    }

    // 历史
    $('historyFilter').addEventListener('change', renderHistory);
    $('btnLoadMore').addEventListener('click', function () { historyLimit += 50; renderHistory(); });
    // 历史页「更多导出」菜单：选中某项后自动收起
    var moreMenu = $('historyMoreMenu');
    if (moreMenu) {
      moreMenu.addEventListener('click', function (e) {
        if (e.target.closest('.more-menu-pop button')) moreMenu.open = false;
      });
      document.addEventListener('click', function (e) {
        if (moreMenu.open && !moreMenu.contains(e.target)) moreMenu.open = false;
      });
    }
    // 历史空状态引导按钮
    var historyBody = $('historyBody');
    if (historyBody) {
      historyBody.addEventListener('click', function (e) {
        var opBtn = e.target.closest('[data-op]');
        if (opBtn) {
          var rid = opBtn.getAttribute('data-rid') || '';
          var op = opBtn.getAttribute('data-op');
          if (op === 'edit') {
            var recs = Store.state.records || [];
            for (var i = 0; i < recs.length; i++) {
              if (recs[i] && recs[i].id === rid) { openRecordEdit(recs[i]); return; }
            }
            toast('记录不存在');
          } else if (op === 'del') {
            deleteRecord(rid);
          }
          return;
        }
        var act = e.target.closest('[data-he]');
        if (!act) return;
        if (act.dataset.he === 'go') { switchView('monitor'); toast('点上方「选区」框好数字，再点「开始」'); }
        else if (act.dataset.he === 'help' && $('btnHelp')) $('btnHelp').click();
      });
    }
    if ($('btnAddRecord')) $('btnAddRecord').addEventListener('click', function () { openRecordEdit(null); });
    if ($('btnShareCard')) $('btnShareCard').addEventListener('click', shareCard);
    if ($('btnCardPreviewClose')) $('btnCardPreviewClose').addEventListener('click', closeCardPreview);
    if ($('btnCardDownload')) $('btnCardDownload').addEventListener('click', downloadShareCard);
    if ($('btnCardShare')) $('btnCardShare').addEventListener('click', forwardShareCard);
    if ($('btnCorrectFrame')) $('btnCorrectFrame').addEventListener('click', openCorrectDialog);
    if ($('btnCorrectClose')) $('btnCorrectClose').addEventListener('click', closeCorrectDialog);
    if ($('btnCorrectCancel')) $('btnCorrectCancel').addEventListener('click', closeCorrectDialog);
    if ($('correctOverlay')) $('correctOverlay').addEventListener('click', function (e) { if (e.target === this) closeCorrectDialog(); });
    ['correctBluePick', 'correctRedPick'].forEach(function (id) {
      var box = $(id);
      if (!box) return;
      box.addEventListener('click', function (e) {
        var b = e.target && e.target.closest ? e.target.closest('button[data-digit]') : null;
        if (!b) return;
        correctState[b.getAttribute('data-side')] = parseInt(b.getAttribute('data-digit'), 10);
        renderDigitPickers();
      });
    });
    if ($('btnCorrectSave')) $('btnCorrectSave').addEventListener('click', saveCorrection);
    if ($('btnEvidenceList')) $('btnEvidenceList').addEventListener('click', openEvidenceList);
    if ($('btnEvidenceClose')) $('btnEvidenceClose').addEventListener('click', closeEvidenceList);
    if ($('btnEvidenceDone')) $('btnEvidenceDone').addEventListener('click', closeEvidenceList);
    if ($('evidenceOverlay')) $('evidenceOverlay').addEventListener('click', function (e) { if (e.target === this) closeEvidenceList(); });
    if ($('evidenceList')) $('evidenceList').addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('[data-evidence-id]') : null;
      if (b) openEvidenceDetail(b.getAttribute('data-evidence-id'));
    });
    if ($('btnEvidenceDetailClose')) $('btnEvidenceDetailClose').addEventListener('click', closeEvidenceDetail);
    if ($('evidenceDetailOverlay')) $('evidenceDetailOverlay').addEventListener('click', function (e) { if (e.target === this) closeEvidenceDetail(); });
    if ($('btnEvidenceDownload')) $('btnEvidenceDownload').addEventListener('click', downloadEvidenceJson);
    if ($('btnEvidenceDelete')) $('btnEvidenceDelete').addEventListener('click', deleteCurrentEvidence);
    if ($('btnEvidenceImg')) $('btnEvidenceImg').addEventListener('click', downloadEvidenceImage);
    if ($('cardPreviewOverlay')) {
      $('cardPreviewOverlay').addEventListener('click', function (e) {
        if (e.target === $('cardPreviewOverlay')) closeCardPreview();
      });
    }
    if ($('btnRecordEditClose')) $('btnRecordEditClose').addEventListener('click', closeRecordEdit);
    if ($('btnRecordEditCancel')) $('btnRecordEditCancel').addEventListener('click', closeRecordEdit);
    if ($('btnRecordEditSave')) $('btnRecordEditSave').addEventListener('click', saveRecordEdit);
    if ($('undoBtn')) {
      $('undoBtn').addEventListener('click', function () {
        var fn = undoState;
        undoState = null;
        clearTimeout(undoTimer);
        $('undoBar').hidden = true;
        if (typeof fn === 'function') fn();
      });
    }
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
    $('btnExportDates').addEventListener('click', exportDatesOpen);
    $('btnExportWeekly').addEventListener('click', function () { doExportReport(true); });
    $('btnExportMonthly').addEventListener('click', function () { doExportReport(false); });
    // v2.23：历史页「导出记录」tab
    if ($('tabHistoryList')) $('tabHistoryList').addEventListener('click', function () { switchHistoryTab('list'); });
    if ($('tabExportLog')) $('tabExportLog').addEventListener('click', function () { switchHistoryTab('log'); });
    if ($('exportLogList')) $('exportLogList').addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('[data-rerun]') : null;
      if (b) reExportLogEntry(b.getAttribute('data-rerun'));
    });
    $('btnRefreshDiag').addEventListener('click', function () { renderCaptureDiag(true); });
    $('btnBackupNow').addEventListener('click', manualAutoBackup);
    $('btnRefreshBackup').addEventListener('click', renderBackupPanel);
    if ($('btnToggleBackupList')) $('btnToggleBackupList').addEventListener('click', function () {
      backupListExpanded = !backupListExpanded;
      renderBackupPanel();
    });
    $('backupFileList').addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('.bf-restore') : null;
      if (!b) return;
      restoreAutoBackup(b.getAttribute('data-name'));
    });
    $('btnExportDatesClose').addEventListener('click', closeExportDates);
    $('btnExportDatesCancel').addEventListener('click', closeExportDates);
    $('btnExportDatesGo').addEventListener('click', doExportDates);
    $('btnAddExportDate').addEventListener('click', addExportDate);
    $('exportDatesOverlay').addEventListener('click', function (e) {
      if (e.target === this) closeExportDates();
    });
    ['exportDatesMode', 'exportFormat'].forEach(function (boxId) {
      var box = $(boxId);
      if (!box) return;
      var key = boxId === 'exportDatesMode' ? 'mode' : 'format';
      box.addEventListener('click', function (e) {
        var b = e.target && e.target.closest ? e.target.closest('button') : null;
        if (!b) return;
        exportDatesState[key] = b.getAttribute('data-' + key);
        renderExportDates();
      });
    });
    $('exportDateChips').addEventListener('click', function (e) {
      var d = e.target && e.target.classList && e.target.classList.contains('del') ? e.target : null;
      if (!d) return;
      exportDatesState.dates.splice(parseInt(d.getAttribute('data-idx'), 10), 1);
      renderExportDates();
    });
    ['exportDateInput', 'exportDateFrom', 'exportDateTo'].forEach(function (id) {
      if ($(id)) $(id).addEventListener('change', renderExportDates);
    });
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
      var btn = e.target.closest('button[data-theme]');
      if (!btn) return;
      Store.state.settings.theme = btn.dataset.theme;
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
      var ms = (parseInt(e.target.value, 10) || 10) * 1000;
      if (isNativeMode) {
        // 原生采集中改间隔：立即下发到前台服务，下一帧按新周期抓帧（不用停止再开始）
        if (nativeDiag.running) {
          nativeDiag.intervalMs = ms;
          Native.setCaptureInterval(ms).then(function (ok) {
            nativeDiag.intervalMs = (parseInt(Store.state.settings.captureInterval, 10) || 10) * 1000;
            renderCapture(nativeDiag);
            if (!ok) toast('轮询周期下发失败，将在下次开始采集时生效', 3200);
          });
        } else {
          nativeDiag.intervalMs = ms;
          renderCapture(nativeDiag);
        }
      }
      if (Capture.isRunning()) Capture.setIntervalMs(ms);
      renderCapture();
      toast('轮询周期已更新' + (isNativeMode && nativeDiag.running ? '，采集中即时生效' : ''));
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
      addExportLog({ kind: 'backup', format: 'JSON（备份）', count: state.records.length, params: {} });
      toast('已导出 ' + state.records.length + ' 条记录', 2500);
    }).catch(function (err) {
      var msg = (err && err.message) || String(err);
      if (msg.indexOf('取消') < 0) toast('导出失败：' + msg);
    });
  }

  /* ---------------- 自动本地备份（每天首次打开 + 提醒条） ----------------
   *
   * 背景：数据只在 localStorage，用户清缓存 / 卸载重装 / 系统清理 WebView 数据
   * 都会全部丢掉，几个月的采集记录无法找回。这里每天首次打开把全量状态
   * 自动写进应用私有目录（Native.writePrivateFile，无需存储权限），
   * 保留最近 7 份滚动快照；超过 3 天没成功备份就在首页挂提醒条。
   *
   * 备份文件是完整备份 JSON（与手动「导出备份」同格式），可直接走「导入数据」恢复。
   */
  var AUTO_BACKUP_KEEP = 7;          // 滚动保留份数
  var AUTO_BACKUP_STALE_MS = 3 * 24 * 3600 * 1000;   // 超过 3 天没备份提醒

  function backupKeyOf() { return 'autoBackup'; }   // settings 内的记录键

  function lastAutoBackupAt() {
    var s = Store.state.settings[backupKeyOf()];
    return s && typeof s.at === 'number' ? s.at : 0;
  }

  /** 构造与手动「导出备份」一致的全量备份对象 */
  function buildBackupObject() {
    var state = Store.state;
    return {
      app: '预测系统',
      version: 1,
      exportedAt: new Date().toISOString(),
      records: state.records,
      customRules: state.customRules,
      minedRules: state.minedRules,
      prediction: state.prediction,
      nextIssue: state.settings.nextIssue
    };
  }

  /** 执行一次自动备份（写私有目录 + 滚动清理旧快照 + 记录时间戳） */
  function runAutoBackup(silent) {
    if (!Native || !Native.writePrivateFile || !Native.isNative) {
      renderBackupStrip();
      return Promise.resolve(false);
    }
    var state = Store.state;
    if (!state.records.length) { renderBackupStrip(); return Promise.resolve(false); }
    var day = dateKeyOf(Date.now());
    var name = '自动备份_' + day + '.json';
    var text = JSON.stringify(buildBackupObject());
    return Native.writePrivateFile(name, text).then(function () {
      state.settings[backupKeyOf()] = { at: Date.now(), name: name };
      Store.save();
      // 滚动清理：只保留最近 7 份，且绝不删今天这份
      return Native.listPrivateFiles().then(function (r) {
        var files = (r && r.files) || [];
        var olds = files.filter(function (f) {
          return f.name.indexOf('自动备份_') === 0 && f.name !== name;
        });
        olds.slice(AUTO_BACKUP_KEEP - 1).forEach(function (f) {
          Native.deletePrivateFile(f.name).catch(function () {});
        });
      }).catch(function () {});
    }).then(function () {
      if (!silent) { Store.log('自动备份完成（' + name + '）'); }
      renderBackupStrip();
      return true;
    }).catch(function (err) {
      var msg = (err && err.message) || String(err);
      Store.log('自动备份失败：' + msg);
      if (!silent) toast('自动备份失败：' + msg, 3600);
      renderBackupStrip();
      return false;
    });
  }

  /** 每天首次打开自动备份：今天还没备过才执行 */
  function autoBackupDaily() {
    var last = lastAutoBackupAt();
    var doneToday = last && dateKeyOf(last) === dateKeyOf(Date.now());
    if (doneToday) { renderBackupStrip(); return; }
    runAutoBackup(true);
  }

  /** 首页提醒条：超过 3 天没成功备份时显示（数据为空不提醒） */
  function renderBackupStrip() {
    var el = $('backupStrip');
    if (!el) return;
    var hasData = Store.state.records.length > 0;
    var last = lastAutoBackupAt();
    var stale = hasData && (!last || Date.now() - last > AUTO_BACKUP_STALE_MS);
    el.hidden = !stale;
    if (stale) {
      var when = last ? new Date(last).toLocaleString() : '从未';
      $('backupStripText').textContent = '已经超过 3 天没有成功自动备份（上次：' + when +
        '）。清缓存或卸载会导致数据丢失，建议到「我的 → 备份与恢复」检查。';
    }
  }

  /** 手动「立即备份一次」按钮（设置页） */
  function manualAutoBackup() {
    if (!Native || !Native.writePrivateFile || !Native.isNative) {
      toast('浏览器预览没有本地备份能力，请用「导出备份」');
      return;
    }
    toast('正在备份…', 1600);
    runAutoBackup(false).then(function (ok) {
      if (ok) toast('备份完成，已保存到应用私有目录', 2600);
    });
  }

  /** 备份文件列表：超过 3 份默认折叠，避免「我的」页被长列表撑开 */
  var BACKUP_LIST_COLLAPSE_MAX = 3;
  var backupListExpanded = false;

  function setBackupListHead(visible, title, toggleText) {
    var head = $('backupListHead');
    if (!head) return;
    head.hidden = !visible;
    if (visible) {
      if ($('backupListTitle')) $('backupListTitle').textContent = title || '';
      if ($('btnToggleBackupList')) $('btnToggleBackupList').textContent = toggleText || '';
    }
  }

  /** 设置页「备份与恢复」面板：状态行 + 备份文件列表（默认仅展示最近 3 份） */
  function renderBackupPanel() {
    var body = $('backupStatusBody'), list = $('backupFileList'), badge = $('backupBadge');
    if (!body) return;
    if (!Native || !Native.listPrivateFiles || !Native.isNative) {
      if (badge) badge.textContent = '仅安装版';
      body.innerHTML = diagLine('状态', '浏览器预览没有本地备份能力', true);
      if (list) list.innerHTML = '';
      setBackupListHead(false);
      return;
    }
    Native.listPrivateFiles().then(function (r) {
      var files = (r && r.files) || [];
      var autos = files.filter(function (f) { return f.name.indexOf('自动备份_') === 0; })
        .sort(function (a, b) { return (b.mtime || 0) - (a.mtime || 0); });
      var last = lastAutoBackupAt();
      var stale = Store.state.records.length > 0 && (!last || Date.now() - last > AUTO_BACKUP_STALE_MS);
      if (badge) {
        badge.textContent = autos.length ? '保留 ' + autos.length + ' 份' : '无备份';
      }
      var when = last ? new Date(last).toLocaleString() : '从未';
      body.innerHTML =
        diagLine('上次自动备份', when, stale) +
        diagLine('保留份数', autos.length + ' / ' + AUTO_BACKUP_KEEP, false) +
        diagLine('数据量', Store.state.records.length + ' 条记录', false) +
        (stale ? diagLine('提醒', '已超过 3 天未备份', true) : '');
      if (!list) return;
      var collapsible = autos.length > BACKUP_LIST_COLLAPSE_MAX;
      var shown = backupListExpanded ? autos : autos.slice(0, BACKUP_LIST_COLLAPSE_MAX);
      setBackupListHead(collapsible,
        '自动备份文件 · ' + (backupListExpanded ? '共 ' + autos.length + ' 份' : '最近 ' + shown.length + ' / ' + autos.length + ' 份'),
        backupListExpanded ? '收起' : '展开全部 ' + autos.length + ' 份');
      list.innerHTML = shown.length
        ? shown.map(function (f) {
            var d = new Date(f.mtime);
            var when2 = (d.getMonth() + 1) + '月' + d.getDate() + '日 ' +
              String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
            return '<div class="backup-file" title="' + escapeHtml(f.name) + '"><span class="bf-name">' + when2 +
              '</span><span class="bf-meta">' + (f.size / 1024).toFixed(0) + 'KB</span>' +
              '<button class="btn btn-ghost bf-restore" type="button" data-name="' + escapeHtml(f.name) +
              '">恢复</button></div>';
          }).join('')
        : '<div class="backup-empty">还没有自动备份文件；点「立即备份」生成第一份。</div>';
    }).catch(function (e) {
      if (badge) badge.textContent = '读取失败';
      body.innerHTML = diagLine('状态', '读取失败：' + ((e && e.message) || e), true);
      setBackupListHead(false);
    });
  }

  /** 从某份自动备份恢复：先预览条数，确认后走统一导入校验 */
  function restoreAutoBackup(name) {
    if (!Native || !Native.readPrivateFile || !Native.isNative || !name) return;
    Native.readPrivateFile(name).then(function (r) {
      var obj;
      try { obj = JSON.parse(r.content); }
      catch (e) { toast('备份文件损坏，无法读取', 3200); return; }
      var n = obj && Array.isArray(obj.records) ? obj.records.length : 0;
      if (!n) { toast('备份里没有记录', 2800); return; }
      if (!confirm('备份「' + name + '」共 ' + n + ' 条记录。\n\n增量导入：期号相同 → 覆盖更新，新期号 → 追加，现有数据不删除。继续吗？')) return;
      applyBackupResult({ content: r.content, name: name });
    }).catch(function (e) {
      toast('读取备份失败：' + ((e && e.message) || e), 3200);
    });
  }

  /* ---------------- 按日期导出（多个离散日期 / 日期区间） ---------------- */
  /** 本地日期键 YYYY-MM-DD。不能用 toISOString：那是 UTC，会把当天记录算到前一天/后一天 */
  function dateKeyOf(t) {
    var d = new Date(t);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
  }

  function csvCell(v) {
    var s = (v === null || v === undefined) ? '' : String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  var exportDatesState = { mode: 'multi', format: 'json', dates: [] };

  function exportDatesOpen() {
    exportDatesState = { mode: 'multi', format: 'json', dates: [] };
    var today = dateKeyOf(Date.now());
    if ($('exportDateInput')) $('exportDateInput').value = today;
    if ($('exportDateFrom')) $('exportDateFrom').value = today;
    if ($('exportDateTo')) $('exportDateTo').value = today;
    renderExportDates();
    var ov = $('exportDatesOverlay');
    if (ov) ov.hidden = false;
    BackNav.push('export-dates', closeExportDates);
  }

  function closeExportDates() {
    var ov = $('exportDatesOverlay');
    if (ov) ov.hidden = true;
    BackNav.remove('export-dates');
  }

  function renderExportDates() {
    ['exportDatesMode', 'exportFormat'].forEach(function (boxId) {
      var box = $(boxId);
      if (!box) return;
      var key = boxId === 'exportDatesMode' ? 'mode' : 'format';
      Array.prototype.forEach.call(box.querySelectorAll('button'), function (b) {
        b.classList.toggle('active', b.getAttribute('data-' + key) === exportDatesState[key]);
      });
    });
    if ($('exportDatesMulti')) $('exportDatesMulti').hidden = exportDatesState.mode !== 'multi';
    if ($('exportDatesRange')) $('exportDatesRange').hidden = exportDatesState.mode !== 'range';
    if ($('exportDateChips')) {
      $('exportDateChips').innerHTML = exportDatesState.dates.length
        ? exportDatesState.dates.map(function (d, i) {
            return '<span class="chip">' + escapeHtml(d) +
              '<span class="del" data-idx="' + i + '" title="移除">&times;</span></span>';
          }).join('')
        : '<span style="color:var(--text-2);font-size:12px">还没有添加日期</span>';
    }
    if ($('exportDatesHint')) {
      $('exportDatesHint').textContent = '当前筛选：' + filterExportDates().length + ' 条记录';
    }
  }

  function filterExportDates() {
    var recs = (Store.state.records || []).filter(function (r) {
      return r && typeof r.time === 'number' && isFinite(r.time);
    });
    if (exportDatesState.mode === 'multi') {
      var set = {};
      exportDatesState.dates.forEach(function (d) { set[d] = 1; });
      return recs.filter(function (r) { return !!set[dateKeyOf(r.time)]; });
    }
    var from = $('exportDateFrom') && $('exportDateFrom').value;
    var to = $('exportDateTo') && $('exportDateTo').value;
    var a = from ? new Date(from + 'T00:00:00').getTime() : -Infinity;
    var b = to ? new Date(to + 'T23:59:59.999').getTime() : Infinity;
    return recs.filter(function (r) { return r.time >= a && r.time <= b; });
  }

  function addExportDate() {
    var inp = $('exportDateInput');
    var d = inp && inp.value;
    if (!d) { toast('请先选择日期'); return; }
    if (exportDatesState.dates.indexOf(d) >= 0) { toast('这个日期已经添加过了'); return; }
    exportDatesState.dates.push(d);
    exportDatesState.dates.sort();
    renderExportDates();
  }

  function doExportDates() {
    var recs = filterExportDates();
    if (!recs.length) { toast('所选日期没有记录'); return; }
    var payload = buildDatesPayload(recs, {
      mode: exportDatesState.mode,
      dates: exportDatesState.mode === 'multi' ? exportDatesState.dates.slice() : undefined,
      from: exportDatesState.mode === 'range' ? ($('exportDateFrom') && $('exportDateFrom').value) : undefined,
      to: exportDatesState.mode === 'range' ? ($('exportDateTo') && $('exportDateTo').value) : undefined,
      fmt: exportDatesState.format
    });
    var text = payload.text, name = payload.name, mime = payload.mime;
    toast('正在打开保存界面…', 2000);
    Native.exportFile(text, name, mime).then(function () {
      Store.log('按日期导出 ' + recs.length + ' 条记录（' + exportDatesState.format + '）');
      addExportLog({
        kind: 'dates',
        format: payload.isCsv ? 'CSV' : 'JSON',
        count: recs.length,
        params: {
          mode: exportDatesState.mode,
          dates: exportDatesState.mode === 'multi' ? exportDatesState.dates.slice() : undefined,
          from: exportDatesState.mode === 'range' ? ($('exportDateFrom') && $('exportDateFrom').value) : undefined,
          to: exportDatesState.mode === 'range' ? ($('exportDateTo') && $('exportDateTo').value) : undefined,
          fmt: exportDatesState.format
        }
      });
      closeExportDates();
      toast('已导出 ' + recs.length + ' 条记录', 2500);
    }).catch(function (err) {
      var msg = (err && err.message) || String(err);
      if (msg.indexOf('取消') < 0) toast('导出失败：' + msg);
    });
  }

  /* ---------------- 周报 / 月报导出 ----------------
   *
   * 把一个时间窗（周 / 月）的采集与预测表现汇总成现成结论：
   * 样本量、四项概率（并与上一窗口对比）、推测命中走势、AI 预测命中、
   * 数据质量（异常期 / 期号判定），JSON + CSV 两种格式。
   * 只汇总已发生数据，不新增预测口径。
   */
  function reportWindow(isWeek) {
    if (isWeek) return { days: 7, label: '周报' };
    return { days: 30, label: '月报' };
  }

  /** 计算一个窗口的汇总：[fromTime, toTime) 内的有效记录统计 */
  function windowSummary(recs, from, to) {
    var valid = 0, redBig = 0, blueBig = 0, tie = 0, ultimate6 = 0, abnormal = 0, byDay = {};
    recs.forEach(function (r) {
      if (!r || typeof r.time !== 'number' || r.time < from || r.time >= to) return;
      if (r.abnormal) abnormal++;
      if (r.abnormal || typeof r.red !== 'number' || typeof r.blue !== 'number') return;
      valid++;
      var key = dateKeyOf(r.time);
      byDay[key] = (byDay[key] || 0) + 1;
      if (r.result === 'redBig') redBig++;
      else if (r.result === 'blueBig') blueBig++;
      else if (r.result === 'tie') tie++;
      else if (r.result === 'ultimate6') ultimate6++;
    });
    function pct(n) { return valid ? +(n / valid * 100).toFixed(1) : null; }
    return {
      from: from, to: to, total: valid + abnormal, valid: valid, abnormal: abnormal,
      redBig: redBig, blueBig: blueBig, tie: tie, ultimate6: ultimate6,
      pctRedBig: pct(redBig), pctBlueBig: pct(blueBig), pctTie: pct(tie), pctUltimate6: pct(ultimate6),
      byDay: byDay,
      activeDays: Object.keys(byDay).length
    };
  }

  /** 预测命中窗口切片：从 prediction.history（time 新在前）里取窗口内条目 */
  function windowPrediction(rec, from, to) {
    var list = (rec && rec.history || []).filter(function (h) {
      return h && typeof h.time === 'number' && !h.isTie && h.time >= from && h.time < to;
    });
    var total = list.length;
    var hit = list.filter(function (h) { return h.hit; }).length;
    return {
      total: total, hit: hit,
      rate: total ? +(hit / total * 100).toFixed(1) : null,
      redHits: list.filter(function (h) { return h.hit && h.actual === 'red'; }).length,
      blueHits: list.filter(function (h) { return h.hit && h.actual === 'blue'; }).length
    };
  }

  /** 生成周报/月报对象 */
  function buildReport(isWeek) {
    var w = reportWindow(isWeek);
    var now = Date.now();
    var to = now;
    var from = now - w.days * 24 * 3600 * 1000;
    var prevFrom = from - w.days * 24 * 3600 * 1000;
    var recs = Store.state.records || [];
    var cur = windowSummary(recs, from, to);
    var prev = windowSummary(recs, prevFrom, from);
    var calc = windowPrediction(Store.state.prediction, from, to);
    var ai = windowPrediction(Store.state.aiPrediction, from, to);
    var state = Store.state;
    return {
      app: '预测系统',
      type: w.label,
      version: 1,
      generatedAt: new Date().toISOString(),
      windowStart: new Date(from).toISOString(),
      windowEnd: new Date(to).toISOString(),
      summary: cur,
      prevSummary: {
        from: prevFrom, to: from, valid: prev.valid,
        pctRedBig: prev.pctRedBig, pctBlueBig: prev.pctBlueBig,
        pctTie: prev.pctTie, pctUltimate6: prev.pctUltimate6
      },
      calcPrediction: calc,
      aiPrediction: ai,
      note: '推测基于已发生样本，若目标过程为公平独立随机，历史规律无法提高未来命中率。'
    };
  }

  /** 周报/月报的文本摘要（导出成功后 toast + 日志用） */
  function reportDigest(rep) {
    var s = rep.summary;
    var parts = [rep.type + '：有效 ' + s.valid + ' 期 / ' + s.activeDays + ' 天'];
    if (s.pctBlueBig !== null) parts.push('蓝大 ' + s.pctBlueBig + '%');
    if (s.pctRedBig !== null) parts.push('红大 ' + s.pctRedBig + '%');
    if (rep.calcPrediction.rate !== null) parts.push('推测命中 ' + rep.calcPrediction.rate + '%');
    return parts.join(' · ');
  }

  function doExportReport(isWeek) {
    var state = Store.state;
    var recs = state.records || [];
    if (!recs.length) { toast('暂无数据可导出'); return; }
    var rep = buildReport(isWeek);
    if (!rep.summary.total) { toast('这个' + reportWindow(isWeek).label + '窗口（近 ' + reportWindow(isWeek).days + ' 天）没有记录'); return; }
    var stamp = dateKeyOf(Date.now());
    var label = reportWindow(isWeek).label;

    // CSV：一天一行的日粒度表 + 汇总行注释
    var csvLines = ['# ' + label + ' ' + rep.windowStart.slice(0, 10) + ' ~ ' + rep.windowEnd.slice(0, 10),
      '# 汇总: 有效期数,' + rep.summary.valid + ',异常期,' + rep.summary.abnormal +
      ',蓝大,' + (rep.summary.pctBlueBig === null ? '' : rep.summary.pctBlueBig + '%') +
      ',红大,' + (rep.summary.pctRedBig === null ? '' : rep.summary.pctRedBig + '%') +
      ',和局,' + (rep.summary.pctTie === null ? '' : rep.summary.pctTie + '%') +
      ',终极6,' + (rep.summary.pctUltimate6 === null ? '' : rep.summary.pctUltimate6 + '%') +
      ',推测命中,' + (rep.calcPrediction.rate === null ? '' : rep.calcPrediction.rate + '%') +
      '(' + rep.calcPrediction.hit + '/' + rep.calcPrediction.total + ')'];
    csvLines.push('日期,期数,蓝大,红大,和局,终极6');
    Object.keys(rep.summary.byDay).sort().forEach(function (d) {
      var day = rep.summary.byDay[d];
      csvLines.push([d, day.total, day.blueBig, day.redBig, day.tie, day.ultimate6].map(csvCell).join(','));
    });
    var csvText = '\uFEFF' + csvLines.join('\r\n');

    var jsonText = JSON.stringify(rep, null, 2);
    var nameBase = '预测系统' + label + '_' + stamp;

    // 直接弹两个文件太打扰：默认导出 JSON（完整数据），CSV 记录在提示里说明
    toast('正在打开保存界面…', 2000);
    Native.exportFile(jsonText, nameBase + '.json', 'application/json').then(function () {
      Store.log('已导出' + label + ' ' + reportDigest(rep));
      addExportLog({
        kind: 'report',
        format: 'JSON（' + label + '）',
        count: rep.summary.total,
        params: { isWeek: !!isWeek, windowStart: rep.windowStart, windowEnd: rep.windowEnd }
      });
      toast('已导出' + label + '：' + reportDigest(rep), 4200);
    }).catch(function (err) {
      var msg = (err && err.message) || String(err);
      if (msg.indexOf('取消') < 0) toast('导出失败：' + msg);
    });
  }

  /* ---------------- v2.23 历史页「导出记录」tab ----------------
   * 每次导出成功（全量备份 / 按日期导出 / 周报月报）都留一条清单：
   * 导出日期、导出数量、导出格式，并可按原口径「重新下载」（按当前数据重新生成）。
   */
  var EXPORT_LOG_MAX = 50;
  var historyTab = 'list';

  function exportLogArr() {
    if (!Array.isArray(Store.state.exportLog)) Store.state.exportLog = [];
    return Store.state.exportLog;
  }

  function addExportLog(e) {
    var arr = exportLogArr();
    arr.unshift({
      id: 'xl' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      time: Date.now(),
      kind: e.kind,
      format: e.format,
      count: e.count || 0,
      params: e.params || {}
    });
    if (arr.length > EXPORT_LOG_MAX) arr.length = EXPORT_LOG_MAX;
    Store.save();
    if (historyTab === 'log') renderExportLog();
  }

  function exportKindLabel(e) {
    if (e.kind === 'backup') return '全量备份';
    if (e.kind === 'dates') {
      var p = e.params || {};
      if (p.mode === 'range') return '按日期导出（区间 ' + (p.from || '?') + ' ~ ' + (p.to || '?') + '）';
      var ds = (p.dates || []).length;
      return '按日期导出（' + ds + ' 个日期）';
    }
    return (e.params && e.params.isWeek) ? '周报' : '月报';
  }

  function exportDayTime(t) {
    var d = new Date(t);
    function p2(n) { return n < 10 ? '0' + n : '' + n; }
    return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes());
  }

  function renderExportLog() {
    var arr = exportLogArr();
    var list = $('exportLogList'), empty = $('exportLogEmpty');
    if (!list) return;
    if (!arr.length) {
      list.innerHTML = '';
      if (empty) empty.hidden = false;
      return;
    }
    if (empty) empty.hidden = true;
    list.innerHTML = arr.map(function (e) {
      var extra = '';
      if (e.kind === 'report' && e.params && e.params.windowStart) {
        extra = ' · 窗口 ' + String(e.params.windowStart).slice(0, 10) + '~' + String(e.params.windowEnd || '').slice(0, 10);
      }
      return '<div class="export-log-item">' +
        '<div class="xl-main">' +
        '<div class="xl-title">' + escapeHtml(exportKindLabel(e)) + ' · ' + escapeHtml(e.format || '') + '</div>' +
        '<div class="xl-meta">导出日期：' + exportDayTime(e.time) + ' · 导出数量：' + (e.count || 0) + ' 条' + escapeHtml(extra) + '</div>' +
        '</div>' +
        '<button class="btn btn-ghost" type="button" data-rerun="' + escapeHtml(e.id) + '">重新下载</button>' +
        '</div>';
    }).join('');
  }

  function switchHistoryTab(tab) {
    historyTab = tab === 'log' ? 'log' : 'list';
    var isLog = historyTab === 'log';
    ['tabHistoryList', 'tabExportLog'].forEach(function (id) {
      var b = $(id);
      if (!b) return;
      var on = (id === 'tabExportLog') === isLog;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
    if ($('historyListWrap')) $('historyListWrap').hidden = isLog;
    if ($('exportLogWrap')) $('exportLogWrap').hidden = !isLog;
    if ($('historySummary')) $('historySummary').hidden = isLog;
    if (isLog) renderExportLog();
  }

  /** 按导出记录里存的口径重新筛选记录（mode: multi 离散日期 / range 区间） */
  function filterDatesByParams(p) {
    var recs = (Store.state.records || []).filter(function (r) {
      return r && typeof r.time === 'number' && isFinite(r.time);
    });
    p = p || {};
    if (p.mode === 'multi') {
      var set = {};
      (p.dates || []).forEach(function (d) { set[d] = 1; });
      return recs.filter(function (r) { return !!set[dateKeyOf(r.time)]; });
    }
    var a = p.from ? new Date(p.from + 'T00:00:00').getTime() : -Infinity;
    var b = p.to ? new Date(p.to + 'T23:59:59.999').getTime() : Infinity;
    return recs.filter(function (r) { return r.time >= a && r.time <= b; });
  }

  /** 组装「按日期导出」的文件内容（JSON / CSV），手动导出与重新下载共用 */
  function buildDatesPayload(recs, p) {
    var stamp = dateKeyOf(Date.now());
    var fmt = (p && p.fmt) || 'json';
    if (fmt === 'csv') {
      var lines = ['期号,时间戳,时间,蓝,红,结果,来源,异常,备注'];
      recs.forEach(function (r) {
        lines.push([r.issue || '', r.time, Engine.fmtTime(r.time), r.blue, r.red,
          r.result || '', r.source || '', r.abnormal ? '是' : '否', r.note || '']
          .map(csvCell).join(','));
      });
      return { text: '\uFEFF' + lines.join('\r\n'), name: '预测系统_指定日期_' + stamp + '.csv', mime: 'text/csv', isCsv: true };
    }
    var backup = {
      app: '预测系统',
      version: 1,
      scope: (p && p.mode) === 'range' ? 'range' : 'dates',
      dates: (p && p.mode) === 'multi' ? (p.dates || []).slice() : undefined,
      from: (p && p.mode) === 'range' ? p.from : undefined,
      to: (p && p.mode) === 'range' ? p.to : undefined,
      exportedAt: new Date().toISOString(),
      records: recs
    };
    return { text: JSON.stringify(backup, null, 2), name: '预测系统_指定日期_' + stamp + '.json', mime: 'application/json', isCsv: false };
  }

  /** 「导出记录」tab 的重新下载：按原口径用当前数据重新生成并保存 */
  function reExportLogEntry(id) {
    var arr = exportLogArr();
    var e = null;
    for (var i = 0; i < arr.length; i++) if (arr[i] && arr[i].id === id) { e = arr[i]; break; }
    if (!e) { toast('这条导出记录不存在，可能已被清理'); return; }
    if (!Native || !Native.exportFile) { toast('当前环境不支持文件导出'); return; }
    if (e.kind === 'backup') {
      if (!Store.state.records.length) { toast('当前没有数据可导出'); return; }
      var text = JSON.stringify(buildBackupObject(), null, 2);
      var name = '预测系统备份_' + dateKeyOf(Date.now()) + '.json';
      toast('正在重新生成备份…', 1600);
      Native.exportFile(text, name, 'application/json').then(function () {
        Store.log('重新下载备份（按当前数据生成）');
        toast('备份已重新生成并保存', 2400);
      }).catch(function (err) {
        var msg = (err && err.message) || String(err);
        if (msg.indexOf('取消') < 0) toast('重新下载失败：' + msg);
      });
      return;
    }
    if (e.kind === 'dates') {
      var recs = filterDatesByParams(e.params);
      if (!recs.length) { toast('按当前数据，这个日期范围已经没有记录了'); return; }
      var payload = buildDatesPayload(recs, e.params);
      toast('正在按原口径重新生成…', 1600);
      Native.exportFile(payload.text, payload.name, payload.mime).then(function () {
        Store.log('重新下载按日期导出 ' + recs.length + ' 条（' + payload.name + '）');
        toast('已按原口径重新导出 ' + recs.length + ' 条记录', 2400);
      }).catch(function (err) {
        var msg = (err && err.message) || String(err);
        if (msg.indexOf('取消') < 0) toast('重新下载失败：' + msg);
      });
      return;
    }
    // 周报 / 月报：按同一类型（周 / 月）的当前窗口重新生成（窗口会随时间前移）
    toast('正在重新生成' + ((e.params && e.params.isWeek) ? '周报' : '月报') + '…', 1600);
    doExportReport(!!(e.params && e.params.isWeek));
  }

  /* ---------------- 关于预测系统 ---------------- */
  var APP_VERSION = '2.38';
  /** 版本更新记录（最新的在最前）。date 用于展示，desc 为该版改动摘要。 */
  var CHANGELOG = [
    { ver: '2.38', date: '2027-01-02', tag: '当前版本', desc: '6/9 双向结构加固：字形选字优先取结构判读有把握的数字（避免左侧边框细条挤掉黄色真数字），并增加最大色道交叉验证，亮度通道没结论时补做 6/9 结构裁决；修复黄色 6 被读成 9（期 82104 红、82105 蓝）。' },
    { ver: '2.37', date: '2027-01-02', desc: '点「开始」后的第一帧立即直读期号/蓝/红（不再先等倒计时结束）；只有这一帧写不出完整数据（蓝/红没读全）才退回「倒计时等待新一期」的常规流程，直读成功即保存并回到倒计时读秒。' },
    { ver: '2.36', date: '2027-01-02', desc: '期号与倒计时识别接入 PP-OCRv6 small 主引擎（新增整行 readText，失败才回退 ML Kit/Tesseract），与红蓝同一引擎；抓帧实拍期号已抓帧但未读出时显示「未读出 · 本帧需复核」，倒计时等待新一期显示「等待新一期」，不再误显示成「等待抓帧」；已有上一期数字仍保留上一期。' },
    { ver: '2.35', date: '2027-01-02', desc: 'PP-OCR 识别前先紧贴墨迹外接框裁切再缩放到高 48，修复小字形被读错（证据图复测红 7 不再读成 8、红 9 不再读成 6，不像单字时自动退回整图缩放）；首页「采集引擎」标题旁新增当前使用的引擎名称（PP-OCRv6 small / ML Kit（回退）/ Tesseract / 演示识别）。' },
    { ver: '2.34', date: '2027-01-02', desc: '修复打开应用后采集健康诊断误显示「离线 OCR 主引擎未加载」：PP-OCRv6 small 改为应用启动 / 采集服务启动即在后台预热（拷贝模型 + 加载 MNN，不阻塞启动），诊断行按状态显示「正在加载… / PP-OCRv6 small 就绪 / 未就绪：原因」。' },
    { ver: '2.33', date: '2027-01-02', desc: '本地离线 OCR 主引擎换成 PP-OCRv6 small（MNN）：只带识别模型约 10.6MB + 官方字典，自写 Java 预处理/CTC 解码 + 预编译 arm64 原生库，不引入 OpenCV；引擎优先级 PP-OCRv6 → ML Kit → Tesseract，主引擎 A/B 都无结论时互相回退，32 位设备自动回退 ML Kit；字形否决链与期号识别不变。' },
    { ver: '2.30', date: '2027-01-02', desc: '悬浮窗三个黑点去掉长按门槛：按住后只要有拖动动作（滑动超过 6dp）就立即移动悬浮窗，松手保存位置并夹紧在屏内；没有拖动动作的单击照常打开本应用。设置页说明与透明度提示同步更新。' },
    { ver: '2.29', date: '2027-01-02', desc: '悬浮窗左上角「算力预测 / AI预测 · 期号」由半透明灰字改为不透明黑色（与概率、三个黑点、右上角「×」一致）；「我的 → 悬浮窗透明度」默认值从 65% 改为 100%（原生 DesktopState、Store、设置页滑块与兜底值同步），仍可在 20%–100% 范围内调节并持久化，不影响单击回应用、长按拖动、关闭与触摸穿透。' },
    { ver: '2.28', date: '2027-01-02', desc: '悬浮窗三个黑点交互调整：三个黑点与右上角黑色「×」并入标题/期号与概率同一行，不再单独占 24dp 一整行，期号与概率贴回窗口顶部；单击三个黑点回到本应用，长按 350ms 才进入拖动（长按成立前先滑动视为误触，不打开也不拖动），拖动仍夹紧在屏幕内并保存位置；热区窗口随三个黑点实际位置动态对齐，其余区域仍全部触摸穿透，透明度滑块不受影响。' },
    { ver: '2.27', date: '2027-01-02', desc: '悬浮窗改白色半透明背景 + 触摸穿透：内容窗口设 FLAG_NOT_TOUCHABLE，除顶部中间「三个黑点」把手与右上角黑色「×」两个独立透明热区窗口外，点击或滑动任意位置都透传给下层应用；按住三个黑点可拖动并自动夹紧在屏内、松手记住位置，点「×」只关闭悬浮窗不退出主应用，重新开启可恢复。设置页「桌面显示」新增整体透明度滑块（20%–100%，默认 65%），实时生效并持久化，仅改内容窗口 alpha，不影响拖动、关闭与穿透。' },
    { ver: '2.26', date: '2027-01-02', desc: '历史页「历史明细 / 导出记录」切换效果改为与首页「算力预测 / AI 预测」完全同款的分段页签，并随浅色 / 深色 / 赛博 / 液态玻璃 / 蜡笔小新 / 漫画波点 6 套皮肤自动变化（含霓虹发光、玻璃阴影、蓝红渐变、漫画倾斜等皮肤效果）；原来自定义样式的选中态仅灰底灰边，替换后选中对比更清晰，触控区也统一为 ≥44px。' },
    { ver: '2.25', date: '2027-01-02', desc: '三项「我的」页与证据细节优化：① AI 模型已就绪标签前显示最新训练日期（如「2027-01-02 · 已就绪」，导入新模型包后随之更新，悬浮提示带完整训练时间）；② 证据详情页底部「转发证据包」改为「删除证据」，移除重复删除按钮与转发逻辑，点删除后证据与徽标归零并回到列表；③ 备份与恢复的备份文件列表超过 3 份自动折叠，默认只列最近 3 份（按时间降序）并可展开全部 / 收起，每行精简为日期时间 + 体积 + 恢复，完整文件名悬浮可见。' },
    { ver: '2.24', date: '2027-01-02', desc: '悬浮窗终极6 四边红光：算力预测的终极6 概率过半（>50%，与 App 内 ultimate.hot 同口径）时，悬浮窗四条边出现向内渐隐的红色光带——同色 rgba(229,72,77)、同 0.7s 往返脉动（0.30~0.92）、按窗口圆角裁剪不溢出，概率回落到一半以下自动熄灭；系统开了「减少动态效果」时改为静态红光（0.72 档，同 App）。红光挂 ViewOverlay 叠加层实现，完全不参与布局，窗口尺寸、内容排布与拖动定位都不受影响；概率随预测推送一起下发并纳入去重签名，跨过阈值立即触发。' },
    { ver: '2.23', date: '2027-01-02', desc: '历史页新增「导出记录」tab：每次导出成功（全量备份 / 按日期导出 / 周报月报）都自动留一条清单——导出日期、导出数量、导出格式（全量备份 JSON、按日期 JSON/CSV、周报/月报 JSON，按日期条目还注明区间或日期个数），最多保留 50 条；每条带「重新下载」按钮，按原口径用当前数据重新生成并保存（按日期导出按同日期范围重筛，周报/月报按同类型窗口重新汇总），保存文件不用再去翻历史目录找上次的导出。' },
    { ver: '2.22', date: '2027-01-02', desc: '编辑历史记录时同步命中记录：以前编辑某条记录后，算力/AI 两套命中记录里同期的条目（实际结果、红蓝数字、期号、命中标记）与准确率计数都不跟随，统计出现「记录改对了、命中率没变」的错位；现在编辑保存时按编辑前的期号/红蓝找到关联命中条目一并改对——命中按原预测方向重算、计数先回退旧贡献再加回新贡献、改成和局只改展示不计数、改成「异常」等同删除并回退计数，操作日志注明同步条数。同时用合并后的总量数据（2190 期旧数据 + 新增期，共 2423 期）重训 4 个 XGBoost 内置模型，滚动回测指标随 meta 更新。' },
    { ver: '2.21', date: '2027-01-02', desc: '期 82866「蓝 4 识别成 6」证据复盘修复：① 证据错帧 —— 入库帧之后画面滚到历史行（期号 82841 蓝4），旧版一键纠正把最新帧的实拍与入库帧的识别值混在一包，证据里「识别 蓝6 / 实拍 蓝4」互相矛盾；现在 onData 与同帧实拍绑定成「入库帧」条目并缓存最近 6 帧，证据优先用入库帧自己的实拍与依据，期号对不上时在弹层、详情与摘要里明确警示。② 识别守卫 —— closed-top 4 的三角孔（小环、偏上）被 OCR 读成 6 时，新增「小环否决 6/9」：6/9 的环面积占比 ≥10%，字形只检出远小于该门槛的环且环位与 6/9 特征相反时，模板又明确倾向非 6/9 数字才把 6/9 改判。' },
    { ver: '2.20', date: '2027-01-01', desc: '修复悬浮窗每期新纪录到来时高度突然变短再恢复、趋势图跟着动一下：原生采集兜底 DesktopState.appendNativeCapture 仍按旧的 5 条上限写命中记录（v2.14 只改了 JS 与悬浮窗的 6 条），新一期先由原生写成 5 条让窗口变矮，随后 JS 推送 6 条才恢复。现在原生与 JS/悬浮窗统一保留 6 条（RECENT_MAX=6），原生写入的 6 条与 JS 推送逐条一致，高度与趋势图始终稳定。' },
    { ver: '2.19', date: '2027-01-01', desc: '修复悬浮窗命中记录刷新闪动：原先每秒定时刷新都新建 SpannableString 并无条件 lastView.setText()，即使内容未变也会触发 WRAP_CONTENT 窗口整块重排，新纪录到来时还会因「和/命中/未中」字数差异导致记录列宽跳动、连带趋势图左右晃。现在标题/概率/命中记录/描边全部加内容 diff，未变则一行不碰；新纪录到来才更新，并锁住记录列最小宽度防止宽度反复跳动。' },
    { ver: '2.18', date: '2027-01-01', desc: '修复拖动悬浮窗松手时窗口抖动：松手瞬间原先按屏宽预算放宽趋势图、又被系统窗口宽度上限钳制后自检收窄，来回一次形成可见抖动；现在拖动结束（ACTION_UP / ACTION_CANCEL）与首次定位都走封顶模式，不再放宽，松手后宽度恒定。' },
    { ver: '2.17', date: '2027-01-01', desc: '只改概率居中、不改变窗口高度与命中记录排布：沿用 v2.15 的紧凑顶行（标题 | 概率 | ×）与「6 条记录 + 16×6 趋势图」内容行（满 6 行底部对齐，记录下方无空白）；新增 centerProbOverTrend()，按趋势图实际位置动态计算顶行概率左边距，使其水平居中对齐趋势图中轴上方。' },
    { ver: '2.16', date: '2027-01-01', desc: '概率改回趋势图正上方并水平居中（用户最终确认）：顶行只留「AI预测 · 期号」与右上角 ×，右列为「概率（19sp，居中对齐趋势图中轴）+ 16×6 趋势图」，左列为前六期命中记录。内容行始终顶部对齐（取消满 6 行切底部对齐），左右两列顶部齐平，窗口高度紧贴内容、无上下空白和错落。' },
    { ver: '2.15', date: '2027-01-01', desc: '悬浮窗顶部空白优化（方案 A）：预测概率并入顶行，与「AI预测 · 期号」和右上角关闭叉同一行显示，删掉原先独占一行的概率与右列容器；下方直接是前六期命中记录与 16×6 趋势图，窗口高度再减约 60px，顶部不再留白。' },
    { ver: '2.14', date: '2027-01-01', desc: '悬浮窗三处布局优化：① 命中记录从 5 条增加到 6 条，与趋势图 6 行网格行数一致；② 窗口高度自适应内容——内容行由垂直居中改为顶部对齐，消除上下的空白；③ 概率（如「红大 78.5%」）由居中改为左对齐趋势图左缘。' },
    { ver: '2.13', date: '2027-01-01', desc: '悬浮窗改版：预测概率（如「红大 78.5%」）从左侧文字列移到趋势图正上方并水平居中，左侧只保留五期命中记录。修复趋势图每秒闪动：悬浮窗刷新周期按屏宽预算放宽趋势图、系统钳制窗口后再被自检收窄，宽度来回跳造成「闪现画面」；现在空闲刷新以窗口实际宽度封顶不再放宽，只有拖动结束时才允许重新放宽（拖回左侧仍可恢复 270dp 完整宽度），16 列始终完整。' },
    { ver: '2.12', date: '2027-01-01', desc: '修复悬浮窗趋势图右侧 1~2 列被裁的显示 bug：悬浮窗是可拖动的自适应窗口，系统只允许窗口从当前位置延伸到屏幕右缘，旧逻辑按整条屏宽计算趋势图可用宽度，窗口拖到偏右时内容超宽被窗口边界直接裁掉。现在按「屏宽 − 窗口 x 坐标」计算可用宽度，窗口位置落定后拟合、拖动结束后重新拟合（拖回左侧可自动恢复 270dp 完整宽度），并新增布局自检兜底：内容超宽时按差值收窄趋势图并夹紧窗口，16 列在任何位置都完整可见。' },
    { ver: '2.11', date: '2027-01-01', desc: '悬浮窗布局微调：趋势图默认宽度 240dp → 270dp（窗口加长一格，格边长约 15.4dp、高约 106dp），与命中记录之间的水平间距从 4dp 收紧到 1dp（根容器内边距同步收窄），趋势图视觉上直接贴住记录列；窄屏自适应保底从 120dp 提到 140dp，放不下仍自动收窄，16 列始终完整可见。' },
    { ver: '2.10', date: '2027-01-01', desc: '悬浮窗趋势图再放大一档（200dp → 240dp，仍 16 列 × 6 行，格边长约 11dp → 13.5dp、高约 93dp），并在命中记录满 5 行时把内容行改为底部对齐：趋势图最后一行与命中记录最后一条（最新一期）齐平，整块高度也和左侧「主文字 + 五条记录」对齐，不再悬在中间；记录不足 5 行时仍保持垂直居中。窄屏按屏宽与文字列宽度自动收窄（上限 240dp），不裁最右一列。' },
    { ver: '2.09', date: '2027-01-01', desc: '红 9 被识别成 6 修复：圆体/粗体的 9 在环的收笔处常留 2~3px 的缝，原图与膨胀 1px 都围不出闭合环，6/9 环位裁决整个缺席、只能靠 OCR/模板猜；现在两级都没环时继续膨胀到 2~3px 给环封口（只认 ≥10% 字框的大孔，实测无环数字的假孔 ≤4.5%），真 9 补出偏上环 + 环下墨多，裁决改回 9。悬浮窗趋势图放大（160dp → 200dp，格更大、圈更清楚），关闭叉 × 移到悬浮窗最右上角（根容器改 RelativeLayout，锚定父容器右边界）。' },
    { ver: '2.08', date: '2027-01-01', desc: '「开启悬浮窗」入口挪到「我的」页面顶部：原先埋在设置页底部的「桌面显示」面板整块上移到「我的」页最上方（第一个面板），进来就能看到「开启悬浮窗」按钮与状态徽标，不用滚到最底下找；面板内容（说明气泡、权限提示、按钮文案）与开关逻辑不变，只是换了位置。' },
    { ver: '2.07', date: '2027-01-01', desc: '悬浮窗右侧缩小版实时趋势图改为固定 16 列 × 6 行网格：格边长由宽度反推（约 8.5dp），行数恒为 6，网格在视图内垂直居中；白色半透明小格铺满 16×6（空格同样绘制），结果圈落在格心，口径不变（红圈红大、蓝圈蓝大、红圈写 6 终极6、绿横线为和局且不占格），最新一期仍在最右下；行高取「左侧内容列高」与「6 行网格高」的较大值，内容多时以内容列为准；结果序列随悬浮窗推送下发（最近 60 期）并由原生采集兜底追加。' },
    { ver: '2.06', date: '2027-01-01', desc: '桌面实时悬浮窗右侧新增缩小版实时趋势图（横条 16 列）：悬浮窗内改为「左文字、右趋势」的横排，总高度不变（趋势图高度由内容列撑开对齐）；趋势图铺满白色半透明小格形成网格（空格同样绘制），结果圈落在格心，口径与首页趋势图一致（红圈=红大、蓝圈=蓝大、红圈中央写 6=终极6、绿色横线=和局且不占格），最新一期在最右下角；结果序列随悬浮窗推送一并传下（最近 60 期），原生采集侧同步兜底追加，JS 掉线也不断更；趋势变化纳入推送去重签名，新一期到达即刷新。' },
    { ver: '2.05', date: '2027-01-01', desc: '复盘卡片皮肤定为「金币元宝」并重做整卡版式：暖白宣纸底上铺一层极淡方孔钱暗纹做肌理（只作底纹不抢字），页眉右侧、面板下方窄缝与底部三处布置金币与金元宝，底部成堆营造金银满堂；金元宝按实物参考图重画为宽扁大碗 + 两端外翻厚圆唇 + 中央宽馒头鼓包 + 碗口深暗内壁 + 左上缎面弧形高光，并同步提供银白冷色变体（准确率低的一侧改用银色面板即用此造型）；整卡加双线金框收边、四角斜放元宝与细碎金屑点缀，实测命中率标题与页脚说明保留，尺寸仍为 720×1080。' },
    { ver: '2.04', date: '2027-01-01', desc: '抓帧识别新增「本期不准？一键纠正」人工确认闭环：实拍三格旁一键打开纠错弹层，展示期号/蓝/红原图与原生识别依据，选对正确数字后自动改对本期记录并重算判定结果；同时把三格原图、识别依据、识别值 vs 正确值、版本与时间线打包成自包含纠错证据留存在本机，可在「设置 → 识别纠错证据」查看、转发或下载证据包（JSON 含原图）与证据图（PNG），方便发给开发者定位并修复识别 bug；复盘卡片改为「金银满堂」白底皮肤（白底 + 金币 / 金元宝铺底，元宝重画为经典造型；准确率高的一侧用金色面板、另一侧银色），并去掉实时比分与下一期统计推测，只保留实测命中率与四项概率（720×1080）。' },
    { ver: '2.03', date: '2027-01-01', desc: '期号去重范围收窄为「最近 2 期 + 5 分钟时间窗口」：只与最近 2 条已保存记录比对，且同号时间差在 5 分钟内才判重复，拦住同一期连续多帧与短时滞后帧；期号回绕、导入的历史旧期号或间隔超 5 分钟的同号不再被误判为重复，可正常新增（不漏采）；时间线与操作日志同步注明去重范围。' },
    { ver: '2.02', date: '2027-01-01', desc: '复盘卡片重做准确率主视觉：并排两块发光引擎面板并明确标注「算力预测」「AI 预测」，各自显示超大发光百分数、环形进度弧、跑赢基线标签与最近 10 期命中/未命中/和局方块，命中率更高的一侧标金色「领先」；命中率口径与首页一致（样本外逐期回放优先，样本不足回退本机累计校验），下一期推测标注「算力预测」；卡片尺寸 720×1440。点击「复盘卡片」先生成预览弹层，可直接点「转发」调起系统分享面板发送图片，或点「下载」保存 PNG；浏览器不支持文件分享时给出明确提示。撤销提示条改为单行不折行，窄屏不再被挤成多行。' },
    { ver: '2.01', date: '2027-01-01', desc: '删除历史记录时同步删除对应的命中记录：算力预测与 AI 预测两套命中记录（首页命中记录列表、悬浮窗前五期、复盘卡片与周报回放）按期号一并移除，准确率计数同步回退（和局条目只移除展示、不扣计数）；无期号记录按红蓝数字匹配对应条目；撤销删除时记录、命中记录与计数原样恢复，操作日志注明同步删除 / 恢复的条数。' },
    { ver: '2.00', date: '2027-01-01', desc: '抓帧识别保存前按期号去重：同一期号已存在就不再新增记录（同一期连续多帧只保留第一条，日志只记一次，抓帧期号格显示「已存在」）；数字 9 偶发识别成 6 再加固：6/9 字形裁决加入模板相似度证据（权重 2），环位/笔画量打平时以模板兜底，单项几何证据出错不再把真 9 判成 6。' },
    { ver: '1.99', date: '2026-12-31', desc: '历史记录可编辑 / 删除 / 补录（删除后 6 秒内可撤销，补录按时间插入并自动校正待校验期号）；首页新增「复盘卡片」按钮，把当前期比分、四项概率、下一期推测与最近 10 期命中回放导出为 PNG；检查到新版本后「关于预测系统」与「检查更新」显示红点，新增「仅 Wi-Fi 下载更新」开关（默认开启），更新包支持断点续传并校验 SHA-256。' },
    { ver: '1.98', date: '2026-12-30', desc: '历史页底部「清空全部历史」改名为「清空数据」，并挪到上方按钮栏「导入数据」后面；底部危险区整块移除，页面更紧凑。' },
    { ver: '1.97', date: '2026-12-30', desc: '小火箭尾焰换成「星尘银河」风格：金粉星屑从喷口散开后减速上浮，约三分之一是旋转闪烁的十字星芒，带残影拖尾与喷口柔光；深色皮肤发光叠加，浅色皮肤自动改用饱和色实绘，两种底色都清晰可见。' },
    { ver: '1.96', date: '2026-12-30', desc: '小火箭粒子喷火重做（火焰随年龄从白热连续降温到暗红、火星受重力下坠并拖尾、冷烟上浮、粒子按速度拉伸运动模糊、点火闪光与喷口炽光），观感更接近真实尾焰；「我的」页面滑到底部也出现小火箭。' },
    { ver: '1.95', date: '2026-12-30', desc: '小火箭细节调整：去掉圆形底座与阴影描边，火箭直接浮在页面上；点击后粒子只从火箭尾部喷口发出（不再跑到左上角）；火箭向上起飞并渐隐，不再突然消失。' },
    { ver: '1.94', date: '2026-12-30', desc: '首页 / 历史 / 规律页滑到最底部时右下角出现小火箭，点击直达顶部并触发尾部粒子喷火特效。' },
    { ver: '1.93', date: '2026-12-30', desc: '规律页「关注模式」的长说明收进标题旁的问号气泡，页面只留一行简短提示，释放版面。' },
    { ver: '1.92', date: '2026-12-30', desc: '隐藏「我的 → 采集健康」诊断模块，不再在页面显示（保留内部节点与逻辑，不影响采集与诊断功能）；同步线上 v1.91 的四选区启动校验。' },
    { ver: '1.91', date: '2026-12-29', desc: '点「开始」时改为必须已框选全部四个选区（蓝、红、期号、倒计时）：缺哪个就提示还缺哪个，并且不会启动采集。' },
    { ver: '1.90', date: '2026-12-29', desc: '两处收尾：① 切回 App 仍闪白——真机日志显示系统在任务切换时加的启动窗口（Splash Screen）把透明 windowBackground 回退成纯白 ffffffff，改为关闭启动预览窗口（windowDisablePreview），切回直接由皮肤底色窗口接管；② 后台排队的 captureData 消息回前台后按旧顺序补送会被重复处理（同一期入库两次、命中记录乱序），去重从「只比上一个时间戳」改为「最近 200 个已处理时间戳集合」。' },
    { ver: '1.89', date: '2026-12-29', desc: '用真机日志查清「悬浮窗两期后停更」的真正原因：后台时 Capacitor 的 notifyListeners（WebMessageListener.postMessage）被渲染进程排队，直到切回前台才一次性送达（所以 App 里数据都在、悬浮窗停在旧数据），而 bridge.eval 的 evaluateJavascript 后台能立即执行。修复：① 每次识别成功除 notifyListeners 外再走 bridge.eval 直投页面（两条通道按时间戳去重，不重复入库）；② 原生侧防回退——原生刚更新的新一期不会被迟到的 JS 推送顶回旧值（不再出现新一期闪一下又消失）；③ 启动窗口 windowBackground 也改透明，从悬浮窗切回 App 的启动窗口不再闪浅色。' },
    { ver: '1.88', date: '2026-12-29', desc: '悬浮窗「两三期后停更」再加固 + 定位用的诊断：① 每次采集成功都由原生把悬浮窗的最新期号/比分/命中记录刷新一遍（不再只在页面被回收时才兜底），JS 在线时随后推权威数据覆盖，JS 掉线或推送丢失时悬浮窗也照常一期期往前走；② 「我的 → 采集健康」新增「悬浮窗刷新」一行：JS 推送次数/最后推送时间、原生续读次数、视图刷新次数、窗口是否挂载，以及原生视图刷新/refresh 异常原文（以前被静默吞掉），能直接看出卡在 JS 推送、原生写入还是视图刷新；③ 推送被原生拒绝（桥不在/参数非法）时写入操作日志。' },
    { ver: '1.87', date: '2026-12-29', desc: '悬浮窗在后台停更的真正原因：页面（Activity）被系统回收后 WebView 销毁、JS 不再推送，悬浮窗只能停在旧数据。修复：① 原生兜底——页面不在时由采集线程直接更新悬浮窗的最新期号、最新比分与前五期命中记录（按最后一次预测的倾向判定命中，口径同 JS），概率保留最后一次预测值，回到 App 后立刻刷新；② 启动窗口改透明（皮肤底色改由 onCreate 在 super 之前写入窗口，暗色/赛博等皮肤切回不再闪白）；③ 新增「后台页面回收」诊断（采集健康面板 + 日志页记录回收次数与补发期数）。' },
    { ver: '1.86', date: '2026-12-29', desc: '修复悬浮窗跑两期左右就不再刷新（App 内仍正常读取）：把「悬浮窗推送」与界面渲染彻底解耦——新数据到达时各视图分段 try/catch，无论哪块渲染出错都会单独把最新倾向/概率/前五期记录推给原生，并把渲染异常写进日志页便于定位；新增 5 秒推送心跳与原生看门狗（悬浮窗每秒巡检推送时间，超过 15 秒没新数据就通知页面立刻重推），形成闭环自愈；原生插件方法在桥已销毁时不再空指针。' },
    { ver: '1.85', date: '2026-12-29', desc: '修复悬浮窗运行一段时间后点悬浮窗切回 App 会闪一下白屏：接入系统 SplashScreen（windowSplashScreenBackground + postSplashScreenTheme）并改为与当前皮肤一致的窗口底色，换肤时把底色同步给原生（写入本地配置，Activity 重建后直接恢复），冷启动与重建都不再闪白；悬浮窗继续由带常驻通知的前台服务托管（通知 ID 改 9104，不再与采集告警撞号），服务被系统重启时按 Application Context 重新挂载，切回 App 期间采集到的数据先入队、桥恢复后补发；插件销毁时清掉静态引用，避免 Activity / WebView 泄漏。' },
    { ver: '1.84', date: '2026-12-29', desc: '实时悬浮窗第二行改为只显示概率大的一侧（不再显示另一侧）；新增每秒自动重读最新数据并重绘的兜底，避免运行几期后偶尔停在旧画面。' },
    { ver: '1.83', date: '2026-12-29', desc: '实时悬浮窗第二行同时显示两侧概率（倾向侧在前、红蓝各自上色），去掉原来的第三行副行，下面直接接前五期命中记录。' },
    { ver: '1.82', date: '2026-12-29', desc: '「我的」页主题皮肤 4 个按钮固定一行展示（窄屏收紧字号与内边距，不再折成 2×2）；移除桌面小组件入口与原生实现，桌面显示只保留实时悬浮窗；实时悬浮窗改为「算力预测 / AI预测 · 最新期号」标题、另一侧概率副行，底部列出前五期命中记录（期号 · 比分 · 是否命中，命中红/未中绿）；首页刷新改用预置基线与分帧异步回放，加载更快；倒计时读秒阶段抓帧实拍三格表头不再显示「倒计时中」，蓝/红直接显示识别出的数字、期号保留上一期状态；采集引擎面板隐藏「基准图」行。' },
    { ver: '1.81', date: '2026-12-29', desc: '全部 6 个皮肤下顶栏「停止」按钮改成醒目的红色实底 + 白字 + 实心方块图标（原来和「选区」同为灰底细边，混在顶栏里看不出来）：浅色 / 深色 #c9302c、赛博霓虹粉 #ff3d81 深字发光、液态玻璃半透红玻璃、蜡笔小新 #c8102e 白描边硬投影、漫画波点 #b8102c 白描边黄硬投影；字/底对比全部 ≥ 4.5，禁用态仍保持 45% 压暗。' },
    { ver: '1.80', date: '2026-12-29', desc: '蜡笔小新 / 漫画波点两个皮肤下，把「实测命中率 vs 基线」与下面的「命中记录」合成同一个模块：整组只留外层一张卡（#accGroup 出边框 / 圆角 / 阴影），内层 .acc-card 改为透明无框，命中记录不再掉在卡片外面；漫画波点分隔线改 2px 粗虚线。其余皮肤不受影响。' },
    { ver: '1.79', date: '2026-12-29', desc: '采集计数区重排：「按期号写入」并入第一行第 2 位，与「抓帧 / 识别保存 / 识别失败」同一行四列（启用期号时 4 列等宽，未启用时收回 3 列），不再单独占第二行、不再折行；320/360/390 三档实测四格同一行、文字不裁切不换行、无横向溢出。' },
    { ver: '1.78', date: '2026-12-29', desc: '抓帧模块去掉「无变化跳过 / 同号重复跳过 / 期号未读出回退 / 推断漏采期数」四类判定：每帧识别成功的红蓝都直接写入，期号相同或红蓝数字相同也照常保存，期号未读出时不带期号保存，不再回退画面判定，也不再推断漏采期数；同步移除界面上的四个对应计数。首页算力预测页签移除六算法柱状图（六路实测命中率明细表）。' },
    { ver: '1.77', date: '2026-12-29', desc: '修复设置页「主题皮肤」4 个按钮在窄屏把整页撑出横向滚动（进而让 fixed 顶栏 / 底栏错位、看起来像底栏消失）：主题网格列宽改用 minmax(0,1fr) 允许收缩、按钮 min-width:0 并收缩色块与内边距；宽度 <390px 时皮肤组改 2×2 排布，320/360/390 三档实测无溢出、文字不裁切、按钮仍 ≥44px。' },
    { ver: '1.76', date: '2026-12-29', desc: '新增第 4 套主题皮肤「漫画波点」：奶油白底 + 黑色小圆点波点背景、粗黑描边与硬投影、猩红斜切标题条与贴纸期号徽章、斜切激活页签，黑白波点 + 强漫画风。同时移除顶部「屏幕采集 / 未采集」整条控制条（采集状态改由开始按钮的采集中态表达，顶栏副标题保留采集方式），顶栏右侧保留选区 / 开始 / 停止按钮，首页首屏上移一条控制条高度。' },
    { ver: '1.75', date: '2026-12-28', desc: '移除「实时屏幕数据」区块更新数据时的换号特效：蜡笔小新主题下蓝/红号码变化不再播放蓝白红横向扫光、数字周围扩散的蓝/红能量环与数字脉冲，号码更新只静默刷新数字（JS 侧删掉 playNumberWave 及换号检测，CSS 侧删掉 wave-fire / wave-blue / wave-red、::before / ::after 伪元素与 cast-wave-sweep / cast-wave-ring / cast-num-pop 关键帧）。同步更新 tests/action-theme.test.js 的行为断言为「连续换号只更新数字、不出现任何光波类与动画」。' },
    { ver: '1.74', date: '2026-12-28', desc: '继续加固「蜡笔小新皮肤下新一期数据到来时顶栏 / 底栏闪一下」（尤其是 App 缩成小窗口 / 分屏时仍会闪）。根因：小窗口下 WebView 合成层预算收紧、常降级为软件光栅化，v1.73 的 will-change 只是优化提示不足以保证独立层，且顶栏状态点的呼吸动画没有独立层持续重绘顶栏、页面与导航的 transition 在窗口变化时放大重绘。修复（纯 CSS、视觉零变化）：背景层加 translateZ(0) + will-change:transform + contain:layout paint style，缓存三层渐变（含 repeating-conic-gradient 放射网格）的光栅化结果不再每帧重算；三条导航显式 translateX(-50%) translateZ(0)（保留居中）+ backface-visibility:hidden + will-change:transform 并关闭 transition；顶栏状态点单独提升为合成层（will-change:opacity + translateZ(0)）；蜡笔小新主题的 html / body 关闭 transition。' },
    { ver: '1.73', date: '2026-12-28', desc: '修复「蜡笔小新皮肤下，新一期数据到来时顶栏 / 底栏闪一下」（非终极6、无红光场景）。两处根因：① 主题背景直接挂在 body 上并用了 background-attachment:fixed 的三层大渐变（含 repeating-conic-gradient 放射网格），每期数据到来触发内容重绘（历史表、趋势图、概率卡闪烁、换号光波）都会连带固定附件背景整屏重刷；② 顶栏 / 控制条 / 底栏只有不透明纯色、没有独立合成层，重绘光栅化时跟内容在同一批 tile 上，WebView 下就表现为导航栏「闪一下又恢复」（cyber / glass 主题导航带 backdrop-filter 自带合成层，所以不受影响）。修复：背景整体搬到 body::before 独立固定层（position:fixed + z-index:-1 垫底，body 透明，删掉 background-attachment:fixed），三层渐变图案与观感完全不变；三条导航栏加 will-change:transform 强制独立合成层双保险。' },
    { ver: '1.72', date: '2026-12-28', desc: '四处修复。① 抓帧实拍蓝/红表头重复文字：表头已有粗体「蓝」「红」，原生回传的标注又带「蓝：」「红：」前缀，界面显示前统一剥掉开头的颜色标签，不再出现「蓝 蓝：倒计时中」。② 修复「红 0 被识别成红 1」：字形分析给出「单个居中大环」结构证据（真 0 特征）时，硬否决 OCR/模板读出的 1/2/3/5/7 并纠回 0，同时阻止模板再把 0 拉回 1；真 1/6/9、假光晕环与双环 8 不受影响。③ 首页四处问号按钮（口径声明 / 实测判定 / 六路脚注 / 序列模式剔除提示）与前面文字垂直居中对齐，不再整体下沉 3px。④ 「我的 → 关于预测系统」行后面的问号已去掉，行样式恢复简洁。' },
    { ver: '1.71', date: '2026-12-28', desc: '四处改进。① 终极6 概率过半时的红光只保留屏幕左右两条全高光带，去掉上下两边（避免上下光带压在导航栏上）；左右两条从屏幕最上到最下全屏展示，宽度 34px 向内侧渐隐，仍不拦截点击。② 首页长字段收进问号气泡：预测口径声明、实测判定句、六路明细脚注、序列模式剔除提示都压成一行短摘要 + 问号按钮，点问号弹出完整说明（含免责声明、p 值与 pp 解释），首页不再被大段文字占位。③ 用新增数据重训 AI 模型：合并 715 条新记录与历史数据共 2190 条，重训大小 / 蓝单双 / 红单双 / 终极6 四个 XGBoost 模型（训练样本 1839、39 折滚动回测 1539 期），模型包已打包进 App。④ 滚动回测口径与诚实结论保持不变。' },
    { ver: '1.70', date: '2026-12-28', desc: '修复两个界面问题。① 算力预测 / AI 预测页签切换无效：口径声明函数引用了未声明的 state 变量，点 AI 预测时渲染中断、页面停在原页签；已补上声明，两个页签可正常来回切换，徽章与口径声明同步更新。② 蜡笔小新皮肤实时数据变化时顶部/底部导航栏样式突然闪一下又恢复：终极6 概率过半时的全屏红光层层级过高（z-index 900），上下两条 34px 光带压在导航栏（z-index 40）上，数据变化让概率在 50% 附近反复越线、红光反复亮灭；已把红光层降到导航栏之下（z-index 30），红光仍显示但不遮挡导航。' },
    { ver: '1.69', date: '2026-12-28', desc: '三处改进。① AI 预测实测命中率与算力预测完全同口径：不再展示训练时的验证集准确率，改为样本外逐期回放实测（逐期回放历史、每期只用此前数据推理），同样显示「命中 X / Y 期」、同窗口恒猜多数侧的基线对照，模型未就绪或样本不足时如实降级显示本机累计准确率。② 去掉所有「滚动回测」字样，统一为「样本外回放」。③ 历史模块导入数据改为增量合并：期号相同 → 覆盖更新（修正误录），新期号 → 追加，现有数据不会被删除；JSON 备份、CSV、自动备份恢复、外部分享备份四条导入路径全部生效，导入结果提示新增/更新条数。' },
    { ver: '1.68', date: '2026-12-28', desc: '修复「倒计时读秒阶段抓帧实拍被清成占位、样式变形」与「设置轮询间隔无效」两个问题。① 倒计时读秒阶段不再每秒清空抓帧实拍：旧版每 1 秒把期号/蓝/红三格刷成「等待倒计时结束」占位文字，与旧图叠加、期号格缩成 10px 小字导致布局变形。现在倒计时阶段直接回传当前帧蓝/红选区实拍（下一期实时画面），期号格保留上一期识别数字并标注「倒计时中」，布局稳定不变形；识别阶段的单帧未读出同样保留上一期数字，不再闪「等待抓帧」。② 轮询间隔设置彻底修复：Capacitor 的 getLong() 只认 Long 类型，JS 传来的 JSON 数字会静默落回默认值 10000，导致设置 2/5 秒永远无效——改用兼容数值读取。同时新增采集中即时生效通道：正在采集时修改轮询间隔，直接下发前台服务，下一帧立即按新周期抓帧，不用停止再开始。' },
    { ver: '1.67', date: '2026-12-28', desc: '修复「期号与蓝红抓帧一直停在等待倒计时、永远不抓帧」：该软件倒计时不会出现 0（尾段走完直接跳回下一轮开头），旧版只在读到 0 或连续两帧读不出时才结束倒计时，所以会永远卡在等待状态。现在倒计时读数一旦变大（回到下一轮开头）立即判定倒计时结束并开始抓帧识别期号与红蓝；仍兼容读到 0 与连续两帧读不出；另加「读数连续 8 帧完全不变」（疑似误读/框偏）兜底，避免无限等待。' },
    { ver: '1.66', date: '2026-12-28', desc: '终极6 概率过半的屏幕四边红光明显增强：边光宽度 26px→34px、峰值透明度大幅提高（动画幅度 0.12~0.42 → 0.30~0.92，边光底色透明度 0.62→0.95），并且闪动频率与终极6概率数字的闪动完全一致（同为 0.7 秒往返节奏），不再出现数字闪得快、边光慢悠悠的情况；减少动态效果设置下静态红光也相应加浓。' },
    { ver: '1.65', date: '2026-12-28', desc: '新增可选「倒计时选区」：框选界面增加青色倒计时框（再点一次可取消），与蓝/红/期号一起记忆，选区协议扩展为「蓝;红[;期号][;倒计时]」并保持旧版兼容。启用后采集引擎按阶段轮询：① 每 1 秒抓帧读取倒计时数字（支持补零、中文文案、mm:ss），实时同步到采集引擎面板与「倒计时中」徽标，此阶段不识别红蓝也不写数据；② 倒计时结束（读到 0 或连续两帧读不出）立即抓帧识别期号与红蓝数字；③ 没识别出来（识别失败或需复核）则每 2 秒抓帧一次重试，连续 60 秒仍未识别主动提醒；④ 识别出来后回到倒计时阶段重新读取选区倒计时。未框倒计时框时完全沿用原有采集链路。' },
    { ver: '1.64', date: '2026-12-27', desc: '四个采集与提醒问题一次修好。① 终极6 概率过半时屏幕四条边闪动透明淡淡红光（不拦截点击、不遮挡内容，尊重减少动态效果设置）。② 抓帧实拍期号格不再显示期号截图，直接显示本帧抓帧识别出的具体数字，采集前显示「等待抓帧」。③ 「期号判定」与抓帧识别期号同步：每帧把识别期号回传界面，与期号格数字始终一致并标注「判定中 / 已写入」，同时把已写入期号单独记账，避免待写入新期被误判为重复。④ 修偶发识别成功却不保存、跳过一两期才保存：原生回调补传识别期号与已写入期号、期号区画面变化时不再短路跳过；期号判定器对「期号 OCR 滞后 / 回退」暂存候选，连续两帧数字一致即按推断新期补写，并按补写后的期号回传保存。' },
    { ver: '1.63', date: '2026-12-27', desc: '抓帧实拍标题「每帧更新」改为「每期更新」，去掉「三个选区各认一个数字」副标题；「我的」页把 12 段大段说明文字（采集链路、识别引擎、屏幕常亮、选区记忆、倒计时浮层、采集健康、备份与恢复、AI 模型、桌面显示、悬浮窗、小组件、免责声明）收进对应位置的问号按钮，点问号弹出气泡说明，页面更清爽。' },
    { ver: '1.62', date: '2026-12-27', desc: '抓帧实拍模块重排：期号、蓝、红三张实拍合并为同一行三列并排（期号在第一位），并调整选框尺寸使三者刚好排成一行；未启用期号选区时蓝 / 红自动均分整行。同时移除历史页「更多导出」里的「导出当天数据」按钮（按日期导出已覆盖该场景）。' },
    { ver: '1.61', date: '2026-12-27', desc: '界面可访问性与历史页重构（首页视觉不变）。① 无障碍与键盘：放开双指缩放，补语义 h1、全局 :focus-visible 焦点样式、全部表单标签；5 个弹层统一声明 dialog/aria-modal/aria-labelledby，支持 Esc 关闭、Tab 焦点陷阱与关闭后焦点归位。② 历史页：8 个同权按钮收成「筛选 + 主导出备份 + 更多导出 + 导入」两行，清空移到独立危险区并加确认提示；空状态换成角色插画 +「去开始采集 / 使用方法」引导。③ 主题与触控：主题拆为「明暗模式 / 主题皮肤」两组并加色块预览，按钮与控件触控目标统一 ≥44px，主按钮改用同色系加深 token 保证白字对比度达标。' },
    { ver: '1.60', date: '2026-12-26', desc: '终极6 命中新增「金币叮咚」提示音（用户从 5 个候选试听中选定 1 号）：触发瞬间短震 180ms，0.5 秒后响三声上行清脆铃音 + 高音泛音（Web Audio 纯本地合成，不联网、不增 APK 体积），随后特效满强度保持 3 秒、3 秒后 2 秒渐隐；点「开始」或任意首次交互时解锁音频，避免后台命中被 WebView 静音。' },
    { ver: '1.59', date: '2026-12-26', desc: '终极6 命中特效放慢：开出终极6 时先短震 180ms（安装版走原生 Vibrator，浏览器回退 Vibration API），随后撒花 / 礼炮 /「终极6!」文字满强度保持 3 秒，3 秒后再用 2 秒逐渐淡出消失（此前文字 1.8 秒就结束、粒子一两秒落光，一闪而过）；礼炮在 3 秒内分批补放，纸片下落更慢并带左右摆动。' },
    { ver: '1.58', date: '2026-12-26', desc: '修「采集健康」面板点「刷新诊断」无反应、无提示：刷新时按钮显示「刷新中…」并禁用，完成后显示「最近刷新」时间与徽标（正常/授权失效）、弹提示「诊断已刷新」；浏览器预览点刷新会提示「完整诊断请在安装版查看」；原生诊断桥调用失败时如实显示「读取失败」并提示错误原因，不再被误报成「授权失效」。' },
    { ver: '1.57', date: '2026-12-26', desc: '数据安全与可观测性三件套。① 自动本地备份：每天首次打开自动把全部数据备份到应用私有目录（无需存储权限），保留最近 7 份滚动快照，可与手动导出同格式互恢复；超过 3 天没成功备份，首页出现提醒条，「我的」新增「备份与恢复」面板可立即备份、查看与恢复。② 采集失效系统通知：后台采集被系统停止（锁屏 / 其他录屏抢占 / 系统回收）或建通道失败时，除界面复位外再发一条系统通知，点击直达应用重新授权——以前只能回 App 才发现已经停采几小时。③ 采集健康面板：「我的」新增诊断页，集中显示投影授权、采集服务、识别引擎、最近原生错误与本次采集心跳（抓帧/保存/失败计数、期号判定统计），采集异常时截图这一页即可定位。④ 周报 / 月报导出：历史页新增两个按钮，把近 7 天 / 30 天的样本量、四项概率（并与上一窗口对比）、推测与 AI 预测命中率、数据质量汇总成现成结论，JSON 导出含每日明细。' },
    { ver: '1.56', date: '2026-12-26', desc: '修「点开始就报 getMediaProjection 返回 null、无法开始采集」：v1.55 在建立投影会话前先回收上一轮残留，但回收动作把本次刚拿到的授权 token 一起清空了，导致随后向系统申请投影时拿到的是空授权而失败。现在先把本次 token 取出来再回收旧会话，重新授权 / 直接点开始都能正常建立采集通道。' },
    { ver: '1.55', date: '2026-12-26', desc: '修复抓帧识别模块长时间运行（约两小时）后不再识别、界面却仍显示「采集中」的问题。① 投影失效自愈：系统停止屏幕采集（锁屏、其他录屏抢占、系统回收）时立即释放 ImageReader（2 张全屏 RGBA 缓冲约 20MB）与虚拟显示并通知界面复位为「未采集」、提示重新授权；采集服务在投影失效后停止空转轮询。② 界面识别 stop 事件：之前原生发了 stop 但界面不处理，导致状态卡在「采集中」、永远没数据也毫无提示；现在会复位状态、写日志并弹窗提示，且同一状态只提示一次。③ 连续无帧 / 连续识别失败主动上报：连续 6 次抓不到画面、连续 8 帧识别不出数字时主动提示，让链路失效可见。④ 采集心跳看门狗：长时间收不到原生事件时自动向原生核对状态，发现授权已被收回就复位并引导重新授权；回到前台也会立刻自检一次。⑤ ML Kit 侧防泄漏：识别器每成功识别 300 次或累计失败 3 次就 close 并重建；某次识别超时后记录卡住的任务、卡住期间不再压新任务（该 SDK 的 Task 不支持 cancel），卡住超 30 秒重建识别器；连续失败 6 次时暂由 Tesseract 兜底，冷却 60 秒后重新试用。⑥ 重新授权时先回收上一轮残留的 ImageReader 与抓帧线程；旧会话迟到的 onStop 回调做了代次校验，不会误清新会话。⑦ 新增采集链路自愈回归测试（原生 stop 复位、重复 stop 只提示一次、心跳自检、连续失败提示）。' },
    { ver: '1.54', date: '2026-12-25', desc: '「红蓝联名」主题更名为「蜡笔小新」（仅主题名称与设置页按钮文字调整，主题内角色阵容、配色与光波特效保持不变）。' },
    { ver: '1.53', date: '2026-12-25', desc: '红蓝联名主题细节打磨：① 顶栏/控制栏/底栏统一为深蓝纯色，去掉左右蓝红硬切色块；② 移除实时屏幕数据下方的大块「动感光波」角色横幅，界面更清爽；③ 蓝色/红色数值卡守护角色右移并缩小后统一等高底对齐，不再遮挡数字；④ 每次换号（蓝或红数字变化）时触发一次光波特效：蓝白红横向扫光 + 数字周围扩散的蓝/红能量环 + 数字脉冲，首次加载不触发、连续换号可重播，尊重「减少动态效果」；⑤ 概率卡「终极6」角标换成小葵（野原向日葵）头像。' },
    { ver: '1.52', date: '2026-12-25', desc: '新增「红蓝联名」外观主题（动感超人 × 小新，G1 红蓝对撞加强光晕版）：红蓝双色融入底幕、顶栏、按钮、数值卡与蓝白红动感光波，真实角色沿轮廓泛柔和蓝／红光并带轻微呼吸光效；设置页新增主题入口，兼容原有主色调与「减少动态效果」设置。' },
    { ver: '1.51', date: '2026-12-24', desc: '合并 2026-12-24 新增期数据（274 期）后全量重训 4 个内置 AI 模型：训练数据 1201 → 1475 期，过滤序列 1240 期，滚动回测 24 折 / 939 期。大小命中 47.60%（多数类基线 56.02%，AUC 0.4706）、蓝单双 51.76%（基线 47.07%，AUC 0.5301）、红单双 50.48%（基线 50.69%，AUC 0.5021）、终极6 92.65%（基线 94.36%，AUC 0.4865）；除蓝单双仍为微弱信号外，其余仍无可用信号。' },
    { ver: '1.50', date: '2026-12-24', desc: '选区界面提示文字移到屏幕底部（按钮栏上方），不再遮住顶部期号框与选框；提示更紧凑居中。' },
    { ver: '1.49', date: '2026-12-24', desc: '首页移除「录制样本核对」模块并清理对应代码，同时把「采集中」按钮图标换成一只会轻轻点头的小猫脸（眯眼笑、粉腮红、奶黄脸），三种主题下都清晰可辨，尊重系统「减少动态效果」设置。期号优先采集判定与可选期号选区保持不变。' },
    { ver: '1.48', date: '2026-12-21', desc: '采集判定改为「可见期号为主、画面变化为辅」。① 期号优先判定：期号可读时以「第 N 期」的期号数字判断换期——同号且红蓝数字一致跳过重复保存；新期号即使红蓝数字与上一期完全相同也会写入（修掉旧「仅看画面变化」漏掉同数字新期的老问题）；期号回退、同号但数字不一致、期号区画面未变而期号变了、期号跳变过大，一律判为需复核不写入。期号读不出时自动回退旧的画面变化判定，并单独统计回退次数。② 新增可选「期号选区」：系统框选界面多了一个黄框按钮，框住屏幕上可见的期号文字（如「第 1201 期」）即可启用；不框则完全沿用旧的蓝红两框协议，旧版本选区与旧原生回调保持兼容。③ 原生识别链路升级：新增多预处理变体（原图 / 灰度拉伸 / 二值化放大 / 放大）的文本读取与多数票一致性判断，ML Kit 无结果时用 Tesseract 单行数字兜底；期号与上一期相同且红蓝画面无变化时直接短路跳过，不再白跑红蓝 OCR。④ 界面新增期号判定状态、期号计数（期号保存 / 跳过重复 / 期号回退 / 推断漏采期数）与期号抓帧实拍。' },
    { ver: '1.47', date: '2026-12-21', desc: '系统性问题修复 + 新功能。① 异常期不再算进概率统计：识别失败/画面模糊的期次既不进分母也不算和局，与预测结算口径统一，历史汇总改为同时显示「共 N 期 / 有效 M 期」。② 更新包加 SHA-256 完整性校验：清单带 sha256，原生下载完先校验再安装，清单缺校验信息时拒绝下载；arm64 设备自动选 arm64 包，其余用 universal。③ 签名密钥收进项目固定，换机器不会变签名导致老用户装不上。④ 期号与记录同步：带期号的记录（采集/API/导入）自动把下一期推进到最大期号+1，清空后从 1 重新开始。⑤ 版本清单 force 字段生效：强制更新时隐藏「暂不更新」和关闭按钮，返回键也关不掉。⑥ 修复 PWA 检查更新失效（Service Worker 曾把 latest.json 缓存住），本地存储写失败改为可见提示。⑦ 收紧隐私：关闭备份与明文 HTTP；备份 JSON 严格校验，损坏/构造的文件不会再污染数据。⑧ 新增「历史 → 按日期导出」：可添加多个离散日期，或按日期区间筛选，支持 JSON / CSV 两种格式。' },
    { ver: '1.46', date: '2026-12-21', desc: '新增「液态玻璃」外观主题（香槟暖玻璃版）：米杏底色上有琥珀与暖粉的光斑缓慢流动，顶栏、控制条、底部导航和所有面板换成磨砂玻璃——半透明底 + 高光描边 + 内高光，顶层面板还有一条极淡的流光缓慢扫过。四色主色调照旧可用，红蓝绿金都按暖玻璃调过，不会刺眼。同时尊重系统的「减少动态效果」设置，动画会自动关掉。' },
    { ver: '1.45', date: '2026-12-21', desc: '修「按返回直接退出 App」。之前整个应用没有任何返回键接管：点开「检查更新」看到新版本说明，按一下返回（或全面屏侧滑）不是关弹窗，而是把整个应用退掉。现在加了一个统一的返回栈——更新弹窗、选区面板、使用方法说明、文件选择、以及「我的 → 关于 → 功能介绍 / 版本记录」这几个子页都按层进栈，返回只关最上面那一层，全部退完才退出应用。更新包下载过程中不允许被返回关掉（会提示「正在下载，请稍候」），避免下到一半被打断。Web 层与原生层各管一段：Web 用一条占位 history 记录接住浏览器与全面屏侧滑手势；原生在 MainActivity 里接管返回键，把「还有没有层可退」交给 Web 判断后决定关层还是退出。' },
    { ver: '1.44', date: '2026-12-21', desc: '修「首次打开点都点不了」。原因是首屏把整套计算都压在同一个任务里同步跑完才交给浏览器绘制：六算法要跑三遍（主预测 / 单双蓝侧 / 单双红侧），每遍都带一次 LSTM 训练，再加上序列模式的样本外逐期回放——那是一段 O(n²) 的嵌套扫描，1200 期冷算在手机上要 600ms 以上，期间界面白屏、点击完全无响应。四处改动：① 首屏拆拍——先画出统计与图表（毫秒级），预测段分成结算 / 主分析 / 单双 / 终极6 / 渲染五拍，每拍之间让出主线程，单次阻塞从 961ms 降到 190ms 左右；② 预测结果复用——数据没变、关注模式没变时直接返回上次结果，不再每次打开都重算（顺带修好「关注模式命中后加权两期」实际只生效一期的问题：以前每次重绘都递减一次）；③ 序列模式验证断点预置进安装包，首装不再跑那次 O(n²) 全量回放，日常只补新增期；④ LSTM 结果按序列尾部指纹缓存并持久化，红蓝两侧、三个模块各自留一格，不会互相踢掉。规律页也改为进入时才渲染（它首屏本来就不可见）。' },
    { ver: '1.43', date: '2026-12-21', desc: '两处修复：① 抓帧实拍「蓝 6 被识别成 1」——旧的兜底规则只要「字形窄且实」（宽高比 ≤ 0.42、fill ≥ 0.35）就判 1，完全不看形状。6 的环被左侧裁掉一截后（选区偏右、或与上一个数字粘连被切走一块），环不再闭合、宽高比从 0.64 掉到 0.32~0.40，正好落进这条规则；用真实字体实测，Arial Bold 左裁 40~55% 时稳定判成 1。试过加形状守卫，但被裁的 0/8/3/2 与真 1 在各项统计量上严重重叠，任何阈值都会误伤，故直接删掉这条没有可靠判据的硬猜——真 1 由 OCR 与模板匹配正常识别，与原 6/9 裁决同一个原则：证据不足时宁可这一帧不写，也不写错。② 「实测命中率」不随记录更新——增量回放有一段 120 期的截断（注释写着「超出改为分段」但分段从没实现），新增超过 120 期后每一期都被静默丢弃，命中率就此冻结（实测库内 1501 期时明细仍停在 1102 期）。改为把已回放部分持久化成快照、下次只补新增期，代价与新增期数成正比、与历史总长无关，既覆盖到最新一期，又不会每次打开都全量重算。' },
    { ver: '1.42', date: '2026-12-21', desc: '修好三处：① 首页「实时趋势」长期使用后整块空白——画布宽度会随记录数线性增长，上千期后单张画布宽到两万像素以上，超出 WebView 的贴图上限时干脆什么都不画，也没有任何提示；现在只画最近 96 列并把像素比封顶，画布尺寸与记录总量无关，截断时在下方注明「仅显示最近 96 列」，更早的仍可在历史明细查看。② 抓帧实拍「蓝 9 被识别成 6」——旧的 6/9 判别只看闭合环的质心高度、单阈值一刀切，环被抗锯齿削细或环底粘连时质心就漂移，真 9 因此被判成 6；改为多证据加权投票（孔洞外接框中心 + 环外上下笔画量 + 顶底横带跨度），任一强证据成立即可定案、证据矛盾时宁可弃权交回 OCR，另加「切到的可能不是这个数字」时自动降权，避免用错对象去翻正确的 OCR。③ 窄屏终极6 卡片的标题行——徽标不再被挤到第二行，320dp 小屏改为标题独占一行、百分数落到下一行，不再出现「…」截断。' },
    { ver: '1.41', date: '2026-12-21', desc: '实时悬浮窗新增最新一期比分：白色小字那一行在原概率右侧显示「6:9」，左边数字是蓝、右边数字是红，各自上色。同时专门加固了悬浮窗的存活能力——只开悬浮窗不采集时也挂一个最低优先级常驻通知，让进程获得前台优先级，不再被系统当成普通后台页随手回收（表现为悬浮窗突然消失或闪退）；采集途中被回收后服务会自动重建并恢复上次的选区参数；后台运行时不回传预览大图（每帧两张 base64 JPEG 是内存压力的主要来源），从源头上降低被 OOM 杀掉的概率。桌面小组件同步显示比分。' },
    { ver: '1.40', date: '2026-12-21', desc: '「未验证」徽标的完整说明改为点一下就能看到：手机上原本把鼠标悬停才出现的解释文字改成点击徽标弹出气泡（再点一次或点空白处收起），不再只有「未验证」三个字。同时修好标题行的折行——窄屏上徽标保持单行，右侧「实测 X% · 基线 50.0% · N 期」整体换到第二行，不再把徽标拆成两截。' },
    { ver: '1.39', date: '2026-12-21', desc: '统一「基线 + 实测命中率」口径：首页标题右侧的「规律强度」（算法分布集中度的合成值，跟命中率无关）改为显示样本外实测命中率与 50% 随机基线；终极6 / 单双 / 大小三块卡上方新增统一口径声明，说明三块共用同一组算法、这套算法在 N 期回放里命中多少、是否真的跑赢瞎猜；所有「六算法」「六算法+规律」「XGBoost」徽标统一标注「未验证」。准确率卡两条进度条补上 50% 刻度线，避免把 50.8% 看成明显领先。' },
    { ver: '1.38', date: '2026-12-21', desc: '序列模式（隔期 / 连续 / 交替）新增样本外验证门槛：这一路必须先通过逐期滚动回放检验（只用历史建规则，与「无信息时」的基线做单侧二项检验）才会参与综合概率，未通过时权重自动归零、只作复盘展示。规律页新增验证结论卡，显示样本外命中率、基线、差距与 p 值；首页方法明细同步标注哪一路被剔除。当前数据下该路样本外命中 44.9%、基线 51.1%（差 -6.2pp），已被剔除。' },
    { ver: '1.37', date: '2026-12-21', desc: 'AI 模型用截至 12-21 的最新数据重训（合计 1201 期，样本从 464 增至 1004）。模型指标改为滚动时间回测口径（每折只用历史训练、预测之后的期），比单次划分更接近实盘。设置页新增基线对照：类别平衡的模型也会显示「全猜多数类」的命中率，低于基线时标注「无增益 · 不如直接猜多数类」，AUC 接近 0.5 标注「弱」。本轮重训结论：四个模型在历史数据上均未表现出可用于预测的稳定信号。' },
    { ver: '1.36', date: '2026-12-18', desc: '同步发布版本：功能与 v1.35 完全一致（含桌面悬浮窗/小组件、悬浮窗上一期命中、预测卡片扫光、赛博主题等）；新增阿里云 OSS 通道专用安装包，旧版用户通过 OSS 更新后保持原有 OSS 更新源不变，火山 TOS 通道用户继续走 TOS。' },
    { ver: '1.35', date: '2026-12-18', desc: '应用内检查更新切换为火山引擎 TOS 对象存储（清单与安装包下载均走 TOS），同时保留阿里云 OSS 通道配置，后续可一键切换更新源。' },
    { ver: '1.34', date: '2026-12-17', desc: '首页预测卡片扫光亮度提升：高光透明度由 0.18 调到 0.25，首次加载自动播放一次斜向扫光，点击卡片可再次触发；0.7 秒不循环，不拦截点击、不遮挡文字。' },
    { ver: '1.33', date: '2026-12-17', desc: '首页预测卡片新增扫光反光动效：首次加载自动播放一次斜向扫光，点击卡片可再次触发；纯 CSS 实现，0.7 秒不循环，不拦截点击、不遮挡文字。' },
    { ver: '1.32', date: '2026-12-17', desc: '实时悬浮窗新增上一期命中结果显示：命中显示红色「上期命中」，未中显示绿色「上期未中」（附实际方向），和局显示绿色「上期和局」；随每期采集结算同步刷新，没有历史记录时自动隐藏。' },
    { ver: '1.31', date: '2026-12-17', desc: '新增桌面显示（我的 → 桌面显示）：① 实时悬浮窗，在其他应用或桌面上方悬浮显示当前倾向方向与概率，随采集实时刷新，可拖动、点一下回本应用、点 × 关闭，回到本应用自动收起；② 桌面小组件，一键添加到桌面显示最近一次倾向与概率，点击打开本应用。展示内容跟随首页当前「算力预测 / AI 预测」页签。' },
    { ver: '1.30', date: '2026-12-17', desc: '新增赛博朋克主题：设置 → 外观主题 → 界面模式新增「赛博」，深空网格背景、霓虹描边卡片与按钮、冷青白字体配色，主色调四色入口同步换成霓虹色板；原有布局与全部功能入口不变。' },
    { ver: '1.29', date: '2026-12-17', desc: '设置页 AI 模型指标诚实展示：终极6这类类别极不平衡模型不再单列失真的验证准确率，改显示「猜中率 + AUC + 正例占比 + 全猜否基线」并标注识别力弱；训练脚本补充真实召回率/精确率导出。' },
    { ver: '1.28', date: '2026-12-16', desc: '预测准确率命中记录恢复紧凑字号，仅放大实际结果括号内的蓝/红数字且保持单行不换行；删除下方统计说明文字。' },
    { ver: '1.27', date: '2026-12-16', desc: '新增每天首次打开自动检查更新：发现新版本弹窗提示更新说明，可直接下载安装；预测准确率命中记录与下方说明文字放大，窄屏可自动换行。' },
    { ver: '1.26', date: '2026-12-16', desc: '大小预测卡片排版修复：蓝大/红大改为标签与大数字分两行，窄屏/悬浮窗下不再溢出卡片；补齐蓝红进度条填充色，进度长度正常显示。' },
    { ver: '1.25', date: '2026-12-16', desc: '修复导入模型包/备份时「选完文件没有任何反应」：原生分块读取把 JS 传入的偏移量解析成 0，导致反复读取第一块、永远读不完且不报错；已修正偏移解析并加入进度校验防死循环。' },
    { ver: '1.24', date: '2026-12-16', desc: '修复微信/QQ 收到的模型包仍读取失败：根因是聊天文件存放在 Android/data 受保护目录，Android 11+ 禁止其他应用直读；新增「用其他应用打开/分享到预测系统」直接导入通道，模型包改为分块传输避免大文件卡桥，并在文件列表中给出明确指引。' },
    { ver: '1.23', date: '2026-12-16', desc: '「关于预测系统」版本号上方的图标改为本系统财神应用图标，并优化圆角与阴影显示。' },
    { ver: '1.22', date: '2026-12-16', desc: '修复导入模型包/备份仍报「无法读取所选文件」：新增应用内本机文件列表直接读取（绕开微信/QQ/网盘等第三方文件选择器），并扩展原生读取通道与错误诊断。' },
    { ver: '1.21', date: '2026-12-16', desc: '预测模块展示顺序调整为：终极6预测 → 单双预测 → 大小预测 → 预测准确率；预测准确率与下方预测命中记录合并为同一张卡，一眼可见命中情况。' },
    { ver: '1.20', date: '2026-12-16', desc: '底部导航「监测」改为「首页」（图标换房子）；大小预测（蓝大/红大）提升为焦点对决卡，突出倾向方，预测准确率加进度条仪表展示。' },
    { ver: '1.19', date: '2026-12-16', desc: '历史明细新增「导出当天数据」；底部「设置」改为「我的」，新增「关于预测系统」（功能介绍、版本更新记录、检查更新与应用内下载安装）。' },
    { ver: '1.18', date: '2026-12-15', desc: '修复蓝 6 被误识别成 9（改用闭合环位置做 6/9 硬裁决）；采集中开始按钮高亮并切换运行中图标；抓帧识别记录只展示最新两行。' },
    { ver: '1.17', date: '2026-12-15', desc: '需复核 / 本帧未写入的帧不再进入逐帧判定记录，只保留识别成功并保存的记录。' },
    { ver: '1.16', date: '2026-12-15', desc: '画面无变化的帧不再进入逐帧判定记录，只累加「无变化跳过」计数。' },
    { ver: '1.15', date: '2026-12-15', desc: '修复「AI 模型尚未就绪」警告条加载完成后不消失；修复设置页大小模型样本数显示 0。' },
    { ver: '1.14', date: '2026-12-15', desc: 'AI 预测 tab 界面优化：隐藏重复的方法明细卡；高频数字两个 tab 都恢复显示；「已加载」徽章不再换行。' },
    { ver: '1.13', date: '2026-12-15', desc: '新增内置 XGBoost AI 预测：4 个模型离线推理，首页可切换「算力预测 / AI 预测」，设置页可导入、导出、恢复模型。' },
    { ver: '1.12', date: '2026-12-15', desc: '修复蓝 0 偶发识别成 9；修复画面未变却重复识别保存。' },
    { ver: '1.11', date: '2026-12-14', desc: '修复选区倒计时第 1 秒闪退；采集中点选区不再闪退。' }
  ];
  /**
   * 远程版本清单（检查更新）：同时保留火山引擎 TOS 与阿里云 OSS 两套通道。
   * 切换只需改 UPDATE_PROVIDER 为 'tos' / 'oss' 后重新打包；清单里 url 需指向同一通道的安装包。
   * latest.json 形如：
   *   { "version": "1.19", "versionCode": 119, "date": "2026-12-20",
   *     "url": "https://<bucket>.<endpoint>/mysoft/predict-v1.xx.zip",
   *     "notes": "改动说明", "force": false }
   */
  var UPDATE_CHANNELS = {
    tos: {
      label: '火山引擎 TOS',
      manifest: 'https://softprogram.tos-cn-beijing.volces.com/mysoft/latest.json'
    },
    oss: {
      label: '阿里云 OSS',
      manifest: 'https://oss-pai-oe5b7fk6rsf79npi2j-cn-shanghai.oss-cn-shanghai.aliyuncs.com/mysoft/latest.json'
    }
  };
  var UPDATE_PROVIDER = 'tos';   // 'tos' 火山引擎 TOS（当前） | 'oss' 阿里云 OSS（保留备用）
  var UPDATE_MANIFEST_URL = (UPDATE_CHANNELS[UPDATE_PROVIDER] || {}).manifest || '';

  var UPDATE_AVAIL_KEY = 'datamonitor.updateAvailable';

  /** 本地记录的「已知有新版」：仅当确实高于当前版本时保留 */
  function pendingUpdateVersion() {
    try {
      var v = localStorage.getItem(UPDATE_AVAIL_KEY) || '';
      if (!v) return '';
      if (cmpVersion(v, APP_VERSION) > 0) return v;
      localStorage.removeItem(UPDATE_AVAIL_KEY);
      return '';
    } catch (e) { return ''; }
  }

  function markUpdateAvailable(version) {
    try {
      if (version && cmpVersion(version, APP_VERSION) > 0) localStorage.setItem(UPDATE_AVAIL_KEY, version);
      else localStorage.removeItem(UPDATE_AVAIL_KEY);
    } catch (e) {}
    renderUpdateDots();
  }

  /** 刷新关于页 / 我的页的红点与「仅 Wi-Fi 下载」开关文案 */
  function renderUpdateDots() {
    var show = !!pendingUpdateVersion();
    ['aboutUpdateDot', 'updateDot'].forEach(function (id) {
      var el = $(id);
      if (el) el.hidden = !show;
    });
    if (!Store || !Store.state || !Store.state.settings) return;
    var on = Store.state.settings.wifiOnlyUpdate !== false;
    var w = $('wifiOnlyState');
    if (w) w.textContent = on ? '开启' : '关闭';
    var wb = $('btnWifiOnlyUpdate');
    if (wb) wb.setAttribute('aria-pressed', on ? 'true' : 'false');
  }

  function renderAbout() {
    var v = 'v' + APP_VERSION;
    if ($('aboutVersion')) $('aboutVersion').textContent = v;
    if ($('aboutVer')) $('aboutVer').textContent = v;
    renderUpdateDots();
  }

  function renderChangelog() {
    var box = $('changelogList');
    if (!box) return;
    box.innerHTML = CHANGELOG.map(function (c, i) {
      return '<div class="cl-item">' +
        '<div class="cl-head"><span class="cl-ver' + (i === 0 ? ' latest' : '') + '">v' + escapeHtml(c.ver) + '</span>' +
        (c.tag ? '<span class="cl-tag">' + escapeHtml(c.tag) + '</span>' : '') +
        '<span class="cl-date">' + escapeHtml(c.date) + '</span></div>' +
        '<div class="cl-desc">' + escapeHtml(c.desc) + '</div>' +
        '</div>';
    }).join('');
  }

  function cmpVersion(a, b) {
    var pa = String(a).split('.'), pb = String(b).split('.');
    for (var i = 0; i < Math.max(pa.length, pb.length); i++) {
      var x = parseInt(pa[i], 10) || 0, y = parseInt(pb[i], 10) || 0;
      if (x !== y) return x - y;
    }
    return 0;
  }

  /** 拉取远程版本清单（按 UPDATE_PROVIDER 选择 TOS / OSS 的 latest.json） */
  function fetchUpdateManifest() {
    if (!UPDATE_MANIFEST_URL) return Promise.reject(new Error('未配置更新清单'));
    return fetch(UPDATE_MANIFEST_URL, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (m) {
      if (!m || !m.version) throw new Error('清单格式不正确');
      return m;
    });
  }

  var updateCtx = { manifest: null, downloading: false };

  function setUpdateLabel(text) {
    var label = $('updateState');
    if (label) label.textContent = text;
  }

  /** 弹出「发现新版本」更新弹窗；后续下载安装由弹窗里的「立即更新」触发 */
  function showUpdateDialog(m) {
    if (!m) return;
    markUpdateAvailable(m.version);
    updateCtx.manifest = m;
    updateCtx.downloading = false;
    if ($('updateTitle')) $('updateTitle').textContent = '发现新版本 v' + m.version;
    if ($('updateSub')) {
      $('updateSub').textContent = '当前版本 v' + APP_VERSION + (m.date ? ' · 更新日期 ' + m.date : '');
    }
    if ($('updateNotes')) {
      $('updateNotes').textContent = m.notes || '本次更新包含功能优化与问题修复，建议升级到最新版本。';
    }
    if ($('updateProgress')) $('updateProgress').hidden = true;
    if ($('updateProgressBar')) $('updateProgressBar').style.width = '0%';
    var now = $('btnUpdateNow'), later = $('btnUpdateLater'), close = $('btnUpdateClose');
    if (now) { now.disabled = false; now.textContent = '立即更新'; }
    // force=true 的强制更新：隐藏「暂不更新」和关闭按钮，返回键也不许关
    var force = !!m.force;
    if (later) { later.hidden = force; later.disabled = false; later.textContent = '暂不更新'; }
    if (close) { close.hidden = force; close.disabled = false; }
    setUpdateLabel('发现新版本 v' + m.version + (force ? '（必须更新）' : ''));
    var ov = $('updateOverlay');
    if (ov) ov.hidden = false;
    // 进返回栈：返回键 / 全面屏侧滑只关弹窗，不退 App
    BackNav.push('update', closeUpdateDialog);
  }

  function closeUpdateDialog() {
    if (updateCtx.downloading) {
      toast('正在下载更新包，请稍候', 2000);
      return false;   // 不许关：这层留在返回栈里，返回键被消费但不退 App
    }
    if (updateCtx.manifest && updateCtx.manifest.force) {
      toast('此版本必须更新后才能继续使用', 2500);
      return false;   // 强制更新：遮罩点击 / 返回键都不许关
    }
    var ov = $('updateOverlay');
    if (ov) ov.hidden = true;
    BackNav.remove('update');
  }

  /**
   * 选择更新包：arm64 设备优先用 urlArm64，其余用 universal。
   * 同时取出对应包的 sha256，交给原生侧下载后校验，防止清单被篡改。
   */
  function pickUpdatePackage(m) {
    return NativeCapture.getAbi().then(function (r) {
      var abi = (r && r.abi) || '';
      var arm64 = /arm64/i.test(abi);
      return {
        url: (arm64 && m.urlArm64) ? m.urlArm64 : m.url,
        sha256: ((arm64 && m.sha256Arm64) ? m.sha256Arm64 : m.sha256) || '',
        arm64: arm64,
        abi: abi,
        native: !!(r && r.native)
      };
    }).catch(function () {
      return { url: m.url, sha256: m.sha256 || '', arm64: false, abi: '', native: false };
    });
  }

  /** 弹窗内「立即更新」：下载更新包、校验完整性并调起系统安装，失败可重试 */
  function startUpdateDownload() {
    var m = updateCtx.manifest;
    if (updateCtx.downloading || !m) return;
    if (!m.url) { toast('清单里没有下载地址', 3000); return; }
    updateCtx.downloading = true;
    var now = $('btnUpdateNow'), later = $('btnUpdateLater'), close = $('btnUpdateClose');
    var prog = $('updateProgress'), bar = $('updateProgressBar');
    if (now) { now.disabled = true; now.textContent = '准备下载…'; }
    if (later) later.disabled = true;
    if (close) close.disabled = true;
    if (prog) prog.hidden = false;
    if (bar) bar.style.width = '0%';
    setUpdateLabel('准备下载…');

    function fail(err) {
      updateCtx.downloading = false;
      var em = (err && (err.message || err.errorMessage)) || String(err);
      var wifiBlocked = /Wi-Fi|移动网络/.test(em);
      if (now) { now.disabled = false; now.textContent = '重试下载'; }
      if (later) { later.disabled = false; later.textContent = '暂不更新'; }
      if (close) close.disabled = false;
      if (prog) prog.hidden = true;
      if (wifiBlocked) {
        setUpdateLabel('等待 Wi-Fi 后重试');
        toast('已按「仅 Wi-Fi 下载」设置暂停，连上 Wi-Fi 后重试；或到「我的 → 关于预测系统」关闭该设置', 5200);
        return;
      }
      setUpdateLabel('更新失败，点击重试');
      toast('更新失败：' + em, 4200);
    }

    pickUpdatePackage(m).then(function (pkg) {
      // 原生环境必须带校验信息，否则拒绝下载（旧清单没有 sha256 时宁可不更新）
      if (pkg.native && !pkg.sha256) {
        throw new Error('更新清单缺少完整性校验信息，已停止下载');
      }
      var fileName = '预测系统-v' + m.version + (pkg.arm64 ? '-arm64' : '') + '.apk';
      var wifiOnly = Store.state.settings.wifiOnlyUpdate !== false;
      return NativeCapture.downloadAndInstall(pkg.url, fileName, function (pct) {
        var p = Math.max(0, Math.min(100, pct || 0));
        if (bar) bar.style.width = p + '%';
        if (now) now.textContent = '下载中 ' + p + '%';
        setUpdateLabel('下载中 ' + p + '%');
      }, pkg.sha256, { wifiOnly: wifiOnly }).then(function (r) {
        updateCtx.downloading = false;
        if (r && r.fallback) {
          setUpdateLabel('已打开下载链接');
          closeUpdateDialog();
          return;
        }
        setUpdateLabel('下载完成，正在校验并安装');
        toast('下载完成，请在系统安装界面确认', 3200);
        closeUpdateDialog();
      });
    }).catch(fail);
  }

  /** 检查更新（关于页手动入口）：配置清单后拉取比对版本，有新版则弹窗提示 */
  function checkUpdate() {
    if (!UPDATE_MANIFEST_URL) {
      setUpdateLabel('已是最新版本');
      toast('当前已是最新版本 v' + APP_VERSION);
      return;
    }
    setUpdateLabel('检查中…');
    fetchUpdateManifest().then(function (m) {
      if (cmpVersion(m.version, APP_VERSION) <= 0) {
        markUpdateAvailable('');
        setUpdateLabel('已是最新版本');
        toast('当前已是最新版本 v' + APP_VERSION);
        return;
      }
      markUpdateAvailable(m.version);
      setUpdateLabel('发现新版本 v' + m.version);
      if (!m.url) {
        toast('发现新版本 v' + m.version + '，但清单里没有下载地址', 3200);
        return;
      }
      showUpdateDialog(m);
    }).catch(function (err) {
      setUpdateLabel('检查失败，点击重试');
      toast('检查更新失败：' + ((err && err.message) || err));
    });
  }

  var UPDATE_LAST_AUTO_KEY = 'datamonitor.updateAutoCheckDate';
  var autoUpdateChecking = false;

  function todayDateKey() {
    var d = new Date();
    function p(n) { return n < 10 ? '0' + n : '' + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  /**
   * 每天第一次打开 App（或当天首次回到前台）自动检查更新：
   * 静默拉取清单，有新版本则弹窗提示；无新版或网络失败都不打扰用户。
   * 当天已检查成功则记入 localStorage，之后不再重复请求/弹窗。
   */
  function autoCheckUpdateDaily() {
    if (autoUpdateChecking) return;
    var today = todayDateKey();
    try {
      if (localStorage.getItem(UPDATE_LAST_AUTO_KEY) === today) return;
    } catch (e) {}
    autoUpdateChecking = true;
    fetchUpdateManifest().then(function (m) {
      autoUpdateChecking = false;
      try { localStorage.setItem(UPDATE_LAST_AUTO_KEY, today); } catch (e) {}
      if (cmpVersion(m.version, APP_VERSION) <= 0) { markUpdateAvailable(''); return; }
      if (!m.url) return;
      markUpdateAvailable(m.version);
      var ov = $('updateOverlay');
      if (ov && !ov.hidden) return;
      showUpdateDialog(m);
    }).catch(function () {
      // 网络不可用等异常不记录日期，下次打开仍会尝试
      autoUpdateChecking = false;
    });
  }

  /* ---------------- 本机文件选择弹层（导入兜底，不依赖第三方文件选择器） ---------------- */
  var _fp = { accept: '.json', files: [] };
  var _fpOpts = null;

  function _fpSize(n) {
    n = +n || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(2) + ' MB';
  }

  function _fpTime(ms) {
    var d = new Date(+ms || Date.now());
    function p(x) { return x < 10 ? '0' + x : '' + x; }
    return (d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function filePickClose() {
    var o = $('filePickOverlay');
    if (o) o.hidden = true;
    _fpOpts = null;
    BackNav.remove('filePick');
  }

  function filePickRefresh() {
    var list = $('filePickList');
    if (!list) return;
    list.innerHTML = '<div class="file-pick-empty">正在扫描本机文件…</div>';
    Native.listStorageFiles(_fp.accept).then(function (r) {
      var files = (r && r.files) || [];
      _fp.files = files;
      if (!files.length) {
        list.innerHTML = '<div class="file-pick-empty">没有找到可导入的文件。<br><br>微信/QQ 聊天里的文件在系统保护目录，这里看不到：<br>请在微信/QQ 打开该文件 → 右上角「…」→「用其他应用打开」→ 选「预测系统」；<br>或先「保存到手机」，再点「刷新」。</div>';
        return;
      }
      list.innerHTML = files.map(function (f, i) {
        return '<button type="button" class="file-pick-item" data-idx="' + i + '">' +
          '<span class="fp-info"><span class="file-pick-name">' + escapeHtml(f.name) + '</span>' +
          '<span class="file-pick-meta">' + _fpSize(f.size) + ' · ' + _fpTime(f.mtime) +
          (f.source ? ' · ' + escapeHtml(f.source) : '') + '</span></span>' +
          '<i class="cell-arrow"></i></button>';
      }).join('');
    }).catch(function (err) {
      var msg = (err && err.message) || String(err);
      if (msg.indexOf('NEED_ALL_FILES') >= 0) {
        list.innerHTML = '<div class="file-pick-empty">尚未获得「所有文件访问」权限。<br>请点「刷新」重新授权，或改用「系统文件选择」。</div>';
      } else {
        list.innerHTML = '<div class="file-pick-empty">扫描失败：' + escapeHtml(msg) + '</div>';
      }
    });
  }

  function filePickOpenFor(opts) {
    _fpOpts = opts;
    _fp.accept = opts.accept || '.json';
    if ($('filePickTitle')) $('filePickTitle').textContent = opts.title || '选择本机文件';
    if ($('filePickHint')) $('filePickHint').textContent = opts.hint || '';
    var o = $('filePickOverlay');
    if (!o) return;
    o.hidden = false;
    BackNav.push('filePick', function () { filePickClose(); });
    filePickRefresh();
  }

  /** 监听用户从系统「所有文件访问」设置页返回，一旦授权成功就自动打开文件列表 */
  function watchAllFilesReturn(opts) {
    var done = false;
    function check() {
      if (done) return;
      if (document.visibilityState && document.visibilityState !== 'visible') return;
      done = true;
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
      setTimeout(function () {
        Native.hasAllFilesAccess().then(function (r) {
          if (r && r.granted) filePickOpenFor(opts);
          else toast('尚未开启「所有文件访问」权限，可到系统设置中开启后重试', 3200);
        });
      }, 350);
    }
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
  }

  /** 进入应用内文件列表；未授权时引导开启「所有文件访问」 */
  function enterLocalFilePick(opts) {
    Native.hasAllFilesAccess().then(function (r) {
      if (r && r.granted) { filePickOpenFor(opts); return; }
      var ok = confirm('直接读取本机文件需要开启「所有文件访问」权限。\n\n点「确定」前往系统设置，为「预测系统」打开该开关；返回后会自动列出本机文件。');
      if (!ok) return;
      watchAllFilesReturn(opts);
      Native.requestAllFilesAccess().catch(function (e) {
        toast('无法打开系统设置：' + ((e && e.message) || e), 3200);
      });
    }).catch(function () {
      trySystemPicker(opts);
    });
  }

  /** 系统文件选择器：失败且是「读不到流」时，自动改用应用内文件列表 */
  function trySystemPicker(opts) {
    Native.importFile().then(function (r) {
      filePickClose();
      if (opts && opts.onPicked) opts.onPicked(r);
    }).catch(function (err) {
      var msg = (err && err.message) || String(err);
      if (msg.indexOf('取消') >= 0) return;
      if (msg.indexOf('PROTECTED_DIR::') === 0 || (msg.indexOf('UNREADABLE::') === 0 && msg.indexOf('protected=1') >= 0)) {
        console.warn('[import] 受保护目录（微信/QQ）文件无法直读：', msg);
        Store.log('所选文件位于受保护目录（Android/data），引导改用分享导入或保存到手机');
        filePickClose();
        showProtectedDirHelp();
        enterLocalFilePick(opts);
        return;
      }
      if (msg.indexOf('UNREADABLE::') === 0) {
        var parts = msg.split('::');
        var src = parts[1] || '未知来源';
        var diag = parts.slice(2).join('::').slice(0, 100);
        console.warn('[import] 系统选择器读取失败：', msg);
        Store.log('系统文件选择器读不到（' + src + (diag ? '：' + diag : '') + '），改用本机文件列表');
        filePickClose();
        enterLocalFilePick(opts);
        return;
      }
      toast('导入失败：' + msg, 3500);
    });
  }

  /** 统一入口：已授权所有文件访问 → 应用内文件列表；否则先走系统选择器，读不到再兜底 */
  function pickTextFile(opts) {
    if (!Native.importFile) { toast('当前环境不支持文件导入'); return; }
    if (!Native.isNative) { trySystemPicker(opts); return; }
    Native.hasAllFilesAccess().then(function (r) {
      if (r && r.granted) { filePickOpenFor(opts); return; }
      trySystemPicker(opts);
    }).catch(function () { trySystemPicker(opts); });
  }

  function bindFilePickModal() {
    if ($('btnFilePickClose')) $('btnFilePickClose').addEventListener('click', filePickClose);
    var overlay = $('filePickOverlay');
    if (overlay) overlay.addEventListener('click', function (e) { if (e.target === overlay) filePickClose(); });
    if ($('btnFilePickRefresh')) $('btnFilePickRefresh').addEventListener('click', function () {
      if (!_fpOpts) return;
      Native.hasAllFilesAccess().then(function (r) {
        if (r && r.granted) filePickRefresh();
        else enterLocalFilePick(_fpOpts);
      });
    });
    if ($('btnFilePickSystem')) $('btnFilePickSystem').addEventListener('click', function () {
      var opts = _fpOpts;
      filePickClose();
      if (opts) trySystemPicker(opts);
    });
    var list = $('filePickList');
    if (list) list.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('.file-pick-item') : null;
      if (!btn) return;
      var f = _fp.files[+btn.getAttribute('data-idx')];
      var opts = _fpOpts;
      if (!f || !opts || !opts.onPicked) return;
      btn.disabled = true;
      Native.readStorageFile(f.path).then(function (r) {
        var cb = opts.onPicked;
        filePickClose();
        cb(r);
      }).catch(function (err) {
        btn.disabled = false;
        toast('读取失败：' + ((err && err.message) || err), 3500);
      });
    });
  }

  /** 处理备份文件内容：支持本 App 的 JSON 备份；也兼容旧的 CSV（取蓝/红两列） */
  function applyBackupResult(r) {
      var text = r && r.content;
      if (!text) { toast('文件内容为空'); return; }
      var added = 0, updatedMsg = 0, mode = '';
      var trimmed = text.replace(/^\uFEFF/, '').trim();
      if (trimmed.charAt(0) === '{') {
        // JSON 全量备份 → 增量合并：期号相同的覆盖更新，新期号追加，已有数据不删除
        var data;
        try { data = JSON.parse(trimmed); }
        catch (e) { toast('备份文件解析失败，格式不是有效 JSON'); return; }
        var check = Store.validateBackup(data);
        if (!check.ok) { toast('备份文件无效：' + check.error, 4000); return; }
        if (!confirm('将把备份中的 ' + data.records.length + ' 条记录增量导入：\n\n' +
            '· 期号与现有数据相同的 → 覆盖更新该期\n' +
            '· 新期号 → 追加到现有数据后面\n' +
            '· 现有数据不会被删除\n\n确定继续？')) return;
        var mr = Store.mergeRecords(data.records);
        added = mr.added;
        updatedMsg = mr.updated;
        mode = 'JSON 备份（增量：新增 ' + mr.added + ' · 更新 ' + mr.updated +
          (mr.skipped ? ' · 跳过无效 ' + mr.skipped : '') + '）';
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
        if (!confirm('将把 CSV 中的 ' + recs.length + ' 条记录增量导入：\n\n' +
            '· 期号与现有数据相同的 → 覆盖更新该期\n' +
            '· 新期号 → 追加到现有数据后面\n' +
            '· 现有数据不会被删除\n\n确定继续？')) return;
        var mrc = Store.mergeRecords(recs);
        added = mrc.added;
        updatedMsg = mrc.updated;
        mode = 'CSV（增量：新增 ' + mrc.added + ' · 更新 ' + mrc.updated +
          (mrc.skipped ? ' · 跳过无效 ' + mrc.skipped : '') + '）';
      } else {
        toast('不支持的文件格式，请选择 JSON 备份或 CSV');
        return;
      }
      Store.state.prediction.pending = null;   // 导入后重新建立预测，避免校验错位
      if (AIPredict) AIPredict.resetPending(Store.state);
      Store.save();
      Store.log('导入' + mode);
      renderAll(); renderHistory(); renderSettings(); restoreRegions();
      toast(added > 0 ? '已增量导入：新增 ' + added + ' 条' + (updatedMsg ? '，更新 ' + updatedMsg + ' 条' : '')
        : '没有新增记录' + (updatedMsg ? '（更新 ' + updatedMsg + ' 条）' : ''), 2800);
  }

  /** 导入备份：应用内文件列表 / 系统选择器 / 外部分享（统一结果处理走 applyBackupResult） */
  function importBackup() {
    pickTextFile({
      accept: '.json,.csv,.txt',
      title: '选择备份文件',
      hint: FILE_PICK_HINT,
      onPicked: applyBackupResult
    });
  }

  /* ---------------- 受保护目录（微信/QQ 文件）与外部分享导入 ---------------- */

  var FILE_PICK_HINT = '列表只显示「下载 / 文档 / 微信保存」等公开目录里的文件。微信/QQ 聊天里的文件在系统保护目录，列表看不到：请在该 App 里点右上角「…」→「用其他应用打开 / 分享」→ 选「预测系统」。';

  function showProtectedDirHelp() {
    alert('这个文件保存在微信/QQ 的系统保护目录（Android/data），Android 11 起禁止其他应用直接读取，所以选择器和文件列表都读不到。\n\n请用下面任一方式：\n\n① 在微信/QQ 里打开该文件 → 右上角「…」→「用其他应用打开」→ 选择「预测系统」，会自动识别并导入；\n\n② 在微信/QQ 里点「保存到手机」，然后回到这里点「刷新」，从「下载」目录里选它。');
  }

  /** 处理外部 App 分享/打开进来的文件（模型包自动询问导入，备份走备份流程） */
  function handleSharedFile() {
    if (!Native || !Native.acceptSharedFile) return;
    Native.acceptSharedFile().then(function (r) {
      if (!r || !r.content) return;
      var text = r.content.replace(/^\uFEFF/, '');
      var obj;
      try { obj = JSON.parse(text); }
      catch (e) { toast('收到的文件不是有效的 JSON', 3000); return; }
      if (obj && obj.meta && obj.meta.feature_cols && obj.models && obj.models.size) {
        if (!confirm('检测到 AI 模型包「' + (r.name || '文件') + '」（' + _fpSize(r.size || text.length) + '），是否立即导入？')) return;
        try {
          var names = AIPredict.importBundle(text);
          Store.log('通过分享导入 AI 模型包：' + names);
          toast('已导入模型：' + names + '，正在重载…');
          setTimeout(function () { location.reload(); }, 500);
        } catch (e) { toast('导入失败：' + ((e && e.message) || String(e)), 3500); }
        return;
      }
      if (obj && Array.isArray(obj.records)) {
        applyBackupResult({ content: text, name: r.name });
        return;
      }
      toast('收到的文件既不是 AI 模型包，也不是数据备份', 3200);
    }).catch(function (err) {
      var msg = (err && err.message) || String(err);
      console.warn('[shared]', msg);
      if (msg.indexOf('PROTECTED_DIR') >= 0 || msg.indexOf('protected=1') >= 0) { showProtectedDirHelp(); return; }
      if (msg.indexOf('UNREADABLE') >= 0) {
        Store.log('分享文件读取失败：' + msg);
        toast('读取分享的文件失败：请在微信里重新「用其他应用打开 → 预测系统」，或先保存到手机', 3800);
        return;
      }
      // 无待处理分享或桥接不支持时不打扰用户，仅记录日志
      Store.log('分享导入未执行：' + msg);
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
      // 已就绪标签前带最新训练日期（导入模型包后随之更新）
      var trainDay = (info.trainedAt || '').slice(0, 10);
      badge.textContent = info.ready ? (trainDay ? (trainDay + ' · 已就绪') : '已就绪') : '未就绪';
      badge.title = info.trainedAt ? ('最新训练时间：' + info.trainedAt) : '';
      badge.className = 'engine-badge' + (info.ready ? ' ready' : '');
    }
    if (!info.items.length) {
      list.innerHTML = '<div class="ai-model-row"><span class="am-meta">' +
        escapeHtml(info.error || '没有模型信息') + '</span></div>';
      return;
    }
    list.innerHTML = info.items.map(function (m) {
      var accTxt = m.acc == null ? '—' : ((m.acc * 100).toFixed(1) + '%');
      var aucTxt = m.auc == null ? '—' : m.auc.toFixed(2);
      var posRate = (m.samples && m.positive) ? (m.positive / m.samples) : 0;
      var imbalanced = posRate > 0 && posRate < 0.15;   // 类别极不平衡：准确率会失真
      var meta, nameHtml = escapeHtml(m.label);

      if (imbalanced) {
        // 类别极不平衡时，验证准确率会被「全猜否」刷高，不能作为命中能力展示。
        // 猜中率优先用训练时真实导出的召回率；没有时，用 AUC 与「准确率≈全猜否基线」做定性判断。
        var hitTxt;
        if (m.recall != null) {
          hitTxt = '猜中率 ' + (m.recall * 100).toFixed(0) + '%';
        } else if (m.auc != null && m.auc < 0.5 &&
                   m.acc != null && Math.abs(m.acc - (1 - posRate)) < 0.05) {
          hitTxt = '猜中率 ≈0%';
        } else {
          hitTxt = '猜中率 偏低';
        }
        var aucNote = m.auc == null ? '' :
          (m.auc < 0.5 ? '（低于随机0.5，识别力弱）' : (m.auc < 0.6 ? '（接近随机）' : ''));
        meta = '猜中率 ' + hitTxt.replace('猜中率 ', '') + ' · AUC ' + aucTxt + aucNote +
          '｜正例仅 ' + (posRate * 100).toFixed(1) + '%（' + m.positive + '/' + m.samples +
          '），全猜否即 ' + ((1 - posRate) * 100).toFixed(1) + '% · 验证准确率 ' + accTxt + ' 勿作命中率';
        nameHtml += ' <span class="am-warn">识别力弱</span>';
      } else {
        // 类别平衡的模型：验证准确率可直接比较，但必须和「一直猜多数类」的基线对照，
        // 否则 46.9% 这种低于基线的结果会被误读成"接近一半、还能用"。
        var baseRate = m.baseline == null ? null : m.baseline;
        var below = (baseRate != null && m.acc != null && m.acc < baseRate - 0.01);
        var weak = (m.auc != null && m.auc < 0.53);
        meta = '验证准确率 ' + accTxt + (m.auc == null ? '' : (' · AUC ' + aucTxt)) +
          ' · 样本 ' + m.samples + (m.positive ? '（正例 ' + m.positive + '）' : '');
        if (baseRate != null) {
          meta += '｜全猜多数类即 ' + (baseRate * 100).toFixed(1) + '%';
        }
        if (below) {
          meta += ' · 低于基线，不如直接猜多数类';
          nameHtml += ' <span class="am-warn">无增益</span>';
        } else if (weak) {
          meta += ' · AUC 接近 0.5，信号很弱';
          nameHtml += ' <span class="am-warn">弱</span>';
        }
      }
      return '<div class="ai-model-row' + ((imbalanced || (m.baseline != null && m.acc != null && m.acc < m.baseline - 0.01)) ? ' warn' : '') + '"><div><div class="am-name">' + nameHtml +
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

  /** 导入模型包 JSON：优先应用内本机文件列表，未授权时先走系统选择器，读不到自动兜底 */
  function importAIModel() {
    if (!AIPredict) { toast('AI 模型模块不可用'); return; }
    function applyModel(r) {
      var text = r && r.content;
      if (!text) { toast('文件内容为空'); return; }
      try {
        var names = AIPredict.importBundle(text.replace(/^\uFEFF/, ''));
        Store.log('导入 AI 模型包：' + names);
        toast('已导入模型：' + names + '，正在重载…');
        setTimeout(function () { location.reload(); }, 400);
      } catch (e) {
        var emsg = (e && e.message) || String(e);
        if (e && (e.name === 'QuotaExceededError' || emsg.indexOf('quota') >= 0)) emsg = '本机存储空间不足，模型包无法保存';
        toast('导入失败：' + emsg, 3500);
      }
    }
    pickTextFile({
      accept: '.json',
      title: '选择模型包文件',
      hint: FILE_PICK_HINT,
      onPicked: applyModel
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
  /* ---------------- 首页预测卡片扫光 ---------------- */
  /** 重新触发一次扫光（先移除类并强制回流，连续点击也能从头播放；0.7s 后清理） */
  var sheenTimer = null;
  function playForecastSheen() {
    var box = $('forecastBox');
    if (!box) return;
    box.classList.remove('sheen-on');
    void box.offsetWidth;
    box.classList.add('sheen-on');
    clearTimeout(sheenTimer);
    sheenTimer = setTimeout(function () { box.classList.remove('sheen-on'); }, 760);
  }

  function bindForecastSheen() {
    var box = $('forecastBox');
    if (!box || box.__sheenBound) return;
    box.__sheenBound = true;
    // 点击卡片（含内部区域）再次触发；不阻止冒泡，不影响按钮/页签原有点击
    box.addEventListener('click', function () { playForecastSheen(); });
    // 首次加载自动播放一次
    requestAnimationFrame(function () { setTimeout(playForecastSheen, 80); });
  }

  /* ---------------- 弹层无障碍：ARIA / Esc 关闭 / 焦点管理 ---------------- */
  function initOverlayA11y() {
    var overlays = Array.prototype.slice.call(document.querySelectorAll('.select-overlay'));
    var lastFocus = null;
    overlays.forEach(function (ov) {
      ov.setAttribute('role', 'dialog');
      ov.setAttribute('aria-modal', 'true');
      var title = ov.querySelector('.select-sheet-title');
      if (title) {
        if (!title.id) title.id = 'title-' + ov.id;
        ov.setAttribute('aria-labelledby', title.id);
      }
    });
    function topOpen() {
      for (var i = overlays.length - 1; i >= 0; i--) {
        if (!overlays[i].hidden) return overlays[i];
      }
      return null;
    }
    document.addEventListener('keydown', function (e) {
      var ov = topOpen();
      if (!ov) return;
      if (e.key === 'Escape') {
        var close = ov.querySelector('.select-close');
        if (close && !close.hidden && !close.disabled) {
          e.preventDefault(); e.stopPropagation();
          close.click();
        }
        return;
      }
      if (e.key === 'Tab') {
        // 焦点陷阱：Tab 只在当前弹层内循环
        var items = Array.prototype.slice.call(ov.querySelectorAll(
          'button:not([disabled]):not([hidden]), input:not([disabled]), select:not([disabled]), [tabindex="0"]'
        )).filter(function (el) { return el.offsetParent !== null; });
        if (!items.length) return;
        var first = items[0], last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        else if (!ov.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      }
    }, true);
    if (window.MutationObserver) {
      var obs = new MutationObserver(function (muts) {
        muts.forEach(function (m) {
          if (m.attributeName !== 'hidden') return;
          var ov = m.target;
          if (ov.hidden) {
            if (lastFocus && typeof lastFocus.focus === 'function') {
              try { lastFocus.focus(); } catch (e) { /* 元素已移除则忽略 */ }
              lastFocus = null;
            }
          } else {
            lastFocus = document.activeElement;
            var first = ov.querySelector('button:not([disabled]):not([hidden]), input:not([disabled]), select:not([disabled])');
            if (first) { try { first.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ } }
          }
        });
      });
      overlays.forEach(function (ov) { obs.observe(ov, { attributes: true, attributeFilter: ['hidden'] }); });
    }
  }

  function init() {
    // 本地存储写失败（空间满 / 隐私模式禁用）时给用户可见提示，不再静默丢数据
    window.__onStoreSaveError = function (err) {
      if (err) toast('本地存储写入失败，数据可能无法保存，请检查浏览器/App 存储设置', 6000);
    };
    // v1.90：清理旧版本「双通道重复入库」留下的重复记录。
    // 同一帧被两条通道各处理一次时会写入两条 time/红/蓝完全相同的记录；这里按 (time|red|blue)
    // 去重，只保留第一条。不同期不可能共用同一毫秒时间戳，所以不会误删正常数据。
    try {
      var _recs = Store.state.records || [];
      var _seen = {}, _out = [], _removed = 0;
      for (var _i = 0; _i < _recs.length; _i++) {
        var _r = _recs[_i];
        var _k = (_r && _r.time != null) ? (_r.time + '|' + _r.red + '|' + _r.blue) : '';
        if (_k && _seen[_k]) { _removed++; continue; }
        if (_k) _seen[_k] = 1;
        _out.push(_r);
      }
      if (_removed > 0) {
        Store.state.records = _out;
        Store.save();
        Store.log('已清理重复记录 ' + _removed + ' 条（同一期被两条通道重复入库）');
      }
    } catch (e) {}
    ensureRecordIds();
    fillDigitOptions();
    Store.applyTheme();
    Chart.init();
    bindEvents();
    bindQTexts();
    initOverlayA11y();
    updateCorrectButton();
    updateEvidenceBadge();
    // 首屏只做「看得见 + 点得动」的部分；最重的预测段推到下一帧（见 renderAll 注释）
    renderAll(true);
    renderHistory();
    renderRules();
    renderMining();
    // 规律页首屏并不可见（默认在首页），而 renderPatterns 会触发一次序列模式的
    // 样本外回放（冷算 300ms 以上）。它随 switchView('rules') 会重新渲染，
    // 因此首屏不跑，等用户真的点进规律页再算。
    renderSettings();
    renderAbout();
    renderCaptureDiag();
    renderBackupPanel();
    renderChangelog();
    renderStatus();
    renderCapture();
    refreshEngineStatus();
    renderForecastTabs((Store.state.settings.forecastTab === 'ai') ? 'ai' : 'calc');
    restoreRegions();   // 重启 App 后把上次蓝/红选区装回诊断镜像，「开始」可直接用
    bindForecastSheen(); // 首页预测卡片：首次加载扫光一次，点击可再触发
    Engine.setupAutoRefresh();
    // 运行中从微信/QQ「用其他应用打开」分享进来
    window.addEventListener('dm-shared-file', function () { setTimeout(handleSharedFile, 250); });
    // 用户在悬浮窗上点 × 关闭：同步刷新设置页状态
    window.addEventListener('dm-desktop-overlay-closed', function () {
      Store.log('悬浮窗已从桌面关闭');
      refreshDesktopStatus();
    });
    // 原生看门狗（PredictOverlay 每秒巡检发现 prefs 里的推送时间过旧）会派发这个事件，
    // 让 Web 侧立刻重推一次最新倾向；解决「后台期间某次推送没到、悬浮窗一直停在旧值」。
    window.addEventListener('dm-overlay-resync', function () {
      try { syncDesktopForecast(true); } catch (e) {}
    });
    // 悬浮窗心跳：每 5 秒重推一次（内容没变时不跨桥，只在 20 秒后补发一次保活）
    if (isNativeMode) {
      setInterval(function () {
        try { syncDesktopForecast(); } catch (e) {}
      }, 5000);
    }
    bindOpacityControl();
    // 启动时把持久化的透明度同步给原生（原生 prefs 为准，退出重进保持上次设置）
    if (isNativeMode && Native && Native.setOverlayOpacity) {
      Native.setOverlayOpacity(Store.state.settings.overlayOpacity);
    }
    refreshDesktopStatus();
    // 每天首次打开自动备份到应用私有目录（超过 3 天没备份首页挂提醒条）
    autoBackupDaily();
    if (AIPredict && AIPredict.init) {
      AIPredict.init().then(function (ok) {
        renderAIModelPanel();
        if (ok && Store.state.settings.forecastTab === 'ai') {
          try {
            AIPredict.settle(Store.state);
            AIPredict.forecast(Store.state);
            Store.save();
          } catch (e) { console.warn('AI forecast after init failed', e); }
          // 只补算 AI 那一路并重绘预测区。原先调 renderProbAndPrediction()，
          // 会把六算法整条链路连同样本外验证一起重跑一遍（首屏多花 300ms 以上），
          // 而这里真正需要的只是「AI 结果就绪了，把卡片换成 AI 的」。
          renderPrediction();
        }
        if (!ok) renderAINotice();
        Store.log(ok ? 'AI(XGBoost) 模型加载完成' : ('AI 模型加载失败：' + AIPredict.lastError()));
        setTimeout(handleSharedFile, 350);   // 冷启动来自分享时自动导入
      });
    } else {
      renderAIModelPanel();
      setTimeout(handleSharedFile, 350);
    }
    // 每天第一次打开 App 自动检查更新，有新版本弹窗提示（静默失败，不打扰启动）
    setTimeout(autoCheckUpdateDaily, 700);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) {
        autoCheckUpdateDaily(); refreshDesktopStatus();
        // 回到前台立刻自检一次采集链路：后台期间系统可能已停止投影（锁屏/被抢占）
        if (isNativeMode && nativeDiag.running) {
          Native.getStatus().then(function (s) {
            if (!s || !s.ready) {
              handleCaptureStopped('屏幕采集已失效（授权被系统收回）', '请重新点击「开始」或「选区」授权');
            }
          }).catch(function () {});
        }
      }
    });
    // 监听系统主题变化
    if (window.matchMedia) {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () {
        if (Store.state.settings.theme === 'system') Store.applyTheme();
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
