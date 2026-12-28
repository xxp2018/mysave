package com.example.datamonitor;

/**
 * 倒计时选区阶段状态机（纯 Java，无 Android 依赖，可独立单测）。
 *
 * 流程：
 *   1) COUNTDOWN 阶段：每 1 秒抓帧读倒计时数字，同步给采集引擎；
 *      读到 0，或连续 2 帧读不出（倒计时数字已消失），
 *      或读数变大（该软件倒计时不会出现 0，走完尾段直接跳回下一轮开头）→ 判定倒计时结束，进入 RECOGNIZE 阶段。
 *   2) RECOGNIZE 阶段：抓帧识别期号与红蓝数字；
 *      没识别出来（识别失败 / 需复核未写入）→ 每 2 秒抓帧一次继续重试；
 *      识别出来（成功写入）→ 切回 COUNTDOWN 阶段，重新读取选区倒计时。
 *
 * 未启用倒计时选区时完全不参与，沿用旧的两段/三段选区链路。
 */
final class CountdownGate {

    static final long COUNTDOWN_DELAY_MS = 1000L;
    static final long RETRY_DELAY_MS = 2000L;
    /** 识别阶段连续重试达到该次数时上报一次提醒，但不自动退出 */
    static final int RETRY_ALERT_STREAK = 30;
    /** 读数连续这么多帧完全相同：倒计时数字不会一成不变，多半是误读/框偏，强制进入识别 */
    static final int STALE_READ_STREAK = 8;

    enum Phase { COUNTDOWN, RECOGNIZE }

    private Phase phase = Phase.COUNTDOWN;
    private int lastSeconds = -1;
    private int unreadableStreak = 0;
    private int retryStreak = 0;
    /** 上一帧读数（-1 表示还没有读数）；用于识别「读数变大 = 回到下一轮开头」 */
    private int prevSeconds = -1;
    /** 连续读到同一数字的帧数（用于「读数卡死」兜底） */
    private int sameStreak = 0;
    private String endReason = "none";

    void reset() {
        phase = Phase.COUNTDOWN;
        lastSeconds = -1;
        unreadableStreak = 0;
        retryStreak = 0;
        prevSeconds = -1;
        sameStreak = 0;
        endReason = "none";
    }

    Phase phase() { return phase; }
    boolean isCountdownPhase() { return phase == Phase.COUNTDOWN; }
    int lastSeconds() { return lastSeconds; }
    int retryStreak() { return retryStreak; }
    /** 倒计时结束原因：zero / unreadable / wrap / none */
    String endReason() { return endReason; }

    /** 当前阶段建议的轮询间隔（毫秒）：倒计时 1 秒，识别重试 2 秒 */
    long nextDelayMs() {
        return phase == Phase.COUNTDOWN ? COUNTDOWN_DELAY_MS : RETRY_DELAY_MS;
    }

    /**
     * 从 OCR 文本里解析倒计时秒数。
     *   - 支持 "8"、"08"、"倒计时 12 秒"、"00:08"、"0:08"、"01:30"
     *   - 取长度最长且数值 ≤ 600 的数字段；同长度多个时取靠后的一个（倒计时通常在句尾）
     *   - 读不出返回 -1；读到 0 返回 0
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
     *
     * 倒计时结束的判定（该软件倒计时不会出现 0，尾段走完直接跳回下一轮开头）：
     *   ① 读到 0（若某软件真会显示 0，仍兼容）；
     *   ② 连续 2 帧读不出（倒计时数字消失）；
     *   ③ 读数变大：上一帧已有读数（>0）而本帧比上一帧大 → 判定为回到下一轮开头，倒计时已结束。
     *      该软件倒计时只减不增，变大只可能是新的一轮。
     * @return true 表示倒计时结束，应立刻进入识别阶段（当前帧开始抓期号与红蓝）
     */
    boolean onCountdownRead(int seconds) {
        if (phase != Phase.COUNTDOWN) return false;

        // ① 兼容：某些软件会显示 0
        if (seconds == 0) {
            enterRecognize("zero");
            return true;
        }

        if (seconds < 0) {
            // 偶发一次读不出不清场；连续两帧读不出说明倒计时数字已消失
            unreadableStreak++;
            if (unreadableStreak >= 2) {
                enterRecognize("unreadable");
                return true;
            }
            return false;
        }

        // ③ 读数变大 → 尾段走完跳回下一轮开头，倒计时已结束
        if (prevSeconds > 0 && seconds > prevSeconds) {
            enterRecognize("wrap");
            return true;
        }

        // ④ 读数连续多帧完全不变：倒计时数字每帧都在变，卡死多半是误读/框偏；
        //    但真实软件倒计时也可能跳步（10→9 停一拍），所以门槛放到 8 帧 ≈ 8 秒，
        //    而且只在读数确实>0 且一直不变时才触发，避免误进识别错过这一期。
        if (prevSeconds >= 0 && seconds == prevSeconds) {
            sameStreak++;
        } else {
            sameStreak = 1;
        }
        if (sameStreak >= STALE_READ_STREAK) {
            enterRecognize("stale");
            return true;
        }

        unreadableStreak = 0;
        lastSeconds = seconds;
        prevSeconds = seconds;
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
            prevSeconds = -1;
            sameStreak = 0;
            unreadableStreak = 0;
            retryStreak = 0;
            endReason = "none";
            return COUNTDOWN_DELAY_MS;
        }
        retryStreak++;
        return RETRY_DELAY_MS;
    }

    /** 识别阶段是否刚刚达到「长时间未识别」提醒阈值（只触发一次） */
    boolean shouldAlertRetry() {
        return phase == Phase.RECOGNIZE && retryStreak == RETRY_ALERT_STREAK;
    }

    private void enterRecognize(String reason) {
        phase = Phase.RECOGNIZE;
        retryStreak = 0;
        prevSeconds = -1;
        sameStreak = 0;
        endReason = reason;
    }
}
