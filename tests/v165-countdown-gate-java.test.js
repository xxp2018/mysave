/* v1.65 倒计时选区状态机回归：直接编译运行 CountdownGate.java（无 Android 依赖）
 *  1) 倒计时数字解析（纯数字 / 补零 / 中文文案 / mm:ss / 全角 / 歧义）
 *  2) 读完倒计时（0 或连续两帧读不出）→ 进入识别阶段
 *  3) 识别不出 → 2 秒重试；识别出来 → 切回倒计时阶段重新读秒
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const JDK = path.join(ROOT, 'sdk', 'jdk-17.0.21.1+2', 'bin');
const javac = path.join(JDK, 'javac');
const java = path.join(JDK, 'java');
const OUT = path.join(ROOT, 'build-temp', 'countdown-gate-test');

const HARNESS = `
package com.example.datamonitor;

public class CountdownGateHarness {
    static int pass = 0, fail = 0;
    static void check(String name, boolean ok, String detail) {
        if (ok) { pass++; System.out.println("  PASS  " + name + (detail.isEmpty() ? "" : "  — " + detail)); }
        else { fail++; System.out.println("  FAIL  " + name + (detail.isEmpty() ? "" : "  — " + detail)); }
    }
    public static void main(String[] args) {
        check("parse plain 8", CountdownGate.parseSeconds("8") == 8, "" + CountdownGate.parseSeconds("8"));
        check("parse padded 08", CountdownGate.parseSeconds("08") == 8, "" + CountdownGate.parseSeconds("08"));
        check("parse Chinese label", CountdownGate.parseSeconds("倒计时 12 秒") == 12, "" + CountdownGate.parseSeconds("倒计时 12 秒"));
        check("parse mm:ss 00:08", CountdownGate.parseSeconds("00:08") == 8, "" + CountdownGate.parseSeconds("00:08"));
        check("parse m:ss 1:30", CountdownGate.parseSeconds("1:30") == 90, "" + CountdownGate.parseSeconds("1:30"));
        check("parse full-width digits", CountdownGate.parseSeconds("１２") == 12, "" + CountdownGate.parseSeconds("１２"));
        check("parse zero", CountdownGate.parseSeconds("0") == 0, "" + CountdownGate.parseSeconds("0"));
        check("parse unreadable", CountdownGate.parseSeconds("开奖中") == -1, "" + CountdownGate.parseSeconds("开奖中"));
        check("parse ignores too-large issue number", CountdownGate.parseSeconds("第 1203 期 倒计时 8 秒") == 8,
                "" + CountdownGate.parseSeconds("第 1203 期 倒计时 8 秒"));

        CountdownGate g = new CountdownGate();
        check("initial phase countdown", g.isCountdownPhase() && g.nextDelayMs() == 1000L, g.phase().name());
        check("read 9 stays countdown", !g.onCountdownRead(9) && g.lastSeconds() == 9, "" + g.lastSeconds());
        check("read 5 stays countdown", !g.onCountdownRead(5) && g.lastSeconds() == 5, "" + g.lastSeconds());
        check("single unreadable frame stays countdown", !g.onCountdownRead(-1), g.phase().name());
        check("second unreadable frame ends countdown", g.onCountdownRead(-1) && !g.isCountdownPhase(), g.phase().name());

        check("not recognized -> 2s retry", g.onRecognizeResult(false) == 2000L && g.retryStreak() == 1,
                "retry=" + g.retryStreak());
        check("still not recognized -> 2000ms again", g.onRecognizeResult(false) == 2000L && g.retryStreak() == 2,
                "retry=" + g.retryStreak());
        check("recognized -> back to countdown 1000ms",
                g.onRecognizeResult(true) == 1000L && g.isCountdownPhase() && g.retryStreak() == 0,
                g.phase().name());
        check("re-read countdown after recognition", !g.onCountdownRead(11) && g.lastSeconds() == 11,
                "" + g.lastSeconds());

        // 读到 0 也结束倒计时
        check("read zero ends countdown", g.onCountdownRead(0) && !g.isCountdownPhase(), g.phase().name());
        check("recognized again returns to countdown", g.onRecognizeResult(true) == 1000L && g.isCountdownPhase(),
                g.phase().name());
        g.onCountdownRead(0);
        g.onRecognizeResult(false);
        g.reset();
        check("reset returns to countdown", g.isCountdownPhase() && g.lastSeconds() == -1 && g.retryStreak() == 0,
                g.phase().name());

        System.out.println("\\n" + pass + "/" + (pass + fail) + " passed");
        if (fail > 0) System.exit(1);
    }
}
`;

fs.mkdirSync(OUT, { recursive: true });
fs.copyFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/CountdownGate.java'),
        path.join(OUT, 'CountdownGate.java'));
const harnessSrc = path.join(OUT, 'CountdownGateHarness.java');
fs.writeFileSync(harnessSrc, HARNESS, 'utf8');

console.log('\n========== v165-countdown-gate-java.test.js ==========');
const c = spawnSync(javac, ['-encoding', 'UTF-8', '-d', OUT, path.join(OUT, 'CountdownGate.java'), harnessSrc], { encoding: 'utf8' });
if (c.status !== 0) {
  console.error('javac 失败:', c.stderr);
  process.exit(1);
}
const r = spawnSync(java, ['-cp', OUT, 'com.example.datamonitor.CountdownGateHarness'], { encoding: 'utf8' });
process.stdout.write(r.stdout || '');
if (r.stderr) process.stderr.write(r.stderr);
process.exit(r.status === 0 ? 0 : 1);
