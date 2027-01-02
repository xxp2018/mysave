# 预测系统混淆 / 压缩保留规则（v1.53 起开启 minifyEnabled + shrinkResources）

# ---- 本应用原生层：Capacitor 插件由 JS 按名称反射调用，必须保留 ----
-keep class com.example.datamonitor.** { *; }

# ---- Capacitor 框架：注解、插件方法、WebView 回调 ----
-keep class com.getcapacitor.** { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin public class * { *; }
-keepclassmembers class * extends com.getcapacitor.Plugin {
    @com.getcapacitor.PluginMethod public <methods>;
    @com.getcapacitor.annotation.PermissionCallback public <methods>;
    @com.getcapacitor.annotation.ActivityCallback public <methods>;
    @com.getcapacitor.annotation.Permission public <methods>;
}
-keepattributes RuntimeVisibleAnnotations, RuntimeVisibleParameterAnnotations, AnnotationDefault

# ---- ML Kit 文本识别：bundled 模型通过反射加载 tflite 引擎 ----
-keep class com.google.mlkit.** { *; }
-keep class com.google.android.gms.** { *; }
-keep class com.google.android.odml.** { *; }
-dontwarn com.google.mlkit.**
-dontwarn com.google.android.gms.**

# ---- Tesseract 兜底引擎（JNI 绑定方法名不能被混淆）----
-keep class com.googlecode.tesseract.android.** { *; }
-keep class com.googlecode.leptonica.android.** { *; }
# ---- PP-OCRv6（MNN）原生库（JNI 符号按类名/方法名绑定，不能被混淆或裁剪）----
-keep class com.ppocr.mnn.** { *; }
-keepclasseswithmembernames class * {
    native <methods>;
}

# ---- Android 组件：清单里声明的入口不能被裁剪 ----
-keep class * extends android.app.Activity { *; }
-keep class * extends android.app.Service { *; }
-keep class * extends android.appwidget.AppWidgetProvider { *; }
-keep class * extends android.content.BroadcastReceiver { *; }
-keep class * extends android.content.ContentProvider { *; }

# ---- 保留行号用于崩溃定位，同时隐藏源码文件名 ----
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
