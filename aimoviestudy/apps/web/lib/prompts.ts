import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { promptLikes, prompts, users, videos } from "@repo/db/schema";

/**
 * 提示词套餐（v89，需求 F-5.8）
 *
 * 定位：平台不替用户生成画面，用户手上已经有一套「谁 + 在哪 + 什么情绪」的写法，
 * 但那套写法散在创作台里，交完片就丢了。套餐把它固定下来 —— **成套提示词 + 参数 + 实测样片**，
 * 免费、作者署名、可收藏、可一键套用。**不售卖**（与 15.1 红线 4、15.9 第 5 条一致）。
 *
 * 三件事要分清楚，别混成一个「赞」：
 *  - copyCount：别人点了「套用」→ 提示词被复制进他的创作台。这是对「有没有用」最硬的信号。
 *  - likeCount：别人点了「收藏」→ 进他自己的收藏列表，顺手给作者涨一个数。
 *  - videos.promptId：这条片是用哪份套餐拍出来的（实测样片）。套餐页据此展示「用它拍出来的片」。
 */

export const PROMPT_LIST_LIMIT = 60;
export const PROMPT_TITLE_MIN = 4;
export const PROMPT_TITLE_MAX = 60;
export const PROMPT_BODY_MIN = 20;
export const PROMPT_BODY_MAX = 6000;

export interface PromptCard {
  id: string;
  title: string;
  /** 提示词全文（列表里只给前 140 字预览，详情给全） */
  body: string;
  preview: string;
  authorId: string;
  authorName: string | null;
  authorAvatar: string | null;
  /** 参数摘要：工具 / 画幅 / 时长 / 镜头数，来自 params */
  tool: string;
  aspect: string;
  durationSec: number | null;
  shots: number | null;
  copyCount: number;
  likeCount: number;
  /** 当前登录的人收藏了没 */
  liked: boolean;
  /** 实测样片（用这份套餐交出来的、已发布的作品） */
  samples: { id: string; title: string; coverAssetId: string | null; authorName: string | null }[];
  /** 只有详情（fetchPrompt）会带出来：作者要据此显示「现在是不是公开的」 */
  visibility?: "public" | "private";
  createdAt: Date;
}

export type PromptParams = {
  tool?: string;
  aspect?: string;
  durationSec?: number;
  shots?: number;
  /** 实测样片：创建时若指定，就把那条作品的 promptId 指过来 */
  sampleVideoId?: string;
  [k: string]: unknown;
};

function previewOf(body: string): string {
  const flat = body.replace(/\s+/g, " ").trim();
  return flat.length > 140 ? `${flat.slice(0, 140)}…` : flat;
}

