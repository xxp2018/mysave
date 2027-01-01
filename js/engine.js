/* ============ engine.js — 采集时序 / 数据源 ============ */
(function (global) {
  'use strict';

  var Store = global.Store;
  var Stats = global.Stats;

  var running = false;
  var timer = null;
  var autoRefreshTimer = null;
  var onNewData = null;   // 回调：新数据到来后刷新界面
  var onLog = null;       // 回调：日志刷新

  function now() { return Date.now(); }
  function fmtTime(ts) {
    var d = new Date(ts);
    return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2) + ':' + ('0' + d.getSeconds()).slice(-2);
  }

  function emitLog(text) {
    Store.log(text);
    if (onLog) onLog();
  }

  /** 生成一期模拟数据 */
  function genSimulated() {
    var red = Math.floor(Math.random() * 10);
    var blue = Math.floor(Math.random() * 10);
    return { red: red, blue: blue };
  }

  /** 尝试从自有软件接口拉取一期数据 */
  function fetchFromApi(url) {
    return fetch(url, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (data) {
      var red = Number(data.red), blue = Number(data.blue);
      if (isNaN(red) || isNaN(blue) || red < 0 || red > 9 || blue < 0 || blue > 9) {
        throw new Error('数据字段不合法');
      }
      return { red: red, blue: blue, issue: data.issue || null, time: data.time || now(), source: 'screen' };
    });
  }

  /** 从期号文本（"期 1205" / "第1205期" / 1205）取期号数字，取不到返回 0 */
  function issueNoOf(issue) {
    if (issue === null || issue === undefined) return 0;
    var m = String(issue).match(/\d+/);
    return m ? parseInt(m[0], 10) : 0;
  }

  /** 期号去重范围：只比最近 2 条已保存记录，且同号记录时间差在 5 分钟窗口内。
   *  既能拦住同一期连续多帧 / 短时滞后帧，又不会把「期号回绕」或导入的历史旧期号误判成重复。 */
  var DEDUPE_RECENT = 2;
  var DEDUPE_WINDOW_MS = 5 * 60 * 1000;

  /** 在最近 DEDUPE_RECENT 条记录里找同号且时间相近的记录；找不到返回 null */
  function findRecentByIssue(issueNo, time) {
    var recs = (Store.state && Store.state.records) || [];
    var start = Math.max(0, recs.length - DEDUPE_RECENT);
    for (var i = recs.length - 1; i >= start; i--) {
      var r = recs[i];
      if (!r || issueNoOf(r.issue) !== issueNo) continue;
      var rt = Number(r.time);
      if (!isFinite(rt) || rt <= 0 || Math.abs(time - rt) <= DEDUPE_WINDOW_MS) return r;
    }
    return null;
  }
  // 重复提示只在本期首次遇到时记一条日志，避免同一期每帧刷屏
  var lastDupIssue = 0;

  /** 录入一期数据（统一入口）。
   *  保存前先按期号去重：只与最近 2 期（同一轮次）比对，且同号时间差在 5 分钟内才判重复，返回 null。
   *  （抓帧识别每帧都会回传，期号没变时同一期会被反复识别，这里只留第一条。）
   *  只对调用方带的期号生效；自动生成的「期 N」由 nextIssueNo 递增，天然唯一。 */
  function pushRecord(payload) {
    var s = Store.state.settings;
    var red = payload.red, blue = payload.blue;
    var abnormal = payload.abnormal || false;
    var result = abnormal ? 'tie' : Stats.judge(red, blue);
    // 先让 nextIssueNo() 内部同步到已有记录的最大期号，再用其返回值，避免期号与记录脱钩
    var issue = payload.issue || ('期 ' + Store.nextIssueNo());
    var t = payload.time || now();

    var issueNo = issueNoOf(payload.issue);
    if (issueNo > 0 && findRecentByIssue(issueNo, t)) {
      if (lastDupIssue !== issueNo) {
        lastDupIssue = issueNo;
        emitLog('期号 ' + issueNo + ' 已存在（最近 2 期 · 5 分钟内），跳过重复保存（不新增记录）');
      }
      return null;
    }
    lastDupIssue = 0;

    var rec = {
      id: 'r' + now() + Math.random().toString(36).slice(2, 6),
      issue: issue,
      time: t,
      red: red,
      blue: blue,
      result: result,
      source: payload.source || 'screen',
      abnormal: abnormal,
      note: payload.note || ''
    };
    Store.addRecord(rec);
    if (onNewData) onNewData(rec);
    return rec;
  }

  /** 单个采集周期 */
  function tick() {
    if (!running) return;
    var s = Store.state.settings;

    if (s.dataSource === 'api' && s.apiUrl) {
      fetchFromApi(s.apiUrl).then(function (d) {
        if (running) pushRecord(d);
      }).catch(function (err) {
        // 抓取/解析失败：标记异常提醒，不强行录入正常数据
        emitLog('接口读取失败：' + err.message + '（已跳过本期）');
        if (onNewData) onNewData(null, { error: '接口读取失败，本期未录入' });
      });
      return;
    }

    // 模拟数据（屏幕采集模式在原型中走模拟源）
    var d = genSimulated();
    // 小概率模拟"画面模糊识别失败"，用于演示异常标记
    var abnormal = Math.random() < 0.04;
    pushRecord({
      red: d.red, blue: d.blue,
      issue: null, time: now(),
      source: 'screen',
      abnormal: abnormal,
      note: abnormal ? '识别模糊/画面异常' : ''
    });
    if (abnormal) emitLog('检测到画面模糊，本期标记异常，未计入判定');
  }

  /** 启动采集：手动触发，主界面保持显示，开始拉取数据 */
  function start() {
    if (running) return;
    var s = Store.state.settings;
    // 已设置选区：走「选区 → 变化检测 → OCR」采集链路
    if (global.Capture && global.Capture.hasRegion()) {
      var captureMs = (parseInt(s.captureInterval, 10) || 10) * 1000;
      global.Capture.setIntervalMs(captureMs);
      running = true;
      global.Capture.start();
      return;
    }
    // 未设置选区：沿用原有模拟 / 接口数据通道
    running = true;
    emitLog('开始采集（屏幕模式，' + sourceName() + '）');
    // 等待画面稳定（原型中短暂延迟）后开始读取
    setTimeout(function () {
      if (!running) return;
      var intervalMs = parseInt(s.simInterval, 10) * 1000 || 12000;
      if (s.dataSource === 'api') intervalMs = parseInt(s.simInterval, 10) * 1000 || 12000;
      tick();
      timer = setInterval(tick, intervalMs);
    }, 900);
  }

  /** 停止采集 */
  function stop(reason) {
    if (!running) return;
    running = false;
    if (timer) { clearInterval(timer); timer = null; }
    if (global.Capture && global.Capture.isRunning()) global.Capture.stop();
    emitLog('停止采集' + (reason ? '（' + reason + '）' : ''));
    if (onNewData) onNewData(null, { stopped: true });
  }

  function sourceName() {
    var s = Store.state.settings;
    return s.dataSource === 'api' ? '自有接口' : s.dataSource === 'manual' ? '手动录入' : '模拟数据';
  }

  /** 自动规律刷新调度 */
  function setupAutoRefresh() {
    if (autoRefreshTimer) { clearInterval(autoRefreshTimer); autoRefreshTimer = null; }
    var mins = parseInt(Store.state.settings.autoRefresh, 10);
    if (!mins) return;
    autoRefreshTimer = setInterval(function () {
      if (global.Rules && global.Rules.refresh) {
        global.Rules.refresh(true);
      }
    }, mins * 60 * 1000);
  }

  global.Engine = {
    start: start,
    stop: stop,
    pushRecord: pushRecord,
    dedupeConfig: { recent: DEDUPE_RECENT, windowMs: DEDUPE_WINDOW_MS },
    isRunning: function () { return running; },
    setupAutoRefresh: setupAutoRefresh,
    fmtTime: fmtTime,
    onNewData: function (fn) { onNewData = fn; },
    onLog: function (fn) { onLog = fn; }
  };
})(window);
