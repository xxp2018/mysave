/* ============ issue-tracker.js — 可见期号优先的采集判定 ============
 *
 * 采集时「以可见期号为主、画面变化为辅」：
 *   - 期号可读：同号不重复保存；新号即使红蓝数字与上一期完全相同也保存；
 *     期号回退 / 同号不同数字 / 期号区画面未变但期号变了 → 判为需复核，不写入；
 *   - 期号不可读：回退到原有「画面变化」判定（视觉兜底），并单独统计回退次数。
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

  /** 两帧的红蓝画面指纹是否完全一致（双方都有指纹时才比较） */
  function visualSame(a, b) {
    if (!a || !b) return false;
    var any = false;
    if (a.blueHash && b.blueHash) {
      if (a.blueHash !== b.blueHash) return false;
      any = true;
    }
    if (a.redHash && b.redHash) {
      if (a.redHash !== b.redHash) return false;
      any = true;
    }
    return any;
  }

  function emptyStats() {
    return {
      frames: 0, saved: 0, skipped: 0, review: 0,
      duplicates: 0, fallbackSaved: 0, unreadable: 0,
      missed: 0, issueRead: 0
    };
  }

  /**
   * 创建期号优先判定器。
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

    function skip(code, reason, rec) {
      stats.skipped++;
      return {
        action: 'skip', code: code, reason: reason,
        issue: rec ? rec.issue : null, number: rec ? rec.number : null
      };
    }

    function save(rec, extra) {
      extra = extra || {};
      last = {
        number: rec.number,
        blue: rec.blue,
        red: rec.red,
        issueHash: rec.issueHash,
        blueHash: rec.blueHash,
        redHash: rec.redHash,
        t: rec.t
      };
      stats.saved++;
      if (extra.fallback) stats.fallbackSaved++;
      if (extra.missed) stats.missed += extra.missed;
      return {
        action: 'save',
        code: extra.fallback ? 'fallback-save' : 'save',
        reason: extra.fallback ? '期号未读出，按画面变化回退保存' : '新期号，写入',
        issue: rec.issue,
        number: rec.number,
        blue: rec.blue,
        red: rec.red,
        fallback: !!extra.fallback,
        missed: extra.missed || 0
      };
    }

    /**
     * 喂一帧识别结果。
     * input: { issue, blue, red, blueOk, redOk, visualChanged, sameAsLastSaved,
     *          issueHash, blueHash, redHash, t }
     * 返回：{ action:'save'|'skip'|'review', code, reason, issue, number, blue?, red?, fallback?, missed? }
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
        blueHash: input.blueHash || null,
        redHash: input.redHash || null,
        t: input.t
      };
      if (num !== null) stats.issueRead++;

      if (!valuesOk) {
        return review('values', '红蓝数字不完整，本帧不写入');
      }

      // ---------- 期号不可读：回退视觉判定 ----------
      if (num === null) {
        stats.unreadable++;
        if (!last) {
          if (input.visualChanged === false) return skip('no-change', '首帧期号未读出且画面未变化，等待下一帧', rec);
          return save(rec, { fallback: true });
        }
        if (visualSame(rec, last) || input.sameAsLastSaved) {
          stats.duplicates++;
          return skip('duplicate-visual', '期号未读出，画面与上一期写入相同，跳过重复保存', rec);
        }
        if (input.visualChanged === false) {
          return skip('no-change', '期号未读出且画面无变化，跳过', rec);
        }
        return save(rec, { fallback: true });
      }

      // ---------- 期号可读：以期号为主 ----------
      if (!last) {
        if (confirmReads > 1) {
          if (!pending || pending.number !== num) {
            pending = { number: num, count: 1 };
            return skip('confirming', '新期号待确认（1/' + confirmReads + '）', rec);
          }
          pending.count++;
          if (pending.count < confirmReads) {
            return skip('confirming', '新期号待确认（' + pending.count + '/' + confirmReads + '）', rec);
          }
          pending = null;
        }
        return save(rec, {});
      }

      if (num === last.number) {
        pending = null;
        if (blue === last.blue && red === last.red) {
          stats.duplicates++;
          return skip('duplicate-issue', '期号未变且数字一致，跳过重复保存', rec);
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
            return skip('confirming', '新期号待确认（1/' + confirmReads + '）', rec);
          }
          pending.count++;
          if (pending.count < confirmReads) {
            return skip('confirming', '新期号待确认（' + pending.count + '/' + confirmReads + '）', rec);
          }
          pending = null;
        }
        var missed = last.number !== null && last.number > 0 ? num - last.number - 1 : 0;
        return save(rec, { missed: missed });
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
