/* ============ issue-tracker.js — 可见期号的采集判定 ============
 *
 * 采集时每帧识别成功的红蓝都写入：
 *   - 不再按期号相同或画面无变化跳过；
 *   - 期号未读出时直接写入（不带期号），不再回退视觉判定；
 *   - 不再推断跳过的期数。
 * 仅在红蓝数字不完整、期号回退或与已写入期号冲突时判为需复核，本帧不写入。
 *
 * 本文件是纯逻辑，不依赖 DOM / 原生桥，浏览器与 Node 测试共用。
 */
(function (global) {
  'use strict';

  var MAX_ISSUE_DIGITS = 8;

  function isDigit(v) {
    return typeof v === 'number' && isFinite(v) && v >= 0 && v <= 9 && Math.floor(v) === v;
  }

  /**
   * 从 OCR 文本里解析期号。
   * 规则：取出所有连续数字段，选最长的一段；若最长段有并列且数值不同 → 视为有歧义，返回 null。
   * 例："第 1203 期" → 1203；"期1203" → 1203；"1203/05" → 1203；"1203 1204" → null。
   */
  function parseIssue(text) {
    if (text === null || text === undefined) return null;
    if (typeof text === 'number') {
      if (!isFinite(text) || text <= 0) return null;
      var nn = Math.floor(text);
      return { number: nn, label: '期 ' + nn };
    }
    var s = String(text).trim();
    if (!s) return null;
    var groups = s.match(/\d+/g);
    if (!groups || !groups.length) return null;
    var best = null, ambiguous = false;
    for (var i = 0; i < groups.length; i++) {
      var g = groups[i];
      if (g.length > MAX_ISSUE_DIGITS) continue;
      var n = parseInt(g, 10);
      if (!isFinite(n) || n <= 0) continue;
      if (!best || g.length > best.len) {
        best = { number: n, len: g.length };
        ambiguous = false;
      } else if (g.length === best.len && n !== best.number) {
        ambiguous = true;
      }
    }
    if (!best || ambiguous) return null;
    return { number: best.number, label: '期 ' + best.number };
  }

  /** 把任意形式期号（数字 / "期 1203" / "第1203期"）归一成整数，取不到返回 null */
  function normalizeIssue(v) {
    var p = parseIssue(v);
    return p ? p.number : null;
  }

  function labelOf(n) {
    return n === null || n === undefined ? null : ('期 ' + n);
  }

  function emptyStats() {
    return {
      frames: 0, saved: 0, review: 0, unreadable: 0, issueRead: 0
    };
  }

  /**
   * 创建期号判定器。
   * options:
   *   confirmReads  新期号需要连续读到几次才写入（默认 1；>1 用于抑制偶发误读，代价是多等一帧）
   *   maxJump       单次期号跳变上限，超过判为需复核（默认 0 = 不限制）
   */
  function createGuard(opts) {
    opts = opts || {};
    var confirmReads = Math.max(1, parseInt(opts.confirmReads, 10) || 1);
    var maxJump = Math.max(0, parseInt(opts.maxJump, 10) || 0);
    var last = null;      // 上一次真正写入时的状态
    var pending = null;   // 待确认的新期号 { number, count }
    var stats = emptyStats();

    function snapshot() {
      return JSON.parse(JSON.stringify(stats));
    }

    function reset() {
      last = null;
      pending = null;
      stats = emptyStats();
    }

    function review(code, reason) {
      stats.review++;
      return { action: 'review', code: code, reason: reason, issue: null, number: null };
    }

    function save(rec) {
      last = {
        number: rec.number,
        blue: rec.blue,
        red: rec.red,
        issueHash: rec.issueHash,
        t: rec.t
      };
      stats.saved++;
      return {
        action: 'save',
        code: 'save',
        reason: '写入',
        issue: rec.issue,
        number: rec.number,
        blue: rec.blue,
        red: rec.red
      };
    }

    /**
     * 喂一帧识别结果。
     * input: { issue, blue, red, blueOk, redOk, issueHash, t }
     * 返回：{ action:'save'|'review', code, reason, issue, number, blue?, red? }
     */
    function push(input) {
      input = input || {};
      stats.frames++;
      var parsed = parseIssue(input.issue);
      var num = parsed ? parsed.number : null;
      var blue = input.blue, red = input.red;
      var valuesOk = isDigit(blue) && isDigit(red) && input.blueOk !== false && input.redOk !== false;
      var rec = {
        issue: labelOf(num),
        number: num,
        blue: blue,
        red: red,
        issueHash: input.issueHash || null,
        t: input.t
      };
      if (num !== null) stats.issueRead++; else stats.unreadable++;

      if (!valuesOk) {
        return review('values', '红蓝数字不完整，本帧不写入');
      }

      // 期号未读出：直接按本帧红蓝写入（不带期号）
      if (num === null) {
        pending = null;
        return save(rec);
      }

      // 期号可读：每帧都写入，不再按同号重复跳过
      if (!last) {
        if (confirmReads > 1) {
          if (!pending || pending.number !== num) {
            pending = { number: num, count: 1 };
            return review('confirming', '新期号待确认（1/' + confirmReads + '）');
          }
          pending.count++;
          if (pending.count < confirmReads) {
            return review('confirming', '新期号待确认（' + pending.count + '/' + confirmReads + '）');
          }
          pending = null;
        }
        return save(rec);
      }

      if (num === last.number) {
        pending = null;
        if (blue === last.blue && red === last.red) {
          return save(rec);
        }
        return review('conflict', '期号未变但红蓝数字与已写入不一致，需复核');
      }

      if (num > last.number) {
        // 期号区画面完全没变，识读出的期号却变了 → 只能是误识别
        if (rec.issueHash && last.issueHash && rec.issueHash === last.issueHash) {
          return review('issue-conflict', '期号区画面未变但期号识读结果变化，疑误识别');
        }
        var jump = last.number === null ? 0 : num - last.number;
        if (maxJump > 0 && jump > maxJump) {
          return review('jump', '期号跳变 ' + jump + ' 期，超过上限 ' + maxJump);
        }
        if (confirmReads > 1) {
          if (!pending || pending.number !== num) {
            pending = { number: num, count: 1 };
            return review('confirming', '新期号待确认（1/' + confirmReads + '）');
          }
          pending.count++;
          if (pending.count < confirmReads) {
            return review('confirming', '新期号待确认（' + pending.count + '/' + confirmReads + '）');
          }
          pending = null;
        }
        return save(rec);
      }

      // num < last.number
      pending = null;
      return review('rewind', '期号回退：读到 ' + num + '，已写入 ' + last.number + '，本帧不写入');
    }

    return { push: push, snapshot: snapshot, reset: reset };
  }

  global.IssueTrack = {
    parseIssue: parseIssue,
    normalizeIssue: normalizeIssue,
    createGuard: createGuard
  };
})(typeof window !== 'undefined' ? window : this);
