/* v2.38 6/9 双向加固回归：
 *  证据：期 82104 红（黄 6→9）、期 82105 蓝（黄 6→9）。
 *  根因：黄色数字在深色背景上亮度对比弱，GlyphShape.analyze 按「最左」选字会把
 *        左侧 4×32 边框细条（conf=0）当成数字，真正的 6（conf=72、cyBox≈0.67）被丢掉，
 *        ringVerdict69 拿不到结构证据，OCR 单路读出的 9 直接生效。
 *  修复：
 *    1) analyze 优先选「结构判读有把握（digit≥0 且 confidence≥60）」的候选，
 *       在可信数字内仍取最左以兼容「3点」布局；
 *    2) GlyphShape.pick69 增加「最大色道 max(R,G,B)」交叉验证，只在亮度/彩道
 *       给出一致强 6/9 结论时采信，互相矛盾时弃权；
 *    3) ScreenCaptureManager 在亮度通道 ring69 弃权且 picked∈{6,9} 时调用 pick69。
 *  用真实证据 JPEG 回放 6，并上下翻转成真 9 回放 9，验证双向对称。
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
const OUT = path.join(ROOT, 'build-temp', 'v238-six-nine');
const EVIDENCE = [
  path.join(ROOT, 'build-temp', 'ev3x', '0_82105_blue.jpeg'),
  path.join(ROOT, 'build-temp', 'ev3x', '1_82104_red.jpeg')
];

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

console.log('\n========== v238-six-nine-bidirectional.test.js ==========');
console.log('\n---- 1. 静态：改动落点 ----');
const glyphSrc = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/GlyphShape.java'), 'utf8');
const mgrSrc = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/ScreenCaptureManager.java'), 'utf8');

check('analyze 优先选高置信数字候选（confidence≥60 且 digit≥0），仍取最左兼容「3点」',
  /Glyph sure = null;/.test(glyphSrc) &&
  /if \(g\.confidence < 60 \|\| g\.digit < 0\) continue;/.test(glyphSrc) &&
  /if \(sure == null \|\| g\.box\.left < sure\.box\.left\) sure = g;/.test(glyphSrc) &&
  /if \(sure != null\) return sure;/.test(glyphSrc));
check('pick69 用最大色道 max(R,G,B) 作为彩色墨迹第二通道',
  /static Glyph pick69\(Bitmap wide, Rect exact\)/.test(glyphSrc) &&
  /int v = Math\.max\(\(c >> 16\) & 0xFF, Math\.max\(\(c >> 8\) & 0xFF, c & 0xFF\)\);/.test(glyphSrc));
check('pick69 双通道强结论冲突时弃权（不硬翻）',
  /if \(rv != verdict\) return null;/.test(glyphSrc) &&
  /if \(rv < 0 \|\| verdictStrength69\(g, rv\) < 2\) continue;/.test(glyphSrc));
check('ScreenCaptureManager 在 ring69 弃权、picked∈{6,9} 时补做 pick69 交叉验证',
  /if \(ring69 < 0 && \(picked == 6 \|\| picked == 9\)\) \{[\s\S]{0,200}?GlyphShape\.Glyph alt = GlyphShape\.pick69\(crop, ex\);[\s\S]{0,200}?ring69 = GlyphShape\.ringVerdict69\(alt\);/.test(mgrSrc));
check('裁决仍要求 verdictStrength69 ≥2（双向同门槛，不因通道增加而放宽）',
  /GlyphShape\.verdictStrength69\(g69, ring69\) >= 2/.test(mgrSrc));

if (EVIDENCE.some(f => !fs.existsSync(f))) {
  console.log('\n  SKIP  证据图回放：build-temp/ev3x 下缺少证据 JPEG');
} else {
  console.log('\n---- 2. 证据图回放（真实 GlyphShape.java + RingDetector.java） ----');
  const STUBS = {
    'android/graphics/Rect.java': `package android.graphics;
public class Rect {
  public int left, top, right, bottom;
  public Rect() {}
  public Rect(int l, int t, int r, int b) { left=l; top=t; right=r; bottom=b; }
  public Rect(Rect r) { left=r.left; top=r.top; right=r.right; bottom=r.bottom; }
  public int width(){return right-left;} public int height(){return bottom-top;}
  public boolean intersect(int l,int t,int r,int b){
    int nl=Math.max(left,l), nt=Math.max(top,t), nr=Math.min(right,r), nb=Math.min(bottom,b);
    if(nl>=nr||nt>=nb) return false;
    left=nl; top=nt; right=nr; bottom=nb; return true;
  }
  public void offset(int dx,int dy){left+=dx;right+=dx;top+=dy;bottom+=dy;}
}`,
    'android/graphics/Bitmap.java': `package android.graphics;
public class Bitmap {
  public enum Config { ARGB_8888 }
  int w, h; int[] px;
  public static Bitmap createBitmap(int[] p, int offset, int stride, int x, int y, int width, int height, Config c) {
    Bitmap b = new Bitmap(); b.w=width; b.h=height; b.px=new int[width*height];
    for(int j=0;j<height;j++) System.arraycopy(p, offset + (y+j)*stride + x, b.px, j*width, width);
    return b;
  }
  public static Bitmap createBitmap(int[] p, int width, int height, Config c) {
    Bitmap b=new Bitmap(); b.w=width; b.h=height; b.px=p.clone(); return b;
  }
  public static Bitmap createBitmap(int width, int height, Config c) {
    Bitmap b=new Bitmap(); b.w=width; b.h=height; b.px=new int[width*height]; return b;
  }
  public static Bitmap createScaledBitmap(Bitmap s, int dw, int dh, boolean f) {
    Bitmap b=new Bitmap(); b.w=dw; b.h=dh; b.px=new int[dw*dh];
    for(int y=0;y<dh;y++) for(int x=0;x<dw;x++) b.px[y*dw+x]=s.px[(y*s.h/dh)*s.w + (x*s.w/dw)];
    return b;
  }
  public int getWidth(){return w;} public int getHeight(){return h;}
  public void getPixels(int[] out,int off,int stride,int x,int y,int width,int height){
    for(int j=0;j<height;j++) System.arraycopy(px,(y+j)*w+x,out,off+j*stride,width);
  }
  public void recycle(){}
}`,
    'android/graphics/Paint.java': `package android.graphics;
public class Paint {
  public static final int FILTER_BITMAP_FLAG=1, ANTI_ALIAS_FLAG=2;
  public enum Align { LEFT, CENTER, RIGHT }
  public Paint(){} public Paint(int flags){}
  public void setTypeface(Typeface t){} public void setTextSize(float s){}
  public void setColor(int c){} public void setTextAlign(Align a){}
}`,
    'android/graphics/Typeface.java': `package android.graphics;
public class Typeface { public static final int BOLD=1; public static Typeface create(String f,int s){return new Typeface();} }`,
    'android/graphics/Canvas.java': `package android.graphics;
public class Canvas { public Canvas(Bitmap b){} public void drawColor(int c){} public void drawBitmap(Bitmap b,float x,float y,Paint p){} public void drawText(String s,float x,float y,Paint p){} }`,
    'android/graphics/Color.java': `package android.graphics;
public class Color { public static final int WHITE=0xFFFFFFFF, BLACK=0xFF000000; }`
  };
  const HARNESS = `package com.example.datamonitor;
import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.File;
import android.graphics.Bitmap;

public class SixNineHarness {
  static int pass = 0, fail = 0;
  static void check(String name, boolean ok, String detail) {
    if (ok) { pass++; System.out.println("  PASS  " + name + (detail.isEmpty() ? "" : "  — " + detail)); }
    else { fail++; System.out.println("  FAIL  " + name + (detail.isEmpty() ? "" : "  — " + detail)); }
  }
  static Bitmap load(String f, boolean flip) throws Exception {
    BufferedImage im = ImageIO.read(new File(f));
    int w = im.getWidth(), h = im.getHeight();
    int[] px = new int[w * h];
    for (int y = 0; y < h; y++) for (int x = 0; x < w; x++)
      px[(flip ? (h - 1 - y) : y) * w + x] = im.getRGB(x, y);
    return Bitmap.createBitmap(px, w, h, Bitmap.Config.ARGB_8888);
  }
  static String show(GlyphShape.Glyph g) {
    if (g == null) return "null";
    return "digit=" + g.digit + " conf=" + g.confidence + " cyBox=" + String.format("%.3f", g.holeCyBox)
      + " rv=" + GlyphShape.ringVerdict69(g) + " str6=" + GlyphShape.verdictStrength69(g, 6)
      + " str9=" + GlyphShape.verdictStrength69(g, 9);
  }
  public static void main(String[] a) throws Exception {
    for (String f : a) {
      String tag = new File(f).getName();
      Bitmap b6 = load(f, false);
      GlyphShape.Glyph g6 = GlyphShape.pick(b6, null);
      check(tag + " 黄色真 6：pick 给出 6 且结构强度≥2",
        g6 != null && g6.digit == 6 && g6.confidence >= 60
        && GlyphShape.ringVerdict69(g6) == 6 && GlyphShape.verdictStrength69(g6, 6) >= 2
        && GlyphShape.verdictStrength69(g6, 9) == 0, show(g6));
      GlyphShape.Glyph c6 = GlyphShape.pick69(b6, null);
      check(tag + " 黄色真 6：pick69 多色道交叉验证给出 6",
        c6 != null && GlyphShape.ringVerdict69(c6) == 6 && GlyphShape.verdictStrength69(c6, 6) >= 2, show(c6));

      Bitmap b9 = load(f, true);   // 上下翻转 → 环在上、尾在下的真 9
      GlyphShape.Glyph g9 = GlyphShape.pick(b9, null);
      check(tag + " 翻转真 9：pick 给出 9 且结构强度≥2（9→6 侧对称加固）",
        g9 != null && g9.digit == 9 && g9.confidence >= 60
        && GlyphShape.ringVerdict69(g9) == 9 && GlyphShape.verdictStrength69(g9, 9) >= 2
        && GlyphShape.verdictStrength69(g9, 6) == 0, show(g9));
      GlyphShape.Glyph c9 = GlyphShape.pick69(b9, null);
      check(tag + " 翻转真 9：pick69 多色道交叉验证给出 9",
        c9 != null && GlyphShape.ringVerdict69(c9) == 9 && GlyphShape.verdictStrength69(c9, 9) >= 2, show(c9));
    }
    System.out.println("\\n" + pass + "/" + (pass + fail) + " passed");
    if (fail > 0) System.exit(1);
  }
}`;

  fs.mkdirSync(path.join(OUT, 'android/graphics'), { recursive: true });
  fs.mkdirSync(path.join(OUT, 'com/example/datamonitor'), { recursive: true });
  for (const [rel, src] of Object.entries(STUBS)) fs.writeFileSync(path.join(OUT, rel), src, 'utf8');
  fs.copyFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/GlyphShape.java'),
    path.join(OUT, 'com/example/datamonitor/GlyphShape.java'));
  fs.copyFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/RingDetector.java'),
    path.join(OUT, 'com/example/datamonitor/RingDetector.java'));
  const harnessPath = path.join(OUT, 'com/example/datamonitor/SixNineHarness.java');
  fs.writeFileSync(harnessPath, HARNESS, 'utf8');

  const c = spawnSync(javac, ['-encoding', 'UTF-8', '-cp', ANDROID_JAR, '-d', OUT,
    ...Object.keys(STUBS).map(r => path.join(OUT, r)),
    path.join(OUT, 'com/example/datamonitor/RingDetector.java'),
    path.join(OUT, 'com/example/datamonitor/GlyphShape.java'), harnessPath], { encoding: 'utf8' });
  if (c.status !== 0) { console.error('javac 失败:', c.stderr); process.exit(1); }
  const r = spawnSync(java, ['-Dsun.stdout.encoding=UTF-8', '-Dfile.encoding=UTF-8',
    '-cp', OUT + path.delimiter + ANDROID_JAR, 'com.example.datamonitor.SixNineHarness', ...EVIDENCE],
    { encoding: 'utf8' });
  process.stdout.write(r.stdout || '');
  if (r.stderr) process.stderr.write(r.stderr);
  check('Java 证据回放进程退出码为 0', r.status === 0, 'status=' + r.status);
}

const pass = results.filter(x => x.ok).length;
console.log(`\n===== ${pass}/${results.length} PASS =====`);
process.exitCode = pass === results.length ? 0 : 1;
