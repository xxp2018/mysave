/* v2.09 回归：红 9 被识别成 6（开口环围不出孔洞）+ 悬浮窗趋势图放大 / 关闭叉挪到右上角
 *
 * 一、Java 侧：直接编译运行 RingDetector.java（纯 Java，无 Android 依赖），
 *    用用户截图裁出的红 9 实拍掩码 tests/fixtures/v209-red-nine-mask.png
 *    （67×99，按 GlyphShape 的阈值化流程导出）验证：
 *      旧逻辑「原图 / 膨胀 1px」两轮都找不到环（复现误判前提）；
 *      新策略继续膨胀 2~3px 把开口环的缝封上 → 得到唯一闭合环，环偏上（≤0.42）、
 *      环下墨量远多于环上 —— 证据 A、B 都投 9，6/9 裁决得以生效。
 *    再用合成掩码验证：闭合大环（0）不变、开口 9 能补出环、「5」这类无环数字深层膨胀也不出假环、8 仍是双环。
 *
 * 二、静态检查：GlyphShape 走 RingDetector；PredictOverlay 里关闭叉在横跨全宽的顶行（→ 右上角）、
 *    趋势图宽度由 160dp 放大到 200dp。
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { javac, java } = require('./jdk');
const OUT = path.join(ROOT, 'build-temp', 'v209-open-ring');

const results = [];
function check(name, fn) {
  try { fn(); results.push({ name, ok: true }); console.log('  PASS  ' + name); }
  catch (e) { results.push({ name, ok: false, detail: e.message }); console.log('  FAIL  ' + name + ' — ' + e.message); }
}
const assert = require('assert');

/* ---------------- 一、Java：RingDetector 行为 ---------------- */

