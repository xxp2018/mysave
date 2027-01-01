import {
  pgTable,
  pgEnum,
  text,
  integer,
  bigint,
  boolean,
  timestamp,
  jsonb,
  real,
  uniqueIndex,
  index,
  primaryKey,
  date,
} from "drizzle-orm/pg-core";
import { desc, sql } from "drizzle-orm";

/* ---------------------------------------------------------------------------
 * 枚举（与需求文档 8.1 对齐）
 * ------------------------------------------------------------------------- */

export const userRole = pgEnum("user_role", ["user", "moderator", "admin"]);
export const userTier = pgEnum("user_tier", ["free", "pro"]);
export const videoStatus = pgEnum("video_status", [
  "draft",
  "processing",
  "published",
  "rejected",
  "removed",
]);
export const videoVisibility = pgEnum("video_visibility", ["public", "unlisted", "private"]);
export const assetKind = pgEnum("asset_kind", ["upload", "clip", "cover", "output"]);
export const assetStatus = pgEnum("asset_status", ["pending", "ready", "failed"]);
export const diagnosisStatus = pgEnum("diagnosis_status", ["queued", "running", "done", "failed"]);
export const promptVisibility = pgEnum("prompt_visibility", ["public", "private"]);
export const moderationState = pgEnum("moderation_state", ["pending", "pass", "review", "reject"]);

const id = () =>
  text("id")
    .primaryKey()
    .default(sql`gen_random_uuid()`);

const createdAt = () => timestamp("created_at", { withTimezone: true }).defaultNow().notNull();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).defaultNow().notNull();

/* ---------------------------------------------------------------------------
 * 用户
 * ------------------------------------------------------------------------- */

export const users = pgTable(
  "users",
  {
    id: id(),
    // 账号体系：M1 先用邮箱+密码，微信登录在拿到资质后接入
    email: text("email").notNull(),
    passwordHash: text("password_hash").notNull(),
    nickname: text("nickname").notNull(),
    // 昵称改过的时刻（需求 F-3.10：30 天只能改 1 次）；null = 从没改过，不受限
    nicknameChangedAt: timestamp("nickname_changed_at", { withTimezone: true }),
    avatarUrl: text("avatar_url"),
    // 外观皮肤 code（免费 noir/film/paper，会员 mono/neon/news），null = 默认
    skin: text("skin"),
    // 作品页封面版式 code（c1~c8，见 apps/web/lib/cover-layouts.ts），null = 标准版式
    coverLayout: text("cover_layout"),
    // 背景纹理 code（auto 跟随皮肤 / none / grain / grid / dots / glow / diag），null = auto
    bgTexture: text("bg_texture"),
    bio: text("bio"),
    // 个人主页背景图（/api/cover/<userId>?v=…），空表示用默认渐变
    coverUrl: text("cover_url"),
    // 背景图取景位置：top / center / bottom。存参数而不是存裁好的图，换视口比例也不会毁构图
    coverCrop: text("cover_crop").default("center").notNull(),
    // 选了现成背景模板就不必传图（需求 F-3.15）；null = 用自己的图或干脆不挂
    coverTemplate: text("cover_template"),
    // 擅长风格：四维标签的 code 逗号串（如 "A4,B4,C1"，最多 4 个）
    goodAt: text("good_at").default("").notNull(),
    // 主页可见性（需求 F-3.16）：public 谁都能看；friends 只有互关好友能看
    profileVisibility: text("profile_visibility").default("public").notNull(),
    // 外链最多 2 条：存 [{ kind: "site" | "xhs" | "bili", url }]，kind 决定显示什么标题
    links: jsonb("links").$type<{ kind: string; url: string }[]>(),
    role: userRole("role").default("user").notNull(),
    tier: userTier("tier").default("free").notNull(),
    tierExpiresAt: timestamp("tier_expires_at", { withTimezone: true }),
    // L1~L3 学习进度等级
    level: integer("level").default(1).notNull(),
    points: integer("points").default(0).notNull(),
    // 每月诊断次数计费窗口
    diagnosisQuotaUsed: integer("diagnosis_quota_used").default(0).notNull(),
    quotaResetAt: timestamp("quota_reset_at", { withTimezone: true }),
    lastActiveAt: timestamp("last_active_at", { withTimezone: true }),
    // 禁言到期时刻：非空且晚于当前时间就只许看、不许互动（评论 / 点赞 / 收藏 / 举报）。解禁后置 null
    muteUntil: timestamp("mute_until", { withTimezone: true }),
    // 封禁时刻：非空即封禁。封禁不只是拦登录，还会把已有会话全部踢掉、公开作品转 private
    bannedAt: timestamp("banned_at", { withTimezone: true }),
    // 封禁原因（给后台和本人口径用，最多 200 字）
    banReason: text("ban_reason"),
    // 注销时间：非空即已注销。注销做匿名化而不是物理删除，作品与评论的引用才不会断
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("users_email_uq").on(t.email)],
);

