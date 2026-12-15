package com.example.datamonitor;

import static org.junit.Assert.*;

import org.junit.Test;

import java.lang.reflect.Method;

/**
 * 验证「蓝 0 偶发识别成 9」修复后的结构判定逻辑。
 * 直接构造 Glyph 特征调用 private classify()，不依赖真实 Bitmap / ML Kit。
 */
public class GlyphShapeLogicTest {

    private static GlyphShape.Glyph glyph(int holes, double ratio, double cx, double cy,
                                          double fill, int matchDigit, float score,
                                          float margin, int matchSecond) {
        GlyphShape.Glyph g = new GlyphShape.Glyph();
        g.holes = holes;
        g.holeRatio = ratio;
        g.holeCx = cx;
        g.holeCy = cy;
        g.fill = fill;
        g.matchDigit = matchDigit;
        g.matchScore = score;
        g.matchMargin = margin;
        g.matchSecond = matchSecond;
        return g;
    }

    private static void classify(GlyphShape.Glyph g) throws Exception {
        Method m = GlyphShape.class.getDeclaredMethod("classify", GlyphShape.Glyph.class);
        m.setAccessible(true);
        m.invoke(null, g);
    }

    /** 核心回归：0 的环被裁得稍偏上（cy=0.40）、模板却说 9 —— 必须判 0 */
    @Test
    public void zeroWithSlightlyHighRingStaysZero() throws Exception {
        GlyphShape.Glyph g = glyph(1, 0.24, 0.50, 0.40, 0.45, 9, 0.75f, 0.12f, 3);
        classify(g);
        assertEquals("居中大环应优先判 0，不能被模板拉成 9", 0, g.digit);
        assertTrue("置信度应足够高以否决 OCR", g.confidence >= 80);
    }

    /** 真 9：环偏上且较小，即使模板说 9 也要保持 9（不能被纠成 0） */
    @Test
    public void realNineStaysNine() throws Exception {
        GlyphShape.Glyph g = glyph(1, 0.175, 0.50, 0.33, 0.42, 9, 0.80f, 0.13f, 6);
        classify(g);
        assertEquals("真 9 应保持 9", 9, g.digit);
    }

    /** 真 6：环偏下，模板说 6 → 6 */
    @Test
    public void realSixStaysSix() throws Exception {
        GlyphShape.Glyph g = glyph(1, 0.19, 0.50, 0.70, 0.44, 6, 0.78f, 0.11f, 9);
        classify(g);
        assertEquals("真 6 应保持 6", 6, g.digit);
    }

    /** 模板说 9 但环在正中（不是偏上）：不该被模板拉成 9，也不该硬判 0（环不够大） */
    @Test
    public void templateNineWithCenteredSmallRingIsNotForced() throws Exception {
        GlyphShape.Glyph g = glyph(1, 0.15, 0.50, 0.50, 0.42, 9, 0.75f, 0.12f, 3);
        classify(g);
        assertNotEquals("环居中且小、模板说 9 时不应硬判 9", 9, g.digit);
    }

    /** 8：两个环仍判 8，不受新逻辑影响 */
    @Test
    public void doubleRingStillEight() throws Exception {
        GlyphShape.Glyph g = glyph(2, 0.12, 0.50, 0.50, 0.50, 3, 0.60f, 0.02f, 8);
        classify(g);
        assertEquals(8, g.digit);
    }

    // ---------- 6/9 环位硬裁决（修「真 6 被 OCR/模板读成 9」）----------

    /** 真 6：环在下半(cy=0.70)，即使模板/OCR 说 9，环位硬裁决必须是 6 */
    @Test
    public void realSixRingBottomVerdictSix() {
        GlyphShape.Glyph g = glyph(1, 0.19, 0.50, 0.70, 0.44, 9, 0.82f, 0.30f, 6);
        assertEquals("环在下半应硬判 6，不能被模板 9 翻走", 6, GlyphShape.ringVerdict69(g));
    }

    /** 真 9：环在上半(cy=0.33)，即使模板/OCR 说 6，环位硬裁决必须是 9 */
    @Test
    public void realNineRingTopVerdictNine() {
        GlyphShape.Glyph g = glyph(1, 0.175, 0.50, 0.33, 0.42, 6, 0.82f, 0.30f, 9);
        assertEquals("环在上半应硬判 9，不能被模板 6 翻走", 9, GlyphShape.ringVerdict69(g));
    }

    /** 环偏下但没到阈值(cy=0.55)：不给硬裁决，交回投票（避免误伤环偏低的 9） */
    @Test
    public void midRingGivesNoVerdict() {
        GlyphShape.Glyph g = glyph(1, 0.19, 0.50, 0.55, 0.44, 9, 0.82f, 0.30f, 6);
        assertEquals(-1, GlyphShape.ringVerdict69(g));
    }

    /** 居中大环(cy=0.50, ratio=0.24)是 0，不能被环位裁决成 6/9 */
    @Test
    public void centeredBigRingGivesNoVerdict() {
        GlyphShape.Glyph g = glyph(1, 0.24, 0.50, 0.50, 0.45, 9, 0.75f, 0.12f, 3);
        assertEquals(-1, GlyphShape.ringVerdict69(g));
    }

    /** 没有环 / 假光晕环(ratio<0.10)：证据不足，不给硬裁决 */
    @Test
    public void noRingOrFakeHaloGivesNoVerdict() {
        assertEquals(-1, GlyphShape.ringVerdict69(glyph(0, 0.30, 0.50, 0.70, 0.44, 9, 0.80f, 0.20f, 6)));
        assertEquals(-1, GlyphShape.ringVerdict69(glyph(1, 0.05, 0.50, 0.70, 0.15, 9, 0.80f, 0.20f, 6)));
    }
}
