package com.example.datamonitor;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.os.Bundle;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * 系统级选区界面。
 *
 * 显示由 MediaProjection 抓取的「当前整屏真实画面」Bitmap，用户在其上拖出矩形：
 *   蓝框 = 蓝色数字，红框 = 红色数字，期号框（可选）= 屏幕上可见的期号文字，
 *   倒计时框（可选）= 屏幕上可见的倒计时数字。
 * 点确认后返回归一化坐标："x,y,w,h;x,y,w,h"（蓝;红）；启用期号框时追加第三段，
 * 启用倒计时框时追加第四段；只框倒计时不框期号时第三段留空（"蓝;红;;倒计时"）。
 * 旧的两段协议保持兼容：未框期号/倒计时时不输出额外段。
 */
public class RegionSelectActivity extends Activity {

    public static final String EXTRA_FRAME_PATH = "framePath";
    public static final String EXTRA_RESULT_RECT = "rect"; // "x,y,w,h;x,y,w,h[;期号][;倒计时]"
    public static final String EXTRA_INITIAL_RECT = "initialRect"; // 上次选区，作为默认两个框

    private static final int BLUE = 0;
    private static final int RED = 1;
    private static final int ISSUE = 2;
    private static final int COUNTDOWN = 3;

    private Bitmap frameBitmap;
    private SelectionView selectionView;
    private TextView hint;
    private String initialRect;
    private boolean loadedFromMemory;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
        // 选区过程中别熄屏（拖框时手指悬停容易触发休眠）
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        String path = getIntent().getStringExtra(EXTRA_FRAME_PATH);
        initialRect = getIntent().getStringExtra(EXTRA_INITIAL_RECT);
        frameBitmap = decodeFrame(path);
        if (frameBitmap == null) {
            setResult(RESULT_CANCELED);
            finish();
            return;
        }

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        ImageView frameView = new ImageView(this);
        frameView.setScaleType(ImageView.ScaleType.FIT_CENTER);
        frameView.setImageBitmap(frameBitmap);
        root.addView(frameView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        selectionView = new SelectionView(this);
        root.addView(selectionView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        // 底部操作区：提示文字放在按钮栏上方，避免顶部提示挡住期号框/选区
        LinearLayout bottom = new LinearLayout(this);
        bottom.setOrientation(LinearLayout.VERTICAL);
        bottom.setGravity(Gravity.CENTER_HORIZONTAL);

        hint = new TextView(this);
        hint.setTextColor(Color.WHITE);
        hint.setTextSize(12);
        hint.setGravity(Gravity.CENTER);
        hint.setBackgroundColor(Color.parseColor("#D9111827"));
        hint.setPadding(18, 10, 18, 10);
        bottom.addView(hint, new LinearLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT));

        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.VERTICAL);
        bar.setBackgroundColor(Color.parseColor("#111827"));
        bar.setPadding(12, 12, 12, 16);

        LinearLayout row1 = new LinearLayout(this);
        row1.setOrientation(LinearLayout.HORIZONTAL);
        row1.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout row2 = new LinearLayout(this);
        row2.setOrientation(LinearLayout.HORIZONTAL);
        row2.setGravity(Gravity.CENTER_VERTICAL);
        row2.setPadding(0, 6, 0, 0);

        Button cancel = button("取消", Color.parseColor("#374151"));
        Button pickBlue = button("蓝框", Color.parseColor("#1D4ED8"));
        Button pickRed = button("红框", Color.parseColor("#B91C1C"));
        Button pickIssue = button("期号框", Color.parseColor("#B45309"));
        Button pickCountdown = button("倒计时框", Color.parseColor("#0E7490"));
        Button confirm = button("确认选区", Color.parseColor("#2F7EF7"));

