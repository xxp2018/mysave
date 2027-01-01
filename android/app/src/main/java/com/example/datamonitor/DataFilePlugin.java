package com.example.datamonitor;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.util.Base64;
import android.util.Log;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import androidx.core.content.FileProvider;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * 历史数据 / AI 模型文件导出与导入插件（JS ↔ 原生桥）。
 *
 * 导入通道（按可靠性）：
 *   ① 应用内本机文件列表（listStorageFiles + readStorageFile）：公开目录（下载/文档/WeiXin 等）按路径直读。
 *   ② 系统选择器（importFile）：ACTION_OPEN_DOCUMENT，失败时给出诊断。
 *   ③ 外部共享/打开（acceptSharedFile）：用户在微信/QQ/文件管理里选「用其他应用打开 / 分享」到本 App，
 *      由来源 App 通过 FileProvider 临时授权，可读取系统禁止第三方访问的受保护目录里的文件。
 *
 * 大文件传输：原生把文件缓存到应用私有 cache 目录，JS 通过 readChunk 分块（Base64）拉取，
 * 避免 ~1MB 级模型包（如 AI 模型包）一次性塞进 WebView 桥消息导致失败/无响应。
 *
 * JS 接口：
 *   exportFile({content, fileName, mimeType}) -> {ok, name}
 *   shareFile({content(base64), fileName, mimeType, title, text}) -> {ok, name}（系统分享面板转发）
 *   importFile({})                            -> {token, name, size}（随后 readChunk 拉取）
 *   hasAllFilesAccess()                       -> {granted}
 *   requestAllFilesAccess()                   -> 打开系统「所有文件访问」设置页
 *   listStorageFiles({accept})                -> {files:[{path,name,size,mtime,source}]}
 *   readStorageFile({path})                   -> {token, name, size}
 *   acceptSharedFile()                        -> {token, name, size} 或 {none:true}
 *   readChunk({token, offset, limit})         -> {data(base64), size, eof}
 *   releaseImport({token})                    -> 删除缓存
 */
@CapacitorPlugin(name = "DataFile", requestCodes = {7201, 7202})
public class DataFilePlugin extends Plugin {

    private static final String TAG = "DataFile";
    private static final int REQ_EXPORT = 7201;
    private static final int REQ_IMPORT = 7202;
    private static final long MAX_FILE_BYTES = 30L * 1024 * 1024;

    private PluginCall pendingExport;
    private PluginCall pendingImport;
    private String pendingExportContent;
    private boolean pendingExportBase64;

    /** 外部 App 通过 ACTION_SEND / ACTION_VIEW 分享过来的文件 URI（由 MainActivity 写入） */
    private static String pendingShareUri;
    private static String pendingShareName;

