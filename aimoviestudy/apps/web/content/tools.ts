/**
 * 各家用 AI 视频工具的提示词写法差异。
 * 差异不在「夸得多好听」，而在三件事：认不认中文运镜词、时长画幅给在哪、负向约束怎么写。
 * 这里只放能落地的事实：语言、运镜词表、参数尾巴。
 */

export type ShotLike = {
  size: string;
  move: string;
  action: string;
  dur: number;
};

const EN_MOVE: Record<string, string> = {
  固定: "static locked-off shot",
  推: "slow dolly in",
  拉: "slow dolly out",
  摇: "pan across",
  移: "lateral trucking shot",
  跟: "follow shot behind the subject",
  升降: "crane up",
  手持: "handheld, slight shake",
};

const ZH_MOVE: Record<string, string> = {
  固定: "镜头不动",
  推: "镜头缓推",
  拉: "镜头缓拉",
  摇: "镜头横摇",
  移: "镜头横移",
  跟: "跟拍",
  升降: "镜头升",
  手持: "手持微晃",
};

const EN_SIZE: Record<string, string> = {
  大特写: "extreme close-up",
  特写: "close-up",
  近景: "medium close-up",
  中景: "medium shot",
  中全: "medium wide shot",
  全景: "wide shot",
  远景: "extreme wide shot",
};

export type PromptTool = {
  id: string;
  name: string;
  lang: "zh" | "en";
  /** 一句话说清这家该怎么用，直接显示在界面上 */
  note: string;
  /** 一镜的提示词 */
  build: (input: { style: string; shot: ShotLike; index: number }) => string;
};

export const PROMPT_TOOLS: PromptTool[] = [
  {
    id: "kling",
    name: "可灵",
    lang: "zh",
    note: "中文直接写；运镜词它认「推/拉/摇/移/跟」，别写「镜头语言丰富」这种空话。",
    build: ({ style, shot, index }) =>
      [
        `${style}`,
        `${shot.size}，${ZH_MOVE[shot.move] ?? "镜头不动"}`,
        shot.action || "主体一个清晰的动作",
        "真实光影，皮肤与毛发有细节，不要塑料感",
        `${shot.dur} 秒，竖屏 9:16`,
        `镜${index + 1}`,
      ]
        .filter(Boolean)
        .join("，"),
  },
  {
    id: "jimeng",
    name: "即梦",
    lang: "zh",
    note: "中文写；它更吃「画面描述 + 风格 + 画幅」，把要发生的事放最前面。",
    build: ({ style, shot, index }) =>
      [
        `${shot.action || "主体一个清晰的动作"}`,
        `${shot.size}，${ZH_MOVE[shot.move] ?? "镜头不动"}`,
        style,
        "电影级布光，浅景深",
        `竖屏 9:16，${shot.dur} 秒`,
        `-镜${index + 1}-`,
      ]
        .filter(Boolean)
        .join("；"),
  },
  {
    id: "hailuo",
    name: "海螺",
    lang: "zh",
    note: "中文写；它对手持与晃动敏感，动作写具体（谁、在哪、做什么），别叠形容词。",
    build: ({ style, shot }) =>
      [
        `${shot.action || "主体一个清晰的动作"}`,
        `${shot.size}`,
        ZH_MOVE[shot.move] ?? "镜头不动",
        style,
        "自然光，无滤镜，画面干净",
        `9:16 竖屏，时长 ${shot.dur} 秒`,
      ]
        .filter(Boolean)
        .join("，"),
  },
  {
    id: "runway",
    name: "Runway",
    lang: "en",
    note: "英文短句；它吃 camera 术语（dolly / pan / follow），不要堆中文形容词的直译。",
    build: ({ style, shot }) =>
      [
        `${EN_SIZE[shot.size] ?? "medium shot"}`,
        EN_MOVE[shot.move] ?? "static shot",
        shot.action || "a clear single action",
        style,
        "cinematic lighting, shallow depth of field, 35mm, vertical 9:16",
        "no text, no watermark, no logo",
      ]
        .filter(Boolean)
        .join(", "),
  },
  {
    id: "sora",
    name: "Sora",
    lang: "en",
    note: "英文长句；一句写完「谁 + 景别 + 动作 + 镜头怎么动」，它比关键词堆叠更稳。",
    build: ({ style, shot }) =>
      [
        `A vertical 9:16 ${shot.dur}-second shot:`,
        `${EN_SIZE[shot.size] ?? "medium shot"} of a subject,`,
        shot.action || "performing one clear action",
        `camera ${EN_MOVE[shot.move] ?? "locked off"}.`,
        `${style}. Cinematic lighting, natural motion, no text or watermark.`,
      ]
        .filter(Boolean)
        .join(" "),
  },
  {
    id: "veo",
    name: "Veo",
    lang: "en",
    note: "英文；把环境音和动作分开写，它会把声音也一起生成（要静音就在负向里写 no audio）。",
    build: ({ style, shot }) =>
      [
        `${EN_SIZE[shot.size] ?? "medium shot"}, ${EN_MOVE[shot.move] ?? "static shot"}.`,
        shot.action || "one clear action.",
        `${style}.`,
        `Ambient sound only, no music, no dialogue, no text, vertical 9:16, ${shot.dur}s.`,
      ]
        .filter(Boolean)
        .join(" "),
  },
  {
    id: "generic",
    name: "通用",
    lang: "zh",
    note: "不挑工具的最小写法：风格 + 景别 + 运镜 + 动作 + 参数，四段够了。",
    build: ({ style, shot, index }) =>
      [
        `镜${index + 1}：${style}`,
        `${shot.size}，${ZH_MOVE[shot.move] ?? "镜头不动"}`,
        shot.action || "（这一镜要发生什么，写一句动作）",
        `${shot.dur} 秒，竖屏 9:16，无字幕无水印`,
      ]
        .filter(Boolean)
        .join("｜"),
  },
];

export function promptTool(id: string): PromptTool {
  return PROMPT_TOOLS.find((t) => t.id === id) ?? PROMPT_TOOLS[PROMPT_TOOLS.length - 1]!;
}