/* ---------------------------------------------------------------------------
 * 今日命题 / 专题
 * ------------------------------------------------------------------------- */

export const topics = pgTable(
  "topics",
  {
    id: id(),
    title: text("title").notNull(),
    brief: text("brief"),
    rules: jsonb("rules").$type<Record<string, unknown>>(),
    // 命题生效日期，一天一条；无命题时用兜底常驻题（见 F-2.9）
    activeDate: date("active_date"),
    isFallback: boolean("is_fallback").default(false).notNull(),
    // 专题配置（F-7.2）：截止时间、推荐位（1–9，越小编排越前；null = 不占推荐位）、上下线
    deadlineAt: timestamp("deadline_at", { withTimezone: true }),
    featuredRank: integer("featured_rank"),
    status: text("status").default("open").notNull(),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("topics_active_date_idx").on(t.activeDate)],
);

/* ---------------------------------------------------------------------------
 * 素材与成片
 * ------------------------------------------------------------------------- */

export const videoAssets = pgTable(
  "video_assets",
  {
    id: id(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: assetKind("kind").default("upload").notNull(),
    status: assetStatus("status").default("pending").notNull(),
    // 本地栈：storage/<ownerId>/<id>.<ext>；切对象存储后换成 object key
    storageKey: text("storage_key").notNull(),
    mime: text("mime"),
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    durationSec: real("duration_sec"),
    width: integer("width"),
    height: integer("height"),
    // 手机竖拍常见 rotation=90，必须归一化后再拼接，否则成片方向错乱（见 11.9）
    rotation: integer("rotation").default(0).notNull(),
    hasAudio: boolean("has_audio").default(true).notNull(),
    probeJson: jsonb("probe_json").$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [index("video_assets_owner_idx").on(t.ownerId)],
);

export const videos = pgTable(
  "videos",
  {
    id: id(),
    authorId: text("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description"),
    coverAssetId: text("cover_asset_id").references(() => videoAssets.id, { onDelete: "set null" }),
    outputAssetId: text("output_asset_id").references(() => videoAssets.id, {
      onDelete: "set null",
    }),
    // 作品类型（v62）：video 视频 / gallery 图集 / text 文字；老数据一律 video
    kind: text("kind").default("video").notNull(),
    // 文字作品的正文；视频/图集只当说明用，正文为空
    bodyText: text("body_text"),
    status: videoStatus("status").default("draft").notNull(),
    visibility: videoVisibility("visibility").default("public").notNull(),
    moderation: moderationState("moderation").default("pending").notNull(),
    topicId: text("topic_id").references(() => topics.id, { onDelete: "set null" }),
    promptId: text("prompt_id"),
    durationSec: real("duration_sec"),
    width: integer("width"),
    height: integer("height"),
    // 计数冗余字段，读路径不聚合
    viewCount: integer("view_count").default(0).notNull(),
    playCount: integer("play_count").default(0).notNull(),
    likeCount: integer("like_count").default(0).notNull(),
    commentCount: integer("comment_count").default(0).notNull(),
    shareCount: integer("share_count").default(0).notNull(),
    // 互评积分兑换的推荐位有效期：首页"互评推荐"区块按它排序
    boostUntil: timestamp("boost_until", { withTimezone: true }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    // 交片前在创作台写的分镜稿：[{ size, move, dur, action }]，用来和实际回填的段数做对比
    shotPlan: jsonb("shot_plan"),
    // ABR 转码后的 HLS 主清单（storageKey）：有值就说明这条片有三档自适应
    hlsManifest: text("hls_manifest"),
    // 主页置顶位（需求 F-3.13）：1–3，null = 没置顶；所有用户同权，最多 3 条
    pinPosition: integer("pin_position"),
    // 专题内的手排位（v75）：1 最前，null = 没手排（专题页同题墙按数据排）
    topicRank: integer("topic_rank"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("videos_author_idx").on(t.authorId),
    index("videos_feed_idx").on(t.status, t.visibility, t.publishedAt),
    // 同一个人的置顶位不能撞车：1–3 各占一格，没置顶的（null）不参与
    uniqueIndex("videos_pin_idx")
      .on(t.authorId, t.pinPosition)
      .where(sql`pin_position is not null`),
  ],
);

// 图集作品（v62）：一帖多图，orderIndex 决定翻页顺序，第一张同时当封面
export const videoImages = pgTable(
  "video_images",
  {
    id: id(),
    videoId: text("video_id")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    assetId: text("asset_id")
      .notNull()
      .references(() => videoAssets.id, { onDelete: "cascade" }),
    orderIndex: integer("order_index").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("video_images_order_uq").on(t.videoId, t.orderIndex)],
);

// 一条成片由多个镜头片段拼成：clips 按 orderIndex 顺序进 concat（见 11.9）
export const clips = pgTable(
  "clips",
  {
    id: id(),
    videoId: text("video_id")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    assetId: text("asset_id")
      .notNull()
      .references(() => videoAssets.id, { onDelete: "cascade" }),
    orderIndex: integer("order_index").notNull(),
    inSec: real("in_sec"),
    outSec: real("out_sec"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("clips_video_order_uq").on(t.videoId, t.orderIndex)],
);

/* ---------------------------------------------------------------------------
 * 标签
 * ------------------------------------------------------------------------- */

export const tags = pgTable(
  "tags",
  {
    id: id(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
  },
  (t) => [uniqueIndex("tags_slug_uq").on(t.slug)],
);

export const videoTags = pgTable(
  "video_tags",
  {
    videoId: text("video_id")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    tagId: text("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.videoId, t.tagId] })],
);

// 风格标签字典带 tier：免费皮肤 / 付费皮肤共用一张字典（见 17 章皮肤约定）
export const styleTagDict = pgTable(
  "style_tag_dict",
  {
    id: id(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    tier: userTier("tier").default("free").notNull(),
    sortOrder: integer("sort_order").default(0).notNull(),
  },
  (t) => [uniqueIndex("style_tag_code_uq").on(t.code)],
);

/* ---------------------------------------------------------------------------
 * 社交
 * ------------------------------------------------------------------------- */

export const comments = pgTable(
  "comments",
  {
    id: id(),
    videoId: text("video_id")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    parentId: text("parent_id"),
    content: text("content").notNull(),
    likeCount: integer("like_count").default(0).notNull(),
    status: moderationState("status").default("pending").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("comments_video_idx").on(t.videoId, t.createdAt)],
);

export const likes = pgTable(
  "likes",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    videoId: text("video_id")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.videoId] })],
);

// 收藏（点进去想再看一遍）：和点赞分开记，口径不同——点赞是态度，收藏是"回头用"
export const favorites = pgTable(
  "favorites",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    videoId: text("video_id")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.videoId] }), index("favorites_video_idx").on(t.videoId)],
);

export const follows = pgTable(
  "follows",
  {
    followerId: text("follower_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    followeeId: text("followee_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.followerId, t.followeeId] })],
);

