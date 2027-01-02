/* ============ store.js — 本地持久化与全局状态 ============ */
(function (global) {
  'use strict';

  var KEY = 'datamonitor.v1';

  var DEFAULTS = {
    records: [],            // {id, issue, time, red, blue, result, source, abnormal, note}
    customRules: [],        // 关注的模式码 ['996','997']
    minedRules: [],         // {code, count, ratio, lastTime}
    miningMeta: { lastRun: 0, added: 0, removed: 0, changed: 0 },
    // 下一期推测与命中校验：pending 登记「对哪一期」的预测，数据到达后结算准确率
    prediction: { correct: 0, total: 0, history: [], pending: null },
    // AI(XGBoost) 预测：与算力预测完全独立的一套结算/历史/准确率
    aiPrediction: { correct: 0, total: 0, history: [], pending: null },
    settings: {
      theme: 'light',       // light | dark | system | cyber | glass | action | comic-pop
      color: 'red',         // red | blue | purple | teal
      statRange: '50',      // all | 20 | 50 | 100 | today
      mode: 'screen',       // 固定为屏幕采集模式
      dataSource: 'simulate', // simulate | manual | api
      apiUrl: '',
      simInterval: '12',
      autoRefresh: '60',    // 0 | 30 | 60 | 120 分钟
      captureInterval: '10',// 选区采集轮询秒数
      hashAlgo: 'dhash',    // dhash | pixel
      forecastTab: 'calc',  // calc | ai：首页预测区当前展示哪套预测
      overlayOpacity: 100,  // 悬浮窗整体视觉透明度（20–100%，默认 100%，仅影响视觉不影响热区与穿透）
      wifiOnlyUpdate: true, // 仅 Wi-Fi 下载更新包
      ocrMode: 'mock',      // mock | service
      ocrEndpoint: '',
      region: null,         // {x,y,w,h} 归一化选区（浏览器演示 / 兼容旧逻辑）
      regions: null,        // {blue:{x,y,w,h}, red:{x,y,w,h}} 系统级双选区，重启 App 后沿用
      nextIssue: 1
    },
    logs: []                // {time, text}
  };

  var state = load();

  function load() {
    try {
      var raw = localStorage.getItem(KEY);
      if (!raw) return JSON.parse(JSON.stringify(DEFAULTS));
      var parsed = JSON.parse(raw);
      // 合并默认值，兼容旧数据
      var merged = JSON.parse(JSON.stringify(DEFAULTS));
      Object.keys(parsed).forEach(function (k) {
        if (k === 'settings' && parsed.settings) {
          Object.assign(merged.settings, parsed.settings);
        } else if (k === 'prediction' && parsed.prediction) {
          Object.assign(merged.prediction, parsed.prediction);
        } else if (k === 'aiPrediction' && parsed.aiPrediction) {
          Object.assign(merged.aiPrediction, parsed.aiPrediction);
        } else {
          merged[k] = parsed[k];
        }
      });
      // 透明度越界 / 非数字兜底 100
      var op = Number(merged.settings.overlayOpacity);
      merged.settings.overlayOpacity = (isFinite(op) && op >= 20 && op <= 100) ? Math.round(op) : 100;
      return merged;
    } catch (e) {
      console.warn('load state failed', e);
      return JSON.parse(JSON.stringify(DEFAULTS));
    }
  }

  var saveFailed = false;

  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
      if (saveFailed) {
        saveFailed = false;
        if (typeof global.__onStoreSaveError === 'function') global.__onStoreSaveError(null);
      }
    } catch (e) {
      // 只在状态翻转时通知一次，避免每次保存都弹提示
      if (!saveFailed) {
        saveFailed = true;
        console.warn('save state failed', e);
        if (typeof global.__onStoreSaveError === 'function') global.__onStoreSaveError(e);
      }
    }
  }

  function log(text) {
    state.logs.unshift({ time: Date.now(), text: text });
    if (state.logs.length > 200) state.logs.length = 200;
    save();
  }

  /** 从期号字符串（如 "期 1202"）里取数字，取不到返回 0 */
  function issueNumber(issue) {
    if (issue === null || issue === undefined) return 0;
    var m = String(issue).match(/(\d+)/);
    return m ? parseInt(m[1], 10) : 0;
  }

  /**
   * 让 nextIssue 始终大于所有已存在记录的期号。
   * 采集、手动录入、API（带 issue）、导入备份都会走这里，避免期号与记录脱钩。
   */
  function syncNextIssue() {
    var max = 0;
    (state.records || []).forEach(function (r) {
      var n = issueNumber(r && r.issue);
      if (n > max) max = n;
    });
    var cur = parseInt(state.settings.nextIssue, 10) || 1;
    if (cur <= max) {
      state.settings.nextIssue = max + 1;
      save();
    }
  }

  function addRecord(rec) {
    rec.id = rec.id || ('r' + Date.now() + Math.random().toString(36).slice(2, 6));
    state.records.push(rec);
    syncNextIssue();
    save();
    return rec;
  }

  function clearRecords() {
    state.records = [];
    state.settings.nextIssue = 1;
    save();
  }

  /** 备份记录数上限，防止构造的超大文件撑爆浏览器内存 */
  var MAX_BACKUP_RECORDS = 100000;
  var VALID_RESULTS = ['redBig', 'blueBig', 'tie', 'ultimate6'];

  /**
   * 严格校验备份数据：只接受本 App 导出的结构，且每条记录字段类型合法。
   * 返回 {ok, error}；校验通过后再交给 replaceState，避免损坏/构造的备份污染全局状态。
   */
  function validateBackup(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, error: '备份格式错误' };
    }
    if (!Array.isArray(data.records)) {
      return { ok: false, error: '备份文件里没有记录数据' };
    }
    if (data.records.length > MAX_BACKUP_RECORDS) {
      return { ok: false, error: '备份记录数超过 ' + MAX_BACKUP_RECORDS + ' 条上限' };
    }
    for (var i = 0; i < data.records.length; i++) {
      var r = data.records[i];
      if (!r || typeof r !== 'object' || Array.isArray(r)) {
        return { ok: false, error: '第 ' + (i + 1) + ' 条记录格式错误' };
      }
      if (typeof r.red !== 'number' || !isFinite(r.red) || r.red < 0 || r.red > 9) {
        return { ok: false, error: '第 ' + (i + 1) + ' 条红值非法' };
      }
      if (typeof r.blue !== 'number' || !isFinite(r.blue) || r.blue < 0 || r.blue > 9) {
        return { ok: false, error: '第 ' + (i + 1) + ' 条蓝值非法' };
      }
      if (r.time !== undefined && (typeof r.time !== 'number' || !isFinite(r.time) || r.time < 0)) {
        return { ok: false, error: '第 ' + (i + 1) + ' 条时间非法' };
      }
      if (r.abnormal !== undefined && typeof r.abnormal !== 'boolean') {
        return { ok: false, error: '第 ' + (i + 1) + ' 条异常标记非法' };
      }
      if (r.result !== undefined && VALID_RESULTS.indexOf(r.result) < 0) {
        return { ok: false, error: '第 ' + (i + 1) + ' 条结果非法' };
      }
    }
    return { ok: true };
  }

  /** 用备份数据整体替换当前状态（恢复出厂场景用），逐字段合并默认值以避免缺字段 */
  function replaceState(data) {
    if (!data || typeof data !== 'object') throw new Error('备份格式错误');
    var check = validateBackup(data);
    if (!check.ok) throw new Error(check.error);
    var next = JSON.parse(JSON.stringify(DEFAULTS));
    Object.keys(next).forEach(function (k) {
      if (k === 'settings' && data.settings) Object.assign(next.settings, data.settings);
      else if (k === 'prediction' && data.prediction) Object.assign(next.prediction, data.prediction);
      else if (k === 'aiPrediction' && data.aiPrediction) Object.assign(next.aiPrediction, data.aiPrediction);
      else if (data[k] !== undefined) next[k] = data[k];
    });
    if (!Array.isArray(next.records)) next.records = [];
    state = next;
    syncNextIssue();
    save();
    return next.records.length;
  }

  /**
   * 增量导入：把备份/文件里的记录合并进现有数据，不删除已有记录。
   * 去重键优先级：期号数字相同视为同一期（同号 → 以导入数据覆盖更新，修正误录）；
   * 无期号的按 id。返回 { added, updated, skipped }。
   */
  function mergeRecords(incoming) {
    if (!Array.isArray(incoming)) throw new Error('没有可合并的记录');
    // 现有记录索引：期号数字 → 记录；id → 记录
    var byIssue = {}, byId = {};
    (state.records || []).forEach(function (r) {
      var n = issueNumber(r && r.issue);
      if (n > 0 && byIssue[n] === undefined) byIssue[n] = r;   // 同号多条时取第一条
      if (r && r.id) byId[r.id] = r;
    });
    var added = 0, updated = 0, skipped = 0;
    incoming.forEach(function (rec) {
      if (!rec || typeof rec !== 'object') { skipped++; return; }
      if (typeof rec.red !== 'number' || !isFinite(rec.red) || rec.red < 0 || rec.red > 9 ||
          typeof rec.blue !== 'number' || !isFinite(rec.blue) || rec.blue < 0 || rec.blue > 9) {
        skipped++; return;
      }
      var n = issueNumber(rec.issue);
      if (n > 0 && byIssue[n] !== undefined) {
        // 同期号已存在：用导入数据更新该期（红蓝/结果/备注），修正误录；不新增行
        var old = byIssue[n];
        old.red = rec.red; old.blue = rec.blue;
        if (rec.result) old.result = rec.result;
        if (rec.note !== undefined) old.note = rec.note || '';
        if (rec.time) old.time = rec.time;
        if (rec.abnormal !== undefined) old.abnormal = !!rec.abnormal;
        updated++;
        return;
      }
      // 新期：补 id 后追加，并登记索引
      var copy = JSON.parse(JSON.stringify(rec));
      copy.id = copy.id || ('m' + Date.now() + Math.random().toString(36).slice(2, 6));
      // 复制对象也要登记，避免同一批里重复期号被加两次
      state.records.push(copy);
      if (n > 0 && byIssue[n] === undefined) byIssue[n] = copy;
      if (copy.id) byId[copy.id] = copy;
      added++;
    });
    syncNextIssue();
    save();
    return { added: added, updated: updated, skipped: skipped };
  }

  function nextIssueNo() {
    syncNextIssue();
    var n = parseInt(state.settings.nextIssue, 10) || 1;
    state.settings.nextIssue = n + 1;
    save();
    return n;
  }

  function applyTheme() {
    var t = state.settings.theme;
    var actual = t;
    if (t === 'system') {
      actual = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    document.documentElement.setAttribute('data-theme', actual);

    var colorMap = {
      red:    { accent: '#e5484d', soft: 'rgba(229,72,77,.12)' },
      blue:   { accent: '#2f7ef7', soft: 'rgba(47,126,247,.14)' },
      purple: { accent: '#8b5cf6', soft: 'rgba(139,92,246,.14)' },
      teal:   { accent: '#14b8a6', soft: 'rgba(20,184,166,.14)' }
    };
    // 赛博朋克模式下，同一组主色调入口换成霓虹色板，保证四色选择依然可用且协调
    var cyberMap = {
      red:    { accent: '#ff2d95', soft: 'rgba(255,45,149,.18)' },
      blue:   { accent: '#00e5ff', soft: 'rgba(0,229,255,.18)' },
      purple: { accent: '#a56bff', soft: 'rgba(165,107,255,.18)' },
      teal:   { accent: '#39ff9e', soft: 'rgba(57,255,158,.18)' }
    };
    var map = actual === 'cyber' ? cyberMap : colorMap;
    var c = map[state.settings.color] || map.red;
    var root = document.documentElement;
    root.style.setProperty('--accent', c.accent);
    root.style.setProperty('--accent-soft', c.soft);
    // 主按钮/选中态用加深的同色系，保证白字对比度达到 WCAG AA 4.5:1
    var n = parseInt(c.accent.slice(1), 16);
    var ch = [16, 8, 0].map(function (sh) {
      return ('0' + Math.round(((n >> sh) & 255) * 0.72).toString(16)).slice(-2);
    }).join('');
    root.style.setProperty('--accent-strong', '#' + ch);
    var bgColor = actual === 'cyber' ? '#060a16' :
      actual === 'action' ? '#0b1024' :
      actual === 'glass' ? '#f3ece2' :
      actual === 'comic-pop' ? '#fffdf0' :
      actual === 'dark'  ? '#0f1219' : '#f2f4f8';
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', bgColor);
    // 把当前皮肤底色告诉原生：启动窗口 / WebView 底色跟着皮肤走，
    // 冷启动、Activity 重建或从悬浮窗切回时不会再先闪一帧白底。
    try {
      if (global.NativeCapture && global.NativeCapture.setUiBackground && lastUiBg !== bgColor) {
        lastUiBg = bgColor;
        global.NativeCapture.setUiBackground(bgColor);
      }
    } catch (e) {}
  }
  var lastUiBg = '';

  global.Store = {
    get state() { return state; },
    save: save,
    log: log,
    addRecord: addRecord,
    clearRecords: clearRecords,
    replaceState: replaceState,
    mergeRecords: mergeRecords,
    validateBackup: validateBackup,
    nextIssueNo: nextIssueNo,
    syncNextIssue: syncNextIssue,
    applyTheme: applyTheme
  };
})(window);
