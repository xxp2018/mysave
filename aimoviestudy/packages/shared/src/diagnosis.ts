/** 看片诊断（免费基础版 = 规则版）的数据结构，worker 写入、web 只读渲染 */

export interface ShotMetric {
  /** 从 1 开始 */
  index: number;
  start: number;
  dur: number;
  /** 该镜中点采样的平均亮度 0–255，取不到为 null */
  luma: number | null;
  /** 出点秒数（start + dur） */
  end?: number;
  /** 亮度对比度（YHIGH − YLOW），越大层次越分明；取不到为 null */
  contrast?: number | null;
  /** 本镜内逐帧变化量的均值（0–1），越大越"动" */
  motion?: number | null;
  /** 打标：dark 偏暗 / blown 过曝 / flat 画面平 / static 几乎不动 / busy 变化过大 */
  flags?: ShotFlag[];
}

export type ShotFlag = "dark" | "blown" | "flat" | "static" | "busy";

export interface VideoMetricsData {
  duration: number;
  shotCount: number;
  /** 每分钟镜头数，节奏的核心指标 */
  cutRate: number;
  shotLengths: number[];
  medianShotLen: number;
  longest: number;
  shortest: number;
  /** 镜长标准差 / 平均镜长，越大越忽快忽慢 */
  cv: number;
  blackFrames: number;
  silenceSec: number;
  shots: ShotMetric[];
  lumaJumps: { pair: string; delta: number }[];
  /** scene = FFmpeg 场景检测切出来的；clips = 检测不可信时回落到用户镜头边界 */
  detection: "scene" | "clips";
  computedAt: string;
}

export interface DiagnosisProblem {
  title: string;
  /** 必须能指到具体镜头或时间码 */
  evidence: string;
  why: string;
  severity: "high" | "mid" | "low";
}

export interface DiagnosisFix {
  /** 必须是可执行动作：去/加/换/提前/延后/压到/放到 */
  action: string;
  /** 对应哪条问题（问题标题前两个字即可） */
  forProblem: string;
}

export interface DiagnosisCheck {
  label: string;
  pass: boolean;
  detail: string;
}

export interface DiagnosisResult {
  version: 1;
  level: "shallow";
  engine: "rule-v1";
  /** 第一段：结构上你在做什么（不猜情绪，只说结构） */
  headline: string;
  /** 第二段：3 个具体问题 */
  problems: DiagnosisProblem[];
  /** 第三段：2 个可执行改法 */
  fixes: DiagnosisFix[];
  /** 第四段：1 部参考片，说明看哪一场 */
  refFilm: { title: string; scene: string; why: string } | null;
  /** 与命题约束的符合度（F-10.3 的轻量版：只比结构约束，不猜内容） */
  checks: DiagnosisCheck[];
  /** 这次按哪套约束判的：挂了命题就是命题自己的，没挂就是全站通用口径 */
  topicScope?: { title: string | null; bound: boolean };
  shots: ShotMetric[];
  /** 命中的规则 id，便于复算与后续 A/B */
  rules: string[];
  /** 与上一版指标的对比（第一次诊断没有上一版，为 null） */
  diff?: DiagnosisDiff | null;
  /** 下一步改什么：按这一版剩下的问题排出来的执行顺序 */
  plan?: DiagnosisPlanStep[];
}

/** 一项指标的前后变化。verdict 只在"方向明确"的指标上给出好坏 */
export interface MetricDelta {
  key: string;
  label: string;
  prev: number | null;
  now: number | null;
  /** now − prev，保留两位 */
  diff: number;
  unit: string;
  /** 数值精度：0 位或 2 位 */
  digits: 0 | 2;
  /** 越大越好 / 越小越好 / 没有好坏（比如总时长） */
  direction: "up" | "down" | "flat";
  verdict: "better" | "worse" | "same";
}

export interface DiagnosisDiff {
  /** 上一版是什么时候算的 */
  prevAt: string | null;
  /** 上一版是不是同一个文件的重复诊断（镜头数、时长都没变时视为"没改动") */
  changed: boolean;
  rows: MetricDelta[];
  /** 这一版解决了上一版的哪些问题 */
  solved: string[];
  /** 这一版新出现了哪些问题 */
  introduced: string[];
  verdict: "better" | "worse" | "same";
  /** 一句话结论 */
  summary: string;
}

export interface DiagnosisPlanStep {
  /** 从 1 开始 */
  step: number;
  /** 做什么（可执行） */
  action: string;
  /** 针对哪一条：问题标题 / 指标名 / 命题约束 */
  target: string;
  /** 为什么现在做这一步 */
  why: string;
}

export interface StoredDiagnosis {
  result: DiagnosisResult;
  summary: string;
  depth: string;
  createdAt: string;
}
