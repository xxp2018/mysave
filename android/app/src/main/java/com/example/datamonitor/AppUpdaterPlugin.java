package com.example.datamonitor;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Locale;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * 应用内更新插件：下载 OSS 上的更新包（ZIP 内含 APK，或直接是 APK），解压到应用缓存目录，
 * 然后在已获得「安装未知来源应用」权限的前提下调起系统安装界面。
 *
 * JS 接口：
 *   downloadAndInstall({url, fileName, sha256}) -> {ok}
 *       sha256 为下载包（ZIP/APK）的 SHA-256，提供时先校验再安装，防止清单被篡改。
 *   getAbi() -> {abi}  返回设备主 ABI，供前端选择 universal / arm64 包。
 * 事件：
 *   updateProgress {percent, received, total}
 */
@CapacitorPlugin(name = "AppUpdater", requestCodes = {7301})
public class AppUpdaterPlugin extends Plugin {

    private static final int REQ_INSTALL_PERMISSION = 7301;
    private static final long MAX_DOWNLOAD_BYTES = 200L * 1024 * 1024;
    private static final long MAX_EXTRACT_BYTES = 300L * 1024 * 1024;

    private PluginCall pendingInstallCall;
    private File pendingApkFile;

    /** 返回设备主 ABI，前端据此选择 universal / arm64 更新包 */
    @PluginMethod
    public void getAbi(final PluginCall call) {
        JSObject r = new JSObject();
        String abi = "";
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            String[] abis = Build.SUPPORTED_ABIS;
            if (abis != null && abis.length > 0) abi = abis[0];
        } else {
            abi = Build.CPU_ABI;
        }
        r.put("abi", abi == null ? "" : abi);
        call.resolve(r);
    }

    @PluginMethod
    public void downloadAndInstall(final PluginCall call) {
        final String url = call.getString("url");
        if (url == null || url.trim().isEmpty()) {
            call.reject("缺少更新包下载地址");
            return;
        }
        final String fileName = call.getString("fileName", "predict-update.apk");
        final String expectedSha = call.getString("sha256");
        new Thread(new Runnable() {
            @Override
            public void run() {
                File downloaded = null;
                try {
                    File dir = new File(getContext().getCacheDir(), "updates");
                    if (!dir.exists() && !dir.mkdirs()) {
                        throw new IOException("无法创建更新缓存目录");
                    }
                    downloaded = new File(dir, "download.part");
                    long total = download(url.trim(), downloaded);
                    // 完整性校验：哈希不符立即丢弃，绝不调起安装
                    if (expectedSha != null && !expectedSha.trim().isEmpty()) {
                        String actual = sha256File(downloaded);
                        if (!expectedSha.trim().equalsIgnoreCase(actual)) {
                            throw new IOException("更新包完整性校验失败，已丢弃下载内容");
                        }
                    }
                    File apk = new File(dir, sanitizeName(fileName));
                    if (apk.exists()) apk.delete();
                    boolean ok = extractApk(downloaded, apk);
                    if (!downloaded.delete()) {
                        // 缓存文件清理失败不影响安装流程
                    }
                    if (!ok || !apk.exists() || apk.length() < 1024) {
                        throw new IOException("更新包里没有找到有效的 APK 文件");
                    }
                    final File apkFile = apk;
                    runOnUi(new Runnable() {
                        @Override
                        public void run() {
                            maybeInstall(call, apkFile);
                        }
                    });
                } catch (Throwable t) {
                    if (downloaded != null && downloaded.exists()) downloaded.delete();
                    call.reject("下载更新失败：" + (t.getMessage() == null ? t.toString() : t.getMessage()));
                }
            }
        }, "app-updater").start();
    }

    /** 下载到指定文件，返回 Content-Length（未知返回 -1）；每 1% 推送一次进度事件 */
    private long download(String urlStr, File outFile) throws IOException {
        HttpURLConnection conn = null;
        try {
            URL u = new URL(urlStr);
            conn = (HttpURLConnection) u.openConnection();
            conn.setInstanceFollowRedirects(true);
            conn.setConnectTimeout(20000);
            conn.setReadTimeout(30000);
            conn.setRequestProperty("User-Agent", "PredictSystem-Updater");
            int code = conn.getResponseCode();
            if (code != HttpURLConnection.HTTP_OK) {
                throw new IOException("服务器返回 HTTP " + code);
            }
            long total = -1;
            String len = conn.getHeaderField("Content-Length");
            if (len != null) {
                try { total = Long.parseLong(len); } catch (NumberFormatException ignored) {}
            }
            InputStream is = new BufferedInputStream(conn.getInputStream());
            OutputStream os = new BufferedOutputStream(new FileOutputStream(outFile));
            long received = 0;
            int lastPercent = -1;
            try {
                byte[] buf = new byte[16384];
                int n;
                while ((n = is.read(buf)) > 0) {
                    os.write(buf, 0, n);
                    received += n;
                    if (received > MAX_DOWNLOAD_BYTES) {
                        throw new IOException("更新包体积异常，已中止下载");
                    }
                    if (total > 0) {
                        final int pct = (int) Math.min(100, received * 100 / total);
                        if (pct != lastPercent) {
                            lastPercent = pct;
                            emitProgress(pct, received, total);
                        }
                    }
                }
            } finally {
                try { os.close(); } catch (Throwable ignored) {}
                try { is.close(); } catch (Throwable ignored) {}
            }
            if (received <= 0) throw new IOException("下载内容为空");
            if (total <= 0) emitProgress(100, received, received);
            return total;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    /** 计算文件 SHA-256，返回小写十六进制字符串 */
    private static String sha256File(File file) throws IOException {
        MessageDigest md;
        try {
            md = MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IOException("设备不支持 SHA-256");
        }
        InputStream is = new BufferedInputStream(new FileInputStream(file));
        try {
            byte[] buf = new byte[16384];
            int n;
            while ((n = is.read(buf)) > 0) md.update(buf, 0, n);
        } finally {
            try { is.close(); } catch (Throwable ignored) {}
        }
        byte[] digest = md.digest();
        StringBuilder sb = new StringBuilder(digest.length * 2);
        for (byte b : digest) sb.append(String.format("%02x", b & 0xff));
        return sb.toString();
    }

    private void emitProgress(final int percent, final long received, final long total) {
        runOnUi(new Runnable() {
            @Override
            public void run() {
                JSObject d = new JSObject();
                d.put("percent", percent);
                d.put("received", received);
                d.put("total", total);
                notifyListeners("updateProgress", d);
            }
        });
    }

    /**
     * 更新包可能是 ZIP（内含 APK）或直接就是 APK：
     * 先找 ZIP 里的 .apk 条目并解出来；找不到时若本身就是 APK（内含 AndroidManifest.xml）则直接复制。
     */
    private boolean extractApk(File downloaded, File outApk) throws IOException {
        // 第一遍：寻找包内的 .apk 条目
        ZipInputStream zis = new ZipInputStream(new BufferedInputStream(new FileInputStream(downloaded)));
        try {
            ZipEntry e;
            while ((e = zis.getNextEntry()) != null) {
                String name = e.getName();
                if (e.isDirectory()) continue;
                if (name.toLowerCase(Locale.US).endsWith(".apk")) {
                    OutputStream os = new BufferedOutputStream(new FileOutputStream(outApk));
                    long written = 0;
                    try {
                        byte[] buf = new byte[16384];
                        int n;
                        while ((n = zis.read(buf)) > 0) {
                            os.write(buf, 0, n);
                            written += n;
                            if (written > MAX_EXTRACT_BYTES) throw new IOException("APK 解压体积异常");
                        }
                    } finally {
                        try { os.close(); } catch (Throwable ignored) {}
                    }
                    return written > 0;
                }
            }
        } catch (Exception e) {
            // 不是合法 ZIP，走下面的直接 APK 判断
        } finally {
            try { zis.close(); } catch (Throwable ignored) {}
        }

        // 第二遍：判断下载文件本身是否就是一个 APK（APK 也是 ZIP，根目录有 AndroidManifest.xml）
        ZipInputStream zis2 = new ZipInputStream(new BufferedInputStream(new FileInputStream(downloaded)));
        try {
            ZipEntry e;
            while ((e = zis2.getNextEntry()) != null) {
                if ("AndroidManifest.xml".equals(e.getName())) {
                    copyFile(downloaded, outApk);
                    return true;
                }
            }
        } catch (Exception ignored) {
        } finally {
            try { zis2.close(); } catch (Throwable ignored) {}
        }
        return false;
    }

    private void copyFile(File src, File dst) throws IOException {
        InputStream is = new BufferedInputStream(new FileInputStream(src));
        OutputStream os = new BufferedOutputStream(new FileOutputStream(dst));
        try {
            byte[] buf = new byte[16384];
            int n;
            long written = 0;
            while ((n = is.read(buf)) > 0) {
                os.write(buf, 0, n);
                written += n;
                if (written > MAX_EXTRACT_BYTES) throw new IOException("APK 体积异常");
            }
        } finally {
            try { os.close(); } catch (Throwable ignored) {}
            try { is.close(); } catch (Throwable ignored) {}
        }
    }

    /** 已具备安装权限则直接调起安装；否则先跳到系统「安装未知来源应用」授权页 */
    private void maybeInstall(final PluginCall call, final File apkFile) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && !getContext().getPackageManager().canRequestPackageInstalls()) {
            pendingInstallCall = call;
            pendingApkFile = apkFile;
            try {
                Intent intent = new Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getContext().getPackageName()));
                startActivityForResult(call, intent, REQ_INSTALL_PERMISSION);
            } catch (Throwable t) {
                pendingInstallCall = null;
                pendingApkFile = null;
                call.reject("无法打开安装权限设置：" + t.getMessage());
            }
            return;
        }
        installApk(call, apkFile);
    }

    @Override
    protected void handleOnActivityResult(int requestCode, int resultCode, Intent data) {
        super.handleOnActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_INSTALL_PERMISSION) return;
        PluginCall call = pendingInstallCall;
        File apkFile = pendingApkFile;
        pendingInstallCall = null;
        pendingApkFile = null;
        if (call == null) return;
        if (apkFile == null || !apkFile.exists()) {
            call.reject("安装包已失效，请重新下载更新");
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && !getContext().getPackageManager().canRequestPackageInstalls()) {
            call.reject("未开启「允许安装未知来源应用」权限");
            return;
        }
        installApk(call, apkFile);
    }

    private void installApk(PluginCall call, File apkFile) {
        try {
            Context ctx = getContext();
            Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apkFile);
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            ctx.startActivity(intent);
            JSObject r = new JSObject();
            r.put("ok", true);
            call.resolve(r);
        } catch (Throwable t) {
            call.reject("无法调起安装界面：" + t.getMessage());
        }
    }

    private void runOnUi(Runnable r) {
        Activity activity = getActivity();
        if (activity != null) activity.runOnUiThread(r);
    }

    private static String sanitizeName(String name) {
        String n = name == null ? "" : name.replace("\\", "_").replace("/", "_").trim();
        if (n.isEmpty()) n = "predict-update.apk";
        if (!n.toLowerCase(Locale.US).endsWith(".apk")) n = n + ".apk";
        return n;
    }
}
