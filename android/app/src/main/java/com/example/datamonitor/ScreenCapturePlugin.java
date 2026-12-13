package com.example.datamonitor;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.media.projection.MediaProjectionManager;
import android.os.Build;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 屏幕选区 / 采集插件（JS ↔ 原生桥）。
 *
 * JS 接口：
 *   requestPermission()          -> { granted:boolean }   请求 MediaProjection 屏幕采集授权
 *   selectRegion()               -> { region:"x,y,w,h;x,y,w,h" }  一次框两个区（蓝;红）
 *   startCapture(options)        -> 启动前台服务轮询采集（blueRegion, redRegion, intervalMs, algo）
 *   stopCapture()                -> 停止采集服务
 *   getStatus()                  -> { ready, running }
 *
 * 事件（addListener）：
 *   captureEvent { type, text, detail }  帧/跳过/失败/成功诊断
 *   captureData  { red, blue, time }     识别成功的数据（JS 侧写入历史）
 */
@CapacitorPlugin(name = "ScreenCapture", requestCodes = {7001, 7002})
public class ScreenCapturePlugin extends Plugin {

    private static final int REQ_PROJECTION = 7001;
    private static final int REQ_SELECT = 7002;

    private static volatile ScreenCapturePlugin current;

    private ScreenCaptureManager mgr = ScreenCaptureManager.get();
    private PluginCall pendingPermission;
    private PluginCall pendingSelect;
    private volatile boolean capturing = false;

    @Override
    public void load() {
        super.load();
        current = this;
    }

    /** 供前台服务回传诊断事件 */
    public static void emitEvent(String type, String text, String detail) {
        ScreenCapturePlugin p = current;
        if (p == null) return;
        JSObject e = new JSObject();
        e.put("type", type);
        e.put("text", text);
        e.put("detail", detail == null ? "" : detail);
        p.notifyListeners("captureEvent", e, true);
    }

    /** 供前台服务回传授权/建显示的结果（含失败原因） */
    public static void notifyPermissionResult(final boolean granted, final String reason) {
        ScreenCapturePlugin p = current;
        if (p == null) return;
        PluginCall call = p.pendingPermission;
        if (call == null) return;
        p.pendingPermission = null;
        JSObject r = new JSObject();
        r.put("granted", granted);
        r.put("reason", reason == null ? "" : reason);
        call.resolve(r);
    }

    /** 供前台服务回传识别数据 */
    public static void emitData(int red, int blue, long timeMs) {
        ScreenCapturePlugin p = current;
        if (p == null) return;
        JSObject d = new JSObject();
        d.put("red", red);
        d.put("blue", blue);
        d.put("time", timeMs);
        p.notifyListeners("captureData", d, true);
    }

    /** 供前台服务回传每帧识别区域实拍（界面实时预览） */
    public static void emitPreview(String dataUrl, String caption) {
        ScreenCapturePlugin p = current;
        if (p == null || dataUrl == null) return;
        JSObject o = new JSObject();
        o.put("image", dataUrl);
        o.put("caption", caption == null ? "" : caption);
        p.notifyListeners("capturePreview", o, true);
    }

    /** 双选区每帧实拍：蓝、红两张图一次回传，界面左右并排显示 */
    public static void emitPreviewPair(String blueUrl, String redUrl,
                                       String blueCaption, String redCaption) {
        ScreenCapturePlugin p = current;
        if (p == null) return;
        JSObject o = new JSObject();
        o.put("blue", blueUrl == null ? "" : blueUrl);
        o.put("red", redUrl == null ? "" : redUrl);
        o.put("blueCaption", blueCaption == null ? "" : blueCaption);
        o.put("redCaption", redCaption == null ? "" : redCaption);
        p.notifyListeners("capturePreviewPair", o, true);
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        // 已经授权过则直接返回，避免重复弹系统授权框
        if (mgr.isReady()) {
            JSObject r = new JSObject();
            r.put("granted", true);
            call.resolve(r);
            return;
        }
        pendingPermission = call;
        Activity a = getBridge().getActivity();
        MediaProjectionManager mpm = (MediaProjectionManager)
                a.getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        Intent intent = mpm.createScreenCaptureIntent();
        // 必须用 Capacitor 的 startActivityForResult，它会保存 call 并在
        // 进程被重建时恢复；直接 activity.startActivityForResult 会导致结果无法路由回插件。
        startActivityForResult(call, intent, REQ_PROJECTION);
    }

