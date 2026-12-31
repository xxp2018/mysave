import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { comments, events, shotExports, users, videoTags, tags, videos } from "@repo/db/schema";

/**
 * /admin 数据看板的数据层。
 *
 * 口径一律按需求文档走：
 * - 5.1.9 的首页 4 指标（人数 ÷ 首页 UV）
 * - 13 章的漏斗与产品指标（关卡完成率、风格覆盖率、刷片完播率、刷片转投稿……）
 *
 * 人（UV）怎么认：登录了看 user_id，没登录看 meta.vid（前端 localStorage 里的匿名 id）。
 * 这是「人数」而不是「次数」，所以每个指标先取人集合再算比例，不是拿事件条数相除。
 */

const DAYS = 7;

export type Verdict = "good" | "watch" | "bad" | "na";

export interface Metric {
  key: string;
  label: string;
  value: string;
  /** 目标线展示，如「≥ 35%」 */
  target: string;
  /** 达成度：0–1，用于画进度条；null 表示没有分母 */
  ratio: number | null;
  verdict: Verdict;
  hint: string;
}

export interface Dashboard {
  since: Date;
  days: number;
  homeUV: number;
  home: Metric[];
  funnel: Metric[];
  product: Metric[];
}

const pct = (num: number, den: number): number | null => (den > 0 ? Math.round((num / den) * 1000) / 10 : null);
const fmtPct = (v: number | null): string => (v === null ? "--" : `${v}%`);

/** 某个事件在窗口内「有多少人」：登录用户 + 匿名 vid 去重 */
async function peopleOf(name: string, since: Date): Promise<Set<string>> {
  const person = sql<string | null>`coalesce(${events.userId}, ${events.meta} ->> 'vid')`;
  const rows = await db
    .select({ p: person })
    .from(events)
    .where(and(eq(events.name, name), gte(events.createdAt, since)))
    .groupBy(person);
  return new Set(rows.map((r) => r.p).filter((v): v is string => typeof v === "string" && v.length > 0));
}

/** 「高了好」的指标：达标 good，差 15% 内 watch，再差 bad */
function upVerdict(value: number | null, target: number): Verdict {
  if (value === null) return "na";
  if (value >= target) return "good";
  if (value >= target * 0.85) return "watch";
  return "bad";
}

/** 「低了好」的指标（跳出率）：达标 good，超 15% 内 watch，再高 bad */
function downVerdict(value: number | null, target: number): Verdict {
  if (value === null) return "na";
  if (value <= target) return "good";
  if (value <= target * 1.15) return "watch";
  return "bad";
}

