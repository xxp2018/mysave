/* ============ correction.js — 抓帧识别纠错与证据留存 ============
 * 目标：识别错误时，除了把本期记录改对，还把「现场证据」完整留下来，
 * 方便用户直接导出/转发给开发者定位并修复 6/9 之类的识别 bug。
 *
 * 证据内容：
 *   - 三格原始裁剪实拍（期号 / 蓝 / 红，data:image/jpeg;base64）
 *   - 原生每帧识别依据（captions，含字形裁决 / 三次结果 / 模板相似度等）
 *   - 识别结果 vs 用户纠正结果、差异摘要
 *   - 时间、版本号、选区坐标、采集时间线、补充说明
 *
 * 证据单独存 localStorage（不并入主备份，避免几 MB 图片拖慢备份/导入）。
 */
(function (global) {
  'use strict';

  var EVIDENCE_KEY = 'datamonitor.correctionEvidence.v1';
  var MAX_EVIDENCE = 20;
  var MAX_IMAGE_EDGE = 480;
  var JPEG_QUALITY = 0.72;

  function loadEvidence() {
    try {
      var raw = global.localStorage && global.localStorage.getItem(EVIDENCE_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) {
      return [];
    }
  }

  function saveEvidence(list) {
    try {
      if (!global.localStorage) return { ok: false, error: '本地存储不可用' };
      global.localStorage.setItem(EVIDENCE_KEY, JSON.stringify(list));
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e && e.message) || '存储空间不足' };
    }
  }

  /** 新增一条证据（最新的排最前，超过上限滚动丢弃最旧） */
  function addEvidence(item) {
    var list = loadEvidence();
    list.unshift(item);
    var dropped = 0;
    if (list.length > MAX_EVIDENCE) {
      dropped = list.length - MAX_EVIDENCE;
      list.length = MAX_EVIDENCE;
    }
    var res = saveEvidence(list);
    return { ok: res.ok, error: res.error || '', dropped: dropped, list: list };
  }

  function removeEvidence(id) {
    var list = loadEvidence().filter(function (e) { return e && e.id !== id; });
    return saveEvidence(list);
  }

  function clearEvidence() {
    return saveEvidence([]);
  }

  function getEvidence(id) {
    var list = loadEvidence();
    for (var i = 0; i < list.length; i++) if (list[i] && list[i].id === id) return list[i];
    return null;
  }

  /** 把图片压到最大边 MAX_IMAGE_EDGE 的 JPEG，控制单条证据体积；无 canvas 环境原样返回 */
  function compressImageUrl(dataUrl, cb) {
    if (!dataUrl || typeof dataUrl !== 'string' || dataUrl.indexOf('data:image/') !== 0) {
      cb(dataUrl || '');
      return;
    }
    var ImageCtor = global.Image;
    if (!ImageCtor || !global.document) { cb(dataUrl); return; }
    var img = new ImageCtor();
    img.onload = function () {
      try {
        var w = img.naturalWidth || img.width || 0;
        var h = img.naturalHeight || img.height || 0;
        if (!w || !h) { cb(dataUrl); return; }
        var scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(w, h));
        var tw = Math.max(1, Math.round(w * scale));
        var th = Math.max(1, Math.round(h * scale));
        var cv = global.document.createElement('canvas');
        cv.width = tw; cv.height = th;
        var ctx = cv.getContext('2d');
        if (!ctx) { cb(dataUrl); return; }
        ctx.drawImage(img, 0, 0, tw, th);
        cb(cv.toDataURL('image/jpeg', JPEG_QUALITY));
      } catch (e) { cb(dataUrl); }
    };
    img.onerror = function () { cb(dataUrl); };
    img.src = dataUrl;
  }

  function compressImages(images, cb) {
    var out = {};
    var keys = ['issue', 'blue', 'red'];
    var pending = 0;
    var done = false;
    function finish() { if (!done) { done = true; cb(out); } }
    keys.forEach(function (k) {
      var url = images && images[k];
      if (!url) { out[k] = ''; return; }
      pending++;
      compressImageUrl(url, function (compressed) {
        out[k] = compressed;
        if (--pending === 0) finish();
      });
    });
    if (pending === 0) finish();
  }

  /** 构造证据对象；图片压缩完成后通过 cb 返回 */
  function buildEvidence(o, cb) {
    o = o || {};
    var rec = o.recognized || {};
    var cor = o.corrected || {};
    var diffs = [];
    ['issue', 'blue', 'red'].forEach(function (k) {
      var a = rec[k] === undefined || rec[k] === null || rec[k] === '' ? null : String(rec[k]);
      var b = cor[k] === undefined || cor[k] === null || cor[k] === '' ? null : String(cor[k]);
      if (a !== b) diffs.push(k + ': ' + (a === null ? '未识别' : a) + ' → ' + (b === null ? '未填写' : b));
    });
    var now = Date.now();
    var d = new Date(now);
    var stamp = d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '_' +
      pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
    var issueTag = cor.issue || rec.issue || 'noissue';
    var id = 'ev' + now.toString(36) + Math.random().toString(36).slice(2, 6);

    compressImages(o.images || {}, function (images) {
      var ev = {
        id: id,
        createdAt: now,
        createdText: formatTime(now),
        appVersion: o.appVersion || '',
        issueLabel: String(issueTag).replace(/[^\w\u4e00-\u9fa5-]/g, ''),
        recognized: { issue: rec.issue || '', blue: rec.blue === undefined ? null : rec.blue, red: rec.red === undefined ? null : rec.red },
        corrected: { issue: cor.issue || '', blue: cor.blue === undefined ? null : cor.blue, red: cor.red === undefined ? null : cor.red },
        diffs: diffs,
        note: o.note || '',
        recordId: o.recordId || '',
        frameTime: o.frameTime || 0,
        recordTime: o.recordTime || 0,
        // v2.21：实拍帧期号及其与识别结果的一致性 —— 期 82866 事故（画面滚到历史行，
        // 证据里「识别 蓝6 / 实拍 蓝4」互相矛盾）后加的字段，方便直接判断证据是否错帧
        frameIssue: o.frameIssue || null,
        frameIssueMatched: !!o.frameIssueMatched,
        captions: {
          issue: (o.captions && o.captions.issue) || '',
          blue: (o.captions && o.captions.blue) || '',
          red: (o.captions && o.captions.red) || ''
        },
        images: images,
        timeline: Array.isArray(o.timeline) ? o.timeline.slice(0, 8) : [],
        region: o.region || '',
        source: o.source || 'screen',
        fileName: '识别证据_期' + issueTag + '_' + stamp + '.json'
      };
      cb(ev);
    });
  }

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  function formatTime(ms) {
    var d = new Date(ms || Date.now());
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' +
      pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }

  /** 证据包正文：自包含 JSON，内嵌原图 base64，直接发给我即可还原现场 */
  function buildEvidenceJson(ev) {
    var payload = {
      format: 'predict-ocr-correction-evidence',
      schemaVersion: 1,
      readme: '抓帧识别纠错证据。images 内为三格原始裁剪实拍（base64 JPEG）；captions 为原生识别依据；recognized 为识别结果，corrected 为用户确认的正确数字。',
      id: ev.id,
      createdAt: ev.createdAt,
      createdText: ev.createdText,
      appVersion: ev.appVersion,
      recognized: ev.recognized,
      corrected: ev.corrected,
      diffs: ev.diffs,
      note: ev.note,
      recordId: ev.recordId,
      frameTime: ev.frameTime,
      recordTime: ev.recordTime,
      frameIssue: ev.frameIssue || null,
      frameIssueMatched: !!ev.frameIssueMatched,
      captions: ev.captions,
      images: ev.images,
      timeline: ev.timeline,
      region: ev.region,
      source: ev.source
    };
    return JSON.stringify(payload, null, 2);
  }

  /** 人类可读摘要（转发时作为附带文本，也便于快速排查） */
  function buildEvidenceSummary(ev) {
    var lines = [
      '【抓帧识别纠错证据】',
      '时间：' + (ev.createdText || formatTime(ev.createdAt)),
      '版本：v' + (ev.appVersion || '?'),
      '识别结果：期 ' + (ev.recognized.issue || '?') + ' / 蓝 ' + ev.recognized.blue + ' / 红 ' + ev.recognized.red,
      '纠正结果：期 ' + (ev.corrected.issue || '?') + ' / 蓝 ' + ev.corrected.blue + ' / 红 ' + ev.corrected.red,
      '差异：' + ((ev.diffs && ev.diffs.length) ? ev.diffs.join('；') : '无')
    ];
    if (ev.note) lines.push('说明：' + ev.note);
    if (ev.frameIssue && !ev.frameIssueMatched) {
      lines.push('注意：实拍帧期号 ' + ev.frameIssue + ' 与识别结果期号 ' +
        (ev.recognized.issue || '?') + ' 不一致，实拍图可能不是本期画面');
    }
    if (ev.captions) {
      ['issue', 'blue', 'red'].forEach(function (k) {
        if (ev.captions[k]) lines.push((k === 'issue' ? '期号' : k === 'blue' ? '蓝' : '红') + '依据：' + ev.captions[k]);
      });
    }
    if (ev.region) lines.push('选区：' + ev.region);
    return lines.join('\n');
  }

  /** 生成一张可肉眼核对 / 直接发图的证据拼图 PNG */
  function buildEvidenceImage(ev, cb) {
    var doc = global.document;
    if (!doc || !doc.createElement) { cb(''); return; }
    var W = 720, H = 1080;
    var cv = doc.createElement('canvas');
    cv.width = W; cv.height = H;
    var ctx = cv.getContext('2d');
    if (!ctx) { cb(''); return; }

    function fillText(text, x, y, size, color, weight) {
      ctx.fillStyle = color || '#e6edf7';
      ctx.font = (weight || '500') + ' ' + size + 'px system-ui, sans-serif';
      ctx.fillText(String(text), x, y);
    }
    function wrapText(text, x, y, maxW, lineH, maxLines, color, size) {
      var s = String(text || '');
      var line = '', lines = 0;
      for (var i = 0; i < s.length; i++) {
        var test = line + s[i];
        if (ctx.measureText(test).width > maxW && line) {
          fillText(line, x, y + lines * lineH, size || 15, color || '#a9b7cc');
          lines++; line = s[i];
          if (lines >= maxLines) return y + lines * lineH;
        } else line = test;
      }
      if (line && lines < maxLines) fillText(line, x, y + lines * lineH, size || 15, color || '#a9b7cc');
      return y + (lines + 1) * lineH;
    }

    ctx.fillStyle = '#0a1020';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#121d36';
    ctx.fillRect(0, 0, W, 104);
    fillText('抓帧识别纠错证据', 28, 44, 28, '#ffffff', '800');
    fillText('v' + (ev.appVersion || '?') + ' · ' + (ev.createdText || formatTime(ev.createdAt)), 28, 78, 15, '#9fb1cc');

    // 识别 vs 纠正对比条
    ctx.fillStyle = '#162441';
    roundRect(ctx, 24, 122, W - 48, 122, 14);
    fillText('识别结果', 44, 154, 16, '#ff8a8a', '700');
    fillText('期 ' + (ev.recognized.issue || '?') + '   蓝 ' + ev.recognized.blue + '   红 ' + ev.recognized.red, 44, 190, 26, '#e6edf7', '800');
    fillText('纠正结果', 44, 222, 16, '#4ade80', '700');
    fillText('期 ' + (ev.corrected.issue || '?') + '   蓝 ' + ev.corrected.blue + '   红 ' + ev.corrected.red, 200, 222, 20, '#4ade80', '800');

    // 三格原图
    var keys = ['issue', 'blue', 'red'];
    var labels = ['期号实拍', '蓝区实拍', '红区实拍'];
    var colors = ['#fbbf24', '#5AA0FF', '#FF6B6B'];
    var cardW = (W - 48 - 24) / 3, cardH = 220, top = 266;
    var loaded = 0, imgs = {};
    keys.forEach(function (k, idx) {
      var x = 24 + idx * (cardW + 12);
      ctx.fillStyle = '#13203a';
      roundRect(ctx, x, top, cardW, cardH, 12);
      fillText(labels[idx], x + 12, top + 26, 15, colors[idx], '700');
      if (!ev.images || !ev.images[k]) {
        fillText('无图像', x + 12, top + 120, 14, '#6f829e');
        loaded++;
        return;
      }
      var im = new global.Image();
      im.onload = function () {
        imgs[k] = im;
        if (++loaded === 3) drawAll();
      };
      im.onerror = function () { if (++loaded === 3) drawAll(); };
      im.src = ev.images[k];
    });
    if (loaded === 3) drawAll();

    function drawAll() {
      keys.forEach(function (k, idx) {
        var x = 24 + idx * (cardW + 12);
        var im = imgs[k];
        if (!im) return;
        var boxX = x + 10, boxY = top + 38, boxW = cardW - 20, boxH = cardH - 50;
        var sc = Math.min(boxW / (im.naturalWidth || im.width || 1), boxH / (im.naturalHeight || im.height || 1));
        var dw = (im.naturalWidth || im.width || 1) * sc;
        var dh = (im.naturalHeight || im.height || 1) * sc;
        ctx.drawImage(im, boxX + (boxW - dw) / 2, boxY + (boxH - dh) / 2, dw, dh);
      });
      var y = top + cardH + 34;
      fillText('识别依据', 28, y, 18, '#ffffff', '700');
      y += 30;
      keys.forEach(function (k) {
        var c = ev.captions && ev.captions[k];
        if (!c) return;
        fillText((k === 'issue' ? '期号' : k === 'blue' ? '蓝' : '红') + '：', 28, y, 14, '#9fb1cc', '700');
        y = wrapText(c, 84, y, W - 112, 22, 4, '#c9d6e8', 14) + 10;
      });
      // v2.21：实拍帧期号与识别结果不一致时在证据图上也标出来（琥珀色）
      if (ev.frameIssue && !ev.frameIssueMatched) {
        var recNo = parseInt(String((ev.recognized && ev.recognized.issue) || '').replace(/[^\d]/g, ''), 10);
        if (recNo > 0 && ev.frameIssue !== recNo) {
          fillText('期号不一致', 28, y + 6, 14, '#fbbf24', '700');
          y = wrapText('实拍帧显示的是期号 ' + ev.frameIssue + ' 的画面，与识别结果期号 ' + recNo +
            ' 不一致，实拍图与识别依据可能不是本期画面', 112, y + 6, W - 140, 22, 3, '#fbbf24', 14) + 6;
        }
      }
      if (ev.note) {
        fillText('补充说明：', 28, y + 6, 14, '#fbbf24', '700');
        wrapText(ev.note, 112, y + 6, W - 140, 22, 3, '#fbbf24', 14);
      }
      fillText('预测系统 · 识别纠错证据包（JSON 含完整原图）', 28, H - 26, 13, '#6f829e');
      try { cb(cv.toDataURL('image/png')); } catch (e) { cb(''); }
    }
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
    ctx.fill();
  }

  global.CorrectionEvidence = {
    EVIDENCE_KEY: EVIDENCE_KEY,
    MAX_EVIDENCE: MAX_EVIDENCE,
    loadEvidence: loadEvidence,
    saveEvidence: saveEvidence,
    addEvidence: addEvidence,
    removeEvidence: removeEvidence,
    clearEvidence: clearEvidence,
    getEvidence: getEvidence,
    buildEvidence: buildEvidence,
    buildEvidenceJson: buildEvidenceJson,
    buildEvidenceSummary: buildEvidenceSummary,
    buildEvidenceImage: buildEvidenceImage,
    formatTime: formatTime
  };
})(window);
