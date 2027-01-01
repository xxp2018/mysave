/**
 * 深度诊断（会员）的结果生成（v80）
 *
 * 原则与免费版一致：只判**能确定性复算**的东西，不猜内容。
 * 所以每一镜看的是「时长 × 画面变化量 × 明暗」这三件事配不配，
 * 而不是「这是不是特写、有没有越轴」—— 那两个要看清画面里的人，本版没接视觉模型，
 * 卡片和报告里都明写不做（见 scope.notMeasured）。
 *
 * 复用 worker 已经算好的 VideoMetricsData（schema 注释里就写了"深度诊断复用同一份 metrics"），
 * 所以这个文件是纯函数，不碰 ffmpeg、不碰数据库。
 */
import type {
  DeepDiagnosisResult,
  DeepPairDelta,
  DeepShotNote,
  MotionBand,
  ShotMetric,
  VideoMetricsData,
} from "@repo/shared";

const BAND_LABEL: Record<MotionBand, string> = {
  still: "安静",
  slight: "轻动",
  moving: "明显运动",
  busy: "变化过猛",
  unknown: "没测到",
};

/** 变化量分档：阈值与 worker 的 shotFlags 一致，别两处各说一套 */
export function bandOf(motion: number | null | undefined): MotionBand {
  if (motion == null || !Number.isFinite(motion)) return "unknown";
  if (motion < 0.015) return "still";
  if (motion < 0.06) return "slight";
  if (motion < 0.15) return "moving";
  return "busy";
}

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

interface Judgement {
  verdict: string;
  advice: string;
  level: DeepShotNote["level"];
}

/**
 * 单镜判定：按优先级取第一条命中的，只给一条改法。
 * 一条改法＝一个动作，别在一格里塞三个建议（照着做不了等于没给）。
 */
function judgeShot(s: ShotMetric, prev: ShotMetric | null, isLast: boolean): Judgement {
  const band = bandOf(s.motion);
  const flags = s.flags ?? [];

  // 1) 短到读不完
  if (s.dur < 0.5) {
    return {
      verdict: `${s.dur}s，不到半秒就切走了，画面信息来不及被读到`,
      advice: `把这一镜拉到 0.6s 以上，或者干脆删掉——现在它只是一闪`,
      level: "fix",
    };
  }

  // 2) 长且静：没有新信息还占着时间
  if (s.dur >= 5 && (band === "still" || band === "slight")) {
    return {
      verdict: `${s.dur}s 里画面几乎没有变化（${BAND_LABEL[band]}），中段开始观众会等`,
      advice: `在第 ${Math.max(1, Math.round(s.dur / 2))} 秒处切一刀，或者让人物在这镜里走进画面`,
      level: "fix",
    };
  }

  // 3) 太猛又撑得久：观众会累
  if (band === "busy" && s.dur >= 3) {
    return {
      verdict: `${s.dur}s 一直在大幅变化，信息量过载`,
      advice: `压到 2 秒以内，或者把这镜的移动速度放缓一半再拍`,
      level: "watch",
    };
  }

  // 4) 偏暗：细节压在阴影里
  if (flags.includes("dark")) {
    return {
      verdict: `平均亮度 ${s.luma == null ? "—" : Math.round(s.luma)}（0–255），主体埋在阴影里`,
      advice: `提亮约 1 档（后期加 gamma 0.9，或补一盏侧光），让这镜亮度落到 60 上下`,
      level: "fix",
    };
  }

  // 5) 过曝
  if (flags.includes("blown")) {
    return {
      verdict: `平均亮度 ${s.luma == null ? "—" : Math.round(s.luma)}，亮部已经糊成一片`,
      advice: `降半档曝光，先把最亮处的高光细节收回来`,
      level: "fix",
    };
  }

  // 6) 发灰
  if (flags.includes("flat")) {
    return {
      verdict: `明暗差只有 ${s.contrast == null ? "—" : Math.round(s.contrast)}，画面像蒙了层灰`,
      advice: `把这镜的黑场压到 10 上下、白点提到 235，先做出明暗对比`,
      level: "watch",
    };
  }

  // 7) 与前一镜亮度断开：会被读成换场
  if (prev?.luma != null && s.luma != null && Math.abs(s.luma - prev.luma) >= 30) {
    return {
      verdict: `从上一镜到这里亮度差 ${Math.round(Math.abs(s.luma - prev.luma))}，观众会以为换了地点`,
      advice: `把两镜曝光对齐到半档以内，或者在中间补一个近景当过渡`,
      level: "watch",
    };
  }

  // 8) 和前两镜几乎一样：连着三镜同长度同变化量，节奏是一条直线
  if (prev && band !== "unknown" && bandOf(prev.motion) === band && Math.abs(s.dur - prev.dur) <= prev.dur * 0.15) {
    return {
      verdict: `和上一镜同样是${BAND_LABEL[band]}、长度只差一点点，连着看会平`,
      advice: `把这一镜的时长或运动量换一档：要么压到一半，要么放慢一倍`,
      level: "watch",
    };
  }

  // 9) 末镜太短：收不住
  if (isLast && s.dur < 0.8) {
    return {
      verdict: `最后一镜只有 ${s.dur}s，观众还没停住就没了`,
      advice: `把末镜拉到 1.5s 以上，让画面自己停住，别用切走代替结束`,
      level: "fix",
    };
  }

  return {
    verdict: `时长、运动量、明暗都在正常区间（${BAND_LABEL[band]}）`,
    advice: `这一镜不用动，把力气留给别的镜`,
    level: "ok",
  };
}

