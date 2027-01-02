import { ALL_CARDS } from "./learn";

/**
 * 动态流里的「学习钩子卡」（v92，PRD 6.4 / F-4.12）。
 *
 * 为什么插卡：动态流与推荐流是「看别人拍了什么」的地方，纯刷片子学不到东西、
 * 也不产出；6.4 的风控那条写得很直白 ——「每 5–8 条插学习钩子卡，把『刷片转投稿』
 * 列为核心考核指标」。这里按**固定间隔**插，位置确定（同一批数据每次都在同一处），
 * 不随机、不个性化，验收能数得出来。
 *
 * 两种卡轮流（F-4.12 要的是「这道题你也能交」直接跳对应作业，6.4 要的是学习入口）：
 *  - `learn`：一张知识卡 → `/learn/<slug>`（学会一样再走）
 *  - `topic`：今日命题 → `/topic/<id>`（这道题你也能交）
 * 有今日命题才插 `topic` 卡；没有就全插 `learn`，不会出现空卡。
 */

export const HOOK_EVERY = 6;

/** 引子按槽位轮流 —— 也是确定性的，不随机。别在引子里写死分钟数：卡上的分钟来自卡片本身 */
const KICKERS = [
  "看片前先花几分钟",
  "这条片子的手法，卡里拆过",
  "看不懂就回头补一眼",
  "别只刷，学会一样再走",
];

/** 命题卡的引子（F-4.12 原话） */
const TOPIC_KICKERS = ["这道题你也能交", "换你拍，你会怎么拍", "同题不同解，交一条试试"];

export interface FeedHook {
  kind: "learn" | "topic";
  key: string;
  kicker: string;
  code: string;
  title: string;
  line: string;
  minutes: number | null;
  tag: string;
  href: string;
  /** 卡右下角那句动作，两型不一样（「去读这一卡」/「去交片」） */
  cta: string;
}

export interface TopicLite {
  id: string;
  title: string;
}

/** 把 lead 掐成一句（不超过 44 字，句末补齐标点） */
function firstSentence(lead: string, max = 44): string {
  const head = lead.split("。")[0] ?? lead;
  const cut = head.length > max ? `${head.slice(0, max)}…` : head;
  return /[。！？…]$/.test(cut) ? cut : `${cut}。`;
}

function learnHook(slot: number): FeedHook {
  const idx = ((slot % ALL_CARDS.length) + ALL_CARDS.length) % ALL_CARDS.length;
  // noUncheckedIndexedAccess 下要显式兜一层；ALL_CARDS 是手写常量，实际不会空
  const card = ALL_CARDS[idx] ?? ALL_CARDS[0];
  if (!card) throw new Error("知识卡表是空的：content/learn.ts 的 ALL_CARDS");
  const kicker = KICKERS[((slot % KICKERS.length) + KICKERS.length) % KICKERS.length] ?? KICKERS[0] ?? "看片前先花 12 分钟";
  return {
    kind: "learn",
    key: `hook-learn-${slot}-${card.slug}`,
    kicker,
    code: card.code,
    title: card.title,
    line: firstSentence(card.lead),
    minutes: card.minutes,
    tag: card.tag,
    href: `/learn/${card.slug}`,
    cta: "去读这一卡 ↗",
  };
}

function topicHook(slot: number, topic: TopicLite): FeedHook {
  const kicker = TOPIC_KICKERS[((slot % TOPIC_KICKERS.length) + TOPIC_KICKERS.length) % TOPIC_KICKERS.length] ?? TOPIC_KICKERS[0] ?? "这道题你也能交";
  return {
    kind: "topic",
    key: `hook-topic-${slot}-${topic.id}`,
    kicker,
    code: "TOPIC",
    title: topic.title,
    line: "交一条三镜短片就算完成，写完分镜稿再拍，评论区有人给你逐镜意见。",
    minutes: null,
    tag: "今日命题",
    // F-4.12「直接跳对应作业」：现有产品里「这道题」的落点是专题页的单个命题（`?t=<id>`），
    // 那页上有「去交片」直接进创作台，所以不另造 `/topic/[id]` 路由。
    href: `/topic?t=${topic.id}`,
    cta: "去交片 ↗",
  };
}

/**
 * 第 slot 张钩子卡（0 起）：有今日命题时 `learn / topic / learn / topic …` 交替，
 * 没有就一路 `learn`（按知识卡顺序轮）。
 */
export function pickHook(slot: number, topic?: TopicLite | null): FeedHook {
  if (topic && slot % 2 === 1) return topicHook(slot, topic);
  return learnHook(topic ? Math.floor(slot / 2) : slot);
}

export type FeedRow<T> = { type: "item"; item: T } | { type: "hook"; hook: FeedHook };

/**
 * 按 `every` 条一插，返回带类型的序列。少于 `every` 条时**一条都不插** ——
 * 一屏三条片子配一张课卡，会像广告。
 */
export function interleaveHooks<T>(items: T[], every = HOOK_EVERY, topic?: TopicLite | null): FeedRow<T>[] {
  const rows: FeedRow<T>[] = [];
  if (items.length < every) return items.map((item) => ({ type: "item", item }));
  let slot = 0;
  items.forEach((item, i) => {
    rows.push({ type: "item", item });
    if ((i + 1) % every === 0 && i + 1 < items.length) {
      rows.push({ type: "hook", hook: pickHook(slot, topic) });
      slot += 1;
    }
  });
  return rows;
}

/** 一批条目里会插几张钩子卡（验收与页面文案共用，别两处各算一次） */
export function hookCountFor(total: number, every = HOOK_EVERY): number {
  if (total < every) return 0;
  return Math.ceil(total / every) - 1;
}