const HARNESS = `
package com.example.datamonitor;

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.File;

public class RingHarness {
    static int pass = 0, fail = 0;
    static void check(String name, boolean ok, String detail) {
        if (ok) { pass++; System.out.println("  PASS  " + name + (detail.isEmpty() ? "" : "  — " + detail)); }
        else { fail++; System.out.println("  FAIL  " + name + (detail.isEmpty() ? "" : "  — " + detail)); }
    }
    static boolean[] readMask(File f, int[] dim) throws Exception {
        BufferedImage im = ImageIO.read(f);
        int w = im.getWidth(), h = im.getHeight();
        dim[0] = w; dim[1] = h;
        boolean[] m = new boolean[w * h];
        for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) {
            int c = im.getRGB(x, y);
            int lum = (((c >> 16) & 0xFF) * 299 + ((c >> 8) & 0xFF) * 587 + (c & 0xFF) * 114) / 1000;
            m[y * w + x] = lum < 128;
        }
        return m;
    }
    static double cyBox(RingDetector.Stats s, int bh) {
        if (s.bigArea <= 0) return -1;
        return (s.bigTop / (double) bh + (s.bigBot + 1) / (double) bh) / 2.0;
    }
    /** 椭圆环：外椭圆 (rx,ry) 减内椭圆 (rx-thick, ry-thick)，再在 (gx,gy) 处擦掉一个半径 gr 的圆盘（开口） */
    static boolean[] ring(int w, int h, double cx, double cy, double rx, double ry, double thick,
                          double gx, double gy, double gr) {
        boolean[] m = new boolean[w * h];
        for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) {
            double dx = x + 0.5 - cx, dy = y + 0.5 - cy;
            double o = dx * dx / (rx * rx) + dy * dy / (ry * ry);
            double irx = rx - thick, iry = ry - thick;
            double in = (irx > 0 && iry > 0) ? dx * dx / (irx * irx) + dy * dy / (iry * iry) : 2;
            boolean on = o <= 1.0 && in >= 1.0;
            if (on && gr > 0) {
                double gdx = x + 0.5 - gx, gdy = y + 0.5 - gy;
                if (gdx * gdx + gdy * gdy <= gr * gr) on = false;
            }
            m[y * w + x] = on;
        }
        return m;
    }
    static void fill(boolean[] m, int w, int x0, int y0, int x1, int y1) {
        for (int y = y0; y <= y1; y++) for (int x = x0; x <= x1; x++) m[y * w + x] = true;
    }
    public static void main(String[] args) throws Exception {
        // 1) 用户截图里的红 9 实拍掩码
        int[] dim = new int[2];
        boolean[] m = readMask(new File(args[0]), dim);
        int bw = dim[0], bh = dim[1];
        RingDetector.Stats raw = RingDetector.stats(m, bw, bh, RingDetector.MIN_HOLE_RATIO);
        boolean[] d1 = RingDetector.dilate(m, bw, bh);
        RingDetector.Stats s1 = RingDetector.stats(d1, bw, bh, RingDetector.MIN_HOLE_RATIO);
        check("红 9 实拍：原图 / 膨胀 1px 都围不出环（旧逻辑没有环证据）",
                raw.holes == 0 && s1.holes == 0, "raw=" + raw.holes + " d1=" + s1.holes);

        RingDetector.Stats ring = RingDetector.detect(m, bw, bh);
        check("红 9 实拍：深层膨胀补出唯一闭合环", ring.holes == 1 && ring.bigArea > 0,
                "holes=" + ring.holes + " bigArea=" + ring.bigArea);
        double ratio = ring.bigArea / (double) (bw * bh);
        check("孔洞占比落在 0.10~0.25（≥10% 才认，假孔远小于此）",
                ratio >= 0.10 && ratio <= 0.25, String.format("ratio=%.3f", ratio));
        double cy = cyBox(ring, bh);
        check("环偏上：外接框中心 ≤0.42（证据 A 投 9）", cy > 0 && cy <= 0.42, String.format("cyBox=%.3f", cy));
        int above = 0, below = 0;
        for (int y = 0; y < bh; y++) for (int x = 0; x < bw; x++) {
            if (!m[y * bw + x]) continue;
            if (y < ring.bigTop) above++; else if (y > ring.bigBot) below++;
        }
        check("环下墨量 ≥1.5×环上（证据 B 投 9，6 正好相反）",
                below >= above * 1.5, "above=" + above + " below=" + below);

        // 2) 合成闭合大环（0）：常规两级就能找到环，深层兜底不参与、结果照旧
        int w = 40, h = 60;
        boolean[] zero = ring(w, h, 20, 30, 16, 24, 5, 0, 0, 0);
        RingDetector.Stats z = RingDetector.detect(zero, w, h);
        double zr = z.bigArea / (double) (w * h);
        double zcy = cyBox(z, h);
        check("合成 0：闭合大环 → 单环、居中、占比 ≥0.20",
                z.holes == 1 && zr >= 0.20 && zcy >= 0.40 && zcy <= 0.60,
                String.format("holes=%d ratio=%.3f cyBox=%.3f", z.holes, zr, zcy));

        // 3) 合成开口 9：环右下擦掉约 3px 的口
        boolean[] open9 = ring(w, h, 20, 23, 16, 18, 5, 29.5, 34.0, 3.0);
        RingDetector.Stats o9raw = RingDetector.stats(open9, w, h, RingDetector.MIN_HOLE_RATIO);
        RingDetector.Stats o9 = RingDetector.detect(open9, w, h);
        double o9cy = cyBox(o9, h);
        check("合成开口 9：原图 0 环 → detect 补出 1 环且仍偏上",
                o9raw.holes == 0 && o9.holes == 1 && o9cy > 0 && o9cy <= 0.45,
                String.format("raw=%d detect=%d cyBox=%.3f", o9raw.holes, o9.holes, o9cy));

        // 4) 合成「5」：左下方敞口的无环数字，深层膨胀不得挤出假环
        int fw = 36, fh = 60;
        boolean[] five = new boolean[fw * fh];
        fill(five, fw, 8, 4, 32, 9);
        fill(five, fw, 8, 4, 13, 30);
        fill(five, fw, 8, 26, 32, 31);
        fill(five, fw, 27, 26, 32, 56);
        fill(five, fw, 8, 51, 32, 56);
        RingDetector.Stats f = RingDetector.detect(five, fw, fh);
        check("合成 5（无环数字）：深层膨胀后仍为 0 环", f.holes == 0, "holes=" + f.holes);

        // 5) 合成 8：双环照旧（深层兜底只在 0 环时触发，不会给 8 添乱）
        int ew = 40, eh = 70;
        boolean[] eight = ring(ew, eh, 20, 19, 14, 15, 4, 0, 0, 0);
        boolean[] lower = ring(ew, eh, 20, 47, 15, 16, 4, 0, 0, 0);
        for (int i = 0; i < eight.length; i++) eight[i] |= lower[i];
        RingDetector.Stats e = RingDetector.detect(eight, ew, eh);
        check("合成 8：双环 → 2 环", e.holes == 2, "holes=" + e.holes);

        System.out.println("\\n" + pass + "/" + (pass + fail) + " passed");
        if (fail > 0) System.exit(1);
    }
}
`;

console.log('\n========== v209-open-ring-trend.test.js ==========');
fs.mkdirSync(OUT, { recursive: true });
const detectorSrc = path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/RingDetector.java');
fs.copyFileSync(detectorSrc, path.join(OUT, 'RingDetector.java'));
fs.writeFileSync(path.join(OUT, 'RingHarness.java'), HARNESS, 'utf8');

const fixture = path.join(ROOT, 'tests/fixtures/v209-red-nine-mask.png');
assert.ok(fs.existsSync(fixture), '缺少实拍掩码夹具 tests/fixtures/v209-red-nine-mask.png');

const c = spawnSync(javac, ['-encoding', 'UTF-8', '-d', OUT,
  path.join(OUT, 'RingDetector.java'), path.join(OUT, 'RingHarness.java')], { encoding: 'utf8' });
