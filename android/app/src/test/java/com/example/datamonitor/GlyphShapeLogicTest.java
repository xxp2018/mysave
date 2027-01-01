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

    // ---------- 「蓝 9 被识别成 6」修复：多证据加权投票 ----------

    /** 构造带完整几何证据的字形 */
    private static GlyphShape.Glyph rich(int holes, double ratio, double cyBox, double fill,
                                         int above, int below, double topW, double botW,
                                         int matchDigit, int w, int h) {
        GlyphShape.Glyph g = new GlyphShape.Glyph();
        g.holes = holes;
        g.holeRatio = ratio;
        g.holeCx = 0.5;
        g.holeCy = cyBox;
        g.holeCyBox = cyBox;      // 外接框中心（新证据）
        g.fill = fill;
        g.massAbove = above;
        g.massBelow = below;
        g.topBandW = topW;
        g.botBandW = botW;
        g.matchDigit = matchDigit;
        g.matchScore = 0.60f;
        g.matchMargin = 0.05f;
        g.w = w;
        g.h = h;
        return g;
    }

    /** 核心回归：真 9 的环偏上 —— 三份证据全部指向 9，不能被翻成 6 */
    @Test
    public void realNineAllEvidenceAgrees() {
        GlyphShape.Glyph g = rich(1, 0.21, 0.31, 0.45, 78, 291, 0.90, 0.87, 9, 34, 46);
        assertEquals("环在上半 + 尾巴在下 = 9", 9, GlyphShape.ringVerdict69(g));
        assertTrue("证据充分，可推翻 OCR", GlyphShape.verdictStrength69(g, 9) >= 2);
    }

    /** 真 6：环偏下、上方墨多 —— 判 6 */
    @Test
    public void realSixAllEvidenceAgrees() {
        GlyphShape.Glyph g = rich(1, 0.21, 0.68, 0.45, 295, 80, 0.84, 0.84, 6, 34, 46);
        assertEquals("环在下半 + 提笔在上 = 6", 6, GlyphShape.ringVerdict69(g));
        assertTrue(GlyphShape.verdictStrength69(g, 6) >= 2);
    }

    /**
     * 旧规则的典型翻车场景：孔洞质心被环内像素带偏到 0.62（旧规则会硬判 6），
     * 但「外接框中心」仍在 0.32、环外尾巴仍在下 → 必须判 9。
     * 这正是「蓝 9 有概率识别成 6」的机制。
     */
    @Test
    public void nineWithBiasedCentroidStillNine() {
        GlyphShape.Glyph g = rich(1, 0.20, 0.32, 0.45, 70, 260, 0.90, 0.86, 9, 34, 46);
        g.holeCy = 0.62;   // 质心（旧证据）被带偏到下半
        g.holeCyBox = 0.32; // 外接框中心仍在上半
        assertEquals("质心被带偏时，外接框中心 + 环外笔画量应把 9 救回来", 9, GlyphShape.ringVerdict69(g));
    }

    /** 给 rich() 出来的字形补上 9/6 两张模板的相似度（其他数字 0.30 左右） */
    private static void setPer(GlyphShape.Glyph g, float p6, float p9) {
        g.per = new float[]{0.30f, 0.28f, 0.35f, 0.33f, 0.40f, 0.31f, p6, 0.30f, 0.45f, p9};
    }

    /** 模板证据 D 单独定案：几何全弃权（环居中、无环外墨、横带一样宽），模板明确 9 → 9 */
    @Test
    public void templatePrefAloneDecidesNine() {
        GlyphShape.Glyph g = rich(1, 0.19, 0.50, 0.44, 0, 0, 0, 0, 9, 34, 46);
        setPer(g, 0.58f, 0.82f);
        g.matchScore = 0.82f;
        g.matchMargin = 0.24f;
        assertEquals("几何弃权时模板 9 明显高于 6（0.82 vs 0.58）应判 9", 9, GlyphShape.ringVerdict69(g));
        assertTrue(GlyphShape.verdictStrength69(g, 9) >= 2);
    }

    /** A 错投 6（环心被带偏到下半），B 指 9 + 模板 9 → 9 以 4:2 胜出 */
    @Test
    public void templatePrefRescuesNineWhenOneGeometryVoteWrong() {
        GlyphShape.Glyph g = rich(1, 0.20, 0.63, 0.45, 70, 260, 0.90, 0.86, 9, 34, 46);
        setPer(g, 0.60f, 0.80f);
        g.matchScore = 0.80f;
        g.matchMargin = 0.20f;
        assertEquals("单项几何证据错投 6 不应翻掉真 9", 9, GlyphShape.ringVerdict69(g));
    }

    /** A 错投 6 且 B/C 无意见：D 给 9 后 2:2 打平 → 弃权（交给模板兜底，不在环位裁决里硬翻成 6） */
    @Test
    public void templatePrefTiesWrongGeometryAndAbstains() {
        GlyphShape.Glyph g = rich(1, 0.19, 0.63, 0.44, 0, 0, 0, 0, 9, 34, 46);
        setPer(g, 0.60f, 0.80f);
        g.matchScore = 0.80f;
        g.matchMargin = 0.20f;
        assertEquals("2:2 打平应弃权，不得硬判 6", -1, GlyphShape.ringVerdict69(g));
        assertEquals(0, GlyphShape.verdictStrength69(g, 6));
    }

    /** 模板相似度太低（<0.55）或 9/6 太接近（差 <0.07）：D 不投票，维持原行为 */
    @Test
    public void weakTemplatePrefDoesNotVote() {
        GlyphShape.Glyph g = rich(1, 0.19, 0.50, 0.44, 0, 0, 0, 0, 9, 34, 46);
        setPer(g, 0.50f, 0.52f);
        assertEquals("模板相似度不足时不投票", -1, GlyphShape.ringVerdict69(g));
        GlyphShape.Glyph h = rich(1, 0.19, 0.50, 0.44, 0, 0, 0, 0, 9, 34, 46);
        setPer(h, 0.66f, 0.70f);
        assertEquals("9/6 模板太接近时不投票", -1, GlyphShape.ringVerdict69(h));
    }

    /** 模板说 9 但几何强指 6（环在下 + 上方墨多）：模板不得单独翻盘 */
    @Test
    public void templatePrefCannotOverrideClearGeometry() {
        GlyphShape.Glyph g = rich(1, 0.20, 0.68, 0.45, 290, 80, 0.85, 0.88, 6, 34, 46);
        setPer(g, 0.80f, 0.60f);
        assertEquals("几何强指 6 时应保持 6", 6, GlyphShape.ringVerdict69(g));
    }

    /** 只有横带证据（A、B 都给不出意见）：权重不够，必须弃权而不是硬猜 */
    @Test
    public void weakEvidenceAloneAbstains() {
        GlyphShape.Glyph g = rich(1, 0.15, 0.50, 0.45, 0, 0, 0.95, 0.40, 9, 34, 46);
        assertEquals("单靠横带跨度不足以定案", -1, GlyphShape.ringVerdict69(g));
    }

    /** 模板明确指向别的数字 + 证据只有单点：降权后不足以推翻 OCR */
    @Test
    public void looksLikeOtherDigitNeedsCorroboration() {
        // matchDigit=3 且模板很自信（≥0.72）→ A 权重降到 1；B 给不出意见（墨量太少）
        // → 只剩 1 分，达不到 ≥2 的门槛，必须弃权
        GlyphShape.Glyph g = rich(1, 0.15, 0.30, 0.45, 0, 0, 0, 0, 3, 34, 46);
        g.matchScore = 0.80f;
        assertEquals("切到的可能不是数字时，单点证据不得硬翻 OCR", -1, GlyphShape.ringVerdict69(g));
        assertEquals(0, GlyphShape.verdictStrength69(g, 9));
    }

    /** 同一字形下 A、B 互相矛盾（环在上但上方墨多）：票数打平，弃权 */
    @Test
    public void contradictedEvidenceAbstains() {
        GlyphShape.Glyph g = rich(1, 0.20, 0.33, 0.45, 300, 60, 0, 0, 9, 34, 46);
        assertEquals("证据互相矛盾时不得硬判", -1, GlyphShape.ringVerdict69(g));
    }

    /* ---------------- 「蓝 6 被识别成 1」回归 ---------------- */

    /**
     * 核心回归：被裁掉左侧的圆胖字形（环形残片）不得被判成 1。
     *
     * 旧规则只看 aspect ≤ 0.42 且 fill ≥ 0.35 就判 1，6 的环被裁掉一截后正好落进这条规则
     * （实测 Arial Bold 左裁 40~55% 时 aspect≈0.32~0.40、fill≈0.55，稳定判 1）。
     * 现在这条无条件兜底已删除，classify 在无环 + 模板无明确结论时必须不给结论。
     */
    @Test
    public void narrowFatFragmentIsNotOne() {
        // 复刻被裁 6 的实测特征：无环、aspect=0.40、fill=0.55、模板也判不出（matchDigit=-1）
        GlyphShape.Glyph g = new GlyphShape.Glyph();
        g.holes = 0;
        g.fill = 0.55;
        g.w = 21; g.h = 53;
        g.matchDigit = -1;
        g.matchScore = 0f;
        g.matchMargin = 0f;
        g.mask = new boolean[g.w * g.h];
        GlyphShape.classifyForTest(g);
        assertEquals("窄且实的环形残片不得被判成 1", -1, g.digit);
    }

    /** 真正的 1 仍应由模板匹配正常判出，不依赖已删除的兜底 */
    @Test
    public void realOneStillComesFromTemplate() {
        GlyphShape.Glyph g = new GlyphShape.Glyph();
        g.holes = 0;
        g.fill = 0.45;
        g.w = 13; g.h = 35;
        g.matchDigit = 1;
        g.matchScore = 0.90f;
        g.matchMargin = 0.30f;   // 模板明确
        g.mask = new boolean[g.w * g.h];
        GlyphShape.classifyForTest(g);
        assertEquals("模板明确是 1 时照常判 1", 1, g.digit);
    }

    /** 模板很弱（不够 sure）时也不许兜底猜成 1 */
    @Test
    public void weakTemplateDoesNotGuessOne() {
        GlyphShape.Glyph g = new GlyphShape.Glyph();
        g.holes = 0;
        g.fill = 0.40;
        g.w = 15; g.h = 48;
        g.matchDigit = 1;
        g.matchScore = 0.50f;    // 低于 0.58 的 sure 门槛
        g.matchMargin = 0.01f;   // 低于 0.05
        g.mask = new boolean[g.w * g.h];
        GlyphShape.classifyForTest(g);
        assertEquals("模板不够自信时不应给定论", -1, g.digit);
    }
}
