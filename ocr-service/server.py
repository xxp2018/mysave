# -*- coding: utf-8 -*-
"""
本地数字识别服务 —— OpenCV + PaddleOCR PP-OCRv8
本机运行、永久免费、无任何云端调用或付费。

用途：接收前端「选区采集」裁剪出的数字区域图片（PNG dataURL），
用 PP-OCRv8 识别其中的数字，返回 {blue, red}。

启动：
    pip install flask opencv-python paddleocr paddlepaddle
    python ocr-service/server.py
默认监听 http://127.0.0.1:9000/ocr

接口：
    POST /ocr   JSON: {"image": "data:image/png;base64,..."}
    返回 JSON: {"blue": 0-9, "red": 0-9} 或 {"error": "..."}

说明：
- 只在本机回环地址监听，不对外暴露，数据不出本机。
- 识别结果按「从左到右」取前两个一位数字作为蓝、红值；
  若你的界面数字颜色有区分，可在 classify_by_color 里按像素颜色判定，
  或扩展返回更多字段由前端映射。
"""

import base64
import re

import cv2
import numpy as np
from flask import Flask, request, jsonify

app = Flask(__name__)

# PP-OCRv8 中英文模型（首次运行会自动下载模型到 ~/.paddleocr，之后完全离线）
# 若已自行放置模型，可传 det_model_dir / rec_model_dir 指定本地路径。
_ocr = None


def get_ocr():
    global _ocr
    if _ocr is None:
        from paddleocr import PaddleOCR
        _ocr = PaddleOCR(
            use_angle_cls=False,
            lang="ch",
            # PP-OCRv8 默认即为最新结构；如需要显式指定：
            # det_model_dir=".../det",
            # rec_model_dir=".../rec",
            show_log=False,
        )
    return _ocr


def decode_image(data_url: str):
    if "," in data_url:
        data_url = data_url.split(",", 1)[1]
    raw = base64.b64decode(data_url)
    arr = np.frombuffer(raw, np.uint8)
    return cv2.imdecode(arr, cv2.IMREAD_COLOR)


def extract_digits(img):
    """用 PP-OCRv8 识别图片，返回按 x 坐标排序的一位数字列表。"""
    result = get_ocr().ocr(img, cls=False)
    digits = []
    boxes = []
    if not result:
        return digits
    for line in result[0] or []:
        box, (text, conf) = line[0], line[1]
        xs = [p[0] for p in box]
        ys = [p[1] for p in box]
        # 逐个抠出一位数字，避免多字符连读
        matched = re.findall(r"\d", text)
        if not matched:
            continue
        for ch in matched:
            digits.append(int(ch))
            boxes.append((min(xs), min(ys)))
    # 按 x 再按 y 排序，保证从左到右
    order = sorted(range(len(digits)), key=lambda i: (boxes[i][0], boxes[i][1]))
    return [digits[i] for i in order]


def classify_by_color(img, digits):
    """
    可选：按数字框内平均色相区分蓝/红。
    这里给一个简单实现：整图 HSV 统计蓝色像素与红色像素占比。
    若蓝占比明显更高，认为主数字为蓝；反之为红。
    默认前端按「左蓝右红」顺序取前两个数字，本函数结果作为兜底参考。
    """
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    h = hsv[:, :, 0]
    s = hsv[:, :, 1]
    blue = np.sum(((h > 90) & (h < 130) & (s > 80)))
    red = np.sum((((h < 10) | (h > 170)) & (s > 80)))
    return "blue" if blue > red else "red"


@app.route("/ocr", methods=["POST"])
def ocr():
    try:
        payload = request.get_json(force=True)
        img = decode_image(payload["image"])
        if img is None:
            return jsonify({"error": "图片解码失败"}), 400
        digits = extract_digits(img)
        if len(digits) < 2:
            return jsonify({"error": "未识别到两个数字", "digits": digits}), 422
        # 约定：选区内从左到右为 蓝、红
        blue, red = digits[0], digits[1]
        return jsonify({"blue": blue, "red": red})
    except Exception as e:  # noqa
        return jsonify({"error": str(e)}), 500


@app.route("/health", methods=["GET"])
def health():
    return jsonify({"ok": True, "engine": "PP-OCRv8 + OpenCV"})


if __name__ == "__main__":
    # 仅监听本机回环，数据不出本机
    app.run(host="127.0.0.1", port=9000, debug=False)