/** 按位置把两次的镜头对齐比较。多出来的镜不算进对齐（长度都不一样了，位置就没意义） */
function buildPairDeltas(prev: VideoMetricsData, now: VideoMetricsData): DeepPairDelta[] {
  const n = Math.min(prev.shots.length, now.shots.length);
  const out: DeepPairDelta[] = [];
  for (let i = 0; i < n; i += 1) {
    const a = prev.shots[i]!;
    const b = now.shots[i]!;
    const bandPrev = bandOf(a.motion);
    const bandNow = bandOf(b.motion);
    const bits: string[] = [];
    const dDur = r2(b.dur - a.dur);
    if (Math.abs(dDur) >= 0.05) bits.push(`${dDur > 0 ? "长了" : "短了"} ${Math.abs(dDur)}s`);
    if (a.luma != null && b.luma != null && Math.abs(b.luma - a.luma) >= 8) {
      bits.push(`${b.luma > a.luma ? "亮了" : "暗了"} ${Math.round(Math.abs(b.luma - a.luma))}`);
    }
    if (bandPrev !== bandNow && bandNow !== "unknown") {
      bits.push(`变化从${BAND_LABEL[bandPrev]}变成${BAND_LABEL[bandNow]}`);
    }
    out.push({
      index: i + 1,
      durPrev: a.dur,
      durNow: b.dur,
      lumaPrev: a.luma,
      lumaNow: b.luma,
      motionPrev: a.motion ?? null,
      motionNow: b.motion ?? null,
      bandPrev,
      bandNow,
      note: bits.length ? bits.join("，") : "跟上次一样",
    });
  }
  return out;
}

