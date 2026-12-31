import { and, desc, eq, inArray, ne, notInArray } from "drizzle-orm";
import { db } from "@repo/db";
import { diagnoses, topics, videoMetrics, videos } from "@repo/db/schema";
import type {
  DiagnosisCheck,
  DiagnosisDiff,
  DiagnosisFix,
  DiagnosisPlanStep,
  DiagnosisProblem,
  DiagnosisResult,
  MetricDelta,
  ShotFlag,
  ShotMetric,
  VideoMetricsData,
} from "@repo/shared";
import { FFMPEG_BIN, runCapture } from "../ffmpeg";

/* ---------------------------------------------------------------------------
 * 一、量指标（全部确定性计算，不接模型；见需求 11.8.2）
 * ------------------------------------------------------------------------- */

export interface ClipSpan {
  /** 实际进片的秒数（已按入点/出点裁过） */
  dur: number;
}

const SCENE_THRESHOLD = 0.32;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function median(nums: number[]): number {
  if (!nums.length) return 0;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** 场景切分：选中的帧就是每个新镜头的第一帧 */
async function detectCutPoints(file: string): Promise<number[]> {
  const { stderr } = await runCapture(
    FFMPEG_BIN,
    [
      "-hide_banner",
      "-nostats",
      "-i",
      file,
      "-an",
      "-vf",
      `select='gt(scene,${SCENE_THRESHOLD})',showinfo`,
      "-f",
      "null",
      "-",
    ],
    180_000,
  );
  const times: number[] = [];
  const re = /pts_time:([0-9]+(?:\.[0-9]+)?)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stderr))) {
    const t = Number(m[1]);
    if (Number.isFinite(t)) times.push(t);
  }
  return times.sort((a, b) => a - b);
}

async function detectBlackFrames(file: string): Promise<number> {
  try {
    const { stderr } = await runCapture(
      FFMPEG_BIN,
      ["-hide_banner", "-nostats", "-i", file, "-vf", "blackdetect=d=0.2:pix_th=0.10", "-an", "-f", "null", "-"],
      180_000,
    );
    return (stderr.match(/black_start:/g) ?? []).length;
  } catch {
    return 0;
  }
}

async function detectSilenceSec(file: string): Promise<number> {
  try {
    const { stderr } = await runCapture(
      FFMPEG_BIN,
      ["-hide_banner", "-nostats", "-i", file, "-af", "silencedetect=n=-38dB:d=1", "-f", "null", "-"],
      180_000,
    );
    let total = 0;
    const re = /silence_duration:\s*([0-9]+(?:\.[0-9]+)?)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(stderr))) total += Number(m[1]);
    return total;
  } catch {
    return 0;
  }
}

/** 取某一时刻的亮度与对比度（裁掉底部 15%：竖屏素材常有硬字幕，会把亮度抬歪） */
async function sampleShot(
  file: string,
  atSec: number,
): Promise<{ luma: number | null; contrast: number | null }> {
  try {
    const { stderr } = await runCapture(
      FFMPEG_BIN,
      [
        "-hide_banner",
        "-nostats",
        "-ss",
        atSec.toFixed(3),
        "-i",
        file,
        "-frames:v",
        "1",
        "-vf",
        "crop=iw:ih*0.85:0:0,signalstats,metadata=mode=print",
        "-f",
        "null",
        "-",
      ],
      45_000,
    );
    const luma = /lavfi\.signalstats\.YAVG=([0-9.]+)/.exec(stderr);
    const high = /lavfi\.signalstats\.YHIGH=([0-9.]+)/.exec(stderr);
    const low = /lavfi\.signalstats\.YLOW=([0-9.]+)/.exec(stderr);
    return {
      luma: luma ? round2(Number(luma[1])) : null,
      contrast:
        high && low ? round2(Math.max(0, Number(high[1]) - Number(low[1]))) : null,
    };
  } catch {
    return { luma: null, contrast: null };
  }
}

/**
 * 逐帧变化量：一次扫全片，拿到每帧的 scene_score（0–1），
 * 用来判断"这个镜头里画面到底动没动"。太长的片子直接跳过，免得白等。
 */
