/**
 * 诊断规则 → 该去学哪张卡 / 查哪个术语。
 *
 * 原则：只指到"看这张卡就能明白自己错在哪"的位置，不硬凑。
 * 光线类（偏暗/过曝/发灰）L1 没有对应的整张卡，只指术语；
 * 静音、黑场这两条免费版暂时没有可去的地方，直接不给链接。
 */

export type RuleLink = {
  /** 知识卡 slug（/learn/<slug>），null 表示 L1 还没这张卡 */
  cardSlug: string | null;
  cardCode?: string;
  cardTitle?: string;
  /** 术语 id（/glossary#<id>） */
  termId: string | null;
  termLabel?: string;
  /** 一句话说明为什么指到这里 */
  why: string;
};

export const RULE_LINKS: Record<string, RuleLink> = {
  S1: {
    cardSlug: "l1-5",
    cardCode: "L1-5",
    cardTitle: "单镜头叙事入门",
    termId: "t-jcut",
    termLabel: "J Cut",
    why: "第一镜该交代什么、交代多久，这张卡讲的是同一件事",
  },
  S2: {
    cardSlug: "l1-5",
    cardCode: "L1-5",
    cardTitle: "单镜头叙事入门",
    termId: "t-pipeijianji",
    termLabel: "匹配剪辑",
    why: "镜长都一样，说明还没在用「长镜留情绪、短镜推节奏」",
  },
  S3: {
    cardSlug: "l1-5",
    cardCode: "L1-5",
    cardTitle: "单镜头叙事入门",
    termId: "t-pipeijianji",
    termLabel: "匹配剪辑",
    why: "忽快忽慢要有理由，这张卡讲怎么让切换带上动机",
  },
  S4: {
    cardSlug: "l1-1",
    cardCode: "L1-1",
    cardTitle: "镜头运动七种",
    termId: "t-yunjing",
    termLabel: "运镜",
    why: "一个镜头撑太久时，缺的往往不是内容而是运动",
  },
  S5: {
    cardSlug: "l1-5",
    cardCode: "L1-5",
    cardTitle: "单镜头叙事入门",
    termId: "t-jcut",
    termLabel: "J Cut",
    why: "短到看不清的镜头多半是切早了，声音先入是常用解法",
  },
  S6: {
    cardSlug: null,
    termId: "t-guangquan",
    termLabel: "光圈",
    why: "相邻两镜亮度差太大，本质是曝光没统一",
  },
  S7: {
    cardSlug: null,
    termId: null,
    why: "静音这一条暂时没有对应卡片，先按改法铺环境音",
  },
  S7b: {
    cardSlug: null,
    termId: null,
    why: "静音这一条暂时没有对应卡片，先按改法把静音挪到最后",
  },
  S8: {
    cardSlug: null,
    termId: null,
    why: "黑场这一条暂时没有对应卡片，先按改法把黑场挪走",
  },
  S9: {
    cardSlug: "l1-5",
    cardCode: "L1-5",
    cardTitle: "单镜头叙事入门",
    termId: "t-lcut",
    termLabel: "L Cut",
    why: "结尾收不住，多半是画面走了声音也走了",
  },
  S10: {
    cardSlug: "l1-5",
    cardCode: "L1-5",
    cardTitle: "单镜头叙事入门",
    termId: "t-yunjing",
    termLabel: "运镜",
    why: "一镜到底不是不行，但镜头里得有变化",
  },
  S11: {
    cardSlug: "l1-5",
    cardCode: "L1-5",
    cardTitle: "单镜头叙事入门",
    termId: "t-jcut",
    termLabel: "J Cut",
    why: "切得太碎时要学会合并，这张卡讲怎么用声音代替切点",
  },
  S12: {
    cardSlug: null,
    termId: "t-guangquan",
    termLabel: "光圈",
    why: "整体偏暗先检查曝光，而不是后期硬拉",
  },
  S12b: {
    cardSlug: null,
    termId: "t-guangquan",
    termLabel: "光圈",
    why: "整体过曝是高光先死，补不回来",
  },
  S13: {
    cardSlug: null,
    termId: "t-goutu",
    termLabel: "构图",
    why: "画面发灰不是亮度问题，是明暗层次没建立",
  },
  S14: {
    cardSlug: "l1-2",
    cardCode: "L1-2",
    cardTitle: "运动的意义判断",
    termId: "t-yunjing",
    termLabel: "运镜",
    why: "镜头不动又没有内部变化，观众会先走神",
  },
};

export function ruleLink(ruleId: string | undefined): RuleLink | null {
  if (!ruleId) return null;
  return RULE_LINKS[ruleId] ?? null;
}

/** 规则 id → 中文短名（和 worker 里 RULE_LABELS 保持一致，这里只用于页面展示） */
export const RULE_SHORT: Record<string, string> = {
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

/** 这张卡能解释哪些诊断问题（学习卡页反向指回去） */
export function rulesForCard(slug: string): { id: string; label: string }[] {
  return Object.entries(RULE_LINKS)
    .filter(([, v]) => v.cardSlug === slug)
    .map(([id]) => ({ id, label: RULE_SHORT[id] ?? id }));
}
