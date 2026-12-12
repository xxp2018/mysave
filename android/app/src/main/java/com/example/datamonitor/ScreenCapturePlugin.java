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
 *   selectRegion()               -> { region:"x,y,w,h" }  抓取当前整屏并打开系统级选区
 *   startCapture(options)        -> 启动前台服务轮询采集（region, intervalMs, algo, ocrEndpoint）
 *   stopCapture()                -> 停止采集服务
 *   getStatus()                  -> { ready, running }
 *
 * 事件（addListener）：
 *   captureEvent { type, text, detail }  帧/跳过/失败/成功诊断
 *   captureData  { red, blue, time }     识别成功的数据（JS 侧写入历史）
 */
@CapacitorPlugin(name = "ScreenCapture")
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

    @PluginMethod
    public void requestPermission(PluginCall call) {
        pendingPermission = call;
        Activity a = getBridge().getActivity();
        MediaProjectionManager mpm = (MediaProjectionManager)
                a.getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        Intent intent = mpm.createScreenCaptureIntent();
        a.startActivityForResult(intent, REQ_PROJECTION);
    }

    @PluginMethod
    public void selectRegion(PluginCall call) {
        if (!mgr.isReady()) {
            call.reject("尚未获得屏幕采集权限，请先调用 requestPermission()");
            return;
        }
        pendingSelect = call;
        android.graphics.Bitmap frame = mgr.grabFrame();
        if (frame == null) {
            call.reject("抓取屏幕帧失败");
            return;
        }
        String path = mgr.saveFrameToCache(frame);
        if (path == null) {
            call.reject("保存屏幕帧失败");
            return;
        }
        Intent i = new Intent(getBridge().getActivity(), RegionSelectActivity.class);
        i.putExtra(RegionSelectActivity.EXTRA_FRAME_PATH, path);
        getBridge().getActivity().startActivityForResult(i, REQ_SELECT);
    }

    @PluginMethod
    public void startCapture(PluginCall call) {
        if (!mgr.isReady()) {
            call.reject("尚未获得屏幕采集权限");
            return;
        }
        String rs = call.getString("region");
        if (rs == null) { call.reject("缺少选区参数"); return; }
        if (parseRegion(rs) == null) { call.reject("选区参数格式错误"); return; }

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
            PluginCall call = pendingPermission;
            pendingPermission = null;
            if (resultCode == Activity.RESULT_OK && data != null) {
                boolean ok = mgr.init(getBridge().getActivity(), resultCode, data);
                JSObject r = new JSObject();
                r.put("granted", ok);
                call.resolve(r);
            } else {
                JSObject r = new JSObject();
                r.put("granted", false);
                call.resolve(r);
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
