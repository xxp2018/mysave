package com.example.datamonitor;

/**
 * 期号优先的采集判定（与 js/issue-tracker.js 的 createGuard 规则保持一致）。
 *
 * 规则：
 *   - 期号可读：
 *       · 与上次写入期号相同且数字一致 → skip（重复）；
 *       · 与上次写入期号相同但数字不同 → review（需复核，不写入）；
 *       · 新期号（更大）→ save；即使红蓝数字与上一期相同也保存；
 *       · 期号回退 / 期号区画面未变但期号变化 → review（不写入）。
 *   - 期号不可读：回退视觉判定——画面指纹与上次写入相同 → skip；画面变化 → save（fallback）。
 *
 * 该状态跨采集会话保留（resetBaseline 不清空），仅在重新框选或进程重启时归零。
 */
final class IssueGate {

    static final class Decision {
        final String action;    // save | skip | review
        final String code;
        final String reason;
        final int issueNumber;  // -1 表示无期号
        final int missed;       // 相对上一期跳过的期数
        Decision(String action, String code, String reason, int issueNumber, int missed) {
            this.action = action;
            this.code = code;
            this.reason = reason;
            this.issueNumber = issueNumber;
            this.missed = missed;
        }
    }

    private boolean hasLast = false;
    private int lastNumber = -1;
    private int lastBlue = -1;
    private int lastRed = -1;
    private String lastIssueHash = null;
    private String lastBlueHash = null;
    private String lastRedHash = null;

    /** 待确认候选：单帧「需复核」时先暂存，连续两帧读到同一对新数字再补写，
     *  避免期号 OCR 偶发滞后/回退把整期数据漏掉（跳一期或两期才保存）。 */
    private int pendingBlue = -1;
    private int pendingRed = -1;
    private String pendingIssueHash = null;
    private int pendingStreak = 0;

    void reset() {
        hasLast = false;
        lastNumber = -1;
        lastBlue = -1;
        lastRed = -1;
        lastIssueHash = null;
        lastBlueHash = null;
        lastRedHash = null;
        clearPending();
    }

    private void clearPending() {
        pendingBlue = -1;
        pendingRed = -1;
        pendingIssueHash = null;
        pendingStreak = 0;
    }

    static int hamming(String a, String b) {
        if (a == null || b == null) return Integer.MAX_VALUE;
        int n = 0, len = Math.min(a.length(), b.length());
        for (int i = 0; i < len; i++) if (a.charAt(i) != b.charAt(i)) n++;
        return n;
    }

    /** 候选是否和上一帧「需复核」的是同一张画面 + 同一对数字 */
    private boolean samePending(int blue, int red, String issueHash) {
        return pendingStreak > 0 && pendingBlue == blue && pendingRed == red
                && pendingIssueHash != null && issueHash != null
                && hamming(pendingIssueHash, issueHash) <= 2;
    }

    /** 确认候选并补写：期号 OCR 滞后时用「已写入期号 + 1」推断新期 */
    private Decision confirmPending(String issueHash, int recognizedIssue, int blue, int red,
                                    String blueHash, String redHash) {
        int inferred = recognizedIssue > lastNumber ? recognizedIssue : lastNumber + 1;
        if (inferred <= 0) inferred = recognizedIssue;
        remember(inferred, issueHash, blue, red, blueHash, redHash);
        clearPending();
        return new Decision("save", "save-confirmed",
                "连续两帧一致，按期号 " + inferred + " 补写（此前一帧期号判定滞后）", inferred, 0);
    }

    /** 上次写入的期号（-1 表示尚无写入记录），供界面「期号判定」与抓帧期号同步显示 */
    int lastSavedNumber() {
        return hasLast ? lastNumber : -1;
    }

    /** 这个期号是否与上次写入的相同（相同就不必再做红蓝识别，直接跳过） */
    boolean isSameAsLast(int number) {
        return hasLast && number > 0 && number == lastNumber;
    }

    /** 期号是新期（更大）或尚无写入记录 */
    boolean isNewOrUnknown(int number) {
        if (number <= 0) return true;
        if (!hasLast) return true;
        return number > lastNumber;
    }

    /** 从识别文本里取期号数字；无数字 / 等长歧义 / 0 返回 -1。与 js parseIssue 对齐。 */
    static int parseIssueNumber(String text) {
        if (text == null) return -1;
        String s = text.trim();
        if (s.isEmpty()) return -1;
        String best = null;
        boolean ambiguous = false;
        int i = 0, n = s.length();
        while (i < n) {
            if (!isDigitChar(s.charAt(i))) { i++; continue; }
            int j = i;
            StringBuilder sb = new StringBuilder();
            while (j < n && isDigitChar(s.charAt(j))) {
                sb.append(s.charAt(j));
                j++;
            }
            if (sb.length() <= 8) {
                String g = sb.toString();
                if (best == null || g.length() > best.length()) {
                    best = g;
                    ambiguous = false;
                } else if (g.length() == best.length() && !g.equals(best)) {
                    ambiguous = true;
                }
            }
            i = j;
        }
        if (best == null || ambiguous) return -1;
        try {
            int v = Integer.parseInt(best);
            return v > 0 ? v : -1;
        } catch (Throwable t) {
            return -1;
        }
    }

