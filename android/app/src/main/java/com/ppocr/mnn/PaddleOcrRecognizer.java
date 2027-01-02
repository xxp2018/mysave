package com.ppocr.mnn;

/**
 * PP-OCRv6（MNN 引擎）原生绑定。
 *
 * 本类只声明与预编译库 libppocr_jni.so 对应的 JNI 方法，不做任何业务逻辑；
 * 原生库来自开源项目 https://github.com/xxddccaa/ppocr-v6-mnn-android （Apache-2.0），
 * 其中 libMNN.so 为阿里巴巴 MNN 推理引擎（Apache-2.0）。
 *
 * 说明：该项目的 AAR 还带有 OpenCV（det 预处理）与 Kotlin 封装（整页 det+rec 流水线）。
 * 本应用只需要「对已裁好的单个数字做 rec 识别」，自己用 Java 完成缩放/归一化/CTC 解码，
 * 因此只取用它的原生库（libMNN.so + libppocr_jni.so），不引入 OpenCV（AAR 解压后 ~112MB）
 * 也不引入 Kotlin 运行时。类名与原生函数名必须保持 com.ppocr.mnn.PaddleOcrRecognizer，
 * 否则 JNI 符号对不上。
 */
public final class PaddleOcrRecognizer {
    private PaddleOcrRecognizer() {}

    /** 显式加载原生库（放这里而不是 static 块，调用方可以 try/catch 兜底非 arm64 设备） */
    public static void loadLibraries() {
        System.loadLibrary("MNN");
        System.loadLibrary("ppocr_jni");
    }

    public static native long nativeInit();

    public static native void nativeLoadDet(long handle, String path);

    public static native void nativeLoadRec(long handle, String path);

    public static native float[] nativeRunDet(long handle, float[] imgData, int imgH, int imgW);

    /** 返回 [1,T,C] 的展平结果，末尾多一个元素存 T（序列长度） */
    public static native float[] nativeRunRec(long handle, float[] imgData, int targetW);

    public static native void nativeRelease(long handle);
}
