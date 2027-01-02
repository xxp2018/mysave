/* v2.33 本地离线 OCR 改用 PP-OCRv6 small（MNN 引擎）回归：
 *  1) 资产与原生库：assets/ppocr 下 rec 模型（10,646,760B）+ 18708 行字典（数字 0~9 位于 33~42 行），
 *     jniLibs/arm64-v8a 下 libMNN.so + libppocr_jni.so，且库内导出 JNI 符号与 Java 声明一一对应；
 *  2) PpOcrDigitRecognizer：预处理（高 48 / (v/255-0.5)/0.5）、CTC 贪心解码（blank=0、类别→dict 偏移 1、
 *     末尾空格类）、读数口径（恰好一个数字、无其它拉丁字母）；未就绪/无上下文时安全返回 -1；
 *  3) ScreenCaptureManager：PP-OCR 为主引擎（优先于 ML Kit / Tesseract）、runAttempt 走 PpOcrDigitRecognizer，
 *     主引擎无结论时回退另一引擎，原 ML Kit/Tesseract 路径保留；
 *  4) ProGuard 保留 com.ppocr.mnn（JNI 符号按类名绑定）。
 *  Java harness 直接编译 PaddleOcrRecognizer.java + PpOcrDigitRecognizer.java（android.jar 桩）跑真实方法。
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
const OUT = path.join(ROOT, 'build-temp', 'v233-ppocr-test');

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

console.log('\n========== v233-ppocr-small.test.js ==========');
const SRC = 'android/app/src/main/java/';
const mgr = fs.readFileSync(path.join(ROOT, SRC + 'com/example/datamonitor/ScreenCaptureManager.java'), 'utf8');
const wrapper = fs.readFileSync(path.join(ROOT, SRC + 'com/example/datamonitor/PpOcrDigitRecognizer.java'), 'utf8');
const jni = fs.readFileSync(path.join(ROOT, SRC + 'com/ppocr/mnn/PaddleOcrRecognizer.java'), 'utf8');
const proguard = fs.readFileSync(path.join(ROOT, 'android/app/proguard-rules.pro'), 'utf8');

console.log('\n---- 1. 模型 / 字典 / 原生库资产 ----');
const modelPath = path.join(ROOT, 'android/app/src/main/assets/ppocr/PP-OCRv6_small_rec.mnn');
const dictPath = path.join(ROOT, 'android/app/src/main/assets/ppocr/ppocr_keys_v6_small.txt');
const mnnSo = path.join(ROOT, 'android/app/src/main/jniLibs/arm64-v8a/libMNN.so');
const jniSo = path.join(ROOT, 'android/app/src/main/jniLibs/arm64-v8a/libppocr_jni.so');

check('assets/ppocr/PP-OCRv6_small_rec.mnn 存在且为官方 small rec 大小 10646760B',
  fs.existsSync(modelPath) && fs.statSync(modelPath).size === 10646760,
  fs.existsSync(modelPath) ? fs.statSync(modelPath).size + 'B' : 'missing');
let dictLines = [];
if (fs.existsSync(dictPath)) dictLines = fs.readFileSync(dictPath, 'utf8').split(/\r?\n/);
if (dictLines.length && dictLines[dictLines.length - 1] === '') dictLines.pop();
check('字典 ppocr_keys_v6_small.txt 共 18708 行', dictLines.length === 18708, 'lines=' + dictLines.length);
check('字典行 33~42 依次是数字 0~9（CTC 类别 = 行号，blank=0）',
  dictLines.slice(32, 42).join('') === '0123456789', JSON.stringify(dictLines.slice(32, 42).join('')));
check('jniLibs/arm64-v8a 包含 libMNN.so + libppocr_jni.so',
  fs.existsSync(mnnSo) && fs.existsSync(jniSo) && fs.statSync(mnnSo).size > 1000000);
const soBuf = fs.existsSync(jniSo) ? fs.readFileSync(jniSo) : Buffer.alloc(0);
const symbols = ['nativeInit', 'nativeLoadRec', 'nativeRunRec', 'nativeRelease'];
check('libppocr_jni.so 导出 Java_com_ppocr_mnn_PaddleOcrRecognizer_* 符号',
  symbols.every(n => soBuf.includes('Java_com_ppocr_mnn_PaddleOcrRecognizer_' + n)));
check('PaddleOcrRecognizer.java 声明与导出符号一一对应的 static native 方法',
  /package com\.ppocr\.mnn;/.test(jni)
  && /public static native long nativeInit\(\)/.test(jni)
  && /public static native void nativeLoadRec\(long handle, String path\)/.test(jni)
  && /public static native float\[\] nativeRunRec\(long handle, float\[\] imgData, int targetW\)/.test(jni)
  && /public static native void nativeRelease\(long handle\)/.test(jni));

console.log('\n---- 2. 识别封装（静态） ----');
check('预处理：缩放高 48 + RGB 归一化 (v/255 - 0.5)/0.5',
  /TARGET_H = 48/.test(wrapper) && /r \/ 127\.5f - 1f/.test(wrapper) && /g \/ 127\.5f - 1f/.test(wrapper) && /b \/ 127\.5f - 1f/.test(wrapper));
check('CTC 贪心解码：blank=0 跳过、相邻重复合并、低置信丢弃',
  /best != 0 && best != prev && bestVal >= CTC_MIN_SCORE/.test(wrapper) && /prev = best;/.test(wrapper));
check('类别→字符：下标偏移 1，越界回退空格类',
  /int d = idx - 1;/.test(wrapper) && /if \(d >= 0 && d < dict\.size\(\)\)/.test(wrapper) && /return " ";/.test(wrapper));
check('读数口径与 ML Kit 一致：恰好一个数字且无其它拉丁字母/数字',
  /return \(n == 1 && others == 0\) \? digit : -1;/.test(wrapper) && /others\+\+;/.test(wrapper));
check('非 arm64 设备/无上下文/加载失败时安全返回（不抛异常）',
  /if \(ctx == null\) \{ lastError = "no-context"; return false; \}/.test(wrapper)
  && /if \(!isArm64\(\)\)/.test(wrapper)
  && /catch \(Throwable t\) \{[\s\S]{0,120}lastError =/.test(wrapper));

console.log('\n---- 3. 引擎接入（静态） ----');
check('PP-OCR 作为主引擎：优先于 ML Kit，不可用才回退 ML Kit/Tesseract',
  /boolean pp = PpOcrDigitRecognizer\.available\(appCtx\);/.test(mgr)
  && /int primary = pp \? ENGINE_PP : \(mlKit \? ENGINE_MLKIT : ENGINE_TESS\);/.test(mgr));
check('runAttempt 的 ENGINE_PP 分支调用 PpOcrDigitRecognizer.read',
  /if \(engine == ENGINE_PP\) \{\s*PpOcrDigitRecognizer\.Read r = PpOcrDigitRecognizer\.read\(v\.bmp\);/.test(mgr));
check('视图 A / 视图 B 都走主引擎（不再写死 ML Kit 布尔）',
  /runAttempt\(crop, ex, i, primary, api, null\)/.test(mgr) && /runAttempt\(crop, ex, 4, primary, api, glyph\)/.test(mgr));
check('主引擎无结论时回退另一引擎（PP-OCR ↔ ML Kit，最后 Tesseract）',
  /alts = new int\[\]\{mlKit \? ENGINE_MLKIT : ENGINE_TESS, ENGINE_TESS\}/.test(mgr)
  && /alts = new int\[\]\{pp \? ENGINE_PP : ENGINE_TESS, ENGINE_TESS\}/.test(mgr));
check('原 ML Kit / Tesseract 路径保留（recognizeIssue、Tesseract 兜底、否决链未改）',
  /MlKitDigitRecognizer\.readText\(vs\[i\]\)/.test(mgr)
  && /DigitRecognizer\.recognizeDigit\(api, v\.bmp\)/.test(mgr)
  && /GlyphShape\.zeroRingVeto\(glyph, picked\)/.test(mgr)
  && /GlyphShape\.ringVerdict69\(glyph\)/.test(mgr));
check('ProGuard 保留 com.ppocr.mnn（JNI 符号按类名绑定）',
  /-keep class com\.ppocr\.mnn\.\*\* \{ \*; \}/.test(proguard));

console.log('\n---- 3b. 「我的」页文案与诊断（静态） ----');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const appjs2 = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
const plugin = fs.readFileSync(path.join(ROOT, SRC + 'com/example/datamonitor/ScreenCapturePlugin.java'), 'utf8');
const nativeJs = fs.readFileSync(path.join(ROOT, 'js/native.js'), 'utf8');
const qOcr = (html.match(/id="qOcrNote">([\s\S]*?)<\/span>/) || [])[1] || '';
check('「数字识别引擎」提示词改为 PP-OCRv6 small（MNN）主引擎 + ML Kit/Tesseract 回退',
  qOcr.includes('PP-OCRv6 small') && qOcr.includes('MNN') && qOcr.includes('ML Kit') && qOcr.includes('Tesseract')
  && !qOcr.includes('已内置离线 OCR（Tesseract）'), qOcr.slice(0, 40));
check('「关于预测系统 → 离线识别」描述同步为主引擎 PP-OCRv6 small',
  /内置 PP-OCRv6 small（MNN）离线识别主引擎[^<]*ML Kit[^<]*Tesseract[^<]*回退/.test(html));
check('帮助页小提示说明引擎回退链（PP-OCRv6 ↔ ML Kit，最后 Tesseract）',
  html.includes('PP-OCRv6 ↔ ML Kit，最后 Tesseract'));
check('诊断面板显示离线 OCR 主引擎状态，原生暴露 ppOcrReady / ppOcrError',
  /d\.ppOcrReady \? 'PP-OCRv6 small 就绪'/.test(appjs2)
  && /r\.put\("ppOcrReady", PpOcrDigitRecognizer\.isReady\(\)\)/.test(plugin)
  && /r\.put\("ppOcrError", PpOcrDigitRecognizer\.lastError\(\)/.test(plugin)
  && /ppOcrReady: false/.test(nativeJs));
const mainAct = fs.readFileSync(path.join(ROOT, SRC + 'com/example/datamonitor/MainActivity.java'), 'utf8');
const capSvc = fs.readFileSync(path.join(ROOT, SRC + 'com/example/datamonitor/CaptureService.java'), 'utf8');
check('v2.34 启动预热：MainActivity 与 CaptureService 启动即 warmupAsync 主引擎，且 warmupAsync 后台线程只跑一次',
  /PpOcrDigitRecognizer\.warmupAsync\(getApplicationContext\(\)\)/.test(mainAct)
  && /PpOcrDigitRecognizer\.warmupAsync\(getApplicationContext\(\)\)/.test(capSvc)
  && /static void warmupAsync\(final Context ctx\)/.test(wrapper)
  && /warmupStarted\) return;/.test(wrapper)
  && /setDaemon\(true\)/.test(wrapper));
check('v2.35 首页采集引擎标题旁显示当前引擎名（PP-OCRv6 small / ML Kit（回退）/ Tesseract / 演示识别）',
  /<h2>采集引擎<\/h2>[\s\S]{0,200}id="engineName"/.test(html)
  && /\.capture-panel \.engine-name\s*\{/.test(fs.readFileSync(path.join(ROOT, 'css/style.css'), 'utf8'))
  && /function engineNameText\(\)/.test(appjs2)
  && /if \(nativeDiag\.ppOcrReady\) return 'PP-OCRv6 small';/.test(appjs2)
  && /if \(!isNativeMode\) return '演示识别';/.test(appjs2)
  && /var en = \$\('engineName'\);\s*if \(en\) \{/.test(appjs2)
  && /refreshEngineStatus\(\);/.test(appjs2)
  && /nativeDiag\.ppOcrReady = !!d\.ppOcrReady;/.test(appjs2));
check('v2.35 PP-OCR 识别前紧贴墨迹外接框裁切再缩放高 48（修 7→8 / 9→6 小字形误读）',
  /int\[\] box = tightCropBox\(srcPx, w, h\);/.test(wrapper)
  && /cropped = Bitmap\.createBitmap\(bmp, box\[0\], box\[1\], box\[2\], box\[3\]\);/.test(wrapper)
  && /private static int\[\] tightCropBox\(int\[\] px, int w, int h\)/.test(wrapper)
  && /if \(bh < h \* 0\.22\) return null;/.test(wrapper)
  && /if \(bw > bh \* 1\.8 \|\| bw < bh \* 0\.12\) return null;/.test(wrapper)
  && /if \(\(long\) bw \* bh >= \(long\) n \* 0\.96\) return null;/.test(wrapper));

console.log('\n---- 4. Java harness：真实方法行为 ----');
fs.mkdirSync(OUT, { recursive: true });
const HARNESS = `
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.List;

public class PpOcrHarness {
    static int pass = 0, fail = 0;
    static void check(String name, boolean ok, String detail) {
        if (ok) { pass++; System.out.println("  PASS  " + name + (detail.isEmpty() ? "" : "  — " + detail)); }
        else { fail++; System.out.println("  FAIL  " + name + (detail.isEmpty() ? "" : "  — " + detail)); }
    }
    public static void main(String[] args) throws Exception {
        Class<?> cls = Class.forName("com.example.datamonitor.PpOcrDigitRecognizer");
        Method parseDigit = cls.getDeclaredMethod("parseDigit", String.class);
        parseDigit.setAccessible(true);
        Method digitOf = cls.getDeclaredMethod("digitOf", char.class);
        digitOf.setAccessible(true);
        Method charForCtc = cls.getDeclaredMethod("charForCtc", int.class);
        charForCtc.setAccessible(true);

        check("parseDigit('9') = 9", ((Integer) parseDigit.invoke(null, "9")) == 9, "");
        check("parseDigit('0') = 0", ((Integer) parseDigit.invoke(null, "0")) == 0, "");
        check("parseDigit('6') = 6", ((Integer) parseDigit.invoke(null, "6")) == 6, "");
        check("parseDigit('2') = 2", ((Integer) parseDigit.invoke(null, "2")) == 2, "");
        check("parseDigit('O') = 0（形近字母）", ((Integer) parseDigit.invoke(null, "O")) == 0, "");
        check("parseDigit('9点') = 9（整块图带中文）", ((Integer) parseDigit.invoke(null, "9点")) == 9, "");
        check("parseDigit('12') = -1（多个数字有歧义）", ((Integer) parseDigit.invoke(null, "12")) == -1, "");
        check("parseDigit('9a') = -1（夹拉丁字母不采信）", ((Integer) parseDigit.invoke(null, "9a")) == -1, "");
        check("parseDigit('') = -1", ((Integer) parseDigit.invoke(null, "")) == -1, "");
        check("parseDigit(null) = -1", ((Integer) parseDigit.invoke(null, (Object) null)) == -1, "");
        check("digitOf('８') = 8（全角）", ((Integer) digitOf.invoke(null, '８')) == 8, "");
        check("digitOf('g') = 9（形近字母）", ((Integer) digitOf.invoke(null, 'g')) == 9, "");
        check("digitOf('A') = -1", ((Integer) digitOf.invoke(null, 'A')) == -1, "");

        Field dictF = cls.getDeclaredField("dict");
        dictF.setAccessible(true);
        List<String> d = new ArrayList<>();
        d.add("zero"); d.add("one"); d.add("two");
        dictF.set(null, d);
        check("charForCtc(1) = dict[0]（类别偏移 1，blank=0）", "zero".equals(charForCtc.invoke(null, 1)), "");
        check("charForCtc(3) = dict[2]", "two".equals(charForCtc.invoke(null, 3)), "");
        check("charForCtc(4) = 空格类（字典末尾之后的空格）", " ".equals(charForCtc.invoke(null, 4)), "");

        Method available = cls.getDeclaredMethod("available", android.content.Context.class);
        available.setAccessible(true);
        Method lastErr = cls.getDeclaredMethod("lastError");
        lastErr.setAccessible(true);
        check("available(null) = false 且不抛异常", Boolean.FALSE.equals(available.invoke(null, (Object) null)), "err=" + lastErr.invoke(null));
        Method read = cls.getDeclaredMethod("read", android.graphics.Bitmap.class);
        read.setAccessible(true);
        Object r = read.invoke(null, (Object) null);
        Field digitF = r.getClass().getDeclaredField("digit");
        digitF.setAccessible(true);
        check("未就绪时 read(null).digit = -1", ((Integer) digitF.get(r)) == -1, "");

        // v2.35 tightCropBox：白底黑块 -> 框住墨迹并带留白；全白 -> null
        Method tcb = cls.getDeclaredMethod("tightCropBox", int[].class, int.class, int.class);
        tcb.setAccessible(true);
        int w = 24, h = 24;
        int[] img = new int[w * h];
        java.util.Arrays.fill(img, 0xFFFFFFFF);
        for (int y = 5; y < 19; y++) for (int x = 7; x < 16; x++) img[y * w + x] = 0xFF000000;
        int[] box = (int[]) tcb.invoke(null, img, w, h);
        check("tightCropBox 框住白底黑字（带留白）",
            box != null && box[0] <= 7 && box[1] <= 5 && box[0] + box[2] >= 16 && box[1] + box[3] >= 19
            && box[0] >= 1 && box[1] >= 1, box == null ? "null" : java.util.Arrays.toString(box));
        int[] white = new int[w * h];
        java.util.Arrays.fill(white, 0xFFFFFFFF);
        check("tightCropBox 全白图返回 null（退回整图缩放）", tcb.invoke(null, white, w, h) == null, "");

        System.out.println("HARNESS pass=" + pass + " fail=" + fail);
        if (fail > 0) System.exit(1);
    }
}
`;
const harnessPath = path.join(OUT, 'PpOcrHarness.java');
fs.writeFileSync(harnessPath, HARNESS);
const sources = [
  path.join(ROOT, SRC + 'com/ppocr/mnn/PaddleOcrRecognizer.java'),
  path.join(ROOT, SRC + 'com/example/datamonitor/PpOcrDigitRecognizer.java'),
  harnessPath
];
const c = spawnSync(javac, ['-encoding', 'UTF-8', '-cp', ANDROID_JAR, '-d', OUT, ...sources], { encoding: 'utf8' });
if (c.status !== 0) {
  check('编译 PaddleOcrRecognizer + PpOcrDigitRecognizer + harness', false, (c.stderr || c.stdout || '').slice(0, 600));
} else {
  check('编译 PaddleOcrRecognizer + PpOcrDigitRecognizer + harness', true);
  const run = spawnSync(java, ['-cp', OUT + path.delimiter + ANDROID_JAR, 'PpOcrHarness'], { encoding: 'utf8', timeout: 60000 });
  const out = (run.stdout || '') + (run.stderr || '');
  const lines = out.split(/\r?\n/).filter(l => /^\s*(PASS|FAIL)\s/.test(l));
  for (const l of lines) {
    const m = l.match(/^\s*(PASS|FAIL)\s+(.*)$/);
    if (m) check('harness: ' + m[2], m[1] === 'PASS');
  }
  const sum = out.match(/HARNESS pass=(\d+) fail=(\d+)/);
  if (!sum) check('harness 正常结束', false, out.slice(0, 400));
  else if (lines.length === 0) check('harness 输出 PASS/FAIL 行', false, out.slice(0, 300));
}

const pass = results.filter(x => x.ok).length;
console.log(`\n===== ${pass}/${results.length} PASS =====`);
process.exitCode = pass === results.length ? 0 : 1;