export async function getDashboard(): Promise<Dashboard> {
  const since = new Date(Date.now() - DAYS * 24 * 3600 * 1000);

  const [homeView, homeScroll, topicClick, uploadClick, reelsClick, reelsView, submit, watchOpenRows, coverRow, reelsFunnel] =
    await Promise.all([
      peopleOf("home_view", since),
      peopleOf("home_scroll", since),
      peopleOf("home_topic_click", since),
      peopleOf("home_upload_click", since),
      peopleOf("home_reels_click", since),
      peopleOf("reels_view", since),
      peopleOf("video_submit", since),
      db
        .select({
          n: sql<number>`count(*)::int`,
          done80: sql<number>`count(*) filter (where nullif(${events.meta} ->> 'ratio', '')::numeric >= 0.8)::int`,
        })
        .from(events)
        .where(and(eq(events.name, "watch_progress"), gte(events.createdAt, since))),
      // 风格覆盖率的分母：在架作品数；分子在下面用 A 维标签 id 反查（不用相关子查询，好核对）
      db
        .select({ published: sql<number>`count(*)::int` })
        .from(videos)
        .where(eq(videos.status, "published")),
      // 精选曝光 → 点击（次数口径：几张卡被看到 / 被点了，不是人数）
      db
        .select({
          impression: sql<number>`count(*) filter (where ${events.name} = 'reels_impression')::int`,
          click: sql<number>`count(*) filter (where ${events.name} = 'reels_click')::int`,
        })
        .from(events)
        .where(and(inArray(events.name, ["reels_impression", "reels_click"]), gte(events.createdAt, since))),
    ]);

  const watchOpen = watchOpenRows[0]?.n ?? 0;
  const watchDone = watchOpenRows[0]?.done80 ?? 0;
  // 分子是「播到 80% 的次数」，分母是「打开播放页的次数」；开发期数据可能分子大于分母，钳到 100 免得看板出现 133%
  const rawCompletion = pct(watchDone, watchOpen);
  const completion = rawCompletion === null ? null : Math.min(100, rawCompletion);

  const homeUV = homeView.size;
  const topicHit = [...topicClick].filter((p) => homeView.has(p)).length;
  const uploadHit = [...uploadClick].filter((p) => homeView.has(p)).length;
  const reelsHit = [...reelsClick].filter((p) => homeView.has(p)).length;
  const bounced = [...homeView].filter((p) => !homeScroll.has(p)).length;

  const toTopic = pct(topicHit, homeUV);
  const toUpload = pct(uploadHit, homeUV);
  const toReels = pct(reelsHit, homeUV);
  const bounce = pct(bounced, homeUV);

  // 刷片转投稿：既看过刷片、又真的投了稿的人
  const reelsUV = reelsView.size;
  const reelsToSubmit = [...submit].filter((p) => reelsView.has(p)).length;
  const reelsSubmit = pct(reelsToSubmit, reelsUV);

  const [regRows, activeRows, l2Rows, commentRows, densityRows, aTagRows] = await Promise.all([
    db.select({ n: sql<number>`count(*)::int` }).from(users),
    db
      .select({ n: sql<number>`count(distinct ${videos.authorId})::int` })
      .from(videos)
      .innerJoin(users, eq(users.id, videos.authorId))
      .where(sql`${videos.createdAt} <= ${users.createdAt} + interval '7 days'`),
    db
      .select({ n: sql<number>`count(distinct ${shotExports.userId})::int` })
      .from(shotExports)
      .where(gte(shotExports.shots, 8)),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(comments)
      .innerJoin(videos, eq(videos.id, comments.videoId))
      .where(and(eq(comments.status, "pass"), eq(videos.status, "published"))),
    db
      .select({
        videos: sql<number>`count(*)::int`,
        topics: sql<number>`count(distinct ${videos.topicId})::int`,
      })
      .from(videos)
      .where(and(eq(videos.status, "published"), sql`${videos.topicId} is not null`)),
    // 带 A 维标签（视觉风格）的在架作品数：先从标签侧取 id，再去 videos 里数
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(videos)
      .where(
        and(
          eq(videos.status, "published"),
          sql`${videos.id} in (
            select vt.video_id from ${videoTags} vt join ${tags} t on t.id = vt.tag_id
            where t.slug ~ '^a[0-9]'
          )`,
        ),
      ),
  ]);

  const registered = regRows[0]?.n ?? 0;
  const activated = activeRows[0]?.n ?? 0;
  const l2 = l2Rows[0]?.n ?? 0;
  const activation = pct(activated, registered);
  const l2Rate = pct(l2, registered);

  const cover = coverRow[0];
  const taggedCount = aTagRows[0]?.n ?? 0;
  const coverage = pct(taggedCount, cover?.published ?? 0);
  const published = cover?.published ?? 0;
  const depth = published ? Math.round(((commentRows[0]?.n ?? 0) / published) * 10) / 10 : null;
  const den = densityRows[0]?.topics ?? 0;
  const density = den ? Math.round(((densityRows[0]?.videos ?? 0) / den) * 10) / 10 : null;
  const ctr = pct(reelsFunnel[0]?.click ?? 0, reelsFunnel[0]?.impression ?? 0);

  return {
    since,
    days: DAYS,
    homeUV,
    home: [
      {
        key: "to-topic",
        label: "首页 → 专题",
        value: fmtPct(toTopic),
        target: "≥ 35%",
        ratio: toTopic === null ? null : Math.min(1, toTopic / 35),
        verdict: upVerdict(toTopic, 35),
        hint: `${topicHit} / ${homeUV} 人点了今日命题或专题卡`,
      },
      {
        key: "to-upload",
        label: "首页 → 创作台",
        value: fmtPct(toUpload),
        target: "≥ 12%",
        ratio: toUpload === null ? null : Math.min(1, toUpload / 12),
        verdict: upVerdict(toUpload, 12),
        hint: `${uploadHit} / ${homeUV} 人点了开拍或 Hero 主按钮`,
      },
      {
        key: "to-reels",
        label: "首页 → 刷片",
        value: fmtPct(toReels),
        target: "≥ 20%",
        ratio: toReels === null ? null : Math.min(1, toReels / 20),
        verdict: upVerdict(toReels, 20),
        hint: `${reelsHit} / ${homeUV} 人点了精选/风格馆入口`,
      },
      {
        key: "bounce",
        label: "首屏跳出率",
        value: fmtPct(bounce),
        target: "< 45%",
        ratio: bounce === null ? null : Math.min(1, 45 / Math.max(bounce, 0.1)),
        verdict: downVerdict(bounce, 45),
        hint: `${bounced} / ${homeUV} 人没滚过 160px 就离开`,
      },
    ],
    funnel: [
      {
        key: "reels-submit",
        label: "刷片 → 投稿",
        value: fmtPct(reelsSubmit),
        target: "≥ 3%",
        ratio: reelsSubmit === null ? null : Math.min(1, reelsSubmit / 3),
        verdict: upVerdict(reelsSubmit, 3),
        hint: `看过精选 ${reelsUV} 人，其中 ${reelsToSubmit} 人最终投稿`,
      },
      {
        key: "completion",
        label: "刷片完播率（≥80%）",
        value: fmtPct(completion),
        target: "≥ 35%",
        ratio: completion === null ? null : Math.min(1, completion / 35),
        verdict: upVerdict(completion, 35),
        hint: `${watchDone} 次播到 80% 以上 ÷ ${watchOpen} 次打开播放页`,
      },
      {
        key: "l2",
        label: "关卡完成率（L2 八格稿）",
        value: fmtPct(l2Rate),
        target: "≥ 20%",
        ratio: l2Rate === null ? null : Math.min(1, l2Rate / 20),
        verdict: upVerdict(l2Rate, 20),
        hint: `${l2} 人导出了 ≥8 镜的分镜包 ÷ 注册 ${registered} 人`,
      },
      {
        key: "activation",
        label: "激活率（注册 7 天内首投）",
        value: fmtPct(activation),
        target: "≥ 25%",
        ratio: activation === null ? null : Math.min(1, activation / 25),
        verdict: upVerdict(activation, 25),
        hint: `${activated} 人 ÷ 注册 ${registered} 人`,
      },
    ],
    product: [
      {
        key: "ctr",
        label: "精选曝光 → 点击",
        value: fmtPct(ctr),
        target: "≥ 8%",
        ratio: ctr === null ? null : Math.min(1, ctr / 8),
        verdict: upVerdict(ctr, 8),
        hint: `${reelsFunnel[0]?.click ?? 0} 次点击 ÷ ${reelsFunnel[0]?.impression ?? 0} 次卡片曝光`,
      },
      {
        key: "coverage",
        label: "风格覆盖率",
        value: fmtPct(coverage),
        target: "≥ 85%",
        ratio: coverage === null ? null : Math.min(1, coverage / 85),
        verdict: upVerdict(coverage, 85),
        hint: `${taggedCount} / ${published} 条公开作品挂了视觉标签`,
      },
      {
        key: "depth",
        label: "互动深度（每片评论数）",
        value: depth === null ? "--" : String(depth),
        target: "≥ 3",
        ratio: depth === null ? null : Math.min(1, depth / 3),
        verdict: depth === null ? "na" : depth >= 3 ? "good" : depth >= 2.55 ? "watch" : "bad",
        hint: `在架评论 ${commentRows[0]?.n ?? 0} 条 ÷ ${published} 条公开作品`,
      },
      {
        key: "density",
        label: "内容密度（每专题投稿）",
        value: density === null ? "--" : String(density),
        target: "≥ 15",
        ratio: density === null ? null : Math.min(1, density / 15),
        verdict: density === null ? "na" : density >= 15 ? "good" : density >= 12.75 ? "watch" : "bad",
        hint: `${densityRows[0]?.videos ?? 0} 条挂专题的公开作品 ÷ ${den} 个专题`,
      },
    ],
  };
}

export const VERDICT_LABEL: Record<Verdict, string> = {
  good: "达标",
  watch: "接近",
  bad: "偏低",
  na: "无数据",
};
