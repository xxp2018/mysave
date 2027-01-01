/* v1.71 追加回归（未打包批次）：
 *  1) 抓帧实拍「蓝/红」表头不再重复显示「蓝：」「红：」前缀（JS 剥离原生 caption 标签）
 *  2) 红 0 被识别成红 1 的修复：GlyphShape.zeroRingVeto 居中大环硬否决 OCR 的 1/2/3/5/7
 *     —— 直接编译 GlyphShape.java（classpath 用 android.jar 桩）跑真实 classify + veto
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { javac, java } = require('./jdk');
// Android SDK 位置按「仓库内 sdk/ → .workbuddy/tools/sdk → ANDROID_HOME」顺序找，换机器也能跑
const ANDROID_JAR = (function () {
  const cands = [
    path.join(ROOT, 'sdk', 'platforms', 'android-34', 'android.jar'),
    path.join(ROOT, '.workbuddy', 'tools', 'sdk', 'platforms', 'android-34', 'android.jar')
  ];
  if (process.env.ANDROID_HOME) cands.push(path.join(process.env.ANDROID_HOME, 'platforms', 'android-34', 'android.jar'));
  for (const c of cands) if (fs.existsSync(c)) return c;
  return cands[0];
})();
const OUT = path.join(ROOT, 'build-temp', 'zero-ring-test');

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

console.log('\n========== v171-zero-ring.test.js ==========');
console.log('\n---- 1. 蓝/红表头重复文字（静态） ----');
const appjs = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
const mgr = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/ScreenCaptureManager.java'), 'utf8');
const glyph = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/GlyphShape.java'), 'utf8');

check('JS 提供 stripSideLabel 剥离「蓝：/红：」标签前缀',
  /function stripSideLabel\(text\) \{[\s\S]{0,160}replace\(\/\^\\s\*\(\?:蓝\|红\)/.test(appjs));
check('renderFramePreview 写入蓝/红 note 前先剥离前缀',
  /note\.textContent = stripSideLabel\(p\[4\]\)/.test(appjs));
check('期号格 note 不受影响（仍用 JS 自己拼的文案）',
  /noteEl\.textContent = noteText/.test(appjs));
check('原生侧仍保留 caption 前缀（时间线/事件详情依赖「蓝 6 · …」全文）',
  mgr.includes('detectNote[idx] = name + " " + picked + " · " + how') && mgr.includes('"蓝：倒计时中"'));

console.log('\n---- 2. 红 0 被读成红 1：字形居中大环硬否决 ----');
check('ScreenCaptureManager 调用 GlyphShape.zeroRingVeto 否决 OCR 的 1/2/3/5/7',
  /GlyphShape\.zeroRingVeto\(glyph, picked\)/.test(mgr) && mgr.includes('居中大环推翻OCR'));
check('GlyphShape 定义 zeroRingVeto（居中单环 + 笔画占比 + 置信度）',
  /static boolean zeroRingVeto\(Glyph g, int picked\)/.test(glyph) && /g\.holeRatio < 0\.18/.test(glyph) && /g\.fill < 0\.28/.test(glyph));
check('既有 6/9 居中大环规则保留（未被新否决替代）',
  /centeredBigRing && \(picked == 9 \|\| picked == 6\)/.test(mgr));
check('模板推翻不得把已否决成 0 的字再拉回 1/2/3/5/7',
  /!\(picked == 0 && GlyphShape\.zeroRingVeto\(glyph, glyph\.matchDigit\)\)/.test(mgr));

const HARNESS = `
package com.example.datamonitor;

public class ZeroRingHarness {
    static int pass = 0, fail = 0;
    static void check(String name, boolean ok, String detail) {
        if (ok) { pass++; System.out.println("  PASS  " + name + (detail.isEmpty() ? "" : "  — " + detail)); }
        else { fail++; System.out.println("  FAIL  " + name + (detail.isEmpty() ? "" : "  — " + detail)); }
    }
    static GlyphShape.Glyph g(int holes, double ratio, double cx, double cy, double fill,
                              int matchDigit, float score, float margin, int second) {
        GlyphShape.Glyph x = new GlyphShape.Glyph();
        x.holes = holes;
        x.holeRatio = ratio;
        x.holeCx = cx;
        x.holeCy = cy;
        x.fill = fill;
        x.matchDigit = matchDigit;
        x.matchScore = score;
        x.matchMargin = margin;
        x.matchSecond = second;
        return x;
    }
    public static void main(String[] args) {
        // 真机红 0 实测特征：单环居中、holeRatio≈0.482、fill≈0.331、cx≈0.49、cy≈0.516，
        // 但 OCR 与模板同时读成 1（per[1] 贴近 per[0]，模板差值不够）
        GlyphShape.Glyph red0 = g(1, 0.482, 0.49, 0.516, 0.331, 1, 0.82f, 0.04f, 0);
        GlyphShape.classifyForTest(red0);
        check("真机红 0 字形判读 = 0 且置信 >=80", red0.digit == 0 && red0.confidence >= 80,
                "digit=" + red0.digit + " conf=" + red0.confidence);
        check("OCR 读成 1 时被居中大环否决（1→0）", GlyphShape.zeroRingVeto(red0, 1),
                "picked=1");
        check("OCR 读成 2/3/5/7 同样否决", GlyphShape.zeroRingVeto(red0, 2) && GlyphShape.zeroRingVeto(red0, 3)
                && GlyphShape.zeroRingVeto(red0, 5) && GlyphShape.zeroRingVeto(red0, 7), "");
        check("6/9 不归本否决管（仍由既有 centeredBigRing 规则处理，避免双写冲突）",
                !GlyphShape.zeroRingVeto(red0, 6) && !GlyphShape.zeroRingVeto(red0, 9), "");

        // 真 1：无环、笔画实心 —— 不得被否决
        GlyphShape.Glyph one = g(0, 0.0, 0.5, 0.5, 0.45, 1, 0.90f, 0.30f, 7);
        GlyphShape.classifyForTest(one);
        check("真 1（无环）不被否决", !GlyphShape.zeroRingVeto(one, 1),
                "digit=" + one.digit + " conf=" + one.confidence);

        // 6/9 的环偏上/偏下：不命中居中大环，不得否决
        GlyphShape.Glyph nine = g(1, 0.175, 0.50, 0.33, 0.42, 9, 0.80f, 0.13f, 6);
        GlyphShape.classifyForTest(nine);
        check("真 9（环偏上 cy=0.33）不被否决", !GlyphShape.zeroRingVeto(nine, 9) && !GlyphShape.zeroRingVeto(nine, 1),
                "digit=" + nine.digit + " conf=" + nine.confidence);
        GlyphShape.Glyph six = g(1, 0.19, 0.50, 0.70, 0.44, 6, 0.78f, 0.11f, 9);
        GlyphShape.classifyForTest(six);
        check("真 6（环偏下 cy=0.70）不被否决", !GlyphShape.zeroRingVeto(six, 6) && !GlyphShape.zeroRingVeto(six, 1),
                "digit=" + six.digit + " conf=" + six.confidence);

        // 低置信度/小环（假光晕环）：不给否决
        GlyphShape.Glyph weak = g(1, 0.05, 0.50, 0.70, 0.15, 9, 0.80f, 0.20f, 6);
        GlyphShape.classifyForTest(weak);
        check("假光晕环（fill/ratio 太低）不给否决", !GlyphShape.zeroRingVeto(weak, 1),
                "digit=" + weak.digit + " conf=" + weak.confidence);

        // 双环 8：不命中单环否决
        GlyphShape.Glyph eight = g(2, 0.12, 0.50, 0.50, 0.50, 3, 0.60f, 0.02f, 8);
        GlyphShape.classifyForTest(eight);
        check("双环 8 不命中居中单环否决", !GlyphShape.zeroRingVeto(eight, 1),
                "digit=" + eight.digit + " conf=" + eight.confidence);

        System.out.println("\\n" + pass + "/" + (pass + fail) + " passed");
        if (fail > 0) System.exit(1);
    }
}
`;

fs.mkdirSync(OUT, { recursive: true });
// android.jar 里的类是抛 "Stub!" 的空桩，classify/zeroRingVeto 只用到 Rect 的构造，
// 所以先编译一个最小 Rect 实现放进 OUT（运行期 OUT 排在 android.jar 前面）
const RECT_STUB = `
package android.graphics;

public class Rect {
    public int left, top, right, bottom;
    public Rect() {}
    public Rect(int l, int t, int r, int b) { left = l; top = t; right = r; bottom = b; }
    public Rect(Rect r) { left = r.left; top = r.top; right = r.right; bottom = r.bottom; }
    public int width() { return right - left; }
    public int height() { return bottom - top; }
    public boolean intersect(int l, int t, int r, int b) {
        if (l < r && t < b && left < right && top < bottom) {
            left = Math.max(left, l); top = Math.max(top, t);
            right = Math.min(right, r); bottom = Math.min(bottom, b);
            return left < right && top < bottom;
        }
        return false;
    }
    public void offset(int dx, int dy) { left += dx; right += dx; top += dy; bottom += dy; }
}
`;
const glyphSrc = path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/GlyphShape.java');
const harnessSrc = path.join(OUT, 'ZeroRingHarness.java');
const rectSrc = path.join(OUT, 'Rect.java');
fs.copyFileSync(glyphSrc, path.join(OUT, 'GlyphShape.java'));
// GlyphShape 的孔洞检测在 v2.09 起拆到 RingDetector（纯 Java），要一起编译
fs.copyFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/RingDetector.java'),
  path.join(OUT, 'RingDetector.java'));
fs.writeFileSync(harnessSrc, HARNESS, 'utf8');
fs.writeFileSync(rectSrc, RECT_STUB, 'utf8');

const c0 = spawnSync(javac, ['-encoding', 'UTF-8', '-d', OUT, rectSrc], { encoding: 'utf8' });
if (c0.status !== 0) { console.error('javac Rect 失败:', c0.stderr); process.exit(1); }
const c = spawnSync(javac, ['-encoding', 'UTF-8', '-cp', OUT + path.delimiter + ANDROID_JAR, '-d', OUT,
  path.join(OUT, 'RingDetector.java'), path.join(OUT, 'GlyphShape.java'), harnessSrc], { encoding: 'utf8' });
if (c.status !== 0) {
  console.error('javac 失败:', c.stderr);
  process.exit(1);
}
const r = spawnSync(java, ['-Dsun.stdout.encoding=UTF-8', '-Dfile.encoding=UTF-8',
  '-cp', OUT + path.delimiter + ANDROID_JAR, 'com.example.datamonitor.ZeroRingHarness'], { encoding: 'utf8' });
process.stdout.write(r.stdout || '');
if (r.stderr) process.stderr.write(r.stderr);

const pass = results.filter(x => x.ok).length;
console.log(`\n静态 ${pass}/${results.length} 项通过`);
if (pass !== results.length || r.status !== 0) process.exitCode = 1;
