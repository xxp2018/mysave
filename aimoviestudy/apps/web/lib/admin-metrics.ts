import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { comments, events, shotExports, topics, users, videoTags, tags, videos } from "@repo/db/schema";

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
  /** v64：按天去重的活跃人数（7 天） */
  dau: DauTrend;
  /** v64：活跃口径的两张卡 */
  growth: Metric[];
  /** v64：专题页 → 点作品 → 互评 */
  topic: Metric[];
  /** v65：把上面这条漏斗拆到单个专题，看哪一期最能带人进作品 */
  topicRows: TopicRow[];
  /** v69：明细里「改挂」下拉的可选期（近 9 期，按命题日期倒序） */
  topicOptions: TopicOption[];
  /** v93：动态流里的学习钩子卡 —— 被看到 ÷ 被点（两型合计 + 分型） */
  hook: Metric[];
  /** v93：分型明细，页面与验收共用同一份数 */
  hookRows: HookRow[];
}

/** 单型钩子卡的曝光 / 点击（v93）。次数口径，与「精选曝光 → 点击」一致 */
export interface HookRow {
  /** learn = 知识卡，topic = 今日命题卡，other = 没带 kind 的老打点 */
  kind: string;
  label: string;
  impression: number;
  click: number;
  ctr: number | null;
}

/** 「改挂到哪一期」的候选项（v69 建，v70 放开到所有期并带状态） */
export interface TopicOption {
  id: string;
  title: string;
  /** YYYY-MM-DD，可空（兜底常驻题没有生效日期） */
  activeDate: string | null;
  /** open / closed。v70：已下线的期也能选（复盘老片要挂回去），下拉里标出来 */
  status: string;
}

/** 单个专题的三级人数（v65）。`id` 为 null 表示这些数据没挂专题（历史或手滑） */
export interface TopicRow {
  id: string | null;
  title: string;
  /** 打开专题页的人数 */
  viewUV: number;
  /** 从专题页点开作品的人数 */
  openUV: number;
  /** 在这期作品下留过互评的人数 */
  commentUV: number;
  /** 打开 → 点开，% */
  toOpen: number | null;
  /** 点开 → 互评，% */
  toComment: number | null;
  /** v66：这一期手里有几条公开在架作品；null = 没挂专题那一行，不适用 */
  workCount: number | null;
  /** v66：这一期的作品按「带进来的人」排序，点行展开看是哪条在起作用 */
  works: TopicWorkRow[];
  /** v72：上线首日（active_date 当天，北京时间）的三级人数；期上线早于看板窗口 / 无生效日期时为 null */
  firstDay: { viewUV: number; openUV: number; commentUV: number } | null;
  /** v72：首日之后（仍在窗口内）的三级人数，与首日按人去重不重复计 */
  later: { viewUV: number; openUV: number; commentUV: number };
  /** v73：窗口内每一天打开这一期的人数（7 个桶，没有数据的那天记 0），看首日之后怎么衰减 */
  daily: TopicDay[];
}

/** 单期某一天的三级人数（v73 建，v74 补上点开与互评两条） */
export interface TopicDay {
  /** YYYY-MM-DD（Asia/Shanghai） */
  date: string;
  /** MM-DD，横轴用 */
  label: string;
  /** 当天打开专题页的人数 */
  view: number;
  /** 当天从专题页点开作品的人数 */
  open: number;
  /** 当天在这一期作品下留过互评的人数 */
  comment: number;
}

/** 单条作品的贡献（v66 下钻）。人都是去重人数，不是次数 */
export interface TopicWorkRow {
  id: string;
  title: string;
  /** video / gallery / text */
  kind: string;
  /** v67：public 才是「在架」；unlisted / private 说明被下架或作者收起了 */
  visibility: string;
  /** 从专题页点开这条作品的人数 */
  openUV: number;
  /** 在这条作品下留过互评的人数 */
  commentUV: number;
  /** v75：专题内手排位，1 最前；null = 没手排（按数据排） */
  rank: number | null;
}

export interface DauPoint {
  /** YYYY-MM-DD（Asia/Shanghai） */
  date: string;
  /** MM-DD，横轴用 */
  label: string;
  /** 当天去重人数 */
  n: number;
}

