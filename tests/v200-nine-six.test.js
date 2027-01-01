/* v2.00 回归：数字 9 偶发被识别成 6
 *
 *  1) GlyphShape.votes69 新增证据 D（模板相对偏好，权重 2）：9 与 6 互为上下翻转，
 *     18×24 覆盖率网格对两者的区分不依赖环是否闭合；单项即可定案，几何证据被带偏时仍占多数。
 *  2) ScreenCaptureManager：几何环位弃权（ring69 < 0：环没检出 / 证据打平）时，
 *     允许模板以更严门槛（score≥0.70、margin≥0.08、9/6 模板差≥0.10）裁决 6↔9，
 *     不再一律禁止模板插手 —— 否则「环没检出 + OCR 读成 6」的真 9 没有任何纠错路径。
 *
 * 直接编译 GlyphShape.java（classpath 用 android.jar 桩）跑真实 votes69 / ringVerdict69。
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { javac, java } = require('./jdk');
const ANDROID_JAR = (function () {
  const cands = [
    path.join(ROOT, 'sdk', 'platforms', 'android-34', 'android.jar'),
    path.join(ROOT, '.workbuddy', 'tools', 'sdk', 'platforms', 'android-34', 'android.jar')
  ];
  if (process.env.ANDROID_HOME) cands.push(path.join(process.env.ANDROID_HOME, 'platforms', 'android-34', 'android.jar'));
  for (const c of cands) if (fs.existsSync(c)) return c;
  return cands[0];
})();
const OUT = path.join(ROOT, 'build-temp', 'nine-six-test');

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

console.log('\n========== v200-nine-six.test.js ==========');
console.log('\n---- 1. 静态：改动落点 ----');
const glyphSrc = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/GlyphShape.java'), 'utf8');
const mgrSrc = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/ScreenCaptureManager.java'), 'utf8');

check('GlyphShape.votes69 增加模板相对偏好证据 D（权重 2、best≥0.55、diff≥0.07）',
  /D\. 模板相对偏好/.test(glyphSrc) &&
  /float p9 = g\.per\[9\], p6 = g\.per\[6\];/.test(glyphSrc) &&
  /if \(best >= 0\.55f && diff >= 0\.07f\) nine \+= 2;/.test(glyphSrc) &&
  /else if \(best >= 0\.55f && diff <= -0\.07f\) six \+= 2;/.test(glyphSrc));
check('ScreenCaptureManager 几何弃权时放行模板裁决 6/9（ring69 < 0 + 严门槛）',
  /boolean tmplMayFlip69 = ring69 < 0 && glyph != null\s*&& glyph\.matchScore >= 0\.70f && glyph\.matchMargin >= 0\.08f;/.test(mgrSrc) &&
  /\|\| tmplMayFlip69\)/.test(mgrSrc));
check('几何已给结论（ring69 ≥ 0）时模板仍不得再翻 6/9（原有保护保留）',
  /!\(pickedIs69 && \(glyph\.matchDigit == 6 \|\| glyph\.matchDigit == 9\)\)/.test(mgrSrc));
check('9/6 模板相似度差 ≥0.10 的门槛保留（放行不降低原阈值）',
  /glyph\.per\[glyph\.matchDigit\] - glyph\.per\[picked\] >= 0\.10f/.test(mgrSrc));

const HARNESS = `
package com.example.datamonitor;

public class NineSixHarness {
    static int pass = 0, fail = 0;
    static void check(String name, boolean ok, String detail) {
        if (ok) { pass++; System.out.println("  PASS  " + name + (detail.isEmpty() ? "" : "  — " + detail)); }
        else { fail++; System.out.println("  FAIL  " + name + (detail.isEmpty() ? "" : "  — " + detail)); }
    }
    static GlyphShape.Glyph g() {
        GlyphShape.Glyph x = new GlyphShape.Glyph();
        x.holes = 1;
        x.holeRatio = 0.19;
        x.holeCx = 0.50;
        x.holeCy = 0.50;
        x.holeCyBox = 0.50;
        x.fill = 0.44;
        x.w = 34; x.h = 46;
        x.per = new float[]{0.30f, 0.28f, 0.35f, 0.33f, 0.40f, 0.31f, 0.50f, 0.30f, 0.45f, 0.50f};
        x.matchDigit = 9; x.matchSecond = 8; x.matchScore = 0.50f; x.matchMargin = 0.02f;
        return x;
    }
    public static void main(String[] args) {
        // 1) 几何全部弃权（环在正中、环外无墨、横带一样宽），模板明确 9：D 单独定案
        GlyphShape.Glyph onlyTmpl9 = g();
        onlyTmpl9.holeCyBox = 0.50;
        onlyTmpl9.holeCy = 0.50;
        onlyTmpl9.massAbove = 0; onlyTmpl9.massBelow = 0;
        onlyTmpl9.topBandW = 0; onlyTmpl9.botBandW = 0;
        onlyTmpl9.per[9] = 0.82f; onlyTmpl9.per[6] = 0.58f;
        onlyTmpl9.matchDigit = 9; onlyTmpl9.matchScore = 0.82f; onlyTmpl9.matchMargin = 0.24f; onlyTmpl9.matchSecond = 6;
        check("模板明确 9（0.82 vs 0.58）、几何弃权 → 判 9", GlyphShape.ringVerdict69(onlyTmpl9) == 9,
                "verdict=" + GlyphShape.ringVerdict69(onlyTmpl9));
        check("该结论强度 ≥2，可推翻 OCR 的 6", GlyphShape.verdictStrength69(onlyTmpl9, 9) >= 2,
                "strength=" + GlyphShape.verdictStrength69(onlyTmpl9, 9));
        GlyphShape.classifyForTest(onlyTmpl9);
        check("classify：模板+环位一致判 9", onlyTmpl9.digit == 9, "digit=" + onlyTmpl9.digit + " conf=" + onlyTmpl9.confidence);

        // 2) 环心被带偏到下半（A 错投 6），但环外尾巴在下（B→9）+ 模板 9（D→9）：9 以 4:2 胜出
        GlyphShape.Glyph aWrong = g();
        aWrong.holeCyBox = 0.63;
        aWrong.massAbove = 70; aWrong.massBelow = 260;
        aWrong.topBandW = 0.90; aWrong.botBandW = 0.86;
        aWrong.per[9] = 0.80f; aWrong.per[6] = 0.60f;
        aWrong.matchDigit = 9; aWrong.matchScore = 0.80f; aWrong.matchMargin = 0.20f;
        check("A 错投 6 时，B + D 仍判 9", GlyphShape.ringVerdict69(aWrong) == 9,
                "verdict=" + GlyphShape.ringVerdict69(aWrong));

        // 3) A 错投 6、B/C 无意见：D 给 9 后打平（2:2）→ 弃权交回，由 ScreenCaptureManager 的模板兜底翻
        GlyphShape.Glyph tie = g();
        tie.holeCyBox = 0.63;
        tie.massAbove = 0; tie.massBelow = 0;
        tie.topBandW = 0; tie.botBandW = 0;
        tie.per[9] = 0.80f; tie.per[6] = 0.60f;
        tie.matchDigit = 9; tie.matchScore = 0.80f; tie.matchMargin = 0.20f; tie.matchSecond = 6;
        check("A 错投 6、其余几何无意见 → 打平弃权（不硬判 6）", GlyphShape.ringVerdict69(tie) == -1,
                "verdict=" + GlyphShape.ringVerdict69(tie));
        check("弃权时 verdictStrength69 为 0（不会在环位裁决里翻成 6）", GlyphShape.verdictStrength69(tie, 6) == 0, "");

        // 4) 真 6：模板明确 6 + 环在下 → 6
        GlyphShape.Glyph real6 = g();
        real6.holeCy = 0.68; real6.holeCyBox = 0.68;
        real6.massAbove = 290; real6.massBelow = 80;
        real6.topBandW = 0.85; real6.botBandW = 0.88;
        real6.per[9] = 0.56f; real6.per[6] = 0.82f;
        real6.matchDigit = 6; real6.matchScore = 0.82f; real6.matchMargin = 0.22f;
        check("真 6（环在下 + 模板 6）→ 6", GlyphShape.ringVerdict69(real6) == 6, "verdict=" + GlyphShape.ringVerdict69(real6));

        // 5) 模板不够高（best < 0.55）或相差太小（diff < 0.07）：D 不投票，保持原行为
        GlyphShape.Glyph weak = g();
        weak.per[9] = 0.52f; weak.per[6] = 0.50f;
        weak.matchDigit = 9; weak.matchScore = 0.52f; weak.matchMargin = 0.02f;
        check("模板相似度太低（<0.55）→ D 不投票，弃权", GlyphShape.ringVerdict69(weak) == -1,
                "verdict=" + GlyphShape.ringVerdict69(weak));
        GlyphShape.Glyph close = g();
        close.per[9] = 0.70f; close.per[6] = 0.66f;
        close.matchDigit = 9; close.matchScore = 0.70f; close.matchMargin = 0.04f;
        check("9/6 模板太接近（差 0.04 < 0.07）→ D 不投票，弃权", GlyphShape.ringVerdict69(close) == -1,
                "verdict=" + GlyphShape.ringVerdict69(close));

        // 6) 原有强几何证据不受 D 影响：质心被带偏但外接框中心 + 环外墨量指 9、模板也说 9 → 9
        GlyphShape.Glyph biased = g();
        biased.holeCy = 0.62; biased.holeCyBox = 0.32; biased.holeRatio = 0.20; biased.fill = 0.45;
        biased.massAbove = 70; biased.massBelow = 260; biased.topBandW = 0.90; biased.botBandW = 0.86;
        biased.per[9] = 0.80f; biased.per[6] = 0.60f;
        biased.matchDigit = 9; biased.matchScore = 0.80f; biased.matchMargin = 0.20f;
        check("质心带偏 + 外接框/墨量/模板都指 9 → 9", GlyphShape.ringVerdict69(biased) == 9,
                "verdict=" + GlyphShape.ringVerdict69(biased));

        // 7) 模板说 9、模板相似度 6 与 9 都低（切到的可能不是数字）：不因 D 误伤 —— 几何指 6 时仍是 6
        GlyphShape.Glyph other = g();
        other.holeCy = 0.68; other.holeCyBox = 0.68; other.massAbove = 290; other.massBelow = 80;
        other.per[9] = 0.50f; other.per[6] = 0.48f;
        other.matchDigit = 3; other.matchScore = 0.80f; other.matchMargin = 0.20f;
        check("模板指向别的数字（3）时，几何指 6 仍判 6", GlyphShape.ringVerdict69(other) == 6,
                "verdict=" + GlyphShape.ringVerdict69(other));

        System.out.println("\\n" + pass + "/" + (pass + fail) + " passed");
        if (fail > 0) System.exit(1);
    }
}
`;

const RECT_STUB = `
package android.graphics;

public class Rect {
    public int left, top, right, bottom;
    public Rect() {}
    public Rect(int l, int t, int r, int b) { left = l; top = t; right = r; bottom = b; }
    public Rect(Rect r) { left = r.left; top = r.top; right = r.right; bottom = r.bottom; }
    public int width() { return right - left; }
    public int height() { return bottom - top; }
    public boolean intersect(int l, int t, int r, int b) { return false; }
    public void offset(int dx, int dy) { left += dx; right += dx; top += dy; bottom += dy; }
}
`;

fs.mkdirSync(OUT, { recursive: true });
const glyphJava = path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/GlyphShape.java');
const harnessSrc = path.join(OUT, 'NineSixHarness.java');
const rectSrc = path.join(OUT, 'Rect.java');
fs.copyFileSync(glyphJava, path.join(OUT, 'GlyphShape.java'));
// GlyphShape 的孔洞检测在 v2.09 起拆到 RingDetector（纯 Java），要一起编译
fs.copyFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/RingDetector.java'),
  path.join(OUT, 'RingDetector.java'));
fs.writeFileSync(harnessSrc, HARNESS, 'utf8');
fs.writeFileSync(rectSrc, RECT_STUB, 'utf8');

const c0 = spawnSync(javac, ['-encoding', 'UTF-8', '-d', OUT, rectSrc], { encoding: 'utf8' });
if (c0.status !== 0) { console.error('javac Rect 失败:', c0.stderr); process.exit(1); }
const c = spawnSync(javac, ['-encoding', 'UTF-8', '-cp', OUT + path.delimiter + ANDROID_JAR, '-d', OUT,
  path.join(OUT, 'RingDetector.java'), path.join(OUT, 'GlyphShape.java'), harnessSrc], { encoding: 'utf8' });
if (c.status !== 0) { console.error('javac 失败:', c.stderr); process.exit(1); }
const r = spawnSync(java, ['-Dsun.stdout.encoding=UTF-8', '-Dfile.encoding=UTF-8',
  '-cp', OUT + path.delimiter + ANDROID_JAR, 'com.example.datamonitor.NineSixHarness'], { encoding: 'utf8' });
process.stdout.write(r.stdout || '');
if (r.stderr) process.stderr.write(r.stderr);

const pass = results.filter(x => x.ok).length;
console.log(`\n静态 ${pass}/${results.length} 项通过`);
if (pass !== results.length || r.status !== 0) process.exitCode = 1;