if (c.status !== 0) {
  console.error('javac 失败:', c.stderr);
  process.exit(1);
}
const r = spawnSync(java, ['-Dsun.stdout.encoding=UTF-8', '-Dfile.encoding=UTF-8',
  '-cp', OUT, 'com.example.datamonitor.RingHarness', fixture], { encoding: 'utf8' });
process.stdout.write(r.stdout || '');
if (r.stderr) process.stderr.write(r.stderr);
assert.strictEqual(r.status, 0, 'RingDetector 回归用例未全部通过');

/* ---------------- 二、静态：GlyphShape 走 RingDetector / 浮窗布局 ---------------- */

const glyph = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/GlyphShape.java'), 'utf8');
const overlay = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/PredictOverlay.java'), 'utf8');
const detector = fs.readFileSync(detectorSrc, 'utf8');

check('GlyphShape 的孔洞检测改走 RingDetector.detect（不再只试原图 + 膨胀 1px）', () => {
  assert.ok(/RingDetector\.Stats use = RingDetector\.detect\(g\.mask, bw, bh\);/.test(glyph), '未调用 RingDetector.detect');
  assert.ok(!/private static HoleStats holeStats\(/.test(glyph), '旧 holeStats 未删除');
  assert.ok(!/private static boolean\[\] dilate\(/.test(glyph), '旧 dilate 未删除');
});

check('RingDetector 的兜底策略：只认 ≥10% 的大孔，最多膨胀到 3px', () => {
  assert.ok(/DEEP_HOLE_RATIO = 0\.10/.test(detector), '缺 DEEP_HOLE_RATIO=0.10');
  assert.ok(/DEEP_MAX_STEP = 3/.test(detector), '缺 DEEP_MAX_STEP=3');
  assert.ok(/if \(use\.holes > 0\) return use;/.test(detector), '常规两级有环时不得进入深层膨胀');
});

check('悬浮窗趋势图放大：宽度由 160dp 提到 200dp 起（v2.10 已再放大到 240dp），仍固定 16 列 × 6 行', () => {
  const m = overlay.match(/private static final int TREND_W_DP = (\d+);/);
  assert.ok(m, '缺 TREND_W_DP 常量');
  assert.ok(Number(m[1]) >= 200, '趋势图宽度不该小于 200dp（v2.09 基线），当前 ' + m[1]);
  assert.ok(/new LinearLayout\.LayoutParams\(dp\(TREND_W_DP\),/.test(overlay), '趋势图未用 TREND_W_DP 定宽');
  assert.ok(/MAX_COLS = 16;/.test(overlay) && /MAX_ROWS = 6;/.test(overlay), '网格规格被改动');
});

check('关闭叉贴悬浮窗右上角（RelativeLayout ALIGN_PARENT_RIGHT + TOP，标题在它左侧）', () => {
  assert.ok(/root = new RelativeLayout\(ctx\);/.test(overlay), '根容器不是 RelativeLayout（WRAP_CONTENT 窗口里 LinearLayout 拿不到右边界）');
  assert.ok(/clp\.addRule\(RelativeLayout\.ALIGN_PARENT_TOP\);/.test(overlay)
    && /clp\.addRule\(RelativeLayout\.ALIGN_PARENT_RIGHT\);/.test(overlay), '叉未贴父容器右上角');
  assert.ok(/close\.setId\(ID_CLOSE\);/.test(overlay) && /root\.addView\(close, clp\);/.test(overlay), '叉未加入根容器');
  assert.ok(/tlp\.addRule\(RelativeLayout\.LEFT_OF, ID_CLOSE\);/.test(overlay), '标题未锚定到叉的左侧');
  assert.ok(/rlp\.addRule\(RelativeLayout\.BELOW, ID_TITLE\);/.test(overlay), '内容行未排在顶行之下');
  assert.ok(!/col\.addView\(head\)/.test(overlay) && !/head\.addView\(close\)/.test(overlay),
    '叉不应再夹在左侧文字列里（那会在窗口中部）');
});

check('内容列只放主文字 + 命中记录，趋势图仍与内容列横排', () => {
  assert.ok(/col\.addView\(mainView\);/.test(overlay) && /col\.addView\(lastView\);/.test(overlay), '内容列结构异常');
  // v2.10 起横排行改名为 contentRow（便于按命中记录行数切换底部对齐），结构不变
  assert.ok(/contentRow\.addView\(col,/.test(overlay) && /contentRow\.addView\(trendView, trlp\);/.test(overlay), '横排行结构异常');
  assert.ok(/root\.addView\(row, rlp\);/.test(overlay), '内容行未加入根容器');
});

const pass = results.filter(x => x.ok).length;
console.log(`\n===== 静态 ${pass}/${results.length} PASS =====`);
if (pass !== results.length) process.exit(1);