        row1.addView(cancel, new LinearLayout.LayoutParams(0,
                ViewGroup.LayoutParams.WRAP_CONTENT, 0.9f));
        row1.addView(pickBlue, new LinearLayout.LayoutParams(0,
                ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        row1.addView(pickRed, new LinearLayout.LayoutParams(0,
                ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        row1.addView(confirm, new LinearLayout.LayoutParams(0,
                ViewGroup.LayoutParams.WRAP_CONTENT, 1.35f));
        row2.addView(pickIssue, new LinearLayout.LayoutParams(0,
                ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        row2.addView(pickCountdown, new LinearLayout.LayoutParams(0,
                ViewGroup.LayoutParams.WRAP_CONTENT, 1.2f));

        cancel.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { setResult(RESULT_CANCELED); finish(); }
        });
        pickBlue.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { selectionView.setActive(BLUE); }
        });
        pickRed.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { selectionView.setActive(RED); }
        });
        pickIssue.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { selectionView.setActive(ISSUE); }
        });
        pickCountdown.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { selectionView.setActive(COUNTDOWN); }
        });
        confirm.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { confirm(); }
        });

        bar.addView(row1, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        bar.addView(row2, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        bottom.addView(bar, new LinearLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT));
        root.addView(bottom, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM));
        setContentView(root);
        updateHint();
    }

    private Button button(String text, int bg) {
        Button b = new Button(this);
        b.setText(text);
        b.setTextSize(13f);
        b.setBackgroundColor(bg);
        b.setTextColor(Color.WHITE);
        b.setPadding(4, 8, 4, 8);
        return b;
    }

    private void updateHint() {
        if (hint == null || selectionView == null) return;
        String active = selectionView.active == BLUE ? "蓝（左）"
                : (selectionView.active == RED ? "红（右）"
                : (selectionView.active == ISSUE ? "期号（可选）" : "倒计时（可选）"));
        String first = loadedFromMemory
                ? "已载入上次选区，直接确认即可；位置偏了拖动框微调\n"
                : "";
        hint.setText(first + "正在编辑：" + active + " · 在空白处拖拽可重画该框，点框内可移动、拖四角可缩放\n"
                + "蓝框/红框识别两个数字；期号框框住期号文字（如「第 1203 期」）；"
                + "倒计时框框住开奖前的倒计时数字（如「08」），读秒结束后才开始抓期号与红蓝，"
                + "识别不出则每 2 秒重试，识别出来后重新读倒计时；再点一次对应按钮可取消该可选框");
    }

    private Bitmap decodeFrame(String path) {
        if (path == null) return null;
        try {
            BitmapFactory.Options o = new BitmapFactory.Options();
            o.inPreferredConfig = Bitmap.Config.ARGB_8888;
            return BitmapFactory.decodeFile(path, o);
        } catch (Throwable t) {
            return null;
        }
    }

    /** 覆盖层：多选区暗化 + 可拖拽方框 + 四角控制点（蓝 / 红 / 可选期号 / 可选倒计时） */
    private class SelectionView extends View {
        private final Paint dim = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint bluePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint redPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint issuePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint cdPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint corner = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint label = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF imgRect = new RectF();
        private final RectF[] sel = new RectF[]{new RectF(), new RectF(), new RectF(), new RectF()};
        private RectF downSel;
        private int active = BLUE;
        private int mode = 0; // 0 none 1 move 2 lt 3 rt 4 lb 5 rb
        private float downX, downY;
        private static final float HANDLE = 44f;

        SelectionView(Activity a) {
            super(a);
            dim.setColor(Color.parseColor("#B3000000"));
            dim.setStyle(Paint.Style.FILL);
            bluePaint.setStyle(Paint.Style.STROKE);
            bluePaint.setColor(Color.parseColor("#5AA0FF"));
            redPaint.setStyle(Paint.Style.STROKE);
            redPaint.setColor(Color.parseColor("#FF6B6B"));
            issuePaint.setStyle(Paint.Style.STROKE);
            issuePaint.setColor(Color.parseColor("#FBBF24"));
            cdPaint.setStyle(Paint.Style.STROKE);
            cdPaint.setColor(Color.parseColor("#22D3EE"));
            corner.setStyle(Paint.Style.FILL);
            corner.setColor(Color.WHITE);
            label.setColor(Color.WHITE);
            label.setTextSize(30f);
        }

        boolean hasIssueBox() { return !sel[ISSUE].isEmpty(); }
        boolean hasCountdownBox() { return !sel[COUNTDOWN].isEmpty(); }

        void setActive(int v) {
            // 再点一次可选框按钮且框已存在 → 取消该选区
            if ((v == ISSUE || v == COUNTDOWN) && active == v && !sel[v].isEmpty()) {
                sel[v].setEmpty();
                active = BLUE;
                updateHint();
                invalidate();
                return;
            }
            active = v;
            if (v == ISSUE && sel[ISSUE].isEmpty()) {
                // 默认摆一个顶部居中的小框，用户拖动/缩放对准期号文字即可
                float w = imgRect.width() * 0.34f;
                float h = Math.max(48f, imgRect.height() * 0.045f);
                float cx = imgRect.centerX();
                float top = imgRect.top + imgRect.height() * 0.08f;
                sel[ISSUE].set(cx - w / 2f, top, cx + w / 2f, top + h);
                clamp(sel[ISSUE]);
            }
            if (v == COUNTDOWN && sel[COUNTDOWN].isEmpty()) {
                // 默认摆一个右上角的小框，用户拖动/缩放对准倒计时数字即可
                float w = imgRect.width() * 0.18f;
                float h = Math.max(48f, imgRect.height() * 0.055f);
                float right = imgRect.right - imgRect.width() * 0.05f;
                float top = imgRect.top + imgRect.height() * 0.08f;
                sel[COUNTDOWN].set(right - w, top, right, top + h);
                clamp(sel[COUNTDOWN]);
            }
            updateHint();
            invalidate();
        }

        @Override
        protected void onLayout(boolean c, int l, int t, int r, int b) {
            super.onLayout(c, l, t, r, b);
            if (frameBitmap == null) return;
            float vw = getWidth(), vh = getHeight();
            float scale = Math.min(vw / (float) frameBitmap.getWidth(), vh / (float) frameBitmap.getHeight());
            float w = frameBitmap.getWidth() * scale, h = frameBitmap.getHeight() * scale;
            imgRect.set((vw - w) / 2f, (vh - h) / 2f, (vw + w) / 2f, (vh + h) / 2f);
            // 优先把框摆在上次确认过的坐标上，直接按「确认」就能沿用
            if (sel[BLUE].isEmpty() && loadInitialRect(initialRect)) {
                loadedFromMemory = true;
                updateHint();
                invalidate();
            }
            if (sel[BLUE].isEmpty()) {
                // 没有记忆：给左右两个默认框，用户直接拖到数字上即可，不必从零画起
                float y0 = imgRect.top + imgRect.height() * 0.34f;
                float y1 = imgRect.top + imgRect.height() * 0.56f;
                float third = imgRect.width() / 3f;
                sel[BLUE].set(imgRect.left + third * 0.35f, y0,
                        imgRect.left + third * 1.25f, y1);
                sel[RED].set(imgRect.left + third * 1.75f, y0,
                        imgRect.left + third * 2.65f, y1);
                clamp(sel[BLUE]);
                clamp(sel[RED]);
            }
        }

        @Override
        protected void onDraw(Canvas c) {
            super.onDraw(c);
            // 用 EVEN_ODD 路径一次挖出所有选区，避免多框时遮罩互相覆盖
            Path p = new Path();
            p.addRect(imgRect, Path.Direction.CW);
            p.addRect(sel[BLUE], Path.Direction.CW);
            p.addRect(sel[RED], Path.Direction.CW);
            if (hasIssueBox()) p.addRect(sel[ISSUE], Path.Direction.CW);
            if (hasCountdownBox()) p.addRect(sel[COUNTDOWN], Path.Direction.CW);
            p.setFillType(Path.FillType.EVEN_ODD);
            c.drawPath(p, dim);

            drawBox(c, sel[BLUE], bluePaint, "蓝");
            drawBox(c, sel[RED], redPaint, "红");
            if (hasIssueBox()) drawBox(c, sel[ISSUE], issuePaint, "期号");
            if (hasCountdownBox()) drawBox(c, sel[COUNTDOWN], cdPaint, "倒计时");
        }

        private void drawBox(Canvas c, RectF r, Paint paint, String name) {
            boolean isActive = (active == BLUE && paint == bluePaint)
                    || (active == RED && paint == redPaint)
                    || (active == ISSUE && paint == issuePaint)
                    || (active == COUNTDOWN && paint == cdPaint);
            paint.setStrokeWidth(isActive ? 8f : 4f);
            c.drawRect(r, paint);
            float hw = HANDLE / 2f;
            c.drawRect(r.left - hw, r.top - hw, r.left + hw, r.top + hw, corner);
            c.drawRect(r.right - hw, r.top - hw, r.right + hw, r.top + hw, corner);
            c.drawRect(r.left - hw, r.bottom - hw, r.left + hw, r.bottom + hw, corner);
            c.drawRect(r.right - hw, r.bottom - hw, r.right + hw, r.bottom + hw, corner);
            c.drawText(name + " " + Math.round(r.width()) + "×" + Math.round(r.height()),
                    r.left, r.top - 16, label);
        }

        private int hit(float x, float y) {
            // 先判当前编辑框，多框重叠时才不会被别的抢走
            int[] order = active == BLUE ? new int[]{BLUE, RED, ISSUE, COUNTDOWN}
                    : (active == RED ? new int[]{RED, BLUE, ISSUE, COUNTDOWN}
                    : (active == ISSUE ? new int[]{ISSUE, COUNTDOWN, BLUE, RED}
                    : new int[]{COUNTDOWN, ISSUE, BLUE, RED}));
            for (int i : order) {
                RectF r = sel[i];
                if (r.isEmpty()) continue;
                if (Math.abs(x - r.left) <= HANDLE && Math.abs(y - r.top) <= HANDLE) return i * 10 + 2;
                if (Math.abs(x - r.right) <= HANDLE && Math.abs(y - r.top) <= HANDLE) return i * 10 + 3;
                if (Math.abs(x - r.left) <= HANDLE && Math.abs(y - r.bottom) <= HANDLE) return i * 10 + 4;
                if (Math.abs(x - r.right) <= HANDLE && Math.abs(y - r.bottom) <= HANDLE) return i * 10 + 5;
                if (r.contains(x, y)) return i * 10 + 1;
            }
            return 0;
        }

        @Override
        public boolean onTouchEvent(MotionEvent e) {
            float x = e.getX(), y = e.getY();
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    int h = hit(x, y);
                    if (h == 0) {
                        // 空白处：重画当前编辑的框
                        mode = 5;
                        sel[active].set(x, y, x + 1, y + 1);
                    } else {
                        active = h / 10;
                        mode = h % 10;
                        updateHint();
                    }
                    downX = x;
                    downY = y;
                    downSel = new RectF(sel[active]);
                    invalidate();
                    break;
                case MotionEvent.ACTION_MOVE:
                    float dx = x - downX, dy = y - downY;
                    RectF r = sel[active];
                    if (mode == 1) r.set(downSel.left + dx, downSel.top + dy, downSel.right + dx, downSel.bottom + dy);
                    else if (mode == 2) { r.left = Math.min(x, downSel.right - 24); r.top = Math.min(y, downSel.bottom - 24); }
                    else if (mode == 3) { r.right = Math.max(x, downSel.left + 24); r.top = Math.min(y, downSel.bottom - 24); }
                    else if (mode == 4) { r.left = Math.min(x, downSel.right - 24); r.bottom = Math.max(y, downSel.top + 24); }
                    else if (mode == 5) { r.right = Math.max(x, downSel.left + 24); r.bottom = Math.max(y, downSel.top + 24); }
                    clamp(r);
                    invalidate();
                    break;
                case MotionEvent.ACTION_UP:
                    mode = 0;
                    invalidate();
                    break;
            }
            return true;
        }

        /** 把 "蓝;红[;期号][;倒计时]" 的归一化坐标还原成屏幕上的框（空段表示该可选框未启用） */
        private boolean loadInitialRect(String s) {
            if (s == null || s.isEmpty()) return false;
            try {
                String[] parts = s.split(";", -1);
                if (parts.length < 2) return false;
                int n = Math.min(parts.length, 4);
                RectF[] boxes = new RectF[n];
                for (int i = 0; i < n; i++) {
                    if (i >= 2 && parts[i].trim().isEmpty()) continue;
                    String[] a = parts[i].split(",");
                    if (a.length < 4) {
                        if (i >= 2) continue;   // 可选段坏了不影响蓝红
                        return false;
                    }
                    float x = Float.parseFloat(a[0]);
                    float y = Float.parseFloat(a[1]);
                    float w = Float.parseFloat(a[2]);
                    float h = Float.parseFloat(a[3]);
                    if (Float.isNaN(x) || Float.isNaN(y) || Float.isNaN(w) || Float.isNaN(h)
                            || Float.isInfinite(x) || Float.isInfinite(y)
                            || Float.isInfinite(w) || Float.isInfinite(h)
                            || w <= 0 || h <= 0) {
                        if (i >= 2) continue;
                        return false;
                    }
                    boxes[i] = new RectF(
                            imgRect.left + x * imgRect.width(),
                            imgRect.top + y * imgRect.height(),
                            imgRect.left + (x + w) * imgRect.width(),
                            imgRect.top + (y + h) * imgRect.height());
                    clamp(boxes[i]);
                }
                sel[BLUE].set(boxes[0]);
                sel[RED].set(boxes[1]);
                sel[ISSUE].set(boxes.length > 2 && boxes[2] != null ? boxes[2] : new RectF());
                sel[COUNTDOWN].set(boxes.length > 3 && boxes[3] != null ? boxes[3] : new RectF());
                return true;
            } catch (Throwable t) {
                return false;
            }
        }

        private void clamp(RectF r) {
            r.left = Math.max(imgRect.left, Math.min(r.left, imgRect.right - 24));
            r.right = Math.max(imgRect.left + 24, Math.min(r.right, imgRect.right));
            r.top = Math.max(imgRect.top, Math.min(r.top, imgRect.bottom - 24));
            r.bottom = Math.max(imgRect.top + 24, Math.min(r.bottom, imgRect.bottom));
        }

        String normalized() {
            String base = norm(sel[BLUE]) + ";" + norm(sel[RED]);
            String issue = (hasIssueBox() && sel[ISSUE].width() > 4 && sel[ISSUE].height() > 4)
                    ? norm(sel[ISSUE]) : "";
            String cd = (hasCountdownBox() && sel[COUNTDOWN].width() > 4 && sel[COUNTDOWN].height() > 4)
                    ? norm(sel[COUNTDOWN]) : "";
            if (issue.isEmpty() && cd.isEmpty()) return base;
            if (cd.isEmpty()) return base + ";" + issue;
            return base + ";" + issue + ";" + cd;
        }

        private String norm(RectF r) {
            float scale = Math.min(getWidth() / (float) frameBitmap.getWidth(), getHeight() / (float) frameBitmap.getHeight());
            float w = frameBitmap.getWidth() * scale, h = frameBitmap.getHeight() * scale;
            float ox = (getWidth() - w) / 2f, oy = (getHeight() - h) / 2f;
            return String.format("%.4f,%.4f,%.4f,%.4f",
                    (r.left - ox) / w, (r.top - oy) / h, r.width() / w, r.height() / h);
        }
    }

    private void confirm() {
        Intent data = new Intent();
        data.putExtra(EXTRA_RESULT_RECT, selectionView.normalized());
        setResult(RESULT_OK, data);
        finish();
    }

    @Override
    public void onBackPressed() {
        setResult(RESULT_CANCELED);
        finish();
    }
}