    @PluginMethod
    public void selectRegion(final PluginCall call) {
        if (!mgr.isReady()) {
            call.reject("尚未获得屏幕采集权限，请先调用 requestPermission()");
            return;
        }
        final int delayMs = Math.max(0, call.getInt("delayMs", 0));
        pendingSelect = call;
        // 抓帧放到工作线程：delayMs 给用户时间把目标软件切到前台并显示数字，
        // 到时再抓帧，抓到的就是目标软件画面而不是本 App 自己。
        new Thread(new Runnable() {
            @Override
            public void run() {
                if (delayMs > 0) {
                    try { Thread.sleep(delayMs); } catch (InterruptedException e) { return; }
                }
                final android.graphics.Bitmap frame = mgr.grabFrame();
                if (frame == null) {
                    getBridge().getActivity().runOnUiThread(new Runnable() {
                        @Override public void run() { call.reject("抓取屏幕帧失败"); }
                    });
                    return;
                }
                final String path = mgr.saveFrameToCache(frame);
                if (path == null) {
                    getBridge().getActivity().runOnUiThread(new Runnable() {
                        @Override public void run() { call.reject("保存屏幕帧失败"); }
                    });
                    return;
                }
                getBridge().getActivity().runOnUiThread(new Runnable() {
                    @Override public void run() {
                        Intent i = new Intent(getBridge().getActivity(), RegionSelectActivity.class);
                        i.putExtra(RegionSelectActivity.EXTRA_FRAME_PATH, path);
                        startActivityForResult(call, i, REQ_SELECT);
                    }
                });
            }
        }, "region-grab").start();
    }

    @PluginMethod
    public void startCapture(PluginCall call) {
        if (!mgr.isReady()) {
            call.reject("尚未获得屏幕采集权限");
            return;
        }
        String blue = call.getString("blueRegion");
        String red = call.getString("redRegion");
        if (blue == null || red == null) { call.reject("缺少选区参数（需要蓝、红两个选区）"); return; }
        if (parseRegion(blue) == null || parseRegion(red) == null) {
            call.reject("选区参数格式错误");
            return;
        }
        String rs = blue + ";" + red;

        String algo = call.getString("algo", "dhash");
        String endpoint = call.getString("ocrEndpoint", "");
        long interval = call.getLong("intervalMs", 10000L);
        if (interval < 1000) interval = 1000;

        mgr.resetBaseline();

        Context ctx = getBridge().getContext();
        Intent svc = new Intent(ctx, CaptureService.class);
        svc.putExtra(CaptureService.EXTRA_REGION, rs);
        svc.putExtra(CaptureService.EXTRA_ALGO, algo);
        svc.putExtra(CaptureService.EXTRA_ENDPOINT, endpoint);
        svc.putExtra(CaptureService.EXTRA_INTERVAL, interval);
        try {
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(svc);
            else ctx.startService(svc);
            capturing = true;
        } catch (Throwable t) {
            call.reject("启动采集服务失败：" + t.getMessage());
            return;
        }

        JSObject r = new JSObject();
        r.put("ok", true);
        call.resolve(r);
    }

    @PluginMethod
    public void stopCapture(PluginCall call) {
        Context ctx = getBridge().getContext();
        try { ctx.stopService(new Intent(ctx, CaptureService.class)); } catch (Throwable ignored) {}
        capturing = false;
        JSObject r = new JSObject();
        r.put("ok", true);
        call.resolve(r);
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        JSObject r = new JSObject();
        r.put("ready", mgr.isReady());
        r.put("running", capturing);
        call.resolve(r);
    }

    /**  compat: 解析单个 "x,y,w,h" */
    private double[] parseRegion(String s) {
        try {
            String[] p = s.split(",");
            if (p.length < 4) return null;
            return new double[]{
                    Double.parseDouble(p[0]), Double.parseDouble(p[1]),
                    Double.parseDouble(p[2]), Double.parseDouble(p[3])
            };
        } catch (Throwable t) { return null; }
    }

    @Override
    protected void handleOnActivityResult(int requestCode, int resultCode, Intent data) {
        super.handleOnActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_PROJECTION) {
            if (pendingPermission == null) return;
            if (resultCode != Activity.RESULT_OK || data == null) {
                JSObject r = new JSObject();
                r.put("granted", false);
                r.put("reason", "用户未确认屏幕采集授权");
                pendingPermission.resolve(r);
                pendingPermission = null;
                return;
            }
            // Android 14（targetSdk 34）硬性时序（不能再在 Activity 里 getMediaProjection）：
            //   1) 授权回调里只暂存一次性 token；
            //   2) 启动 mediaProjection 类型前台服务；
            //   3) 服务在 startForeground 完成之后才 getMediaProjection + createVirtualDisplay。
            // 结果与真实错误由 CaptureService 通过 notifyPermissionResult 回传。
            mgr.setProjectionToken(resultCode, data);
            try {
                Context ctx = getBridge().getContext();
                Intent keep = new Intent(ctx, CaptureService.class);
                if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(keep);
                else ctx.startService(keep);
            } catch (Throwable t) {
                JSObject r = new JSObject();
                r.put("granted", false);
                r.put("reason", "启动采集服务失败：" + t.getMessage());
                pendingPermission.resolve(r);
                pendingPermission = null;
            }
        } else if (requestCode == REQ_SELECT) {
            if (pendingSelect == null) return;
            PluginCall call = pendingSelect;
            pendingSelect = null;
            if (resultCode == Activity.RESULT_OK && data != null) {
                String rect = data.getStringExtra(RegionSelectActivity.EXTRA_RESULT_RECT);
                JSObject r = new JSObject();
                r.put("region", rect);
                call.resolve(r);
            } else {
                call.reject("已取消选区");
            }
        }
    }
}
