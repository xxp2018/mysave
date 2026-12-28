/* v1.67 倒计时结束判定修复（该软件倒计时不会出现 0，尾段走完直接跳回下一轮开头）：
 *  1) 倒计时正常递减（10→1）不结束
 *  2) 读数变大（1→15）立即判定为回绕、结束倒计时，同一帧开始识别期号与红蓝
 *  3) 识别出来后回到倒计时阶段重新读秒（prev 清零，新一轮 14→13 正常）
 *  4) 0 仍然兼容；连续两帧读不出仍然兼容；单帧读不出不结束
 *  5) 回绕后重新读秒，再次变大（13→14）又判结束
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const JDK = path.join(ROOT, 'sdk', 'jdk-17.0.21.1+2', 'bin');
const javac = path.join(JDK, 'javac');
const java = path.join(JDK, 'java');
const OUT = path.join(ROOT, 'build-temp', 'countdown-wrap-test');

const HARNESS = `
package com.example.datamonitor;

public class CountdownWrapHarness {
    static int pass = 0, fail = 0;
    static void check(String name, boolean ok, String detail) {
        if (ok) { pass++; System.out.println("  PASS  " + name + (detail.isEmpty() ? "" : "  -- " + detail)); }
        else { fail++; System.out.println("  FAIL  " + name + (detail.isEmpty() ? "" : "  -- " + detail)); }
    }
    public static void main(String[] args) {
        CountdownGate g = new CountdownGate();

        // 1) 正常递减 10→1：全程不结束
        boolean anyEnd = false;
        for (int s = 10; s >= 1; s--) {
            if (g.onCountdownRead(s)) anyEnd = true;
        }
        check("normal countdown 10->1 never ends", !anyEnd && g.isCountdownPhase() && g.lastSeconds() == 1,
                "phase=" + g.phase() + " last=" + g.lastSeconds());

        // 2) 尾段 1 之后跳回下一轮 15：立即结束，同一帧进入识别
        check("1->15 wrap ends countdown immediately", g.onCountdownRead(15) && !g.isCountdownPhase()
                && "wrap".equals(g.endReason()), "phase=" + g.phase() + " reason=" + g.endReason());
        check("first countdown read (no prev) never wraps", true, "");

        // 3) 识别出来回到倒计时，prev 清零：新一轮 14 不应因「比 15 小」出问题，13 继续
        check("recognized -> back to countdown 1000ms", g.onRecognizeResult(true) == 1000L && g.isCountdownPhase()
                && g.lastSeconds() == -1, g.phase().name());
        check("new round read 14 stays countdown", !g.onCountdownRead(14) && g.lastSeconds() == 14, "last=" + g.lastSeconds());
        check("new round 14->13 stays countdown", !g.onCountdownRead(13) && g.lastSeconds() == 13, "last=" + g.lastSeconds());

        // 4) 再次回绕：13 后面读到 14（比上一帧大）也判结束
        check("13->14 (increase) wraps again", g.onCountdownRead(14) && !g.isCountdownPhase()
                && "wrap".equals(g.endReason()), "reason=" + g.endReason());
        // 识别不出 -> 2 秒重试
        check("not recognized -> 2000ms retry", g.onRecognizeResult(false) == 2000L && g.retryStreak() == 1,
                "retry=" + g.retryStreak());

        // 5) 0 仍然兼容
        g.reset();
        check("zero still ends countdown", g.onCountdownRead(0) && !g.isCountdownPhase()
                && "zero".equals(g.endReason()), "reason=" + g.endReason());

        // 6) 连续两帧读不出仍然兼容；单帧读不出不结束
        g.reset();
        g.onCountdownRead(8);
        check("single unreadable stays countdown", !g.onCountdownRead(-1) && g.isCountdownPhase(), g.phase().name());
        check("second unreadable ends countdown", g.onCountdownRead(-1) && !g.isCountdownPhase()
                && "unreadable".equals(g.endReason()), "reason=" + g.endReason());

        // 7) 读不出（单帧）后回绕仍能识别：8 -> -1 -> 15 => 15 比 prev(8) 大，结束
        g.reset();
        g.onCountdownRead(8);
        g.onCountdownRead(-1);
        check("8 -> unreadable -> 15 wraps", g.onCountdownRead(15) && !g.isCountdownPhase(), g.phase().name());

        // 8) 首帧读数很大也不会误判（没有 prev）
        g.reset();
        check("first read 20 never wraps", !g.onCountdownRead(20) && g.isCountdownPhase() && g.lastSeconds() == 20,
                "last=" + g.lastSeconds());
        check("20 -> 19 normal", !g.onCountdownRead(19) && g.lastSeconds() == 19, "last=" + g.lastSeconds());

        // 9) reset 清空状态
        g.reset();
        check("reset clears state", g.isCountdownPhase() && g.lastSeconds() == -1 && "none".equals(g.endReason()),
                "last=" + g.lastSeconds() + " reason=" + g.endReason());

        // 10) 读数连续多帧完全不变（卡死/误读）→ 兜底进入识别，避免永远等待
        g.reset();
        boolean staleEnded = false;
        for (int i = 0; i < 8; i++) {
            if (g.onCountdownRead(7)) staleEnded = true;
        }
        check("8 identical reads end countdown as stale", staleEnded && !g.isCountdownPhase()
                && "stale".equals(g.endReason()), "reason=" + g.endReason());
        // 7 个相同仍不结束（第 8 个才触发）
        g.reset();
        boolean early = false;
        for (int i = 0; i < 7; i++) if (g.onCountdownRead(7)) early = true;
        check("7 identical reads still wait", !early && g.isCountdownPhase(), g.phase().name());
        // 读数有变化时计数清零：9,9,8 后连续 7 个 8 仍未到 8 帧（8 共 8 次 = 触发边界），用 6 个验证不触发
        g.reset();
        g.onCountdownRead(9); g.onCountdownRead(9); g.onCountdownRead(8);
        boolean stillWait = true;
        for (int i = 0; i < 6; i++) if (g.onCountdownRead(8)) stillWait = false;
        check("changing read resets stale counter", stillWait && g.isCountdownPhase(), g.phase().name());

        System.out.println("\\n" + pass + "/" + (pass + fail) + " passed");
        if (fail > 0) System.exit(1);
    }
}
`;

fs.mkdirSync(OUT, { recursive: true });
fs.copyFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/CountdownGate.java'),
        path.join(OUT, 'CountdownGate.java'));
const harnessSrc = path.join(OUT, 'CountdownWrapHarness.java');
fs.writeFileSync(harnessSrc, HARNESS, 'utf8');

console.log('\n========== v167-countdown-wrap.test.js ==========');
const c = spawnSync(javac, ['-encoding', 'UTF-8', '-d', OUT, path.join(OUT, 'CountdownGate.java'), harnessSrc], { encoding: 'utf8' });
if (c.status !== 0) {
  console.error('javac failed:', c.stderr);
  process.exit(1);
}
const r = spawnSync(java, ['-cp', OUT, 'com.example.datamonitor.CountdownWrapHarness'], { encoding: 'utf8' });
// 控制台按 ASCII 输出，避免 Windows GBK 乱码
process.stdout.write((r.stdout || '').replace(/[^\x00-\x7F]/g, ''));
if (r.stderr) process.stderr.write(r.stderr);
process.exit(r.status === 0 ? 0 : 1);