/* ---------------------------------------------------------------------------
 * 提示词库 / 作品版本
 * ------------------------------------------------------------------------- */

export const prompts = pgTable("prompts", {
  id: id(),
  authorId: text("author_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  body: text("body").notNull(),
  params: jsonb("params").$type<Record<string, unknown>>(),
  visibility: promptVisibility("visibility").default("public").notNull(),
  // 禁止付费墙：M1 只记录复制次数与获赞，不做售卖（见 F-5.8 与 17 章红线）
  copyCount: integer("copy_count").default(0).notNull(),
  likeCount: integer("like_count").default(0).notNull(),
  createdAt: createdAt(),
});

// v89：套餐收藏。一个人一份套餐只留一行，再点一次就是取消收藏（删行）。
// 与 likes 的区别：那个是给作品的公开赞，这个只影响「我收藏的套餐」列表，
// 同时给作者涨 like_count 让好套餐被看见（F-5.8 免费内容、作者署名、不售卖）。
export const promptLikes = pgTable(
  "prompt_likes",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    promptId: text("prompt_id")
      .notNull()
      .references(() => prompts.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.promptId], name: "prompt_likes_user_id_prompt_id_pk" }),
    index("prompt_likes_user_time_idx").on(t.userId, desc(t.createdAt)),
  ],
);

export const workVersions = pgTable(
  "work_versions",
  {
    id: id(),
    videoId: text("video_id")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    versionNo: integer("version_no").notNull(),
    note: text("note"),
    snapshot: jsonb("snapshot").$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("work_versions_uq").on(t.videoId, t.versionNo)],
);