async function detectMotionScores(file: string, duration: number): Promise<[number, number][]> {
  if (duration > 120) return [];
  try {
    const { stderr } = await runCapture(
      FFMPEG_BIN,
      [
        "-hide_banner",
        "-nostats",
        "-i",
        file,
        "-an",
        "-vf",
        "select='gte(scene,0)',metadata=mode=print",
        "-f",
        "null",
        "-",
      ],
      180_000,
    );
    const out: [number, number][] = [];
    const lines = stderr.split("\n");
    let pendingT: number | null = null;
    for (const line of lines) {
      const t = /pts_time:([0-9]+(?:\.[0-9]+)?)/.exec(line);
      if (t) {
        pendingT = Number(t[1]);
        continue;
      }
      const s = /lavfi\.scene_score=([0-9.]+)/.exec(line);
      if (s && pendingT != null) {
        out.push([pendingT, Number(s[1])]);
        pendingT = null;
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * 由切点 + 总时长得到镜头列表。
 * 检测不可信（0 个切点、平均镜长离谱、超过 30 镜）时回落到用户自己的镜头边界。
 */
function shotsFromCuts(cuts: number[], duration: number): ShotMetric[] {
  const bounds = [0, ...cuts.filter((t) => t > 0.15 && t < duration - 0.15), duration];
  const raw = bounds.slice(0, -1).map((start, i) => ({
    index: i + 1,
    start: round2(start),
    dur: round2(bounds[i + 1]! - start),
    luma: null as number | null,
  }));

  // 合并抖动造成的碎镜（<0.25 秒）
  const merged: typeof raw = [];
  for (const s of raw) {
    const prev = merged[merged.length - 1];
    if (prev && s.dur < 0.25) prev.dur = round2(prev.dur + s.dur);
    else merged.push(s);
  }
  return merged.map((s, i) => ({ ...s, index: i + 1 }));
}

function shotsFromClips(clips: ClipSpan[], duration: number): ShotMetric[] {
  let acc = 0;
  const out: ShotMetric[] = [];
  for (const c of clips) {
    const dur = round2(Math.max(0, c.dur));
    if (dur <= 0) continue;
    out.push({ index: out.length + 1, start: round2(acc), dur, luma: null });
    acc += dur;
  }
  if (!out.length) {
    return [{ index: 1, start: 0, dur: round2(duration), luma: null }];
  }
  return out;
}

/**
 * 给单个镜头打标（阈值先按经验值，跑一批真实片子再校准）
 * 只做"看得见就能算"的事：暗、过曝、画面平、几乎不动、变化过猛
 */
export function shotFlags(s: {
  dur: number;
  luma: number | null;
  contrast?: number | null;
  motion?: number | null;
}): ShotFlag[] {
  const flags: ShotFlag[] = [];
  if (s.luma != null && s.luma < 42) flags.push("dark");
  if (s.luma != null && s.luma > 205) flags.push("blown");
  // 发灰＝中间调又没明暗差；本来就该暗或该亮的画面不算灰
  if (s.contrast != null && s.contrast < 45 && s.luma != null && s.luma > 55 && s.luma < 200)
    flags.push("flat");
  if (s.motion != null && s.dur >= 2 && s.motion < 0.015) flags.push("static");
  if (s.motion != null && s.motion > 0.15) flags.push("busy");
  return flags;
}

export async function computeMetrics(
  file: string,
  duration: number,
  clips: ClipSpan[],
  hasAudio = true,
): Promise<VideoMetricsData> {
  const [cuts, blackFrames, silenceSec] = await Promise.all([
    detectCutPoints(file).catch(() => [] as number[]),
    detectBlackFrames(file),
    // 没有音轨就是全片静音，别跑 silencedetect（它会因缺音频流直接报错）
    hasAudio ? detectSilenceSec(file) : Promise.resolve(duration),
  ]);

  let detection: VideoMetricsData["detection"] = "scene";
  let shots = shotsFromCuts(cuts, duration);

  const tooMany = shots.length > 30;
  const tooShort = shots.length > 1 && median(shots.map((s) => s.dur)) < 0.35;
  const noCuts = cuts.length === 0;
  // 同色素材（例如纯彩条）切点检不出来，这时用用户自己拍的镜头边界更准
  if (noCuts || tooMany || tooShort) {
    detection = "clips";
    shots = shotsFromClips(clips, duration);
  }

  // 亮度/对比度采样：最多 16 镜，超了均匀抽（未采到的镜保持 null，界面上如实留空）
  const maxSample = 16;
  const picked =
    shots.length <= maxSample
      ? shots
      : Array.from({ length: maxSample }, (_, i) =>
          shots[Math.floor((i * (shots.length - 1)) / (maxSample - 1))]!,
        );
  for (const s of picked) {
    const sample = await sampleShot(file, s.start + Math.min(s.dur / 2, 1.5));
    s.luma = sample.luma;
    s.contrast = sample.contrast;
  }

  // 每个镜头内的画面变化量（一次扫全片，按镜头窗口取均值）
  const motionScores = await detectMotionScores(file, duration);
  if (motionScores.length) {
    for (const s of shots) {
      const inWindow = motionScores.filter(([t]) => t >= s.start && t < s.start + s.dur);
      s.motion = inWindow.length
        ? round2(inWindow.reduce((a, [, v]) => a + v, 0) / inWindow.length)
        : null;
    }
  }

  for (const s of shots) {
    s.end = round2(s.start + s.dur);
    s.flags = shotFlags(s);
  }

  const lengths = shots.map((s) => s.dur);
  const avg = lengths.reduce((a, b) => a + b, 0) / (lengths.length || 1);
  const variance = lengths.reduce((a, b) => a + (b - avg) ** 2, 0) / (lengths.length || 1);
  const cv = avg > 0 ? Math.sqrt(variance) / avg : 0;

  const withLuma = shots.filter((s) => s.luma != null);
  const lumaJumps: VideoMetricsData["lumaJumps"] = [];
  for (let i = 1; i < withLuma.length; i += 1) {
    const a = withLuma[i - 1]!;
    const b = withLuma[i]!;
    const delta = Math.abs((b.luma ?? 0) - (a.luma ?? 0));
    if (delta >= 30) lumaJumps.push({ pair: `${a.index}-${b.index}`, delta: round2(delta) });
  }

  return {
    duration: round2(duration),
    shotCount: shots.length,
    cutRate: duration > 0 ? round2((shots.length / duration) * 60) : 0,
    shotLengths: lengths,
    medianShotLen: round2(median(lengths)),
    longest: round2(Math.max(...lengths, 0)),
    shortest: round2(lengths.length ? Math.min(...lengths) : 0),
    cv: round2(cv),
    blackFrames,
    silenceSec: round2(silenceSec),
    shots,
    lumaJumps,
    detection,
    computedAt: new Date().toISOString(),
  };
}

/* ---------------------------------------------------------------------------
 * 二、规则判定（免费浅版：只判结构，不做越轴，见需求 11.8.6 第 4 条）
 * ------------------------------------------------------------------------- */

const SEVERITY_RANK: Record<DiagnosisProblem["severity"], number> = { high: 0, mid: 1, low: 2 };

const REF_FILMS: Record<string, { title: string; scene: string; why: string }> = {
  rhythm: {
    title: "《爆裂鼓手》排练室打鼓段",
    scene: "第 17 分钟前后，主角被要求重来那一段",
    why: "看它怎么用 0.5 秒的切把情绪逼上去，再突然停一个长镜",
  },
  singleShot: {
    title: "《老男孩》走廊长镜",
    scene: "崔岷植一人对一群人的侧移横移段",
    why: "看它怎么用前景遮挡换节奏，一个镜头里做出三次起伏",
  },
  light: {
    title: "《寄生虫》半地下室到豪宅",
    scene: "一家人第一次进豪宅的段落",
    why: "看它怎么在明暗差距极大的两个空间之间过渡，不让观众跳戏",
  },
  sound: {
    title: "《荒野猎人》树林遭遇战",
    scene: "开场约 12 分钟的遇袭段落",
    why: "看它没有台词时怎么靠环境音把画面撑住",
  },
  ending: {
    title: "《燃烧》结尾长镜",
    scene: "最后三分钟",
    why: "看它怎么让最后一镜留得住，而不是切走就走",
  },
  still: {
    title: "《俄罗斯方舟》",
    scene: "开头跟着视角穿过冬宫走廊那一段",
    why: "一个镜头拍了整部片却从不闷——看它怎么靠走位和光的变化，一直在给新信息",
  },
  default: {
    title: "《爱乐之城》开场公路长镜",
    scene: "开场四分钟的一镜到底",
    why: "看它怎么在一个镜头里分层放出信息",
  },
};

function problem(
  title: string,
  evidence: string,
  why: string,
  severity: DiagnosisProblem["severity"],
): DiagnosisProblem {
  return { title, evidence, why, severity };
}

interface RuleHit {
  id: string;
  family: keyof typeof REF_FILMS;
  problem: DiagnosisProblem;
  fix: string;
}

function runRules(m: VideoMetricsData): RuleHit[] {
  const hits: RuleHit[] = [];
  const n = m.shotCount;
  const first = m.shots[0];
  const last = m.shots[n - 1];
  const lengths = m.shotLengths;

  // 1) 首镜太长：观众还没看到重点就先等
  if (n >= 2 && first && first.dur >= Math.max(2.5, m.duration * 0.4)) {
    hits.push({
      id: "S1",
      family: "rhythm",
      problem: problem(
        "第一镜占得太久",
        `第 1 镜 ${m.duration ? Math.round((first.dur / m.duration) * 100) : 0}% 的时长（${first.dur}s / 全片 ${m.duration}s）`,
        "观众进片前三秒只判断一件事：要不要看下去。先给一个长空镜，等于让人先等。",
        "high",
      ),
      fix: `把第 1 镜从 ${first.dur}s 压到 2s 内，只留最能说明「这是哪儿」的那一下，剩下的交给第 2 镜`,
    });
  }

  // 2) 镜长几乎一样：节奏是一条直线
  if (n >= 3 && m.cv < 0.15) {
    hits.push({
      id: "S2",
      family: "rhythm",
      problem: problem(
        "所有镜头差不多长",
        `${n} 个镜头都在 ${Math.min(...lengths)}s～${Math.max(...lengths)}s 之间，波动 ${(m.cv * 100).toFixed(0)}%`,
        "每镜一样长，观众感受不到轻重，情绪没有起伏，看完只记得「平」。",
        "mid",
      ),
      fix: `挑一个镜头压到 0.8s（只留一个动作），再把 ${lengths.indexOf(Math.max(...lengths)) + 1} 号镜放到 4s，先做出快慢差`,
    });
  }

  // 3) 忽快忽慢但没有逻辑
  if (n >= 3 && m.cv > 0.6 && m.longest >= m.shortest * 3) {
    hits.push({
      id: "S3",
      family: "rhythm",
      problem: problem(
        "节奏忽快忽慢，中间没有过渡",
        `最短 ${m.shortest}s，最长 ${m.longest}s，相差 ${(m.longest / Math.max(m.shortest, 0.1)).toFixed(1)} 倍`,
        "快慢本身不是问题，问题是观众不知道为什么快、为什么慢。",
        "high",
      ),
      fix: `在 ${m.shots[m.shots.length - 1]?.index ?? n} 号镜之前插一个 1s 的过渡镜，让最后那个 ${m.longest}s 的长镜有理由慢下来`,
    });
  }

  // 4) 一个镜头明显超长
  if (n >= 2 && m.longest >= 6 && m.longest >= m.duration * 0.5) {
    const idx = lengths.indexOf(Math.max(...lengths)) + 1;
    hits.push({
      id: "S4",
      family: "singleShot",
      problem: problem(
        "有一个镜头太长，观众会开始走神",
        `第 ${idx} 镜 ${m.longest}s，占全片 ${Math.round((m.longest / m.duration) * 100)}%`,
        "没有新信息的长镜，观众的注意力会自己跑掉。",
        "high",
      ),
      fix: `把第 ${idx} 镜从 ${m.longest}s 切到 3s 内，剪掉重复动作的那半段；真想保留长度就加一次景别变化`,
    });
  }

  // 5) 有镜头短到看不清
  if (n >= 2 && m.shortest > 0 && m.shortest < 0.4) {
    const idx = lengths.indexOf(Math.min(...lengths)) + 1;
    hits.push({
      id: "S5",
      family: "rhythm",
      problem: problem(
        "有一镜短到看不清",
        `第 ${idx} 镜只有 ${m.shortest}s`,
        "低于 0.4 秒，观众来不及读完画面信息，只会觉得闪了一下。",
        "low",
      ),
      fix: `把第 ${idx} 镜拉到 0.6s 以上，或者干脆删掉——它现在传达不了任何信息`,
    });
  }

  // 6) 相邻两镜亮度断开
  if (m.lumaJumps.length) {
    const j = m.lumaJumps[0]!;
    hits.push({
      id: "S6",
      family: "light",
      problem: problem(
        "相邻两镜亮度跳得厉害",
        `第 ${j.pair.replace("-", " 镜和第 ")} 镜之间平均亮度差 ${j.delta}（0–255）`,
        "光一变，观众会以为换了地点/换了时间，除非你就是要这个效果。",
        "mid",
      ),
      fix: `在第 ${j.pair.split("-")[0]} 镜和第 ${j.pair.split("-")[1]} 镜之间加一个近景过渡，或者把后一镜的曝光往前一镜靠`,
    });
  }

  // 7) 没声音 / 大片静音
  if (m.silenceSec >= m.duration * 0.9) {
    hits.push({
      id: "S7",
      family: "sound",
      problem: problem(
        "全片几乎没有声音",
        `静音 ${m.silenceSec}s / 全片 ${m.duration}s`,
        "没有声音，情绪只剩画面在扛；观众会觉得「没做完」。",
        "mid",
      ),
      fix: "铺一条环境音（房间底噪、风、远处车流）就够，不用加音乐，音量压到 -30dB 左右",
    });
  } else if (m.silenceSec >= m.duration * 0.5) {
    hits.push({
      id: "S7b",
      family: "sound",
      problem: problem(
        "一半以上时间没有声音",
        `静音 ${m.silenceSec}s，占 ${Math.round((m.silenceSec / m.duration) * 100)}%`,
        "静音本身可以是手法，但如果它出现在没有动机的地方，观众只会觉得断了。",
        "low",
      ),
      fix: "把静音留给最后一镜，前面几镜补上环境音，静音才有分量",
    });
  }

  // 8) 中间有黑场
  if (m.blackFrames >= 1) {
    hits.push({
      id: "S8",
      family: "light",
      problem: problem(
        "片子中间有黑场",
        `检测到 ${m.blackFrames} 段黑场（≥0.2s）`,
        "黑场是明确的「结束」信号，放在中间会让观众以为片子断了。",
        "mid",
      ),
      fix: "把黑场从中间挪走：要么剪掉，要么留到最后当收尾，前面别停黑",
    });
  }

  // 9) 结尾收不住
  if (n >= 2 && last && last.dur < 0.6) {
    hits.push({
      id: "S9",
      family: "ending",
      problem: problem(
        "最后一镜太短，收不住",
        `第 ${last.index} 镜只有 ${last.dur}s`,
        "结尾需要一个能让观众停一下的时长，切太快等于没结尾。",
        "low",
      ),
      fix: `把最后一镜拉到 1.5s 以上，让画面自己停住，别用切走代替结束`,
    });
  }

  // 10) 只有一镜但太长
  if (n === 1 && m.duration > 8) {
    hits.push({
      id: "S10",
      family: "singleShot",
      problem: problem(
        "一个镜头撑了整条片",
        `全片 ${m.duration}s，只有 1 镜`,
        "单镜不是不行，但一镜里必须有变化（人走近、光变化、前景换），否则就是一段录像。",
        "mid",
      ),
      fix: "在这个镜头里加一次景别或机位变化：往前推一点，或者让人物走入画面中段",
    });
  }

  // 11) 切得太碎
  if (n >= 4 && m.cutRate > 40) {
    hits.push({
      id: "S11",
      family: "rhythm",
      problem: problem(
        "切得太碎，像素材拼接",
        `每分钟 ${m.cutRate} 个镜头，平均每镜 ${m.medianShotLen}s`,
        "碎切需要理由（动作连贯、情绪加速），否则观众读不到空间关系。",
        "low",
      ),
      fix: `把 ${n} 镜并成 4 镜以内：同一空间、同一动作的相邻镜头可以合成一个`,
    });
  }

  // 12) 全片曝光整体偏一头（逐镜亮度算出来的，不是猜）
  const sampled = m.shots.filter((s) => s.luma != null);
  const darks = sampled.filter((s) => s.flags?.includes("dark")).length;
  const blowns = sampled.filter((s) => s.flags?.includes("blown")).length;
  if (sampled.length >= 2 && darks / sampled.length >= 0.5) {
    const avg = round2(sampled.reduce((a, s) => a + (s.luma ?? 0), 0) / sampled.length);
    hits.push({
      id: "S12",
      family: "light",
      problem: problem(
        "整片偏暗，细节都压在阴影里",
        `${darks}/${sampled.length} 镜平均亮度低于 42，全片均值 ${avg}（0–255）`,
        "亮度不够时，观众看不清画面里发生了什么，只能靠猜，很难进入情境。",
        "high",
      ),
      fix: `把整体曝光提亮约 1 档（后期先加 gamma 0.9，或补一盏侧光），让第 ${
        sampled.find((s) => s.flags?.includes("dark"))?.index ?? 1
      } 镜的亮度落到 60 上下再导出`,
    });
  } else if (sampled.length >= 2 && blowns / sampled.length >= 0.5) {
    hits.push({
      id: "S12b",
      family: "light",
      problem: problem(
        "整片过曝，亮部糊成一片",
        `${blowns}/${sampled.length} 镜平均亮度高于 205`,
        "亮部没有层次，观众的视线找不到落点，画面会显得廉价。",
        "high",
      ),
      fix: `把整体曝光降半档到 1 档（后期减 0.5 EV 或加 gamma 1.1），重点看最亮那一镜的高光能不能收回细节`,
    });
  }

  // 13) 画面平：明暗差太小，像隔了层灰玻璃
  const flats = sampled.filter((s) => s.flags?.includes("flat")).length;
  if (sampled.length >= 2 && flats / sampled.length >= 0.6) {
    hits.push({
      id: "S13",
      family: "light",
      problem: problem(
        "画面发灰，没有明暗层次",
        `${flats}/${sampled.length} 镜的亮部与暗部差不到 45（0–255）`,
        "全是中间调的画面，看起来像蒙了一层灰，观众分不出主体和背景。",
        "mid",
      ),
      fix: "在后期把黑场压到 10 上下、白点提到 235，或者拍摄时给主体补一束方向明确的光，先做出明暗对比",
    });
  }

  // 14) 有镜头几乎不动，还占了很长时间
  const stills = m.shots.filter((s) => s.flags?.includes("static"));
  const worstStill = stills.sort((a, b) => b.dur - a.dur)[0];
  if (worstStill && worstStill.dur >= 3) {
    hits.push({
      id: "S14",
      family: "still",
      problem: problem(
        "有一个镜头几乎不动，还拖得很长",
        `第 ${worstStill.index} 镜 ${worstStill.dur}s，画面变化量 ${worstStill.motion ?? 0}（<0.015 视为静止）`,
        "镜头不动、画面里也没有新信息，观众的注意力会先跑，然后开始看手机。",
        "mid",
      ),
      fix: `让第 ${worstStill.index} 镜里出现一次变化：人物走进一步、手上有动作、或者光换一次；做不到就把这 ${worstStill.dur}s 切成一长一短两镜`,
    });
  }

  return hits.sort(
    (a, b) =>
      SEVERITY_RANK[a.problem.severity] - SEVERITY_RANK[b.problem.severity] || a.id.localeCompare(b.id),
  );
}

/* ---------------------------------------------------------------------------
 * 三、命题契合度（F-10.3 轻量版：只比结构约束，不猜内容）
 * ------------------------------------------------------------------------- */

interface TopicRuleShape {
  minShots?: number;
  maxShots?: number;
  minDurationSec?: number;
  maxDurationSec?: number;
}

function buildChecks(m: VideoMetricsData, rules: TopicRuleShape | null): DiagnosisCheck[] {
  const maxShots = rules?.maxShots ?? 8;
  const minShots = rules?.minShots ?? 1;
  const maxDur = rules?.maxDurationSec ?? 60;
  const minDur = rules?.minDurationSec ?? 3;

  const checks: DiagnosisCheck[] = [
    {
      label: `镜头数 ${m.shotCount}（要求 ${minShots}–${maxShots}）`,
      pass: m.shotCount >= minShots && m.shotCount <= maxShots,
      detail:
        m.shotCount > maxShots
          ? "镜头超了，先合并同空间的相邻镜"
          : m.shotCount < minShots
            ? "镜头不够，还差一个交代环境的镜头"
            : "符合",
    },
    {
      label: `时长 ${m.duration}s（要求 ${minDur}–${maxDur}s）`,
      pass: m.duration >= minDur && m.duration <= maxDur,
      detail:
        m.duration > maxDur
          ? "超时长，删一个重复动作的镜头就够"
          : m.duration < minDur
            ? "太短，结尾和开头都还没交代清"
            : "符合",
    },
    {
      label: "结尾留得住（末镜 ≥ 0.8s）",
      pass: (m.shots[m.shotCount - 1]?.dur ?? 0) >= 0.8,
      detail: (m.shots[m.shotCount - 1]?.dur ?? 0) >= 0.8 ? "符合" : "末镜太短",
    },
    {
      label: "有声音",
      pass: m.silenceSec < m.duration * 0.5,
      detail: m.silenceSec < m.duration * 0.5 ? "符合" : "一半以上是静音",
    },
  ];
  return checks;
}

/* ---------------------------------------------------------------------------
 * 四、组装输出
 * ------------------------------------------------------------------------- */

function buildHeadline(m: VideoMetricsData): string {
  const pace = m.cutRate >= 30 ? "偏快" : m.cutRate >= 10 ? "中速" : "偏慢";
  const way = m.shotCount === 1 ? "靠一个镜头完成" : m.shotCount <= 3 ? "靠两三镜的切换完成" : "靠剪辑推进";
  return `${m.shotCount} 个镜头、${m.duration} 秒，平均每镜 ${m.medianShotLen} 秒（每分钟 ${m.cutRate} 镜，节奏${pace}）：这是一条${way}的片子。`;
}

export function buildDiagnosis(
  m: VideoMetricsData,
  topicRules: TopicRuleShape | null,
  topicTitle: string | null = null,
): DiagnosisResult {
  const hits = runRules(m);
  const problems = hits.slice(0, 3).map((h) => h.problem);
  const fixes: DiagnosisFix[] = hits
    .slice(0, 2)
    .map((h) => ({ action: h.fix, forProblem: h.problem.title.slice(0, 4) }));

  // 只命中了 0–1 条时如实说，不硬凑 3 条；但改法要给满 2 条可执行动作
  if (fixes.length < 2) {
    const pad: DiagnosisFix[] = [
      m.shotCount >= 3
        ? {
            action: `把 ${m.shotCount} 镜里最短那镜再压 0.2s，快慢差再明显一点`,
            forProblem: "节奏",
          }
        : {
            action: "把最后一镜再多留 0.5～1 秒，让观众有时间把画面看完再走",
            forProblem: "结尾",
          },
      {
        action: "同一场戏的镜头尽量在同一光线下拍，前后曝光差别控制在半档以内",
        forProblem: "光线",
      },
    ];
    for (const p of pad) {
      if (fixes.length >= 2) break;
      if (!fixes.some((f) => f.action === p.action)) fixes.push(p);
    }
  }

  const family = hits[0]?.family ?? "default";
  const refFilm = REF_FILMS[family] ?? REF_FILMS.default!;

  return {
    version: 1,
    level: "shallow",
    engine: "rule-v1",
    headline: buildHeadline(m),
    problems,
    fixes: fixes.slice(0, 2),
    refFilm,
    checks: buildChecks(m, topicRules),
    topicScope: {
      title: topicTitle,
      bound: topicTitle != null && topicRules != null,
    },
    shots: m.shots,
    rules: hits.map((h) => h.id),
  };
}

/* ---------------------------------------------------------------------------
 * 四·二、和上一版比 + 下一步改什么（PRD 11.8.5 第三步）
 * ------------------------------------------------------------------------- */

/** 规则 id → 人话名字，用于"这一版解决了哪条 / 又冒出哪条" */
const RULE_LABELS: Record<string, string> = {
  S1: "首镜太长",
  S2: "镜长太平均",
  S3: "忽快忽慢没理由",
  S4: "单镜超长",
  S5: "短到看不清",
  S6: "相邻亮度断开",
  S7: "全片静音",
  S7b: "中间大片静音",
  S8: "中间有黑场",
  S9: "结尾收不住",
  S10: "一镜撑整片",
  S11: "切得太碎",
  S12: "整体偏暗",
  S12b: "整体过曝",
  S13: "画面发灰",
  S14: "有镜头几乎不动",
};

function mean(nums: Array<number | null | undefined>): number | null {
  const ok = nums.filter((n): n is number => typeof n === "number" && Number.isFinite(n));
  if (!ok.length) return null;
  return ok.reduce((a, b) => a + b, 0) / ok.length;
}

function countFlag(m: VideoMetricsData, f: ShotFlag): number {
  return m.shots.filter((s) => (s.flags ?? []).includes(f)).length;
}

function makeDelta(
  key: string,
  label: string,
  prev: number | null,
  now: number | null,
  unit: string,
  digits: 0 | 2,
  direction: MetricDelta["direction"],
): MetricDelta {
  const round = (n: number) => (digits === 0 ? Math.round(n) : Math.round(n * 100) / 100);
  const p = prev == null ? null : round(prev);
  const q = now == null ? null : round(now);
  const diff = p == null || q == null ? 0 : round(q - p);
  const tol = digits === 0 ? 0.5 : 0.01;
  let verdict: MetricDelta["verdict"] = "same";
  if (Math.abs(diff) > tol && direction !== "flat") {
    verdict = (direction === "up" ? diff > 0 : diff < 0) ? "better" : "worse";
  }
  return { key, label, prev: p, now: q, diff, unit, digits, direction, verdict };
}

/** 上一版指标 → 这一版指标。只比能确定性复算的数字，不做主观判断 */
export function buildDiff(
  prev: VideoMetricsData,
  now: VideoMetricsData,
  prevRules: string[],
  nowRules: string[],
): DiagnosisDiff {
  const rows: MetricDelta[] = [
    makeDelta("duration", "总时长", prev.duration, now.duration, "s", 2, "flat"),
    makeDelta("shotCount", "镜头数", prev.shotCount, now.shotCount, "镜", 0, "flat"),
    makeDelta("medianShotLen", "平均每镜", prev.medianShotLen, now.medianShotLen, "s", 2, "flat"),
    makeDelta("longest", "最长一镜", prev.longest, now.longest, "s", 2, "down"),
    makeDelta("cutRate", "每分钟镜头数", prev.cutRate, now.cutRate, "镜/分", 0, "flat"),
    makeDelta("cv", "镜长离散度", prev.cv, now.cv, "", 2, "down"),
    makeDelta("dark", "偏暗镜头", countFlag(prev, "dark"), countFlag(now, "dark"), "镜", 0, "down"),
    makeDelta("blown", "过曝镜头", countFlag(prev, "blown"), countFlag(now, "blown"), "镜", 0, "down"),
    makeDelta("flat", "发灰镜头", countFlag(prev, "flat"), countFlag(now, "flat"), "镜", 0, "down"),
    makeDelta("static", "几乎不动的镜头", countFlag(prev, "static"), countFlag(now, "static"), "镜", 0, "down"),
    makeDelta("busy", "变化过猛的镜头", countFlag(prev, "busy"), countFlag(now, "busy"), "镜", 0, "down"),
    makeDelta("lumaAvg", "全片平均亮度", mean(prev.shots.map((s) => s.luma)), mean(now.shots.map((s) => s.luma)), "", 0, "flat"),
    makeDelta("contrastAvg", "平均明暗差", mean(prev.shots.map((s) => s.contrast)), mean(now.shots.map((s) => s.contrast)), "", 0, "up"),
    makeDelta("silenceSec", "静音时长", prev.silenceSec, now.silenceSec, "s", 2, "down"),
    makeDelta("blackFrames", "黑场帧", prev.blackFrames, now.blackFrames, "帧", 0, "down"),
  ];

  const changed =
    prev.shotCount !== now.shotCount ||
    Math.abs(prev.duration - now.duration) > 0.05 ||
    prev.shotLengths.some((d, i) => Math.abs(d - (now.shotLengths[i] ?? 0)) > 0.1);

  const solved = prevRules.filter((r) => !nowRules.includes(r)).map((r) => RULE_LABELS[r] ?? r);
  const introduced = nowRules.filter((r) => !prevRules.includes(r)).map((r) => RULE_LABELS[r] ?? r);

  const plus = solved.length + rows.filter((r) => r.verdict === "better").length;
  const minus = introduced.length + rows.filter((r) => r.verdict === "worse").length;
  const verdict: DiagnosisDiff["verdict"] = plus > minus ? "better" : minus > plus ? "worse" : "same";

  const moved = rows.filter((r) => r.verdict !== "same" || (r.prev != null && r.diff !== 0));
  const highlights = moved
    .filter((r) => r.key !== "duration" && r.key !== "cutRate")
    .slice(0, 2)
    .map((r) => {
      const dir = r.diff > 0 ? "↑" : "↓";
      const num = r.digits === 0 ? `${r.prev}→${r.now}` : `${r.prev}→${r.now}`;
      return `${r.label} ${num}${r.unit}${dir}`;
    });

  let summary: string;
  if (!changed) {
    summary = "这一版和上一版的镜头结构一模一样（同一版重复诊断），结论不会变——改完素材再诊断才有新东西。";
  } else if (verdict === "better") {
    summary = `比上一版好：解决 ${solved.length} 条${introduced.length ? `，新出现 ${introduced.length} 条` : "，没有新问题"}${highlights.length ? `。${highlights.join("，")}` : ""}。`;
  } else if (verdict === "worse") {
    summary = `比上一版差：新出现 ${introduced.length} 条问题${solved.length ? `，解决 ${solved.length} 条` : ""}${highlights.length ? `。${highlights.join("，")}` : ""}。`;
  } else {
    summary = `和上一版基本持平：解决 ${solved.length} 条、新出现 ${introduced.length} 条${highlights.length ? `。${highlights.join("，")}` : ""}。`;
  }

  return { prevAt: prev.computedAt ?? null, changed, rows, solved, introduced, verdict, summary };
}

/** 下一步改什么：按"新出现的问题 → 剩下的重问题 → 命题约束"排队，最多 3 步 */
export function buildPlan(
  m: VideoMetricsData,
  hits: RuleHit[],
  diff: DiagnosisDiff | null,
  checks: DiagnosisCheck[],
): DiagnosisPlanStep[] {
  const picked: Omit<DiagnosisPlanStep, "step">[] = [];
  const push = (action: string, target: string, why: string) => {
    if (picked.length >= 3) return;
    if (picked.some((p) => p.action === action)) return;
    picked.push({ action, target, why });
  };

  // 1) 上一版没有、这一版冒出来的问题，先按回去
  if (diff && diff.introduced.length) {
    for (const label of diff.introduced.slice(0, 1)) {
      const hit = hits.find((h) => (RULE_LABELS[h.id] ?? h.id) === label);
      push(
        hit?.fix ?? `把「${label}」这条先改回去：对照上一版同位置的镜头，按原来的做法重拍或重剪`,
        label,
        "这是这一版新冒出来的问题，别叠加着改",
      );
    }
  }

  // 2) 剩下的问题按严重度排队
  for (const h of hits) {
    const label = RULE_LABELS[h.id] ?? h.id;
    if (picked.some((p) => p.target === label)) continue;
    push(h.fix, label, h.problem.severity === "high" ? "这条影响最大，先动它" : "剩下的问题里它最挡节奏");
  }

  // 3) 命题约束没过，补一条结构动作
  const failed = checks.filter((c) => !c.pass);
  if (failed.length) {
    push(
      failed[0]!.detail ? `${failed[0]!.label}：${failed[0]!.detail}` : `补上没过的约束：${failed[0]!.label}`,
      "命题约束",
      "投稿的命题要求还差这一条",
    );
  }

  // 4) 全绿：给出"下一版拍什么"的方向，而不是空着
  if (!picked.length) {
    push(
      m.shotCount >= 3
        ? "结构已经稳了，下一版换内容：同一套节奏里换一次景别或换一个空间，看观众还跟不跟得上"
        : "这一版靠一个镜头撑住了，下一版试着补一个切点，看两镜能不能讲得更有推进",
      "结构已通过",
      "结构没有硬问题，再改就是内容和表演层面了",
    );
  }

  return picked.slice(0, 3).map((p, i) => ({ step: i + 1, ...p }));
}

/* ---------------------------------------------------------------------------
 * 五、落库（浅诊断按视频唯一：重渲染时先删再写）
 * ------------------------------------------------------------------------- */

export async function analyzeVideo(opts: {
  videoId: string;
  userId: string;
  outputFile: string;
  duration: number;
  clips: ClipSpan[];
  assetId?: string | null;
  hasAudio?: boolean;
  /** 手动/异步诊断时可带上已建好的 diagnoses 行 id：直接更新它，不再新插一行 */
  diagnosisId?: string | null;
}): Promise<DiagnosisResult> {
  const metrics = await computeMetrics(opts.outputFile, opts.duration, opts.clips, opts.hasAudio ?? true);

  const topicRow = await db
    .select({ rules: topics.rules, title: topics.title })
    .from(videos)
    .leftJoin(topics, eq(topics.id, videos.topicId))
    .where(eq(videos.id, opts.videoId))
    .limit(1);

  const topicRules = (topicRow[0]?.rules ?? null) as TopicRuleShape | null;
  const topicTitle = topicRow[0]?.title ?? null;
  const result = buildDiagnosis(metrics, topicRules, topicTitle);

  // 上一版指标 + 上一版结论：用来做"这一版比上一版"和"下一步改什么"
  const prevMetricRows = await db
    .select({ metrics: videoMetrics.metrics, computedAt: videoMetrics.computedAt })
    .from(videoMetrics)
    .where(eq(videoMetrics.videoId, opts.videoId))
    .orderBy(desc(videoMetrics.computedAt))
    .limit(1);
  const prevDiagRows = await db
    .select({ score: diagnoses.score })
    .from(diagnoses)
    .where(
      and(
        eq(diagnoses.videoId, opts.videoId),
        eq(diagnoses.depth, "shallow"),
        eq(diagnoses.status, "done"),
        opts.diagnosisId ? ne(diagnoses.id, opts.diagnosisId) : undefined,
      ),
    )
    .orderBy(desc(diagnoses.createdAt))
    .limit(1);

  const prevMetrics = (prevMetricRows[0]?.metrics ?? null) as VideoMetricsData | null;
  const prevRules = ((prevDiagRows[0]?.score ?? null) as DiagnosisResult | null)?.rules ?? [];
  const diff = prevMetrics ? buildDiff(prevMetrics, metrics, prevRules, result.rules) : null;
  result.diff = diff;
  result.plan = buildPlan(metrics, runRules(metrics), diff, result.checks);

  await db.transaction(async (tx) => {
    // 指标保留历史（每次重跑一条），只留最近 10 条，避免无限增长
    await tx.insert(videoMetrics).values({
      videoId: opts.videoId,
      metrics: metrics as unknown as Record<string, unknown>,
    });
    const keep = await tx
      .select({ id: videoMetrics.id })
      .from(videoMetrics)
      .where(eq(videoMetrics.videoId, opts.videoId))
      .orderBy(desc(videoMetrics.computedAt))
      .limit(10);
    if (keep.length === 10) {
      await tx.delete(videoMetrics).where(
        and(
          eq(videoMetrics.videoId, opts.videoId),
          notInArray(
            videoMetrics.id,
            keep.map((k) => k.id),
          ),
        ),
      );
    }

    // 诊断只留最新一条给页面用：先删浅版旧行，再写本次结果
    // 只删**已经结束**的旧行：正在排队/跑的行可能是别人刚点「重新诊断」拿到的 jobId，
    // 删掉它会让那次轮询 404（界面显示「诊断失败」，其实成片已经有结论了）
    if (opts.diagnosisId) {
      await tx
        .delete(diagnoses)
        .where(
          and(
            eq(diagnoses.videoId, opts.videoId),
            eq(diagnoses.depth, "shallow"),
            ne(diagnoses.id, opts.diagnosisId),
            inArray(diagnoses.status, ["done", "failed"]),
          ),
        );
      await tx
        .update(diagnoses)
        .set({
          status: "done",
          score: result as unknown as Record<string, unknown>,
          summary: result.headline,
          error: null,
          assetId: opts.assetId ?? null,
          updatedAt: new Date(),
        })
        .where(eq(diagnoses.id, opts.diagnosisId));
    } else {
      await tx
        .delete(diagnoses)
        .where(
          and(
            eq(diagnoses.videoId, opts.videoId),
            eq(diagnoses.depth, "shallow"),
            inArray(diagnoses.status, ["done", "failed"]),
          ),
        );
      await tx.insert(diagnoses).values({
        userId: opts.userId,
        videoId: opts.videoId,
        assetId: opts.assetId ?? null,
        status: "done",
        depth: "shallow",
        score: result as unknown as Record<string, unknown>,
        summary: result.headline,
        costTokens: 0,
      });
    }
  });

  return result;
}

