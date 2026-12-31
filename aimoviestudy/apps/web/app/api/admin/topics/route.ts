import { and, desc, eq, ne, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { topics, videos } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { BadRequest, fail, ok, readJson, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 专题配置（F-7.2：命题、约束、截止、推荐位）。
 *
 * 一条 topic 就是一期专题：
 * - title / brief —— 命题与一句话说明
 * - rules —— 约束（镜头数 / 时长 / 画幅三段文案，专题页直接当 chip 显示）
 * - activeDate —— 生效日期；留空即「常驻命题」（isFallback = true，任何一天都兜底）
 * - deadlineAt —— 截止；过了这个点专题页交片口关闭，投稿带这个 topicId 会被拒
 * - featuredRank —— 推荐位 1–9，越小编排越前，专题目录与投稿口都用它；同一个位置只能一个专题
 * - status —— open / closed，运营手动下线用
 */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANK = 9;

interface TopicBody {
  id?: string;
  title?: string;
  brief?: string | null;
  shots?: string | null;
  duration?: string | null;
  ratio?: string | null;
  activeDate?: string | null;
  deadlineAt?: string | null;
  featuredRank?: number | null;
  status?: string;
}

function asText(v: unknown, max: number, name: string, required = false): string | null {
  if (v === undefined || v === null) {
    if (required) throw new BadRequest(`缺少${name}`);
    return null;
  }
  if (typeof v !== "string") throw new BadRequest(`${name}要是文字`);
  const s = v.trim();
  if (required && !s) throw new BadRequest(`缺少${name}`);
  if (s.length > max) throw new BadRequest(`${name}最长 ${max} 个字`);
  return s || null;
}

async function parseBody(body: TopicBody, forCreate: boolean) {
  const title = asText(body.title, 40, "命题", forCreate);
  const brief = asText(body.brief, 200, "说明");
  const shots = asText(body.shots, 20, "镜头数约束");
  const duration = asText(body.duration, 20, "时长约束");
  const ratio = asText(body.ratio, 24, "画幅约束");

  let activeDate: string | null = null;
  if (body.activeDate) {
    if (typeof body.activeDate !== "string" || !DATE_RE.test(body.activeDate)) {
      throw new BadRequest("生效日期要写成 2026-12-31");
    }
    const d = new Date(`${body.activeDate}T00:00:00+08:00`);
    if (Number.isNaN(d.getTime())) throw new BadRequest("生效日期不合法");
    activeDate = body.activeDate;
  }

  let deadlineAt: Date | null = null;
  if (body.deadlineAt) {
    if (typeof body.deadlineAt !== "string") throw new BadRequest("截止时间要是文字");
    const d = new Date(body.deadlineAt.length === 10 ? `${body.deadlineAt}T23:59:00+08:00` : body.deadlineAt);
    if (Number.isNaN(d.getTime())) throw new BadRequest("截止时间不合法");
    deadlineAt = d;
  }

  let featuredRank: number | null = null;
  if (body.featuredRank !== undefined && body.featuredRank !== null) {
    const n = Number(body.featuredRank);
    if (!Number.isInteger(n) || n < 1 || n > MAX_RANK) throw new BadRequest(`推荐位只能是 1 到 ${MAX_RANK}`);
    featuredRank = n;
  }

  const status = body.status === undefined ? "open" : body.status;
  if (status !== "open" && status !== "closed") throw new BadRequest("状态只能是 open 或 closed");

  return {
    title: title!,
    brief,
    // 三段约束缺省就落到专题页默认口径（1–3 镜 / 3–15 秒 / 竖屏 1080×1920）
    rules: { shots, duration, ratio } as Record<string, unknown>,
    activeDate,
    isFallback: activeDate === null,
    deadlineAt,
    featuredRank,
    status,
  };
}

async function rankTaken(rank: number, exceptId?: string): Promise<boolean> {
  const where = exceptId
    ? and(eq(topics.featuredRank, rank), ne(topics.id, exceptId))
    : eq(topics.featuredRank, rank);
  const rows = await db.select({ id: topics.id }).from(topics).where(where).limit(1);
  return rows.length > 0;
}

export async function GET() {
  try {
    const me = await requireUser();
    if (me.role !== "admin" && me.role !== "moderator") return fail("只有管理员能配专题", 403);
    const rows = await db
      .select({
        id: topics.id,
        title: topics.title,
        brief: topics.brief,
        rules: topics.rules,
        activeDate: topics.activeDate,
        isFallback: topics.isFallback,
        deadlineAt: topics.deadlineAt,
        featuredRank: topics.featuredRank,
        status: topics.status,
        createdAt: topics.createdAt,
        count: sql<number>`count(${videos.id})::int`,
      })
      .from(topics)
      .leftJoin(videos, and(eq(videos.topicId, topics.id), eq(videos.status, "published")))
      .groupBy(topics.id)
      .orderBy(sql`${topics.featuredRank} asc nulls last`, desc(topics.activeDate), desc(topics.createdAt))
      .limit(100);
    return ok({ topics: rows });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(req: Request) {
  try {
    const me = await requireUser();
    if (me.role !== "admin" && me.role !== "moderator") return fail("只有管理员能配专题", 403);
    const body = await readJson<TopicBody>(req);
    const parsed = await parseBody(body, true);

    if (parsed.featuredRank !== null && (await rankTaken(parsed.featuredRank))) {
      return fail(`推荐位 ${parsed.featuredRank} 已经被别的专题占了`, 409);
    }
    if (parsed.activeDate && parsed.isFallback === false) {
      const dup = await db
        .select({ id: topics.id })
        .from(topics)
        .where(and(eq(topics.activeDate, parsed.activeDate), eq(topics.isFallback, false)))
        .limit(1);
      if (dup.length > 0) return fail(`${parsed.activeDate} 已经有一条当日命题了`, 409);
    }

    const rows = await db
      .insert(topics)
      .values({ ...parsed, createdBy: me.id })
      .returning({ id: topics.id });
    return ok({ id: rows[0]!.id, topic: parsed }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(req: Request) {
  try {
    const me = await requireUser();
    if (me.role !== "admin" && me.role !== "moderator") return fail("只有管理员能配专题", 403);
    const body = await readJson<TopicBody>(req);
    const id = (body.id ?? "").trim();
    if (!id) throw new BadRequest("缺少专题 id");

    // PATCH 是「整条覆盖」：表单每次都把全套字段交上来，省得做部分合并的歧义
    const parsed = await parseBody(body, false);
    if (!parsed.title) throw new BadRequest("缺少命题");

    const exists = await db.select({ id: topics.id }).from(topics).where(eq(topics.id, id)).limit(1);
    if (exists.length === 0) return fail("没有这条专题", 404);

    if (parsed.featuredRank !== null && (await rankTaken(parsed.featuredRank, id))) {
      return fail(`推荐位 ${parsed.featuredRank} 已经被别的专题占了`, 409);
    }
    if (parsed.activeDate) {
      const dup = await db
        .select({ id: topics.id })
        .from(topics)
        .where(and(eq(topics.activeDate, parsed.activeDate), eq(topics.isFallback, false), ne(topics.id, id)))
        .limit(1);
      if (dup.length > 0) return fail(`${parsed.activeDate} 已经有一条当日命题了`, 409);
    }

    await db
      .update(topics)
      .set({
        ...(parsed.title ? { title: parsed.title } : {}),
        brief: parsed.brief,
        rules: parsed.rules,
        activeDate: parsed.activeDate,
        isFallback: parsed.isFallback,
        deadlineAt: parsed.deadlineAt,
        featuredRank: parsed.featuredRank,
        status: parsed.status,
      })
      .where(eq(topics.id, id));
    return ok({ id });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const me = await requireUser();
    if (me.role !== "admin" && me.role !== "moderator") return fail("只有管理员能配专题", 403);
    const id = new URL(req.url).searchParams.get("id")?.trim() ?? "";
    if (!id) throw new BadRequest("要指定哪条专题（?id=）");
    // 有作品的专题不删，免得墙上出现「无主作品」；先下架或改挂靠
    const used = await db.select({ n: sql<number>`count(*)::int` }).from(videos).where(eq(videos.topicId, id));
    if ((used[0]?.n ?? 0) > 0) return fail("这条专题下还有作品，先离线或把作品挪走", 409);
    const rows = await db.delete(topics).where(eq(topics.id, id)).returning({ id: topics.id });
    if (rows.length === 0) return fail("没有这条专题", 404);
    return ok({ id: rows[0]!.id, deleted: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