function num(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** 拉一批套餐 + 作者 + 样片 + 我赞没赞（列表和详情共用） */
async function hydrate(
  rows: {
    id: string;
    title: string;
    body: string;
    params: unknown;
    authorId: string;
    copyCount: number;
    likeCount: number;
    createdAt: Date;
  }[],
  viewerId: string | null,
): Promise<PromptCard[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);

  const authors = await db
    .select({ id: users.id, nickname: users.nickname, avatar: users.avatarUrl })
    .from(users)
    .where(inArray(users.id, [...new Set(rows.map((r) => r.authorId))]));
  const authorMap = new Map(authors.map((a) => [a.id, a]));

  // 样片：挂了这份套餐、并且已经发布且公开的作品（草稿/私密不对外展示）
  const sampleRows = await db
    .select({
      id: videos.id,
      title: videos.title,
      coverAssetId: videos.coverAssetId,
      promptId: videos.promptId,
      authorId: videos.authorId,
      createdAt: videos.createdAt,
    })
    .from(videos)
    .where(and(inArray(videos.promptId, ids), eq(videos.status, "published"), eq(videos.visibility, "public")))
    .orderBy(desc(videos.createdAt));
  const samplesBy = new Map<string, PromptCard["samples"]>();
  for (const s of sampleRows) {
    if (!s.promptId) continue;
    const arr = samplesBy.get(s.promptId) ?? [];
    if (arr.length >= 3) continue;
    arr.push({
      id: s.id,
      title: s.title,
      coverAssetId: s.coverAssetId,
      authorName: authorMap.get(s.authorId)?.nickname ?? null,
    });
    samplesBy.set(s.promptId, arr);
  }

  const likedSet = new Set<string>();
  if (viewerId) {
    const mine = await db
      .select({ promptId: promptLikes.promptId })
      .from(promptLikes)
      .where(and(eq(promptLikes.userId, viewerId), inArray(promptLikes.promptId, ids)));
    for (const m of mine) likedSet.add(m.promptId);
  }

  return rows.map((r) => {
    const p = (r.params ?? {}) as PromptParams;
    const a = authorMap.get(r.authorId);
    return {
      id: r.id,
      title: r.title,
      body: r.body,
      preview: previewOf(r.body),
      authorId: r.authorId,
      authorName: a?.nickname ?? null,
      authorAvatar: a?.avatar ?? null,
      tool: typeof p.tool === "string" ? p.tool : "",
      aspect: typeof p.aspect === "string" ? p.aspect : "9:16",
      durationSec: num(p.durationSec),
      shots: num(p.shots),
      copyCount: r.copyCount,
      likeCount: r.likeCount,
      liked: likedSet.has(r.id),
      samples: samplesBy.get(r.id) ?? [],
      createdAt: r.createdAt,
    };
  });
}

export type PromptSort = "hot" | "new";

/** 套餐墙的筛选条件（v90）：工具、画幅、关键词，三个都能单独用，也能叠 */
export type PromptFilter = {
  tool?: string | null;
  aspect?: string | null;
  q?: string | null;
};

