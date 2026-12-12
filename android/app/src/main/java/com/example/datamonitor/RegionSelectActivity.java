package com.example.datamonitor;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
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
 * 显示由 MediaProjection 抓取的「当前整屏真实画面」Bitmap，用户在其上拖拽矩形，
 * 框住另一个 App 中的数字区域，点「确认选区」后返回归一化坐标（0~1）。
 *
 * 截图是在授予 MediaProjection 权限后由原生服务抓取的真实屏幕帧，
 * 因此画面内容就是用户此刻看到的另一 App 界面，而不是本软件内部画面。
 */
public class RegionSelectActivity extends Activity {

    public static final String EXTRA_FRAME_PATH = "framePath";
    public static final String EXTRA_RESULT_RECT = "rect"; // "x,y,w,h" 归一化

    private Bitmap frameBitmap;
    private SelectionView selectionView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);

        String path = getIntent().getStringExtra(EXTRA_FRAME_PATH);
        frameBitmap = decodeFrame(path);
        if (frameBitmap == null) {
            setResult(RESULT_CANCELED);
            finish();
            return;
        }

        // 根布局：帧图 + 选区覆盖层 + 底部操作栏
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

        TextView hint = new TextView(this);
        hint.setText("真实屏幕已暂停在此帧 · 拖拽框住数字区域（可拖四角微调）");
        hint.setTextColor(Color.WHITE);
        hint.setTextSize(13);
        hint.setBackgroundColor(Color.parseColor("#CC111827"));
        hint.setPadding(24, 16, 24, 16);
        FrameLayout.LayoutParams hp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.TOP | Gravity.CENTER_HORIZONTAL);
        hp.topMargin = 48;
        root.addView(hint, hp);

        // 底部操作栏
        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER);
        bar.setBackgroundColor(Color.parseColor("#111827"));
        bar.setPadding(0, 24, 0, 24);
        Button cancel = new Button(this);
        cancel.setText("取消");
        Button confirm = new Button(this);
        confirm.setText("确认选区");
        confirm.setBackgroundColor(Color.parseColor("#2F7EF7"));
        confirm.setTextColor(Color.WHITE);
        LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(0,
                ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        bp.setMargins(24, 0, 24, 0);
        bar.addView(cancel, bp);
        bar.addView(confirm, new LinearLayout.LayoutParams(bp));
        cancel.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { setResult(RESULT_CANCELED); finish(); }
        });
        confirm.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { confirm(); }
        });
        FrameLayout.LayoutParams barp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM);
        root.addView(bar, barp);

        setContentView(root);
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

    /** 覆盖层：暗化遮罩 + 可拖拽选框 + 四角控制点 */
    private class SelectionView extends View {
        private final Paint dim = new Paint();
        private final Paint box = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint corner = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint label = new Paint(Paint.ANTI_ALIAS_FLAG);
        private RectF imgRect = new RectF();
        private RectF sel = new RectF();
        private RectF downSel;
        private int mode = 0; // 0 none 1 move 2 lt 3 rt 4 lb 5 rb
        private float downX, downY;
        private static final float HANDLE = 48f;

        SelectionView(Activity a) {
            super(a);
            dim.setColor(Color.parseColor("#B3000000"));
            box.setStyle(Paint.Style.STROKE);
            box.setStrokeWidth(6f);
            box.setColor(Color.parseColor("#5AA0FF"));
            corner.setStyle(Paint.Style.FILL);
            corner.setColor(Color.WHITE);
            label.setColor(Color.WHITE);
            label.setTextSize(34f);
        }

        @Override
        protected void onLayout(boolean c, int l, int t, int r, int b) {
            super.onLayout(c, l, t, r, b);
            if (frameBitmap == null) return;
            float vw = getWidth(), vh = getHeight();
            float scale = Math.min(vw / (float) frameBitmap.getWidth(), vh / (float) frameBitmap.getHeight());
            float w = frameBitmap.getWidth() * scale, h = frameBitmap.getHeight() * scale;
            imgRect.set((vw - w) / 2f, (vh - h) / 2f, (vw + w) / 2f, (vh + h) / 2f);
            if (sel.isEmpty()) {
                float cx = imgRect.centerX();
                float cy = imgRect.top + imgRect.height() * 0.40f;
                float bw = imgRect.width() * 0.60f;
                float bh = imgRect.height() * 0.18f;
                sel.set(cx - bw / 2f, cy - bh / 2f, cx + bw / 2f, cy + bh / 2f);
            }
        }

        @Override
        protected void onDraw(Canvas c) {
            super.onDraw(c);
            // 四块遮罩，绕开选区
            c.drawRect(imgRect.left, imgRect.top, imgRect.right, sel.top, dim);
            c.drawRect(imgRect.left, sel.bottom, imgRect.right, imgRect.bottom, dim);
            c.drawRect(imgRect.left, sel.top, sel.left, sel.bottom, dim);
            c.drawRect(sel.right, sel.top, imgRect.right, sel.bottom, dim);
            c.drawRect(sel, box);
            float hw = HANDLE / 2f;
            c.drawRect(sel.left - hw, sel.top - hw, sel.left + hw, sel.top + hw, corner);
            c.drawRect(sel.right - hw, sel.top - hw, sel.right + hw, sel.top + hw, corner);
            c.drawRect(sel.left - hw, sel.bottom - hw, sel.left + hw, sel.bottom + hw, corner);
            c.drawRect(sel.right - hw, sel.bottom - hw, sel.right + hw, sel.bottom + hw, corner);
            c.drawText(Math.round(sel.width()) + " × " + Math.round(sel.height()),
                    sel.left, sel.top - 18, label);
        }

        private int hit(float x, float y) {
            if (Math.abs(x - sel.left) <= HANDLE && Math.abs(y - sel.top) <= HANDLE) return 2;
            if (Math.abs(x - sel.right) <= HANDLE && Math.abs(y - sel.top) <= HANDLE) return 3;
            if (Math.abs(x - sel.left) <= HANDLE && Math.abs(y - sel.bottom) <= HANDLE) return 4;
            if (Math.abs(x - sel.right) <= HANDLE && Math.abs(y - sel.bottom) <= HANDLE) return 5;
            if (sel.contains(x, y)) return 1;
            return 0;
        }

        @Override
        public boolean onTouchEvent(MotionEvent e) {
            float x = e.getX(), y = e.getY();
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    mode = hit(x, y);
                    if (mode == 0) { mode = 5; sel.set(x, y, x + 1, y + 1); }
                    downX = x; downY = y;
                    downSel = new RectF(sel);
                    break;
                case MotionEvent.ACTION_MOVE:
                    float dx = x - downX, dy = y - downY;
                    if (mode == 1) sel.set(downSel.left + dx, downSel.top + dy, downSel.right + dx, downSel.bottom + dy);
                    else if (mode == 2) { sel.left = Math.min(x, downSel.right - 24); sel.top = Math.min(y, downSel.bottom - 24); }
                    else if (mode == 3) { sel.right = Math.max(x, downSel.left + 24); sel.top = Math.min(y, downSel.bottom - 24); }
                    else if (mode == 4) { sel.left = Math.min(x, downSel.right - 24); sel.bottom = Math.max(y, downSel.top + 24); }
                    else if (mode == 5) { sel.right = Math.max(x, downSel.left + 24); sel.bottom = Math.max(y, downSel.top + 24); }
                    clamp(); invalidate();
                    break;
                case MotionEvent.ACTION_UP:
                    mode = 0; invalidate();
                    break;
            }
            return true;
        }

        private void clamp() {
            sel.left = Math.max(imgRect.left, Math.min(sel.left, imgRect.right - 24));
            sel.right = Math.max(imgRect.left + 24, Math.min(sel.right, imgRect.right));
            sel.top = Math.max(imgRect.top, Math.min(sel.top, imgRect.bottom - 24));
            sel.bottom = Math.max(imgRect.top + 24, Math.min(sel.bottom, imgRect.bottom));
        }

        String normalized() {
            float scale = Math.min(getWidth() / (float) frameBitmap.getWidth(), getHeight() / (float) frameBitmap.getHeight());
            float w = frameBitmap.getWidth() * scale, h = frameBitmap.getHeight() * scale;
            float ox = (getWidth() - w) / 2f, oy = (getHeight() - h) / 2f;
            return String.format("%.4f,%.4f,%.4f,%.4f",
                    (sel.left - ox) / w, (sel.top - oy) / h, sel.width() / w, sel.height() / h);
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
