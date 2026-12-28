package com.example.datamonitor;

/**
 * 倒计时选区阶段状态机（纯 Java，无 Android 依赖，可独立单测）。
 *
 * 流程：
 *   1) COUNTDOWN 阶段：每 1 秒抓帧读倒计时数字，同步给采集引擎；
 *      读到 0，或连续 2 帧读不出（倒计时数字已消失）→ 判定倒计时结束，进入 RECOGNIZE 阶段。
 *   2) RECOGNIZE 阶段：抓帧识别期号与红蓝数字；
 *      没识别出来（识别失败 / 需复核未写入）→ 每 2 秒抓帧一次继续重试；
 *      识别出来（成功写入或已处理为重复）→ 切回 COUNTDOWN 阶段，重新读取选区倒计时。
 *
 * 未启用倒计时选区时完全不参与，沿用旧的两段/三段选区链路。
 */
final class CountdownGate {

    static final long COUNTDOWN_DELAY_MS = 1000L;
    static final long RETRY_DELAY_MS = 2000L;
    /** 识别阶段连续重试达到该次数时上报一次提醒，但不自动退出 */
    static final int RETRY_ALERT_STREAK = 30;

    enum Phase { COUNTDOWN, RECOGNIZE }

    private Phase phase = Phase.COUNTDOWN;
    private int lastSeconds = -1;
    private int unreadableStreak = 0;
    private int retryStreak = 0;

    void reset() {
        phase = Phase.COUNTDOWN;
        lastSeconds = -1;
        unreadableStreak = 0;
        retryStreak = 0;
    }

    Phase phase() { return phase; }
    boolean isCountdownPhase() { return phase == Phase.COUNTDOWN; }
    int lastSeconds() { return lastSeconds; }
    int retryStreak() { return retryStreak; }

    /** 当前阶段建议的轮询间隔（毫秒）：倒计时 1 秒，识别重试 2 秒 */
    long nextDelayMs() {
        return phase == Phase.COUNTDOWN ? COUNTDOWN_DELAY_MS : RETRY_DELAY_MS;
    }

    /**
     * 从 OCR 文本里解析倒计时秒数。
     *   - 支持 "8"、"08"、"倒计时 12 秒"、"00:08"、"0:08"、"01:30"
     *   - 取长度最长且数值 ≤ 600 的数字段；同长度多个时取靠后的一个（倒计时通常在句尾）
     *   - 读不出返回 -1；读到 0 返回 0（表示倒计时结束）
     */
    static int parseSeconds(String text) {
        if (text == null) return -1;
        String s = normalizeDigits(text.trim());
        if (s.isEmpty()) return -1;

        // mm:ss / m:ss 形式优先（如 00:08、1:30）
        java.util.regex.Matcher m = java.util.regex.Pattern
                .compile("(\\d{1,2})\\s*[:：]\\s*(\\d{2})(?!\\d)").matcher(s);
        if (m.find()) {
            int total = Integer.parseInt(m.group(1)) * 60 + Integer.parseInt(m.group(2));
            return total <= 600 ? total : -1;
        }

        int best = -1, bestLen = -1;
        int i = 0, n = s.length();
        while (i < n) {
            if (!digit(s.charAt(i))) { i++; continue; }
            int j = i;
            while (j < n && digit(s.charAt(j))) j++;
            if (j - i <= 4) {
                try {
                    int v = Integer.parseInt(s.substring(i, j));
                    // 同长度取靠后的；更长长度优先；只接受合理倒计时范围
                    if (v <= 600 && (j - i) >= bestLen) {
                        best = v;
                        bestLen = j - i;
                    }
                } catch (Throwable ignored) {}
            }
            i = j;
        }
        return best;
    }

    private static boolean digit(char c) {
        return (c >= '0' && c <= '9') || (c >= '０' && c <= '９');
    }

    private static String normalizeDigits(String s) {
        StringBuilder sb = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            sb.append(c >= '０' && c <= '９' ? (char) (c - '０' + '0') : c);
        }
        return sb.toString();
    }

    /**
     * COUNTDOWN 阶段读到一帧 OCR 结果。
     * @return true 表示倒计时结束，应立刻进入识别阶段（同一帧或下一帧开始抓期号与红蓝）
     */
    boolean onCountdownRead(int seconds) {
        if (phase != Phase.COUNTDOWN) return false;
        if (seconds == 0) {
            enterRecognize();
            return true;
        }
        if (seconds < 0) {
            // 偶发一次读不出不清场；连续两帧读不出说明倒计时数字已消失
            unreadableStreak++;
            if (unreadableStreak >= 2) {
                enterRecognize();
                return true;
            }
            return false;
        }
        unreadableStreak = 0;
        lastSeconds = seconds;
        return false;
    }

    /**
     * RECOGNIZE 阶段处理一帧结果。
     * @param recognized 是否已识别出并写入（或已判定为重复，这一期已处理）
     * @return 下一次轮询间隔：识别出来 → 切回倒计时阶段（1 秒）；没识别出来 → 2 秒重试
     */
    long onRecognizeResult(boolean recognized) {
        if (phase != Phase.RECOGNIZE) return COUNTDOWN_DELAY_MS;
        if (recognized) {
            phase = Phase.COUNTDOWN;
            lastSeconds = -1;
            unreadableStreak = 0;
            retryStreak = 0;
            return COUNTDOWN_DELAY_MS;
        }
        retryStreak++;
        return RETRY_DELAY_MS;
    }

    /** 识别阶段是否刚刚达到「长时间未识别」提醒阈值（只触发一次） */
    boolean shouldAlertRetry() {
        return phase == Phase.RECOGNIZE && retryStreak == RETRY_ALERT_STREAK;
    }

    private void enterRecognize() {
        phase = Phase.RECOGNIZE;
        retryStreak = 0;
    }
}