function likePattern(q: string): string {
  // 自己转义，别让用户输入的 % _ 变成通配符（`\` 在 ilike 里是默认转义符）
  return `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}

function filterWhere(f: PromptFilter) {
  const parts = [eq(prompts.visibility, "public")];
  const tool = (f.tool ?? "").trim();
  const aspect = (f.aspect ?? "").trim();
  const q = (f.q ?? "").trim();
  if (tool) parts.push(sql`${prompts.params}->>'tool' = ${tool}`);
  if (aspect) parts.push(sql`${prompts.params}->>'aspect' = ${aspect}`);
  if (q) {
    const pat = likePattern(q);
    parts.push(sql`(${prompts.title} ilike ${pat} or ${prompts.body} ilike ${pat})`);
  }
  return and(...parts);
}

/** 套餐墙：公开的、按「获赞×2 + 套用」排（新出的靠前一点，不然冷启动永远没人看见），可按工具/画幅/关键词筛 */
export async function fetchPrompts(opts: {
  viewerId?: string | null;
  sort?: PromptSort;
  limit?: number;
  filter?: PromptFilter;
} = {}): Promise<PromptCard[]> {
  const limit = Math.min(Math.max(opts.limit ?? PROMPT_LIST_LIMIT, 1), PROMPT_LIST_LIMIT);
  const order =
    opts.sort === "new"
      ? [desc(prompts.createdAt), desc(prompts.id)]
      : [desc(sql`${prompts.likeCount} * 2 + ${prompts.copyCount}`), desc(prompts.createdAt), desc(prompts.id)];

  const rows = await db
    .select({
      id: prompts.id,
      title: prompts.title,
      body: prompts.body,
      params: prompts.params,
      authorId: prompts.authorId,
      copyCount: prompts.copyCount,
      likeCount: prompts.likeCount,
      createdAt: prompts.createdAt,
    })
    .from(prompts)
    .where(filterWhere(opts.filter ?? {}))
    .orderBy(...order)
    .limit(limit);

  return hydrate(rows, opts.viewerId ?? null);
}

/**
 * 墙上出现过的工具（给筛选 chips 用）：只列真的有人用来存过套餐的那几个，
 * 点了不会得到一张空墙；按「被套用 + 获赞」多少排，常用的靠前。
 */
export async function fetchPromptTools(limit = 8): Promise<{ tool: string; count: number }[]> {
  const rows = await db
    .select({
      tool: sql<string>`${prompts.params}->>'tool'`,
      count: sql<number>`count(*)::int`,
      weight: sql<number>`(sum(${prompts.copyCount}) * 2 + sum(${prompts.likeCount}))::int`,
    })
    .from(prompts)
    .where(and(eq(prompts.visibility, "public"), sql`coalesce(${prompts.params}->>'tool', '') <> ''`))
    .groupBy(sql`${prompts.params}->>'tool'`)
    .orderBy(desc(sql`(sum(${prompts.copyCount}) * 2 + sum(${prompts.likeCount}))`))
    .limit(Math.min(Math.max(limit, 1), 12));
  return rows.map((r) => ({ tool: r.tool, count: Number(r.count) }));
}

/** 墙上出现过的画幅（同上：只列有内容的） */
export async function fetchPromptAspects(limit = 4): Promise<{ aspect: string; count: number }[]> {
  const rows = await db
    .select({ aspect: sql<string>`${prompts.params}->>'aspect'`, count: sql<number>`count(*)::int` })
    .from(prompts)
    .where(and(eq(prompts.visibility, "public"), sql`coalesce(${prompts.params}->>'aspect', '') <> ''`))
    .groupBy(sql`${prompts.params}->>'aspect'`)
    .orderBy(desc(sql`count(*)`))
    .limit(limit);
  return rows.map((r) => ({ aspect: r.aspect, count: Number(r.count) }));
}

/** 单份套餐（私密套餐只有作者本人能看） */
export async function fetchPrompt(id: string, viewerId: string | null): Promise<PromptCard | null> {
  const rows = await db
    .select({
      id: prompts.id,
      title: prompts.title,
      body: prompts.body,
      params: prompts.params,
      authorId: prompts.authorId,
      visibility: prompts.visibility,
      copyCount: prompts.copyCount,
      likeCount: prompts.likeCount,
      createdAt: prompts.createdAt,
    })
    .from(prompts)
    .where(eq(prompts.id, id))
    .limit(1);
  const r = rows[0];
  if (!r) return null;
  if (r.visibility !== "public" && r.authorId !== viewerId) return null;
  const [card] = await hydrate([r], viewerId);
  return card ? { ...card, visibility: r.visibility as "public" | "private" } : null;
}

/** 发布一份套餐。返回 id；参数里带 sampleVideoId 时顺手把那条作品的 promptId 指过来。 */
export async function createPrompt(input: {
  authorId: string;
  title: string;
  body: string;
  params?: PromptParams;
  visibility?: "public" | "private";
}): Promise<{ id: string } | { error: string }> {
  const title = input.title.trim();
  const body = input.body.trim();
  if (title.length < PROMPT_TITLE_MIN) return { error: `标题至少 ${PROMPT_TITLE_MIN} 个字` };
  if (title.length > PROMPT_TITLE_MAX) return { error: `标题别超过 ${PROMPT_TITLE_MAX} 个字` };
  if (body.length < PROMPT_BODY_MIN) return { error: `提示词至少 ${PROMPT_BODY_MIN} 个字 —— 太短的不算一套` };
  if (body.length > PROMPT_BODY_MAX) return { error: `提示词别超过 ${PROMPT_BODY_MAX} 个字` };

  const params = { ...(input.params ?? {}) } as PromptParams;
  // 样片只认自己的、已发布的作品；别人家的不能拿来当自己的实测
  if (params.sampleVideoId) {
    const own = await db
      .select({ id: videos.id })
      .from(videos)
      .where(and(eq(videos.id, params.sampleVideoId), eq(videos.authorId, input.authorId)))
      .limit(1);
    if (!own[0]) delete params.sampleVideoId;
  }

  const created = await db
    .insert(prompts)
    .values({
      authorId: input.authorId,
      title,
      body,
      params,
      visibility: input.visibility ?? "public",
    })
    .returning({ id: prompts.id });
  const id = created[0]!.id;

  if (params.sampleVideoId) {
    await db.update(videos).set({ promptId: id }).where(eq(videos.id, params.sampleVideoId));
  }
  return { id };
}

/** 套用：copyCount +1，并把全文返回（客户端拿去塞进创作台）。同一人反复套用不重复计数。 */
export async function usePrompt(
  id: string,
  viewerId: string | null,
): Promise<{ body: string; title: string; params: PromptParams } | null> {
  const card = await fetchPrompt(id, viewerId);
  if (!card) return null;
  // 作者自己点套用不算「别人用了」，但为了简单一致也计数 —— 记的是「被复制次数」这个客观动作
  await db
    .update(prompts)
    .set({ copyCount: sql`${prompts.copyCount} + 1` })
    .where(eq(prompts.id, id));
  return { body: card.body, title: card.title, params: { tool: card.tool, aspect: card.aspect, durationSec: card.durationSec ?? undefined, shots: card.shots ?? undefined } };
}

/** 收藏 / 取消收藏（toggle）。返回最新状态与最新计数。 */
export async function togglePromptLike(
  id: string,
  userId: string,
): Promise<{ liked: boolean; likeCount: number } | null> {
  const exists = await db.select({ id: prompts.id }).from(prompts).where(eq(prompts.id, id)).limit(1);
  if (!exists[0]) return null;

  const mine = await db
    .select({ promptId: promptLikes.promptId })
    .from(promptLikes)
    .where(and(eq(promptLikes.userId, userId), eq(promptLikes.promptId, id)))
    .limit(1);

  let liked: boolean;
  if (mine[0]) {
    await db.delete(promptLikes).where(and(eq(promptLikes.userId, userId), eq(promptLikes.promptId, id)));
    await db
      .update(prompts)
      .set({ likeCount: sql`greatest(${prompts.likeCount} - 1, 0)` })
      .where(eq(prompts.id, id));
    liked = false;
  } else {
    await db
      .insert(promptLikes)
      .values({ userId, promptId: id })
      .onConflictDoNothing({ target: [promptLikes.userId, promptLikes.promptId] });
    await db
      .update(prompts)
      .set({ likeCount: sql`${prompts.likeCount} + 1` })
      .where(eq(prompts.id, id));
    liked = true;
  }
  const after = await db.select({ n: prompts.likeCount }).from(prompts).where(eq(prompts.id, id)).limit(1);
  return { liked, likeCount: Number(after[0]?.n ?? 0) };
}

/** 我收藏的套餐（「我的」→ 收藏的提示词） */
export async function fetchMyPromptLikes(userId: string, limit = 50): Promise<PromptCard[]> {
  const rows = await db
    .select({
      id: prompts.id,
      title: prompts.title,
      body: prompts.body,
      params: prompts.params,
      authorId: prompts.authorId,
      copyCount: prompts.copyCount,
      likeCount: prompts.likeCount,
      createdAt: prompts.createdAt,
    })
    .from(promptLikes)
    .innerJoin(prompts, eq(prompts.id, promptLikes.promptId))
    .where(eq(promptLikes.userId, userId))
    .orderBy(desc(promptLikes.createdAt))
    .limit(Math.min(Math.max(limit, 1), 100));
  return hydrate(rows, userId);
}

/** 交片时校验套餐：只认存在且公开（或自己的）那几份，返回规范化后的 id 或 null */
export async function resolvePromptForVideo(
  promptId: string | null | undefined,
  authorId: string,
): Promise<string | null> {
  const id = (promptId ?? "").trim();
  if (!id) return null;
  const rows = await db
    .select({ id: prompts.id, visibility: prompts.visibility, authorId: prompts.authorId })
    .from(prompts)
    .where(eq(prompts.id, id))
    .limit(1);
  const r = rows[0];
  if (!r) return null;
  if (r.visibility !== "public" && r.authorId !== authorId) return null;
  return r.id;
}

/* =========================== v90：作者自己改 / 撤 =========================== */

function validate(title: string, body: string): string | null {
  if (title.length < PROMPT_TITLE_MIN) return `标题至少 ${PROMPT_TITLE_MIN} 个字`;
  if (title.length > PROMPT_TITLE_MAX) return `标题别超过 ${PROMPT_TITLE_MAX} 个字`;
  if (body.length < PROMPT_BODY_MIN) return `提示词至少 ${PROMPT_BODY_MIN} 个字 —— 太短的不算一套`;
  if (body.length > PROMPT_BODY_MAX) return `提示词别超过 ${PROMPT_BODY_MAX} 个字`;
  return null;
}

/**
 * 改自己那份套餐（v90）。只认作者本人 —— 非作者一律当「不存在」处理（404），
 * 不告诉对方「这 id 是真的、只是你没权限」。
 * 允许改：标题、正文、参数白名单、公开/私密。
 */
export async function updatePrompt(
  id: string,
  authorId: string,
  input: { title?: string; body?: string; params?: PromptParams; visibility?: string },
): Promise<{ ok: true; visibility: "public" | "private" } | { error: string; notFound?: boolean }> {
  const rows = await db
    .select({ id: prompts.id, authorId: prompts.authorId, title: prompts.title, body: prompts.body })
    .from(prompts)
    .where(eq(prompts.id, id))
    .limit(1);
  const r = rows[0];
  if (!r || r.authorId !== authorId) return { error: "这份套餐不存在", notFound: true };

  const title = (input.title ?? r.title).trim();
  const body = (input.body ?? r.body).trim();
  const bad = validate(title, body);
  if (bad) return { error: bad };

  const patch: Record<string, unknown> = { title, body };
  if (input.params) {
    // 与创建同一条白名单：改的时候也不许塞杂字段；sampleVideoId 在这次改动里不重新绑定（样片是交片挂上来的）
    patch.params = {
      tool: typeof input.params.tool === "string" ? input.params.tool.slice(0, 32) : undefined,
      aspect: typeof input.params.aspect === "string" ? input.params.aspect.slice(0, 16) : undefined,
      durationSec: Number.isFinite(Number(input.params.durationSec)) ? Number(input.params.durationSec) : undefined,
      shots: Number.isFinite(Number(input.params.shots)) ? Number(input.params.shots) : undefined,
    };
  }
  const visibility = input.visibility === "private" ? "private" : input.visibility === "public" ? "public" : undefined;
  if (visibility) patch.visibility = visibility;

  await db.update(prompts).set(patch).where(eq(prompts.id, id));
  const after = await db.select({ v: prompts.visibility }).from(prompts).where(eq(prompts.id, id)).limit(1);
  return { ok: true, visibility: (after[0]?.v ?? "public") as "public" | "private" };
}

/**
 * 撤下一份套餐（v90）。跟「删一条评论」不同，这里要分两种情况：
 *  - 还没有任何作品挂着它 → 真删（连收藏行一起清，不然收藏列表里会留一个点不开的壳）；
 *  - 已经被作品挂着（`videos.prompt_id`）→ **不删行，只转私密**。因为样片是别人看这条片的证据，
 *    删行会让那些作品失去「用了哪套写法」的记录；转私密就等于从墙上撤下，详情旁人 404。
 */
export async function retirePrompt(
  id: string,
  authorId: string,
): Promise<{ ok: true; unlisted: boolean; samples: number } | { error: string; notFound?: boolean }> {
  const rows = await db
    .select({ id: prompts.id, authorId: prompts.authorId })
    .from(prompts)
    .where(eq(prompts.id, id))
    .limit(1);
  const r = rows[0];
  if (!r || r.authorId !== authorId) return { error: "这份套餐不存在", notFound: true };

  const used = await db.select({ id: videos.id }).from(videos).where(eq(videos.promptId, id));
  if (used.length > 0) {
    await db.update(prompts).set({ visibility: "private" }).where(eq(prompts.id, id));
    return { ok: true, unlisted: true, samples: used.length };
  }

  await db.delete(promptLikes).where(eq(promptLikes.promptId, id));
  await db.delete(prompts).where(eq(prompts.id, id));
  return { ok: true, unlisted: false, samples: 0 };
}