export interface DauTrend {
  today: number;
  yesterday: number;
  /** 7 日日均（含今天） */
  avg: number;
  peak: number;
  series: DauPoint[];
}

const pct = (num: number, den: number): number | null => (den > 0 ? Math.round((num / den) * 1000) / 10 : null);
const fmtPct = (v: number | null): string => (v === null ? "--" : `${v}%`);

/** 一个人怎么认：登录了看 user_id，没登录看 meta.vid（与 peopleOf 同一口径） */
const personExpr = () => sql<string | null>`coalesce(${events.userId}, ${events.meta} ->> 'vid')`;

const DAY_MS = 24 * 3600 * 1000;
const SH_TZ = "Asia/Shanghai";

/** 按北京时间切天：看板的「今天」跟用户手机上的日期一致，不跟服务器 UTC 走 */
function shDayKey(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: SH_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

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

  const [
    homeView,
    homeScroll,
    topicClick,
    uploadClick,
    reelsClick,
    reelsView,
    submit,
    watchOpenRows,
    coverRow,
    reelsFunnel,
    dauRows,
    topicView,
    topicOpenVideo,
    topicCommentRows,
    topicViewByT,
    topicOpenByT,
    topicCommentByT,
    topicTitleRows,
    topicOpenByVideo,
    commentByVideo,
    topicWorkRows,
    topicOptionRows,
    topicDayRows,
    topicOpenDayRows,
    topicCommentDayRows,
    firstViewRows,
    firstOpenRows,
    firstCommentRows,
    hookRawRows,
  ] =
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
      // v64 DAU：按北京时间切天，每天去重人数（登录 user_id + 匿名 vid）
      db
        .select({
          day: sql<string>`to_char((${events.createdAt} at time zone 'Asia/Shanghai')::date, 'YYYY-MM-DD')`,
          n: sql<number>`count(distinct ${personExpr()})::int`,
        })
        .from(events)
        .where(gte(events.createdAt, new Date(Date.now() - (DAYS + 1) * DAY_MS)))
        .groupBy(sql`(${events.createdAt} at time zone 'Asia/Shanghai')::date`),
      // v64 专题转化前两步：专题页打开的人 / 从专题页点开作品的人
      peopleOf("topic_view", since),
      peopleOf("topic_open_video", since),
      // v64 专题转化第三步：在挂了专题的作品下留过互评（pass）的人
      db
        .select({ p: comments.userId })
        .from(comments)
        .innerJoin(videos, eq(videos.id, comments.videoId))
        .where(and(eq(comments.status, "pass"), sql`${videos.topicId} is not null`, gte(comments.createdAt, since)))
        .groupBy(comments.userId),
      // v65 按专题分组的前两步：同一个 meta.topic 下有哪些人（空串 = 没挂专题）
      // v72 改成留「是谁」而不是只数人头：首日 / 之后的拆分要按人做差集，不能拿两个计数相减
      db
        .select({
          t: sql<string>`coalesce(${events.meta} ->> 'topic', '')`,
          p: personExpr(),
        })
        .from(events)
        .where(and(eq(events.name, "topic_view"), gte(events.createdAt, since)))
        .groupBy(sql`coalesce(${events.meta} ->> 'topic', '')`, personExpr()),
      // 点开这一步要留下「是谁」：第三步得跟它对上人，不然比例会冒出 700%
      db
        .select({
          t: sql<string>`coalesce(${events.meta} ->> 'topic', '')`,
          p: personExpr(),
        })
        .from(events)
        .where(and(eq(events.name, "topic_open_video"), gte(events.createdAt, since)))
        .groupBy(sql`coalesce(${events.meta} ->> 'topic', '')`, personExpr()),
      // v65 第三步按专题分组：评论落在哪个专题的作品下，就算到哪一期（也留人，好求交集）
      db
        .select({
          t: sql<string>`coalesce(${videos.topicId}, '')`,
          p: sql<string | null>`${comments.userId}`,
        })
        .from(comments)
        .innerJoin(videos, eq(videos.id, comments.videoId))
        .where(and(eq(comments.status, "pass"), gte(comments.createdAt, since)))
        .groupBy(sql`coalesce(${videos.topicId}, '')`, comments.userId),
      // 专题标题（含已下线/已截止的，数据留存期还要看得懂是哪一期）；v72 顺带取生效日期
      db.select({ id: topics.id, title: topics.title, activeDate: topics.activeDate }).from(topics),
      // v66 下钻：按「哪条作品」数点开人数 —— 只看人数，同一人开几次算 1
      db
        .select({
          v: sql<string | null>`${events.targetId}`,
          n: sql<number>`count(distinct ${personExpr()})::int`,
        })
        .from(events)
        .where(and(eq(events.name, "topic_open_video"), gte(events.createdAt, since)))
        .groupBy(sql`${events.targetId}`),
      // v66 下钻：每条作品下留过互评的人数（pass）
      db
        .select({
          v: sql<string>`${videos.id}`,
          n: sql<number>`count(distinct ${comments.userId})::int`,
        })
        .from(comments)
        .innerJoin(videos, eq(videos.id, comments.videoId))
        .where(and(eq(comments.status, "pass"), gte(comments.createdAt, since)))
        .groupBy(sql`${videos.id}`),
      // v66 在架作品：哪一期手里有几条公开作品 —— 命题冷还是作品少，看这一列
      // v67 顺手把已下架的也取出来（status 仍是 published，只是 visibility 变了）：
      // 否则下架一条就从明细里消失，既看不见「刚下的是哪条」，也点不回来恢复
      db
        .select({ id: videos.id, title: videos.title, kind: videos.kind, visibility: videos.visibility, topicId: videos.topicId, topicRank: videos.topicRank })
        .from(videos)
        .where(eq(videos.status, "published")),
      // v69 改挂的候选期；v70 放开到包含已下线的期（复盘老片要把作品挂回去），
      // 状态带出去让下拉给「已下线」加后缀，别让人以为选错了。近 30 期够用，再多下拉就翻不动了
      db
        .select({ id: topics.id, title: topics.title, activeDate: topics.activeDate, status: topics.status })
        .from(topics)
        .orderBy(desc(topics.activeDate))
        .limit(30),
      // v73 按天走势：哪一期在哪一天被多少人打开（人按天去重，同一天开两次算 1 个）
      db
        .select({
          t: sql<string>`coalesce(${events.meta} ->> 'topic', '')`,
          d: sql<string>`(${events.createdAt} at time zone 'Asia/Shanghai')::date::text`,
          n: sql<number>`count(distinct ${personExpr()})::int`,
        })
        .from(events)
        .where(and(eq(events.name, "topic_view"), gte(events.createdAt, since)))
        .groupBy(
          sql`coalesce(${events.meta} ->> 'topic', '')`,
          sql`(${events.createdAt} at time zone 'Asia/Shanghai')::date`,
        ),
      // v74 按天走势的第二、三条：点开作品与互评也按天摊开，才看得出「人来了但没点开」
      db
        .select({
          t: sql<string>`coalesce(${events.meta} ->> 'topic', '')`,
          d: sql<string>`(${events.createdAt} at time zone 'Asia/Shanghai')::date::text`,
          n: sql<number>`count(distinct ${personExpr()})::int`,
        })
        .from(events)
        .where(and(eq(events.name, "topic_open_video"), gte(events.createdAt, since)))
        .groupBy(
          sql`coalesce(${events.meta} ->> 'topic', '')`,
          sql`(${events.createdAt} at time zone 'Asia/Shanghai')::date`,
        ),
      db
        .select({
          t: sql<string>`coalesce(${videos.topicId}, '')`,
          d: sql<string>`(${comments.createdAt} at time zone 'Asia/Shanghai')::date::text`,
          n: sql<number>`count(distinct ${comments.userId})::int`,
        })
        .from(comments)
        .innerJoin(videos, eq(videos.id, comments.videoId))
        .where(and(eq(comments.status, "pass"), gte(comments.createdAt, since)))
        .groupBy(
          sql`coalesce(${videos.topicId}, '')`,
          sql`(${comments.createdAt} at time zone 'Asia/Shanghai')::date`,
        ),
      // v72 首日对比：只取「事件发生当天正好是这一期生效日」的人。
      // 三张表口径与上面一致（专题页打开 / 从专题页点开作品 / 作品下互评），差别只在多一个日期条件
      db
        .select({
          t: sql<string>`${topics.id}::text`,
          p: personExpr(),
        })
        .from(events)
        .innerJoin(topics, eq(sql`${topics.id}::text`, sql`${events.meta} ->> 'topic'`))
        .where(
          and(
            eq(events.name, "topic_view"),
            gte(events.createdAt, since),
            sql`(${events.createdAt} at time zone 'Asia/Shanghai')::date = ${topics.activeDate}`,
          ),
        )
        .groupBy(sql`${topics.id}::text`, personExpr()),
      db
        .select({
          t: sql<string>`${topics.id}::text`,
          p: personExpr(),
        })
        .from(events)
        .innerJoin(topics, eq(sql`${topics.id}::text`, sql`${events.meta} ->> 'topic'`))
        .where(
          and(
            eq(events.name, "topic_open_video"),
            gte(events.createdAt, since),
            sql`(${events.createdAt} at time zone 'Asia/Shanghai')::date = ${topics.activeDate}`,
          ),
        )
        .groupBy(sql`${topics.id}::text`, personExpr()),
      db
        .select({
          t: sql<string>`coalesce(${videos.topicId}, '')`,
          p: sql<string | null>`${comments.userId}`,
        })
        .from(comments)
        .innerJoin(videos, eq(videos.id, comments.videoId))
        .innerJoin(topics, eq(topics.id, videos.topicId))
        .where(
          and(
            eq(comments.status, "pass"),
            gte(comments.createdAt, since),
            sql`(${comments.createdAt} at time zone 'Asia/Shanghai')::date = ${topics.activeDate}`,
          ),
        )
        .groupBy(sql`coalesce(${videos.topicId}, '')`, comments.userId),
      // v93 学习钩子卡：按型（meta.kind）与事件名分组数次数。
      // 用次数不用人数：分母是「这张卡被看到了几次」，一个人看两张卡就是两次
      db
        .select({
          kind: sql<string>`coalesce(${events.meta} ->> 'kind', '')`,
          name: sql<string>`${events.name}`,
          n: sql<number>`count(*)::int`,
        })
        .from(events)
        .where(and(inArray(events.name, ["hook_impression", "hook_click"]), gte(events.createdAt, since)))
        .groupBy(sql`coalesce(${events.meta} ->> 'kind', '')`, sql`${events.name}`),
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

  // ---- v64 DAU：补齐 7 天桶（没数据的那天记 0，图上看得出断档，不留假高点）
  const dayMap = new Map(dauRows.map((r) => [r.day, r.n]));
  const series: DauPoint[] = [];
  for (let i = DAYS - 1; i >= 0; i -= 1) {
    const key = shDayKey(new Date(Date.now() - i * DAY_MS));
    series.push({ date: key, label: key.slice(5), n: dayMap.get(key) ?? 0 });
  }
  const dauToday = series[series.length - 1]?.n ?? 0;
  const dauYesterday = series[series.length - 2]?.n ?? 0;
  const dauSum = series.reduce((a, p) => a + p.n, 0);
  const dauAvg = Math.round((dauSum / Math.max(1, series.length)) * 10) / 10;
  const dauPeak = series.reduce((a, p) => Math.max(a, p.n), 0);
  const dau = { today: dauToday, yesterday: dauYesterday, avg: dauAvg, peak: dauPeak, series };

  // ---- v64 专题转化：专题页 → 点作品 → 互评（同一个人三级都算到）
  const topicUV = topicView.size;
  const topicOpenUV = topicOpenVideo.size;
  const topicOpenHit = [...topicOpenVideo].filter((p) => topicView.has(p)).length;
  const topicCommenters = new Set(
    topicCommentRows.map((r) => r.p).filter((v): v is string => typeof v === "string" && v.length > 0),
  );
  const topicCommentHit = [...topicOpenVideo].filter((p) => topicCommenters.has(p)).length;
  const topicToOpen = pct(topicOpenHit, topicUV);
  const topicToComment = pct(topicCommentHit, topicOpenUV);

    // v72 首日对比：先算出窗口的起止天（按北京时间），用来判断某一期的上线日还在不在窗口里
    const today0 = new Date();
    const windowStartDay = shDayKey(new Date(today0.getTime() - (DAYS - 1) * DAY_MS));
    const todayDay = shDayKey(today0);

    // ---- v65 拆到单个专题：三期并排看，才知道哪期命题真的带得动人
  const titleOf = new Map(topicTitleRows.map((r) => [r.id, r.title]));
  const activeOfT = new Map(topicTitleRows.map((r) => [r.id, r.activeDate]));
  const viewOfT = new Map<string, number>();
  const viewerOfT = new Map<string, Set<string>>();
  for (const r of topicViewByT) {
    if (typeof r.p !== "string" || !r.p) continue;
    if (!viewerOfT.has(r.t)) viewerOfT.set(r.t, new Set());
    viewerOfT.get(r.t)!.add(r.p);
  }
  for (const [k, s] of viewerOfT) viewOfT.set(k, s.size);
  // v72 首日的三份人：用来跟窗口内的全量做差集
  const setFromRows = (rows: { t: string; p: string | null }[]): Map<string, Set<string>> => {
    const m = new Map<string, Set<string>>();
    for (const r of rows) {
      if (typeof r.p !== "string" || !r.p) continue;
      if (!m.has(r.t)) m.set(r.t, new Set());
      m.get(r.t)!.add(r.p);
    }
    return m;
  };
  const firstViewOfT = setFromRows(firstViewRows);
  const firstOpenOfT = setFromRows(firstOpenRows);
  const firstCommentOfT = setFromRows(firstCommentRows);
  /** 窗口内还有没有覆盖这一期的生效日：覆盖不到就让「首日」显示 —，别把 0 读成没人来 */
  const dayInWindow = (day: string | null): boolean => !!day && day >= windowStartDay && day <= todayDay;
  // v73 按天走势：按 series 的 7 个桶补零，哪天没人来就是 0（图上看得出断档，不留假高点）
  const dayIndex = (rows: { t: string; d: string; n: number }[]): Map<string, Map<string, number>> => {
    const m = new Map<string, Map<string, number>>();
    for (const r of rows) {
      if (!m.has(r.t)) m.set(r.t, new Map());
      m.get(r.t)!.set(r.d, r.n);
    }
    return m;
  };
  const dayViewOfT = dayIndex(topicDayRows);
  const dayOpenOfT = dayIndex(topicOpenDayRows);
  const dayCommentOfT = dayIndex(topicCommentDayRows);
  const dailyOfT = (key: string): TopicDay[] =>
    series.map((p) => ({
      date: p.date,
      label: p.label,
      view: dayViewOfT.get(key)?.get(p.date) ?? 0,
      open: dayOpenOfT.get(key)?.get(p.date) ?? 0,
      comment: dayCommentOfT.get(key)?.get(p.date) ?? 0,
    }));
  // 点开与互评都按「人」存一份，第三步必须求交集——直接拿评论人数当分子会算出 700%
  const openSetOfT = new Map<string, Set<string>>();
  for (const r of topicOpenByT) {
    if (typeof r.p !== "string" || !r.p) continue;
    if (!openSetOfT.has(r.t)) openSetOfT.set(r.t, new Set());
    openSetOfT.get(r.t)!.add(r.p);
  }
  const commenterOfT = new Map<string, Set<string>>();
  for (const r of topicCommentByT) {
    if (typeof r.p !== "string" || !r.p) continue;
    if (!commenterOfT.has(r.t)) commenterOfT.set(r.t, new Set());
    commenterOfT.get(r.t)!.add(r.p);
  }
  const topicKeys = new Set([...viewOfT.keys(), ...openSetOfT.keys(), ...commenterOfT.keys()]);
  // v66 下钻：每条作品的点开人数 / 互评人数，以及各期手里有哪些在架作品
  const openOfVideo = new Map<string, number>();
  for (const r of topicOpenByVideo) {
    if (typeof r.v !== "string" || !r.v) continue;
    openOfVideo.set(r.v, (openOfVideo.get(r.v) ?? 0) + r.n);
  }
  const commentOfVideo = new Map(commentByVideo.map((r) => [r.v, r.n]));
  const worksOfT = new Map<string, TopicWorkRow[]>();
  for (const w of topicWorkRows) {
    if (!w.topicId) continue;
    if (!worksOfT.has(w.topicId)) worksOfT.set(w.topicId, []);
    worksOfT.get(w.topicId)!.push({
      id: w.id,
      title: w.title,
      kind: w.kind,
      visibility: w.visibility,
      openUV: openOfVideo.get(w.id) ?? 0,
      commentUV: commentOfVideo.get(w.id) ?? 0,
      rank: w.topicRank ?? null,
    });
  }
  const topicRows: TopicRow[] = [...topicKeys]
    .map((key) => {
      const id = key || null;
      const viewUV = viewOfT.get(key) ?? 0;
      const openers = openSetOfT.get(key) ?? new Set<string>();
      const commenters = commenterOfT.get(key) ?? new Set<string>();
      const openUV = openers.size;
      const commentUV = [...openers].filter((p) => commenters.has(p)).length;
      // v72 首日 vs 之后：首日按生效日切，之后 = 窗口内全量减掉首日那批人（同一人两天都来只算一次）
      const viewers = viewerOfT.get(key) ?? new Set<string>();
      const fv = firstViewOfT.get(key) ?? new Set<string>();
      const fo = firstOpenOfT.get(key) ?? new Set<string>();
      const fc = firstCommentOfT.get(key) ?? new Set<string>();
      const firstInWin = id ? dayInWindow(activeOfT.get(id) ?? null) : false;
      const laterOpeners = [...openers].filter((p) => !fo.has(p));
      const laterCommenters = [...laterOpeners].filter((p) => commenters.has(p) && !fc.has(p));
      return {
        id,
        // 专题被删了、或数据没挂专题：也要给个能读懂的名字，别让表格里出现空主键
        title: id ? titleOf.get(id) ?? "（专题已删除）" : "未挂专题",
        viewUV,
        openUV,
        commentUV,
        toOpen: pct(openUV, viewUV),
        toComment: pct(commentUV, openUV),
        firstDay: firstInWin
          ? { viewUV: fv.size, openUV: fo.size, commentUV: [...fo].filter((p) => fc.has(p)).length }
          : null,
        later: {
          viewUV: [...viewers].filter((p) => !fv.has(p)).length,
          openUV: laterOpeners.length,
          commentUV: laterCommenters.length,
        },
        daily: dailyOfT(key),
        // 「未挂专题」是一堆散数据的合集，没有「这一期有几条作品」这回事
        workCount: id ? (worksOfT.get(key) ?? []).filter((w) => w.visibility === "public").length : null,
        // 下钻只列前 6 条：一期真有几十条时，看板要能一眼扫完，不是把作品墙搬过来
        // v75：手排过的按排位在前（人定的顺序优先），没排的按点开人数排
        works: (worksOfT.get(key) ?? [])
          .slice()
          .sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999) || b.openUV - a.openUV || b.commentUV - a.commentUV)
          .slice(0, 6),
      };
    })
    // 三级都是 0 的行没信息量（多半是删号后 user_id 变 null 的历史打点），别放进表格占位
    .filter((r) => r.viewUV + r.openUV + r.commentUV > 0)
    // 先看「打开的人多」的期，同人数再比「点开得多」的
    .sort((a, b) => b.viewUV - a.viewUV || b.openUV - a.openUV || b.commentUV - a.commentUV)
    .slice(0, 8);

  const topicOptions: TopicOption[] = topicOptionRows.map((r) => ({
    id: r.id,
    title: r.title,
    activeDate: r.activeDate,
    status: r.status,
  }));

  // ---- v93 学习钩子卡：按型算「被看到 → 被点」。次数口径（一张卡被看到算一次），
  //      与「精选曝光 → 点击」一致；人（UV）口径在这件事上没意义（同一人刷几次就是几张卡）
  const hookAcc = new Map<string, { impression: number; click: number }>();
  for (const r of hookRawRows) {
    const box = hookAcc.get(r.kind) ?? { impression: 0, click: 0 };
    if (r.name === "hook_impression") box.impression += r.n;
    else if (r.name === "hook_click") box.click += r.n;
    hookAcc.set(r.kind, box);
  }
  const hookRows: HookRow[] = (
    [
      { kind: "learn", label: "知识卡" },
      { kind: "topic", label: "今日命题卡" },
      { kind: "other", label: "未标型（历史打点）" },
    ] as { kind: string; label: string }[]
  )
    .map(({ kind, label }) => {
      const box = hookAcc.get(kind) ?? { impression: 0, click: 0 };
      return { kind, label, impression: box.impression, click: box.click, ctr: pct(box.click, box.impression) };
    })
    .filter((r) => r.impression + r.click > 0);
  const hookAll = [...hookAcc.values()].reduce(
    (a, b) => ({ impression: a.impression + b.impression, click: a.click + b.click }),
    { impression: 0, click: 0 },
  );
  const hookCtr = pct(hookAll.click, hookAll.impression);
  const learnHook = hookRows.find((r) => r.kind === "learn");
  const topicHook = hookRows.find((r) => r.kind === "topic");

  return {
    since,
    days: DAYS,
    homeUV,
    dau,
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
    growth: [
      {
        key: "dau-today",
        label: "今日活跃（DAU）",
        value: `${dauToday}`,
        target: "≥ 10 人",
        ratio: Math.min(1, dauToday / 10),
        verdict: upVerdict(dauToday, 10),
        hint: `今日 ${dauToday} 人、昨日 ${dauYesterday} 人（${dauToday - dauYesterday >= 0 ? "+" : ""}${dauToday - dauYesterday}）；人 = 登录用户 + 匿名 vid 去重`,
      },
      {
        key: "dau-avg",
        label: "7 日均活跃",
        value: `${dauAvg}`,
        target: "≥ 8 人",
        ratio: Math.min(1, dauAvg / 8),
        verdict: upVerdict(dauAvg, 8),
        hint: `${series[0]?.label ?? "--"}～${series[series.length - 1]?.label ?? "--"} 每天去重人数的平均，峰值 ${dauPeak} 人`,
      },
    ],
    topic: [
      {
        key: "topic-open",
        label: "专题页 → 点开作品",
        value: fmtPct(topicToOpen),
        target: "≥ 30%",
        ratio: topicToOpen === null ? null : Math.min(1, topicToOpen / 30),
        verdict: upVerdict(topicToOpen, 30),
        hint: `打开专题页 ${topicUV} 人，其中 ${topicOpenHit} 人点开了同题墙上的作品`,
      },
      {
        key: "topic-comment",
        label: "点开作品 → 互评",
        value: fmtPct(topicToComment),
        target: "≥ 8%",
        ratio: topicToComment === null ? null : Math.min(1, topicToComment / 8),
        verdict: upVerdict(topicToComment, 8),
        hint: `从专题页点开作品 ${topicOpenUV} 人，其中 ${topicCommentHit} 人在挂专题的作品下留了互评`,
      },
    ],
    topicRows,
    topicOptions,
    hook: [
      {
        key: "hook-ctr",
        label: "钩子卡点击率（两型合计）",
        value: fmtPct(hookCtr),
        target: "≥ 6%",
        ratio: hookCtr === null ? null : Math.min(1, hookCtr / 6),
        verdict: upVerdict(hookCtr, 6),
        hint: `${hookAll.click} 次点击 ÷ ${hookAll.impression} 次被看到（学习卡 ${learnHook?.click ?? 0} ÷ ${learnHook?.impression ?? 0}、命题卡 ${topicHook?.click ?? 0} ÷ ${topicHook?.impression ?? 0}）`,
      },
      {
        key: "hook-learn",
        label: "知识卡 曝光 → 点击",
        value: fmtPct(learnHook?.ctr ?? null),
        target: "≥ 5%",
        ratio: learnHook?.ctr == null ? null : Math.min(1, learnHook.ctr / 5),
        verdict: upVerdict(learnHook?.ctr ?? null, 5),
        hint: `${learnHook?.click ?? 0} 次点击 ÷ ${learnHook?.impression ?? 0} 次被看到（卡片一半进视口才算看到，同一张卡一屏只记一次）`,
      },
      {
        key: "hook-topic",
        label: "命题卡 曝光 → 点击",
        value: fmtPct(topicHook?.ctr ?? null),
        target: "≥ 8%",
        ratio: topicHook?.ctr == null ? null : Math.min(1, topicHook.ctr / 8),
        verdict: upVerdict(topicHook?.ctr ?? null, 8),
        hint: `${topicHook?.click ?? 0} 次点击 ÷ ${topicHook?.impression ?? 0} 次被看到 —— 「这道题你也能交」比读知识卡更直接，目标线高一档`,
      },
    ],
    hookRows,
  };
}

export const VERDICT_LABEL: Record<Verdict, string> = {
  good: "达标",
  watch: "接近",
  bad: "偏低",
  na: "无数据",
};