function pairSummaryOf(pairs: DeepPairDelta[], prevShots: number, nowShots: number, prevAt: string | null): string {
  if (!pairs.length) {
    return prevAt
      ? "上次那版和这版没有能对齐的镜头，逐镜没法比。"
      : "这是这条片的第一份深度诊断，改完素材重渲再跑一次就能逐镜比。";
  }
  const changed = pairs.filter((p) => p.note !== "跟上次一样").length;
  if (!changed) {
    return `逐镜跟上次一模一样（${pairs.length} 镜对得上），同一版重复跑不会变结论——先改素材。`;
  }
  const shorter = pairs.filter((p) => p.durNow < p.durPrev - 0.05).length;
  const longer = pairs.filter((p) => p.durNow > p.durPrev + 0.05).length;
  const brighter = pairs.filter((p) => p.lumaPrev != null && p.lumaNow != null && p.lumaNow > p.lumaPrev + 8).length;
  const bandMoved = pairs.filter((p) => p.bandPrev !== p.bandNow && p.bandNow !== "unknown").length;
  const bits: string[] = [];
  if (shorter) bits.push(`${shorter} 镜变短`);
  if (longer) bits.push(`${longer} 镜变长`);
  if (brighter) bits.push(`${brighter} 镜变亮`);
  if (bandMoved) bits.push(`${bandMoved} 镜变化量换了档`);
  const head = `${pairs.length} 镜能按位置对上，其中 ${changed} 镜有变化`;
  const tail = nowShots !== prevShots ? `；这版多了 ${nowShots - prevShots} 镜，多出来的不进对比` : "";
  return `${head}${bits.length ? `：${bits.join("、")}` : ""}${tail}。`;
}

/** 练习建议：按最普遍的那类问题挑一个能当天做的 */
function practiceFor(notes: DeepShotNote[]): string {
  const n = (lv: DeepShotNote["level"]) => notes.filter((x) => x.level === lv).length;
  const stillLong = notes.filter((x) => (x.band === "still" || x.band === "slight") && x.dur >= 4).length;
  const busy = notes.filter((x) => x.band === "busy").length;
  if (stillLong >= 1) return "练习：同一段 3 秒的动作拍三条，分别用 0.6s、1.5s、3.0s 剪出来，只看哪一条让你想继续往下看。";
  if (busy >= 1) return "练习：把同一次移动拍两遍，第二遍速度减半，对比哪一版观众跟得上画面的变化。";
  if (notes.some((x) => /亮|暗|灰/.test(x.verdict))) return "练习：同一个机位拍三条，分别用逆光、侧光、正面光，看哪条主体和背景分得开。";
  if (n("fix") === 0) return "练习：结构已经稳了，下一支换一个空间或换一次景别，看观众还跟不跟得上。";
  return "练习：把这条片按现在的镜序重剪一遍，只动时长不动素材，看节奏能不能自己立住。";
}

const PAD_SENTENCES = [
  "拍之前先把镜头数定死，现场只解决怎么在一镜里给出新信息。",
  "同一条片子改三版就够，第四版开始是在磨细节，不是在学东西。",
  "改完重跑一次诊断，看逐镜那张表有没有真的变，别凭感觉判断。",
];

/** 组一段 180–260 字的改进计划：先放最有用的句子，超了就从后往前砍，不到再补 */
export function buildPlan200(input: {
  now: VideoMetricsData;
  noteFixes: DeepShotNote[];
  noteWatch: DeepShotNote[];
  pairSummary: string;
  hasPrev: boolean;
}): string {
  const { now, noteFixes, noteWatch, pairSummary, hasPrev } = input;
  const pace = now.cutRate >= 30 ? "偏快" : now.cutRate >= 10 ? "中速" : "偏慢";
  const s1 = `这一版 ${now.shotCount} 个镜头、${now.duration} 秒，平均每镜 ${now.medianShotLen} 秒，节奏${pace}。`;
  const s2 = noteFixes.length
    ? `逐镜看，${noteFixes
        .slice(0, 2)
        .map((x) => `第 ${x.index} 镜`)
        .join("和")}最该动：${noteFixes[0]!.advice}。`
    : "逐镜看没有必须先改的镜，先按下面的练习走。";
  const s3 = noteFixes[1]
    ? `第二件事：${noteFixes[1]!.advice}。`
    : noteWatch.length
      ? `顺手看一眼第 ${noteWatch[0]!.index} 镜：${noteWatch[0]!.advice}。`
      : "";
  const s4 = hasPrev ? `跟上次比，${pairSummary}` : "";
  const s5 = practiceFor(input.noteFixes.concat(input.noteWatch));
  const s6 = "下一支只改这两件事，一次全动就分不清是哪一步起了作用。";

  let parts = [s1, s2, s3, s4, s5, s6].filter(Boolean);
  const len = (arr: string[]) => arr.join("").length;

  // 超了：先砍对比，再砍第二条改法，最后砍练习
  while (len(parts) > 260 && parts.length > 3) {
    if (parts.includes(s4)) parts = parts.filter((p) => p !== s4);
    else if (parts.includes(s3)) parts = parts.filter((p) => p !== s3);
    else if (parts.includes(s5)) parts = parts.filter((p) => p !== s5);
    else break;
  }
  // 不够：补通用句
  for (const pad of PAD_SENTENCES) {
    if (len(parts) >= 180) break;
    if (len(parts) + pad.length > 260) continue;
    parts = parts.concat(pad);
  }
  return parts.join("");
}