    /**
     * MainActivity 在 onCreate / onNewIntent 时调用，记录分享进来的文件。
     * 只接受 content:// 与 file://，避免处理无关 intent。
     */
    public static synchronized void setPendingShare(Intent intent) {
        if (intent == null) return;
        try {
            String action = intent.getAction();
            Uri uri = null;
            if (Intent.ACTION_SEND.equals(action)) {
                try { uri = intent.getParcelableExtra(Intent.EXTRA_STREAM); } catch (Throwable ignored) {}
                if (uri == null && intent.getClipData() != null && intent.getClipData().getItemCount() > 0) {
                    uri = intent.getClipData().getItemAt(0).getUri();
                }
                CharSequence subj = null;
                try { subj = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT); } catch (Throwable ignored) {}
                if (subj != null) pendingShareName = subj.toString();
                CharSequence title = null;
                try { title = intent.getCharSequenceExtra(Intent.EXTRA_TITLE); } catch (Throwable ignored) {}
                if (title != null) pendingShareName = title.toString();
            } else if (Intent.ACTION_VIEW.equals(action)) {
                uri = intent.getData();
            }
            if (uri == null) return;
            String scheme = uri.getScheme();
            if (!"content".equals(scheme) && !"file".equals(scheme)) return;
            pendingShareUri = uri.toString();
            Log.i(TAG, "pending share uri=" + pendingShareUri);
        } catch (Throwable t) {
            Log.w(TAG, "setPendingShare err: " + t.getMessage());
        }
    }

    /** 导出：打开系统「保存到文件」界面，用户选位置后写入文本 */
    @PluginMethod
    public void exportFile(PluginCall call) {
        String content = call.getString("content");
        if (content == null) { call.reject("缺少导出内容"); return; }
        String fileName = call.getString("fileName", "backup.json");
        String mime = call.getString("mimeType", "application/json");
        Boolean b64Arg = call.getBoolean("encodingBase64", false);
        boolean isBase64 = b64Arg != null && b64Arg;

        pendingExport = call;
        pendingExportContent = content;
        pendingExportBase64 = isBase64;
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

    /**
     * 转发：把 base64 内容写入应用缓存目录，经 FileProvider 生成临时 URI 后调起系统分享面板（ACTION_SEND）。
     * 适合复盘卡片这类图片：可直接发到微信 / QQ / 邮件等，目标 App 自动获得临时读权限。
     */
    @PluginMethod
    public void shareFile(PluginCall call) {
        String content = call.getString("content");
        if (content == null || content.isEmpty()) { call.reject("缺少分享内容"); return; }
        String fileName = call.getString("fileName", "share.png");
        String mime = call.getString("mimeType", "image/png");
        String title = call.getString("title", "分享");
        String text = call.getString("text", null);
        try {
            File dir = new File(getContext().getCacheDir(), "share");
            if (!dir.exists() && !dir.mkdirs()) { call.reject("无法创建分享缓存目录"); return; }
            String safe = fileName.replaceAll("[\\\\/:*?\"<>|]", "_");
            if (safe.isEmpty()) safe = "share.bin";
            File out = new File(dir, safe);
            byte[] bytes = Base64.decode(content, Base64.DEFAULT);
            FileOutputStream fos = new FileOutputStream(out);
            try {
                fos.write(bytes);
            } finally {
                fos.close();
            }
            Uri uri = FileProvider.getUriForFile(getContext(),
                    getContext().getPackageName() + ".fileprovider", out);
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType(mime);
            send.putExtra(Intent.EXTRA_STREAM, uri);
            if (text != null && !text.isEmpty()) send.putExtra(Intent.EXTRA_TEXT, text);
            send.setClipData(ClipData.newRawUri(safe, uri));
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(send, title);
            chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Activity act = getActivity();
            if (act != null) act.startActivity(chooser);
            else getContext().startActivity(chooser);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("name", safe);
            call.resolve(ret);
        } catch (Throwable t) {
            call.reject("打开系统分享失败：" + t.getMessage());
        }
    }

    /** 导入：打开系统「选择文件」界面，读取选中文件到缓存并返回 token 供 JS 分块拉取 */
    @PluginMethod
    public void importFile(PluginCall call) {
        pendingImport = call;
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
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
            final boolean isBase64 = pendingExportBase64;
            pendingExportContent = null;
            pendingExportBase64 = false;
            new Thread(new Runnable() {
                @Override public void run() {
                    try {
                        OutputStream os = getBridge().getContext().getContentResolver().openOutputStream(uri);
                        if (os == null) { call.reject("无法打开文件写入流"); return; }
                        try {
                            if (isBase64) os.write(Base64.decode(content, Base64.DEFAULT));
                            else os.write(content.getBytes("UTF-8"));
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
            if (resultCode != Activity.RESULT_OK || data == null) {
                call.reject("已取消导入");
                return;
            }
            Uri picked = data.getData();
            if (picked == null && data.getClipData() != null && data.getClipData().getItemCount() > 0) {
                picked = data.getClipData().getItemAt(0).getUri();
            }
            if (picked == null) {
                call.reject("已取消导入");
                return;
            }
            // 部分机型在 onActivityResult 返回后临时授权会被回收，先尝试持久化。
            try {
                int takeFlags = data.getFlags() & (Intent.FLAG_GRANT_READ_URI_PERMISSION
                        | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                if (takeFlags != 0) {
                    getBridge().getContext().getContentResolver()
                            .takePersistableUriPermission(uriOrSelf(picked), takeFlags);
                }
            } catch (Throwable ignored) {
                // 有些 provider 不支持持久化，忽略即可
            }
            final Uri uri = picked;
            String fallbackName = displayNameOf(uri);
            new Thread(new Runnable() {
                @Override public void run() {
                    try {
                        StringBuilder diag = new StringBuilder();
                        InputStream is = openUriStream(uri, diag);
                        if (is == null) {
                            rejectUnreadable(call, uri, diag);
                            return;
                        }
                        try {
                            JSObject r = cacheStreamToToken(is, fallbackName);
                            call.resolve(r);
                        } finally {
                            try { is.close(); } catch (Throwable ignored) {}
                        }
                    } catch (Throwable t) {
                        call.reject("读取文件失败：" + msgOf(t));
                    }
                }
            }, "data-import").start();
        }
    }

    private static Uri uriOrSelf(Uri uri) { return uri; }

    // ======================= 外部共享/打开文件 =======================

    /** 消费外部 App 分享/打开的文件：读入缓存并返回 token（无待处理文件时返回 {none:true}） */
    @PluginMethod
    public void acceptSharedFile(final PluginCall call) {
        final String uriStr;
        final String hintName;
        synchronized (DataFilePlugin.class) {
            uriStr = pendingShareUri;
            hintName = pendingShareName;
            pendingShareUri = null;
            pendingShareName = null;
        }
        if (uriStr == null || uriStr.length() == 0) {
            JSObject r = new JSObject();
            r.put("none", true);
            call.resolve(r);
            return;
        }
        final Uri uri = Uri.parse(uriStr);
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    StringBuilder diag = new StringBuilder();
                    InputStream is = openUriStream(uri, diag);
                    if (is == null) {
                        rejectUnreadable(call, uri, diag);
                        return;
                    }
                    try {
                        String name = displayNameOf(uri);
                        if ((name == null || name.length() == 0 || name.indexOf('.') < 0) && hintName != null) name = hintName;
                        JSObject r = cacheStreamToToken(is, name);
                        r.put("shared", true);
                        call.resolve(r);
                    } finally {
                        try { is.close(); } catch (Throwable ignored) {}
                    }
                } catch (Throwable t) {
                    call.reject("读取分享的文件失败：" + msgOf(t));
                }
            }
        }, "data-share").start();
    }

    // ======================= 分块读取（避免大文件卡桥） =======================

    /**
     * 从 PluginCall 读取整数参数。
     * 注意：Capacitor 的 getLong()/getInt() 只在值已是 Long/Integer 时才返回，
     * JS 传来的数字经 JSON 解析后可能是任意 Number（如 Double），直接用会拿到默认值 0，
     * 导致分块读取偏移量永远是 0、前端反复读第一块死循环。这里统一按 Number/String 兼容解析。
     */
    private static long numberArg(PluginCall call, String name, long def) {
        try {
            Object v = call.getData() == null ? null : call.getData().opt(name);
            if (v instanceof Number) return ((Number) v).longValue();
            if (v != null) return Long.parseLong(String.valueOf(v).trim());
        } catch (Throwable ignored) {}
        return def;
    }

    /** 读取缓存文件的指定字节区间，返回 Base64；JS 拼完后按 UTF-8 解码 */
    @PluginMethod
    public void readChunk(final PluginCall call) {
        final String token = call.getString("token");
        final long offset = numberArg(call, "offset", 0L);
        long limit = numberArg(call, "limit", 65536L);
        if (limit < 1) limit = 1;
        if (limit > 131072) limit = 131072;
        if (token == null || !token.matches("[a-f0-9]{8,32}")) { call.reject("无效的文件标识"); return; }
        final int max = (int) limit;
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    File f = tokenFile(token);
                    if (!f.exists()) { call.reject("文件缓存已失效，请重新选择文件"); return; }
                    long size = f.length();
                    if (offset < 0) { call.reject("无效的读取位置"); return; }
                    if (offset >= size) {
                        JSObject r = new JSObject();
                        r.put("data", "");
                        r.put("size", size);
                        r.put("offset", offset);
                        r.put("eof", true);
                        call.resolve(r);
                        return;
                    }
                    int want = (int) Math.min((long) max, size - offset);
                    byte[] buf = new byte[want];
                    int read = 0;
                    RandomAccessFile raf = new RandomAccessFile(f, "r");
                    try {
                        raf.seek(offset);
                        while (read < want) {
                            int n = raf.read(buf, read, want - read);
                            if (n < 0) break;
                            read += n;
                        }
                    } finally {
                        try { raf.close(); } catch (Throwable ignored) {}
                    }
                    byte[] out = read == want ? buf : java.util.Arrays.copyOf(buf, read);
                    JSObject r = new JSObject();
                    r.put("data", android.util.Base64.encodeToString(out, android.util.Base64.NO_WRAP));
                    r.put("size", size);
                    r.put("offset", offset + read);   // 下一块应从这里继续；JS 用它校验进度
                    r.put("eof", offset + read >= size);
                    call.resolve(r);
                } catch (Throwable t) {
                    call.reject("读取失败：" + msgOf(t));
                }
            }
        }, "data-chunk").start();
    }

    /** 释放缓存文件 */
    @PluginMethod
    public void releaseImport(PluginCall call) {
        String token = call.getString("token");
        if (token != null && token.matches("[a-f0-9]{8,32}")) {
            try { tokenFile(token).delete(); } catch (Throwable ignored) {}
        }
        call.resolve();
    }

    // ======================= 应用内文件列表（绕开第三方文件选择器） =======================

    /** 是否已获得「所有文件访问」权限（Android 11+ 为 MANAGE_EXTERNAL_STORAGE；更低版本看读存储权限） */
    @PluginMethod
    public void hasAllFilesAccess(PluginCall call) {
        boolean granted;
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                granted = Environment.isExternalStorageManager();
            } else if (Build.VERSION.SDK_INT >= 23) {
                granted = getBridge().getContext().checkSelfPermission(
                        android.Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED;
            } else {
                granted = true;
            }
        } catch (Throwable t) {
            granted = false;
        }
        JSObject r = new JSObject();
        r.put("granted", granted);
        call.resolve(r);
    }

    /** 跳到系统「所有文件访问」设置页，让用户为本 App 开启权限 */
    @PluginMethod
    public void requestAllFilesAccess(PluginCall call) {
        if (Build.VERSION.SDK_INT < 30) {
            call.resolve();
            return;
        }
        try {
            Intent intent = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION);
            intent.setData(Uri.parse("package:" + getBridge().getContext().getPackageName()));
            getActivity().startActivity(intent);
            call.resolve();
        } catch (Throwable t) {
            try {
                Intent i2 = new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION);
                getActivity().startActivity(i2);
                call.resolve();
            } catch (Throwable t2) {
                call.reject("无法打开「所有文件访问」设置页：" + t2.getMessage());
            }
        }
    }

    /** 列出本机公开目录里可导入的文件（默认只列 .json），按「像模型包 / 最近修改」排序 */
    @PluginMethod
    public void listStorageFiles(final PluginCall call) {
        final String accept = call.getString("accept", ".json");
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    if (!hasStorageAccess()) {
                        call.reject("NEED_ALL_FILES");
                        return;
                    }
                    final String[] exts = accept == null ? new String[]{".json"} : accept.split(",");
                    File root = Environment.getExternalStorageDirectory();
                    List<File> found = new ArrayList<File>();
                    Set<String> seen = new HashSet<String>();
                    int[] budget = new int[]{4000}; // 最多访问 4000 个目录项，避免扫描卡顿

                    // 精选目录：下载 / 文档 / 微信 / QQ / 应用外部目录
                    String[] dirs = new String[]{
                            "Download",
                            "Download/WeiXin",
                            "Download/Tencent",
                            "Documents",
                            "Documents/WeiXin",
                            "tencent/MicroMsg/Download",
                            "Tencent/MicroMsg/Download",
                            "tencent/QQfile_recv",
                            "Tencent/QQfile_recv",
                            "QQfile_recv",
                            "qqfile_recv",
                            "WeiXin",
                            "Android/media/com.tencent.mm/Download",
                            "Android/media/com.tencent.mm/WeChat",
                            "Android/media/com.tencent.mobileqq/Tencent/QQfile_recv"
                    };
                    for (String rel : dirs) {
                        if (found.size() >= 120) break;
                        scanDir(new File(root, rel), rel, 4, exts, found, seen, budget);
                    }
                    // 存储根目录下的散文件
                    scanDir(root, "", 0, exts, found, seen, budget);
                    // 应用自己的外部目录（如通过更新下载保存的文件）
                    try {
                        File extDir = getBridge().getContext().getExternalFilesDir(null);
                        if (extDir != null) {
                            scanDir(extDir, "应用目录", 3, exts, found, seen, budget);
                        }
                    } catch (Throwable ignored) {}

                    // 排序：文件名含「模型/model」优先，其次修改时间新的在前
                    Collections.sort(found, new Comparator<File>() {
                        @Override public int compare(File a, File b) {
                            boolean ma = looksLikeModel(a.getName());
                            boolean mb = looksLikeModel(b.getName());
                            if (ma != mb) return ma ? -1 : 1;
                            return Long.compare(b.lastModified(), a.lastModified());
                        }
                    });

                    JSArray arr = new JSArray();
                    int n = Math.min(found.size(), 80);
                    for (int i = 0; i < n; i++) {
                        File f = found.get(i);
                        JSObject o = new JSObject();
                        String abs = f.getAbsolutePath();
                        o.put("path", abs);
                        o.put("name", f.getName());
                        o.put("size", f.length());
                        o.put("mtime", f.lastModified());
                        String rel = abs.startsWith(root.getAbsolutePath()) ? abs.substring(root.getAbsolutePath().length()) : abs;
                        if (rel.startsWith("/")) rel = rel.substring(1);
                        o.put("source", rel);
                        arr.put(o);
                    }
                    JSObject r = new JSObject();
                    r.put("files", arr);
                    r.put("root", root.getAbsolutePath());
                    call.resolve(r);
                } catch (Throwable t) {
                    call.reject("扫描本机文件失败：" + t.getMessage());
                }
            }
        }, "data-list").start();
    }

    /** 按绝对路径直接读取文本文件（需「所有文件访问」权限）；读入缓存后返回 token */
    @PluginMethod
    public void readStorageFile(final PluginCall call) {
        final String path = call.getString("path");
        if (path == null || path.length() == 0) { call.reject("缺少文件路径"); return; }
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    File f = new File(path);
                    String rootPath = Environment.getExternalStorageDirectory().getAbsolutePath();
                    String extPath = null;
                    try {
                        File extDir = getBridge().getContext().getExternalFilesDir(null);
                        if (extDir != null) extPath = extDir.getAbsolutePath();
                    } catch (Throwable ignored) {}
                    String abs = f.getAbsolutePath();
                    boolean inRoot = abs.startsWith(rootPath);
                    boolean inExt = extPath != null && abs.startsWith(extPath);
                    if (!inRoot && !inExt) {
                        call.reject("文件路径不在允许范围内");
                        return;
                    }
                    if (!f.exists() || !f.isFile()) {
                        call.reject("文件不存在：" + f.getName());
                        return;
                    }
                    if (f.length() > MAX_FILE_BYTES) {
                        call.reject("文件过大（超过 30MB）");
                        return;
                    }
                    InputStream is = new FileInputStream(f);
                    try {
                        JSObject r = cacheStreamToToken(is, f.getName());
                        call.resolve(r);
                    } finally {
                        try { is.close(); } catch (Throwable ignored) {}
                    }
                } catch (Throwable t) {
                    call.reject("读取文件失败：" + msgOf(t));
                }
            }
        }, "data-read").start();
    }

    // ======================= 应用私有目录备份（自动备份专用） =======================

    /**
     * 应用私有目录（getFilesDir）内写入文件：不需要任何存储权限、卸载重装才丢。
     * 自动备份走这里而不是公开目录——不产生「下载目录里一堆备份文件」的观感，
     * 也不会被系统清理工具当成垃圾文件。
     */
    @PluginMethod
    public void writePrivateFile(final PluginCall call) {
        final String name = call.getString("name");
        final String content = call.getString("content");
        if (name == null || !name.matches("[A-Za-z0-9._\\-\\u4e00-\\u9fa5]{1,80}")) {
            call.reject("无效的文件名");
            return;
        }
        if (content == null) { call.reject("缺少写入内容"); return; }
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    Context ctx = getBridge().getContext();
                    File dir = new File(ctx.getFilesDir(), "backups");
                    if (!dir.exists() && !dir.mkdirs()) throw new IOException("无法创建备份目录");
                    File out = new File(dir, name);
                    // 防呆：路径逃逸（name 里带 .. 已被正则挡住，这里再验一次父目录）
                    if (!out.getCanonicalPath().startsWith(dir.getCanonicalPath() + File.separator)) {
                        call.reject("无效的文件名");
                        return;
                    }
                    FileOutputStream fos = new FileOutputStream(out);
                    try {
                        fos.write(content.getBytes("UTF-8"));
                        fos.flush();
                    } finally { fos.close(); }
                    JSObject r = new JSObject();
                    r.put("ok", true);
                    r.put("path", out.getAbsolutePath());
                    r.put("size", out.length());
                    call.resolve(r);
                } catch (Throwable t) {
                    call.reject("写入备份失败：" + msgOf(t));
                }
            }
        }, "backup-write").start();
    }

    /** 列出私有备份目录里的文件（按修改时间新的在前） */
    @PluginMethod
    public void listPrivateFiles(final PluginCall call) {
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    Context ctx = getBridge().getContext();
                    File dir = new File(ctx.getFilesDir(), "backups");
                    JSArray arr = new JSArray();
                    File[] list = dir.listFiles();
                    if (list != null) {
                        java.util.Arrays.sort(list, new Comparator<File>() {
                            @Override public int compare(File a, File b) {
                                return Long.compare(b.lastModified(), a.lastModified());
                            }
                        });
                        for (File f : list) {
                            if (f == null || !f.isFile()) continue;
                            JSObject o = new JSObject();
                            o.put("name", f.getName());
                            o.put("size", f.length());
                            o.put("mtime", f.lastModified());
                            arr.put(o);
                        }
                    }
                    JSObject r = new JSObject();
                    r.put("files", arr);
                    call.resolve(r);
                } catch (Throwable t) {
                    call.reject("读取备份列表失败：" + msgOf(t));
                }
            }
        }, "backup-list").start();
    }

    /** 读取私有备份文件全文（恢复用）；返回 {content} */
    @PluginMethod
    public void readPrivateFile(final PluginCall call) {
        final String name = call.getString("name");
        if (name == null || !name.matches("[A-Za-z0-9._\\-\\u4e00-\\u9fa5]{1,80}")) {
            call.reject("无效的文件名");
            return;
        }
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    Context ctx = getBridge().getContext();
                    File dir = new File(ctx.getFilesDir(), "backups");
                    File f = new File(dir, name);
                    if (!f.getCanonicalPath().startsWith(dir.getCanonicalPath() + File.separator)
                            || !f.exists() || !f.isFile()) {
                        call.reject("备份文件不存在");
                        return;
                    }
                    if (f.length() > MAX_FILE_BYTES) {
                        call.reject("备份文件过大（超过 30MB）");
                        return;
                    }
                    FileInputStream fis = new FileInputStream(f);
                    String text;
                    try {
                        java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
                        byte[] buf = new byte[16384];
                        int n;
                        while ((n = fis.read(buf)) > 0) bos.write(buf, 0, n);
                        text = bos.toString("UTF-8");
                    } finally { fis.close(); }
                    JSObject r = new JSObject();
                    r.put("content", text);
                    r.put("size", f.length());
                    call.resolve(r);
                } catch (Throwable t) {
                    call.reject("读取备份失败：" + msgOf(t));
                }
            }
        }, "backup-read").start();
    }

    /** 删除私有备份文件（滚动清理旧快照用） */
    @PluginMethod
    public void deletePrivateFile(final PluginCall call) {
        final String name = call.getString("name");
        if (name == null || !name.matches("[A-Za-z0-9._\\-\\u4e00-\\u9fa5]{1,80}")) {
            call.reject("无效的文件名");
            return;
        }
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    Context ctx = getBridge().getContext();
                    File dir = new File(ctx.getFilesDir(), "backups");
                    File f = new File(dir, name);
                    if (f.getCanonicalPath().startsWith(dir.getCanonicalPath() + File.separator)) {
                        f.delete();
                    }
                    call.resolve();
                } catch (Throwable t) {
                    call.reject("删除备份失败：" + msgOf(t));
                }
            }
        }, "backup-del").start();
    }

    private boolean hasStorageAccess() {
        if (Build.VERSION.SDK_INT >= 30) {
            return Environment.isExternalStorageManager();
        }
        if (Build.VERSION.SDK_INT >= 23) {
            return getBridge().getContext().checkSelfPermission(
                    android.Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    private static boolean looksLikeModel(String name) {
        if (name == null) return false;
        String lower = name.toLowerCase();
        return lower.contains("模型") || lower.contains("model") || lower.contains("xgboost");
    }

    private static boolean hasExt(String name, String[] exts) {
        if (name == null || exts == null) return false;
        String lower = name.toLowerCase();
        for (String e : exts) {
            if (e == null) continue;
            String x = e.trim().toLowerCase();
            if (x.length() == 0) continue;
            if (!x.startsWith(".")) x = "." + x;
            if (lower.endsWith(x)) return true;
        }
        return false;
    }

    private void scanDir(File dir, String label, int depth, String[] exts,
                         List<File> out, Set<String> seen, int[] budget) {
        if (dir == null || depth < 0 || out.size() >= 120 || budget[0] <= 0) return;
        File[] list;
        try { list = dir.listFiles(); } catch (Throwable t) { return; }
        if (list == null) return;
        for (File f : list) {
            if (f == null || out.size() >= 120 || budget[0] <= 0) return;
            budget[0]--;
            String name = f.getName();
            if (name == null || name.startsWith(".")) continue;
            if (f.isDirectory()) {
                if (depth <= 0) continue;
                String lower = name.toLowerCase();
                if (lower.equals("dcim") || lower.equals("movies") || lower.equals("music")
                        || lower.equals("pictures") || lower.equals("cache")
                        || lower.equals("thumbnails") || lower.equals("image2")
                        || lower.equals("video") || lower.equals("voice2") || lower.equals("emoji")) {
                    continue;
                }
                scanDir(f, label, depth - 1, exts, out, seen, budget);
            } else if (f.isFile() && hasExt(name, exts)) {
                try {
                    String key = f.getCanonicalPath();
                    if (seen.add(key)) out.add(f);
                } catch (Throwable ignored) {
                    if (seen.add(f.getAbsolutePath())) out.add(f);
                }
            }
        }
    }

    // ======================= 缓存与读取工具 =======================

    /** 把流写入应用缓存并生成 token；返回 {token, name, size} */
    private JSObject cacheStreamToToken(InputStream is, String name) throws IOException {
        Context ctx = getBridge().getContext();
        if (ctx == null) throw new IOException("上下文不可用");
        File dir = new File(ctx.getCacheDir(), "import-cache");
        if (!dir.exists() && !dir.mkdirs()) throw new IOException("无法创建缓存目录");
        // 顺手清理老缓存（>30 分钟）
        try {
            File[] olds = dir.listFiles();
            if (olds != null) {
                long now = System.currentTimeMillis();
                for (File o : olds) {
                    if (o != null && o.isFile() && now - o.lastModified() > 30L * 60 * 1000) o.delete();
                }
            }
        } catch (Throwable ignored) {}
        String token = UUID.randomUUID().toString().replace("-", "").substring(0, 16);
        File out = new File(dir, token + ".bin");
        FileOutputStream fos = new FileOutputStream(out);
        long total = 0;
        try {
            byte[] buf = new byte[16384];
            int n;
            while ((n = is.read(buf)) > 0) {
                total += n;
                if (total > MAX_FILE_BYTES) throw new IOException("文件过大（超过 30MB）");
                fos.write(buf, 0, n);
            }
            fos.flush();
        } finally {
            try { fos.close(); } catch (Throwable ignored) {}
        }
        JSObject r = new JSObject();
        r.put("token", token);
        r.put("name", name == null ? "" : name);
        r.put("size", total);
        return r;
    }

    private File tokenFile(String token) {
        return new File(new File(getBridge().getContext().getCacheDir(), "import-cache"), token + ".bin");
    }

    private static String msgOf(Throwable t) {
        if (t == null) return "unknown";
        String m = t.getMessage();
        return m == null ? t.getClass().getSimpleName() : m;
    }

    private void rejectUnreadable(PluginCall call, Uri uri, StringBuilder diag) {
        String d = diag == null ? "" : diag.toString();
        String authority = uri.getAuthority() == null ? uri.getScheme() : uri.getAuthority();
        boolean protectedDir = d.contains("protected=1");
        Log.w(TAG, "openUriStream failed: uri=" + uri + " protected=" + protectedDir + " diag=" + d);
        call.reject((protectedDir ? "PROTECTED_DIR::" : "UNREADABLE::") + authority + "::" + d);
    }

    /** 尝试读取显示名（用于给缓存文件命名） */
    private String displayNameOf(Uri uri) {
        String name = null;
        try {
            Context ctx = getBridge().getContext();
            if (ctx != null) {
                Cursor c = ctx.getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null);
                if (c != null) {
                    try {
                        if (c.moveToFirst()) {
                            int ni = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                            if (ni >= 0) name = c.getString(ni);
                        }
                    } finally { c.close(); }
                }
            }
        } catch (Throwable ignored) {}
        if (name == null || name.length() == 0) {
            try { name = uri.getLastPathSegment(); } catch (Throwable ignored) {}
        }
        return name == null ? "" : name;
    }

    private static String readAllText(InputStream is) throws IOException {
        BufferedReader br = new BufferedReader(new InputStreamReader(is, "UTF-8"));
        StringBuilder sb = new StringBuilder();
        char[] buf = new char[8192];
        int n;
        while ((n = br.read(buf)) > 0) sb.append(buf, 0, n);
        return sb.toString();
    }

    private static String shortErr(Throwable t) {
        if (t == null) return "null";
        String msg = t.getMessage();
        if (msg != null && msg.length() > 90) msg = msg.substring(0, 90);
        return t.getClass().getSimpleName() + (msg == null ? "" : ":" + msg);
    }

    /**
     * 多层回退打开 uri 读流，并把每层失败原因写进 diag 便于定位：
     * ① openInputStream；② openAssetFileDescriptor；③ openFileDescriptor；
     * ④ 查 OpenableColumns 拿显示名/大小（诊断）；⑤ 从 documentId 还原真实路径；
     * ⑥ 直接解析 uri.getPath()。受保护目录（Android/data）会打上 protected=1 标记。
     */
    private InputStream openUriStream(Uri uri, StringBuilder diag) {
        Context ctx = getBridge().getContext();
        if (ctx == null) { diag.append("ctx=null; "); return null; }
        ContentResolver cr = ctx.getContentResolver();
        String scheme = uri.getScheme() == null ? "" : uri.getScheme();
        String uriStr = uri.toString();
        boolean maybeProtected = uriStr.contains("Android%2Fdata") || uriStr.contains("Android/data")
                || uriStr.contains("Android%2Fobb") || uriStr.contains("Android/obb");
        if (maybeProtected) diag.append("protected=1; ");

        // ⓪ file:// 直接读
        if ("file".equals(scheme)) {
            try {
                File f = new File(uri.getPath());
                if (f.exists() && f.canRead()) return new FileInputStream(f);
                diag.append("file:exists=").append(f.exists()).append(",canRead=").append(f.canRead()).append("; ");
            } catch (Throwable t) {
                diag.append("file:").append(shortErr(t)).append("; ");
            }
        }

        // ① 标准通道
        try {
            InputStream is = cr.openInputStream(uri);
            if (is != null) return is;
            diag.append("openInputStream=null; ");
        } catch (Throwable t) {
            diag.append("openInputStream:").append(shortErr(t)).append("; ");
        }

        // ② AssetFileDescriptor 通道（部分 provider 只实现这个）
        try {
            android.content.res.AssetFileDescriptor afd = cr.openAssetFileDescriptor(uri, "r");
            if (afd != null) {
                InputStream is = afd.createInputStream();
                if (is != null) return is;
                try { afd.close(); } catch (Throwable ignored) {}
                diag.append("openAssetFd:nullStream; ");
            } else {
                diag.append("openAssetFd=null; ");
            }
        } catch (Throwable t) {
            diag.append("openAssetFd:").append(shortErr(t)).append("; ");
        }

        // ③ 文件描述符通道
        try {
            ParcelFileDescriptor pfd = cr.openFileDescriptor(uri, "r");
            if (pfd != null) {
                final ParcelFileDescriptor finalPfd = pfd;
                return new FileInputStream(pfd.getFileDescriptor()) {
                    @Override public void close() throws IOException {
                        try { super.close(); } catch (Throwable ignored) {}
                        try { finalPfd.close(); } catch (Throwable ignored) {}
                    }
                };
            }
            diag.append("openFd=null; ");
        } catch (Throwable t) {
            diag.append("openFd:").append(shortErr(t)).append("; ");
        }

        // ④ 查询显示名 / 大小（仅用于诊断）
        String displayName = null;
        try {
            Cursor c = cr.query(uri, new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE},
                    null, null, null);
            if (c != null) {
                try {
                    if (c.moveToFirst()) {
                        int ni = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                        if (ni >= 0) displayName = c.getString(ni);
                    }
                } finally { c.close(); }
            }
            diag.append("query=").append(displayName == null ? "null" : displayName).append("; ");
        } catch (Throwable t) {
            diag.append("query:").append(shortErr(t)).append("; ");
        }

        // ⑤ 从 documentId / _data 还原真实路径
        String path = null;
        try {
            String docId = null;
            String p = uri.getPath();
            if (p != null) {
                int idx = p.indexOf("/document/");
                if (idx >= 0) docId = p.substring(idx + "/document/".length());
            }
            if (docId != null) {
                String decodedDoc = Uri.decode(docId);
                if (decodedDoc.contains("Android/data/") || decodedDoc.contains("Android/obb/")) {
                    if (diag.indexOf("protected=1") < 0) diag.append("protected=1; ");
                }
                if (docId.startsWith("raw:")) {
                    path = docId.substring(4);
                } else if (docId.startsWith("primary:")) {
                    path = Environment.getExternalStorageDirectory().getAbsolutePath() + "/" + docId.substring(8);
                } else if (docId.startsWith("home:")) {
                    path = Environment.getExternalStorageDirectory().getAbsolutePath() + "/Documents/" + docId.substring(5);
                }
            }
        } catch (Throwable t) {
            diag.append("docId:").append(shortErr(t)).append("; ");
        }
        if (path == null) {
            try {
                Cursor c = cr.query(uri, new String[]{"_data"}, null, null, null);
                if (c != null) {
                    try {
                        if (c.moveToFirst()) {
                            int di = c.getColumnIndex("_data");
                            if (di >= 0) path = c.getString(di);
                        }
                    } finally { c.close(); }
                }
            } catch (Throwable ignored) {}
        }
        if (path == null) {
            try {
                String p = uri.getPath();
                if (p != null && p.length() > 0 && new File(p).exists()) path = p;
            } catch (Throwable ignored) {}
        }

        if (path != null && path.length() > 0) {
            if (path.contains("/Android/data/") || path.contains("/Android/obb/")) {
                if (diag.indexOf("protected=1") < 0) diag.append("protected=1; ");
            }
            try {
                File f = new File(path);
                if (f.exists() && f.canRead()) return new FileInputStream(f);
                diag.append("path:exists=").append(f.exists()).append(",canRead=").append(f.canRead()).append("; ");
            } catch (Throwable t) {
                diag.append("path:").append(shortErr(t)).append("; ");
            }
        }
        return null;
    }
}
