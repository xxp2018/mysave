/* v1.64 问题 4 原生判定回归：直接编译运行 IssueGate.java（无 Android 依赖）
 * 验证「期号 OCR 滞后 / 期号回退」时连续两帧一致能补写，不再跳过一两期才保存。
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const JDK = path.join(ROOT, 'sdk', 'jdk-17.0.21.1+2', 'bin');
const javac = path.join(JDK, 'javac');
const java = path.join(JDK, 'java');
const OUT = path.join(ROOT, 'build-temp', 'issue-gate-test');

const HARNESS = `
package com.example.datamonitor;

public class IssueGateHarness {
    static int pass = 0, fail = 0;
    static void check(String name, boolean ok, String detail) {
        if (ok) { pass++; System.out.println("  PASS  " + name + (detail.isEmpty() ? "" : "  — " + detail)); }
        else { fail++; System.out.println("  FAIL  " + name + (detail.isEmpty() ? "" : "  — " + detail)); }
    }
    public static void main(String[] args) {
        // 场景 A：期号区已换到下一期，但 OCR 连续两帧仍滞后读出旧号 1207
        IssueGate g = new IssueGate();
        IssueGate.Decision d1 = g.push(1207, "AAAAAAAA", 3, 6);
        check("first issue saved", "save".equals(d1.action) && d1.issueNumber == 1207, d1.code + " / " + d1.issueNumber);

        IssueGate.Decision d2 = g.push(1207, "BBBBBBBB", 5, 2);
        check("lagging issue first frame deferred", "review".equals(d2.action), d2.code);

        IssueGate.Decision d3 = g.push(1207, "BBBBBBB0", 5, 2);
        check("two consistent frames confirm-save issue 1208", "save".equals(d3.action) && "save-confirmed".equals(d3.code)
                && d3.issueNumber == 1208, d3.code + " / " + d3.issueNumber);

        IssueGate.Decision d4 = g.push(1209, "CCCCCCCC", 1, 4);
        check("next issue continues", "save".equals(d4.action) && d4.issueNumber == 1209, d4.code + " / " + d4.issueNumber);

        // 场景 B：期号回退（OCR 偶发读成上期号），连续两帧一致也补写新期
        IssueGate g2 = new IssueGate();
        g2.push(1207, "AAAAAAAA", 3, 6);
        IssueGate.Decision r1 = g2.push(1206, "DDDDDDDD", 8, 1);
        check("issue rewind first frame deferred", "review".equals(r1.action) && "rewind".equals(r1.code), r1.code);
        IssueGate.Decision r2 = g2.push(1206, "DDDDDDD0", 8, 1);
        check("issue rewind two consistent frames confirm-save 1208", "save".equals(r2.action) && r2.issueNumber == 1208,
                r2.code + " / " + r2.issueNumber);

        // 场景 C：正常新期直接写入，不触发额外复核
        IssueGate g3 = new IssueGate();
        g3.push(1207, "AAAAAAAA", 3, 6);
        IssueGate.Decision n1 = g3.push(1208, "EEEEEEEE", 3, 6);
        check("new issue saved immediately even with same digits", "save".equals(n1.action) && "save".equals(n1.code)
                && n1.issueNumber == 1208, n1.code + " / " + n1.issueNumber);

        // 场景 D：同号同数字不再跳过；期号未读出也直接写入
        IssueGate g4 = new IssueGate();
        g4.push(1207, "AAAAAAAA", 3, 6);
        IssueGate.Decision s1 = g4.push(1207, "AAAAAAAA", 3, 6);
        check("same issue and digits saved again", "save".equals(s1.action) && s1.issueNumber == 1207, s1.code);
        IssueGate.Decision s2 = g4.push(-1, null, 2, 5);
        check("unreadable issue saved directly", "save".equals(s2.action) && s2.issueNumber == -1, s2.code);

        System.out.println("\\n" + pass + "/" + (pass + fail) + " passed");
        if (fail > 0) System.exit(1);
    }
}
`;

fs.mkdirSync(OUT, { recursive: true });
const gateSrc = path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/IssueGate.java');
const harnessSrc = path.join(OUT, 'IssueGateHarness.java');
fs.copyFileSync(gateSrc, path.join(OUT, 'IssueGate.java'));
fs.writeFileSync(harnessSrc, HARNESS, 'utf8');

console.log('\n========== v164-issue-gate-java.test.js ==========');
const c = spawnSync(javac, ['-encoding', 'UTF-8', '-d', OUT, path.join(OUT, 'IssueGate.java'), harnessSrc], { encoding: 'utf8' });
if (c.status !== 0) {
  console.error('javac 失败:', c.stderr);
  process.exit(1);
}
const r = spawnSync(java, ['-cp', OUT, 'com.example.datamonitor.IssueGateHarness'], { encoding: 'utf8' });
process.stdout.write(r.stdout || '');
if (r.stderr) process.stderr.write(r.stderr);
process.exit(r.status === 0 ? 0 : 1);
