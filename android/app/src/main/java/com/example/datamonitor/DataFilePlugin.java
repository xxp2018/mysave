package com.example.datamonitor;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;

/**
 * 历史数据导出/导入插件（JS ↔ 原生桥）。
 * 用 Android Storage Access Framework（系统文件选择器），真机完全可用，
 * 不依赖存储权限：导出走 ACTION_CREATE_DOCUMENT，导入走 ACTION_OPEN_DOCUMENT。
 *
 * JS 接口（经 Capacitor 原生桥 nativePromise 调用）：
 *   exportFile({content, fileName, mimeType}) -> {ok, name}
 *   importFile({})                            -> {content, name}
 */
@CapacitorPlugin(name = "DataFile", requestCodes = {7201, 7202})
public class DataFilePlugin extends Plugin {

    private static final int REQ_EXPORT = 7201;
    private static final int REQ_IMPORT = 7202;

    private PluginCall pendingExport;
    private PluginCall pendingImport;
    private String pendingExportContent;

    /** 导出：打开系统「保存到文件」界面，用户选位置后写入文本 */
    @PluginMethod
    public void exportFile(PluginCall call) {
        String content = call.getString("content");
        if (content == null) { call.reject("缺少导出内容"); return; }
        String fileName = call.getString("fileName", "backup.json");
        String mime = call.getString("mimeType", "application/json");

        pendingExport = call;
        pendingExportContent = content;
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mime);
        intent.putExtra(Intent.EXTRA_TITLE, fileName);
        try {
            startActivityForResult(call, intent, REQ_EXPORT);
        } catch (Throwable t) {
            pendingExport = null;
            call.reject("无法打开保存界面：" + t.getMessage());
        }
    }

    /** 导入：打开系统「选择文件」界面，读取选中文本返回给 JS 解析 */
    @PluginMethod
    public void importFile(PluginCall call) {
        pendingImport = call;
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        try {
            startActivityForResult(call, intent, REQ_IMPORT);
        } catch (Throwable t) {
            pendingImport = null;
            call.reject("无法打开文件选择界面：" + t.getMessage());
        }
    }

    @Override
    protected void handleOnActivityResult(int requestCode, int resultCode, Intent data) {
        super.handleOnActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_EXPORT) {
            PluginCall call = pendingExport;
            pendingExport = null;
            if (call == null) return;
            if (resultCode != Activity.RESULT_OK || data == null || data.getData() == null) {
                call.reject("已取消导出");
                return;
            }
            final Uri uri = data.getData();
            final String content = pendingExportContent;
            pendingExportContent = null;
            new Thread(new Runnable() {
                @Override public void run() {
                    try {
                        OutputStream os = getBridge().getContext().getContentResolver().openOutputStream(uri);
                        if (os == null) { call.reject("无法打开文件写入流"); return; }
                        try {
                            os.write(content.getBytes("UTF-8"));
                            os.flush();
                        } finally { os.close(); }
                        JSObject r = new JSObject();
                        r.put("ok", true);
                        String display = uri.getLastPathSegment() == null ? "" : uri.getLastPathSegment();
                        r.put("name", display);
                        call.resolve(r);
                    } catch (Throwable t) {
                        call.reject("写入文件失败：" + t.getMessage());
                    }
                }
            }, "data-export").start();
        } else if (requestCode == REQ_IMPORT) {
            PluginCall call = pendingImport;
            pendingImport = null;
            if (call == null) return;
            if (resultCode != Activity.RESULT_OK || data == null || data.getData() == null) {
                call.reject("已取消导入");
                return;
            }
            final Uri uri = data.getData();
            new Thread(new Runnable() {
                @Override public void run() {
                    try {
                        InputStream is = getBridge().getContext().getContentResolver().openInputStream(uri);
                        if (is == null) { call.reject("无法读取所选文件"); return; }
                        String text;
                        try {
                            BufferedReader br = new BufferedReader(new InputStreamReader(is, "UTF-8"));
                            StringBuilder sb = new StringBuilder();
                            String line;
                            while ((line = br.readLine()) != null) { sb.append(line).append('\n'); }
                            text = sb.toString();
                        } finally { is.close(); }
                        JSObject r = new JSObject();
                        r.put("content", text);
                        String display = uri.getLastPathSegment() == null ? "" : uri.getLastPathSegment();
                        r.put("name", display);
                        call.resolve(r);
                    } catch (Throwable t) {
                        call.reject("读取文件失败：" + t.getMessage());
                    }
                }
            }, "data-import").start();
        }
    }
}
