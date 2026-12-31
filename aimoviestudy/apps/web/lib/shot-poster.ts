/**
 * 分镜包长图：纯前端 canvas 画，不依赖截图服务。
 * 为什么要有长图：txt 适合自己用，长图适合丢群里让人一眼看懂镜头怎么排。
 */

export type PosterShot = {
  size: string;
  move: string;
  dur: number;
  action: string;
  prompt: string;
};

const W = 900;
const PAD = 52;
const INK = "#f2efe9";
const INK2 = "#a8a49c";
const INK3 = "#6f6b64";
const ACCENT = "#ff5a1f";
const CARD = "rgba(255,255,255,0.035)";
const LINE = "rgba(242,239,233,0.12)";

function font(weight: number, size: number): string {
  return `${weight} ${size}px "PingFang SC","Microsoft YaHei","Noto Sans SC",system-ui,sans-serif`;
}

/** 按字符折行（中文没有空格，按宽度硬折最稳） */
function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const ch of text) {
    const next = line + ch;
    if (ctx.measureText(next).width > maxWidth && line) {
      lines.push(line);
      line = ch;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}

export async function drawShotPoster(input: {
  styleLabel: string;
  toolName: string;
  totalSec: number;
  shots: PosterShot[];
}): Promise<Blob> {
  const { styleLabel, toolName, totalSec, shots } = input;

  // 先量高度：提示词每行 20px，动作每行 22px
  const measure = document.createElement("canvas").getContext("2d")!;
  const inner = W - PAD * 2;
  const promptWidth = inner - 72;
  const blocks = shots.map((s) => {
    measure.font = font(400, 15);
    const actionLines = wrap(measure, s.action || "（这一镜没写动作）", promptWidth);
    measure.font = font(400, 14);
    const promptLines = wrap(measure, s.prompt, promptWidth);
    return { s, actionLines, promptLines, h: 34 + actionLines.length * 21 + 10 + promptLines.length * 19 + 26 };
  });

  const headerH = 154;
  const tailH = 132;
  const gap = 16;
  const bodyH = blocks.reduce((sum, b) => sum + b.h + gap, 0);
  const H = Math.ceil(headerH + bodyH + tailH + PAD);

  const canvas = document.createElement("canvas");
  const scale = 2;
  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(scale, scale);

  // 底：深墨 + 顶部一点暖光
  ctx.fillStyle = "#0e0d0c";
  ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(W * 0.15, 0, 0, W * 0.15, 0, W * 0.9);
  glow.addColorStop(0, "rgba(255,90,31,0.11)");
  glow.addColorStop(1, "rgba(255,90,31,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H * 0.5);

  // 页头
  ctx.fillStyle = ACCENT;
  ctx.font = font(600, 12);
  ctx.fillText("分镜包 · 取景 QUJING", PAD, PAD + 12);

  ctx.fillStyle = INK;
  ctx.font = font(600, 34);
  const titleLines = wrap(ctx, styleLabel || "未标注风格", inner);  let y = PAD + 56;
  for (const l of titleLines.slice(0, 1)) {
    ctx.fillText(l, PAD, y);
  }
  y += 32;

  ctx.fillStyle = INK2;
  ctx.font = font(400, 14);
  ctx.fillText(
    `${shots.length} 镜 · 合计 ${totalSec} 秒 · 按「${toolName}」的写法 · ${new Date().toLocaleDateString("zh-CN")}`,
    PAD,
    y,
  );

  ctx.strokeStyle = LINE;
  ctx.beginPath();
  ctx.moveTo(PAD, y + 22);
  ctx.lineTo(W - PAD, y + 22);
  ctx.stroke();

  // 每镜一块
  y = headerH;
  for (let i = 0; i < blocks.length; i += 1) {
    const { s, actionLines, promptLines, h } = blocks[i]!;

    ctx.fillStyle = CARD;
    ctx.fillRect(PAD, y, inner, h);
    // 左侧镜号
    ctx.fillStyle = ACCENT;
    ctx.font = font(600, 26);
    ctx.fillText(String(i + 1).padStart(2, "0"), PAD + 20, y + 38);

    const x0 = PAD + 72;
    ctx.fillStyle = INK;
    ctx.font = font(600, 15);
    ctx.fillText(`${s.size} · ${s.move === "固定" ? "镜头不动" : s.move} · ${s.dur}s`, x0, y + 38);

    ctx.fillStyle = INK2;
    ctx.font = font(400, 15);
    let ty = y + 64;
    for (const l of actionLines) {
      ctx.fillText(l, x0, ty);
      ty += 21;
    }

    // 提示词框
    const boxY = ty + 2;
    const boxH = promptLines.length * 19 + 18;
    ctx.fillStyle = "rgba(255,255,255,0.04)";
    ctx.fillRect(x0, boxY, promptWidth, boxH);
    ctx.fillStyle = "rgba(255,90,31,0.55)";
    ctx.fillRect(x0, boxY, 2, boxH);
    ctx.fillStyle = "#d9d5cd";
    ctx.font = font(400, 14);
    let py = boxY + 19;
    for (const l of promptLines) {
      ctx.fillText(l, x0 + 14, py);
      py += 19;
    }

    y += h + gap;
  }

  // 页脚
  ctx.strokeStyle = LINE;
  ctx.beginPath();
  ctx.moveTo(PAD, H - tailH + 16);
  ctx.lineTo(W - PAD, H - tailH + 16);
  ctx.stroke();

  ctx.fillStyle = INK3;
  ctx.font = font(400, 13);
  const tail = [
    "怎么用：把每镜提示词粘进工具，一镜生成一条，时长按上面写的裁；回填到取景的创作台就能拿到看片诊断。",
    "本站不生成视频，只教你判断。画面用你手上的 AI 工具出。",
  ];
  let fy = H - tailH + 46;
  for (const line of tail) {
    ctx.fillStyle = line === tail[0]! ? "#8f8b84" : INK3;
    for (const l of wrap(ctx, line, inner)) {
      ctx.fillText(l, PAD, fy);
      fy += 20;
    }
    fy += 4;
  }

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("画布导出失败"));
    }, "image/png");
  });
}