    private static boolean isDigitChar(char c) {
        return (c >= '0' && c <= '9') || (c >= '０' && c <= '９');
    }

    private static String labelOf(int num) {
        return num > 0 ? ("期 " + num) : null;
    }

    private boolean visualSame(String blueHash, String redHash) {
        boolean any = false;
        if (lastBlueHash != null && blueHash != null) {
            if (!lastBlueHash.equals(blueHash)) return false;
            any = true;
        }
        if (lastRedHash != null && redHash != null) {
            if (!lastRedHash.equals(redHash)) return false;
            any = true;
        }
        return any;
    }

    /**
     * @param issueNumber    本帧识别出的期号；-1 表示未读出 / 未启用期号选区
     * @param issueHash      本帧期号区画面指纹（dHash）
     * @param blue           蓝数字（-1 表示失败）
     * @param red            红数字（-1 表示失败）
     * @param blueHash       本帧蓝区画面指纹
     * @param redHash        本帧红区画面指纹
     * @param visualChanged  任一选区（含期号区）画面是否变化
     * @param sameAsLastSaved 两区指纹是否与上次写入时相同（视觉兜底去重）
     */
    Decision push(int issueNumber, String issueHash, int blue, int red,
                  String blueHash, String redHash,
                  boolean visualChanged, boolean sameAsLastSaved) {
        if (blue < 0 || blue > 9 || red < 0 || red > 9) {
            return new Decision("review", "values", "红蓝数字不完整，本帧不写入", -1, 0);
        }

        // ---------- 期号不可读：回退视觉判定 ----------
        if (issueNumber <= 0) {
            if (!hasLast) {
                if (!visualChanged) {
                    return new Decision("skip", "no-change", "首帧期号未读出且画面未变化，等待下一帧", -1, 0);
                }
                remember(-1, issueHash, blue, red, blueHash, redHash);
                return new Decision("save", "fallback-save", "期号未读出，按画面变化回退保存", -1, 0);
            }
            if (sameAsLastSaved || visualSame(blueHash, redHash)) {
                return new Decision("skip", "duplicate-visual",
                        "期号未读出，画面与上一期写入相同，跳过重复保存", -1, 0);
            }
            if (!visualChanged) {
                return new Decision("skip", "no-change", "期号未读出且画面无变化，跳过", -1, 0);
            }
            remember(-1, issueHash, blue, red, blueHash, redHash);
            return new Decision("save", "fallback-save", "期号未读出，按画面变化回退保存", -1, 0);
        }

        // ---------- 期号可读：以期号为主 ----------
        if (!hasLast) {
            remember(issueNumber, issueHash, blue, red, blueHash, redHash);
            clearPending();
            return new Decision("save", "save", "首期写入", issueNumber, 0);
        }

        if (issueNumber == lastNumber) {
            if (blue == lastBlue && red == lastRed) {
                clearPending();
                return new Decision("skip", "duplicate-issue", "期号未变且数字一致，跳过重复保存", issueNumber, 0);
            }
            // 期号区画面已换到下一期，但这一帧 OCR 还读出上一期号码：先暂存，连续两帧一致再补写
            if (samePending(blue, red, issueHash)) {
                return confirmPending(issueHash, lastNumber + 1, blue, red, blueHash, redHash);
            }
            pendingBlue = blue; pendingRed = red; pendingIssueHash = issueHash; pendingStreak = 1;
            return new Decision("review", "conflict", "期号未变但红蓝数字与已写入不一致，待下一帧确认", issueNumber, 0);
        }

        if (issueNumber > lastNumber) {
            if (issueHash != null && lastIssueHash != null && issueHash.equals(lastIssueHash)) {
                if (samePending(blue, red, issueHash)) {
                    return confirmPending(issueHash, issueNumber, blue, red, blueHash, redHash);
                }
                pendingBlue = blue; pendingRed = red; pendingIssueHash = issueHash; pendingStreak = 1;
                return new Decision("review", "issue-conflict",
                        "期号区画面未变但期号识读结果变化，待下一帧确认", issueNumber, 0);
            }
            int missed = lastNumber > 0 ? issueNumber - lastNumber - 1 : 0;
            remember(issueNumber, issueHash, blue, red, blueHash, redHash);
            clearPending();
            String why = missed > 0
                    ? ("新期号写入（跳过 " + missed + " 期，已记入漏采）")
                    : "新期号写入";
            return new Decision("save", "save", why, issueNumber, Math.max(0, missed));
        }

        // 期号回退：多数是 OCR 偶发读错；连续两帧一致的同一对新数字才按新期补写
        if (samePending(blue, red, issueHash)) {
            return confirmPending(issueHash, lastNumber + 1, blue, red, blueHash, redHash);
        }
        pendingBlue = blue; pendingRed = red; pendingIssueHash = issueHash; pendingStreak = 1;
        return new Decision("review", "rewind",
                "期号回退：读到 " + issueNumber + "，已写入 " + lastNumber + "，待下一帧确认", issueNumber, 0);
    }

    private void remember(int number, String issueHash, int blue, int red, String blueHash, String redHash) {
        hasLast = true;
        lastNumber = number;
        lastIssueHash = issueHash;
        lastBlue = blue;
        lastRed = red;
        lastBlueHash = blueHash;
        lastRedHash = redHash;
    }

    static String label(int number) {
        return labelOf(number);
    }
}