/* ---------------------------------------------------------------------------
 * 看片诊断
 * ------------------------------------------------------------------------- */

export const diagnoses = pgTable(
  "diagnoses",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    videoId: text("video_id").references(() => videos.id, { onDelete: "cascade" }),
    assetId: text("asset_id").references(() => videoAssets.id, { onDelete: "set null" }),
    status: diagnosisStatus("status").default("queued").notNull(),
    // 浅诊断（免费）/ 深诊断（会员）差异化只体现在 depth 与输出字段
    depth: text("depth").default("shallow").notNull(),
    score: jsonb("score").$type<Record<string, unknown>>(),
    summary: text("summary"),
    error: text("error"),
    costTokens: integer("cost_tokens").default(0).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("diagnoses_user_idx").on(t.userId, t.createdAt)],
);

// 视频可量化指标；深度诊断复用同一份 metrics，不重复跑一遍分析（见 M1–M4 约定）
export const videoMetrics = pgTable("video_metrics", {
  id: id(),
  videoId: text("video_id")
    .notNull()
    .references(() => videos.id, { onDelete: "cascade" }),
  metrics: jsonb("metrics").$type<Record<string, unknown>>(),
  avgWatchSec: real("avg_watch_sec"),
  completionRate: real("completion_rate"),
  computedAt: createdAt(),
});

/* ---------------------------------------------------------------------------
 * 运营与审计（M2 起启用，先建表避免后续迁移踩数据）
 * ------------------------------------------------------------------------- */

export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>(),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("notifications_user_idx").on(t.userId, t.createdAt)],
);

export const reports = pgTable("reports", {
  id: id(),
  reporterId: text("reporter_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  targetType: text("target_type").notNull(),
  targetId: text("target_id").notNull(),
  reason: text("reason").notNull(),
  detail: text("detail"),
  handled: boolean("handled").default(false).notNull(),
  // 处理结论：下架 / 忽略 / 转人工，以及处理时间，给运营复盘用
  resolution: text("resolution"),
  handledAt: timestamp("handled_at", { withTimezone: true }),
  createdAt: createdAt(),
});

export const blocks = pgTable(
  "blocks",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    blockedId: text("blocked_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.blockedId] })],
);

// AI 调用成本台账：15.5 的毛利测算要靠它兜底
export const aiCostLogs = pgTable("ai_cost_logs", {
  id: id(),
  userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
  scene: text("scene").notNull(),
  model: text("model").notNull(),
  inputTokens: integer("input_tokens").default(0).notNull(),
  outputTokens: integer("output_tokens").default(0).notNull(),
  costCny: real("cost_cny").default(0).notNull(),
  createdAt: createdAt(),
});

export const auditLogs = pgTable("audit_logs", {
  id: id(),
  actorId: text("actor_id").references(() => users.id, { onDelete: "set null" }),
  action: text("action").notNull(),
  targetType: text("target_type"),
  targetId: text("target_id"),
  detail: jsonb("detail").$type<Record<string, unknown>>(),
  createdAt: createdAt(),
});

/* ---------------------------------------------------------------------------
 * 会话：cookie 里放随机 token，库里只存 sha256 摘要
 * ------------------------------------------------------------------------- */

export const sessions = pgTable(
  "sessions",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    userAgent: text("user_agent"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("sessions_token_uq").on(t.tokenHash),
    index("sessions_user_idx").on(t.userId),
  ],
);

/* ---------------------------------------------------------------------------
 * 渲染任务（拼接/转码）
 * 用一张表当队列：worker 用 FOR UPDATE SKIP LOCKED 抢任务，
 * 好处是"制作中/失败原因/重试次数"能直接给前端展示，不需要再对一遍消息队列。
 * ------------------------------------------------------------------------- */

export const renderJobs = pgTable(
  "render_jobs",
  {
    id: id(),
    videoId: text("video_id")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    status: text("status").default("queued").notNull(), // queued | running | done | failed
    attempts: integer("attempts").default(0).notNull(),
    maxAttempts: integer("max_attempts").default(3).notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>(),
    outputPath: text("output_path"),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("render_jobs_status_idx").on(t.status, t.createdAt),
    index("render_jobs_video_idx").on(t.videoId),
  ],
);

/* ---------------------------------------------------------------------------
 * 分镜包导出打点（M2 指标：分镜包导出率）
 * 导出发生在浏览器本地，服务端拿不到下载动作，只能由前端在点导出时回打一笔。
 * 不绑 video_id：导出通常发生在交片之前，这一步就是漏斗的口子。
 * ------------------------------------------------------------------------- */

export const shotExports = pgTable(
  "shot_exports",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // 导出时选中的风格（可空：A 系列风格码，如 A9）
    styleCode: text("style_code"),
    // 这份分镜包里有几镜、合计多少秒，用来判断"导出的是不是真分镜"
    shots: integer("shots").default(0).notNull(),
    totalSec: integer("total_sec").default(0).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("shot_exports_user_idx").on(t.userId, t.createdAt)],
);

/* ---------------------------------------------------------------------------
 * 观看历史（v78）
 *
 * 「看过哪条片」不是埋点，是用户自己的东西：他能翻回去、能删掉。
 * 一个人一条片只留一行（双列主键），再看一次只把 watch_count +1、watched_at 顶到最新，
 * 所以历史列表按 watched_at 倒序就是「最近看过的顺序」，不会因为反复点开同一条而刷屏。
 * 与 events 的分工：events 记漏斗（匿名也记、保留原始动作），这张表记个人清单（只记登录用户）。
 * ------------------------------------------------------------------------- */

export const videoWatches = pgTable(
  "video_watches",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    videoId: text("video_id")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    watchCount: integer("watch_count").default(1).notNull(),
    watchedAt: timestamp("watched_at", { withTimezone: true }).defaultNow().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.videoId] }),
    index("video_watches_user_time_idx").on(t.userId, desc(t.watchedAt)),
  ],
);