export function buildDeepDiagnosis(input: {
  now: VideoMetricsData;
  prev: VideoMetricsData | null;
  quota: { used: number; limit: number };
  reportAt?: string;
}): DeepDiagnosisResult {
  const { now, prev } = input;

  const shotNotes: DeepShotNote[] = now.shots.map((s, i) => {
    const j = judgeShot(s, i > 0 ? now.shots[i - 1]! : null, i === now.shots.length - 1);
    return {
      index: s.index,
      start: s.start,
      end: s.end ?? r2(s.start + s.dur),
      dur: s.dur,
      luma: s.luma,
      contrast: s.contrast ?? null,
      motion: s.motion ?? null,
      band: bandOf(s.motion),
      bandLabel: BAND_LABEL[bandOf(s.motion)],
      verdict: j.verdict,
      advice: j.advice,
      level: j.level,
    };
  });

  const pairDeltas = prev ? buildPairDeltas(prev, now) : [];
  const pairAgainst = prev ? (prev.computedAt ?? null) : null;
  const pairSummary = pairSummaryOf(pairDeltas, prev?.shots.length ?? 0, now.shots.length, pairAgainst);

  const noteFixes = shotNotes.filter((x) => x.level === "fix");
  const noteWatch = shotNotes.filter((x) => x.level === "watch");
  const plan200 = buildPlan200({ now, noteFixes, noteWatch, pairSummary, hasPrev: !!prev });

  const headline =
    noteFixes.length === 0 && noteWatch.length === 0
      ? `${now.shotCount} 镜、${now.duration} 秒，逐镜三项（时长 / 变化量 / 明暗）全部在正常区间。`
      : `${now.shotCount} 镜、${now.duration} 秒：${noteFixes.length} 镜建议动、${noteWatch.length} 镜值得看一眼，其余 ${shotNotes.length - noteFixes.length - noteWatch.length} 镜不用改。`;

  return {
    version: 1,
    level: "deep",
    engine: "deep-v1",
    headline,
    shotNotes,
    pairDeltas,
    pairAgainst,
    pairSummary,
    plan200,
    plan200Len: plan200.length,
    scope: {
      measured: [
        "每镜时长与入出点",
        "每镜平均亮度与明暗差",
        "每镜画面变化量（分四档）",
        "与相邻镜的亮度落差",
        "跟上一次按位置逐镜对齐",
      ],
      notMeasured: [
        "景别与机位（要看清画面里的人，本版没接视觉模型）",
        "越轴与视线匹配（误报率高，免费与深度版都不判）",
        "表演与叙事（机器判不了，留给人工互评）",
      ],
    },
    quota: input.quota,
    metricsAt: now.computedAt ?? null,
    reportAt: input.reportAt ?? new Date().toISOString(),
  };
}