/* ---------------------------------------------------------------------------
 * 「不感兴趣」（v79）
 *
 * 刷片流里划掉的那条，别再推到这个人面前 —— 只对他自己生效，不改任何计数，
 * 也不进后台统计：这是观感，不是处罚。恢复就是把这一行删掉。
 * ------------------------------------------------------------------------- */

export const videoMutes = pgTable(
  "video_mutes",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    videoId: text("video_id")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.videoId] }), index("video_mutes_user_time_idx").on(t.userId, desc(t.createdAt))],
);

/* ---------------------------------------------------------------------------
 * 会员订单（v82）
 *
 * 支付通道还没接，所以这一版走人工对账：用户下单（pending）→ 自己点了「我已完成支付」（submitted）
 * → 管理员确认到账（paid，此时才把 users.tier 抬成 pro 并按 plan 续期）或驳回（rejected）。
 * `status` 用 text 不建 enum：状态词以后还会加（比如 refunded），枚举迁移比加一行贵。
 * 金额一律存「分」，不在库里放浮点数。
 * ------------------------------------------------------------------------- */

export const orders = pgTable(
  "orders",
  {
    id: id(),
    orderNo: text("order_no").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** monthly（¥29/月）/ yearly（¥268/年） */
    plan: text("plan").notNull(),
    amountFen: integer("amount_fen").notNull(),
    /** pending | submitted | paid | rejected | cancelled | expired（过期是算出来的，落库只为留痕） */
    status: text("status").default("pending").notNull(),
    /** 渠道：现在只有 manual（人工对账）；接网关后加 alipay / wechat */
    channel: text("channel").default("manual").notNull(),
    /** 用户留言 / 管理员驳回理由 */
    note: text("note"),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    /** 这一单买到的会员区间，确认到账时写入，续费从上一段末尾接上 */
    periodStart: timestamp("period_start", { withTimezone: true }),
    periodEnd: timestamp("period_end", { withTimezone: true }),
    reviewerId: text("reviewer_id"),
    /** 待支付的有效期（下单后 30 分钟），过了就别再打扰管理员 */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("orders_order_no_uq").on(t.orderNo),
    index("orders_user_time_idx").on(t.userId, desc(t.createdAt)),
    index("orders_status_time_idx").on(t.status, desc(t.createdAt)),
  ],
);

/* ---------------------------------------------------------------------------
 * 前端埋点（第 13 章漏斗的最小落点）
 *
 * 只记四类动作：精选曝光、精选点击、关注页打开、播放页打开。
 * 不建宽表、不做画像：一张 events 就够算「精选→播放」的转化率。
 * 匿名也记（userId 可空），否则分母只有登录用户，转化率会失真。
 * ------------------------------------------------------------------------- */

export const events = pgTable(
  "events",
  {
    id: id(),
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    // 事件名白名单在 /api/events 里，库里不约束，方便以后加新事件
    name: text("name").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    meta: jsonb("meta").$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [index("events_name_idx").on(t.name, t.createdAt), index("events_user_idx").on(t.userId, t.createdAt)],
);
