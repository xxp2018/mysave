import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@repo/db";
import {
  clips as clipsTable,
  events,
  renderJobs,
  tags as tagsTable,
  users,
  videoAssets,
  videoTags,
  videos,
} from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { assertNotBanned } from "@/lib/dispose";
import { BadRequest, ok, readJson, toErrorResponse } from "@/lib/http";
import { LIMITS } from "@/lib/storage";
import { normalizeTagCodes, tagLabel } from "@/content/tag-dict";
import { resolvePromptForVideo } from "@/lib/prompts";
import { resolveTopicForSubmit } from "@/lib/topic-join";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface ComposeBody {
  title?: string;
  description?: string;
  visibility?: string;
  /** 风格馆的 code（A1…A14），选填；存成 video_tags 里的一个标签 */
  styleCode?: string;
  /** 四维标签（A/B/C/D 各最多一个，如 ["A4","B4","C1","D2"]），选填；非法值忽略 */
  tagCodes?: unknown;
  /** 创作台里写的分镜稿，选填；存进 videos.shot_plan，用来和实际回填的段数对比 */
  shotPlan?: Array<{ size?: string; move?: string; dur?: number | string; action?: string }>;
  clips?: Array<{ assetId?: string; inSec?: number | null; outSec?: number | null }>;
  /** 封面取帧秒数（v59）：不传按第 1 秒抽一帧 */
  coverTimeSec?: number | string | null;
  /** 自定义封面图 assetId（v59）：自己传的图，传了就不抽帧 */
  coverAssetId?: string | null;
  /** 这条片用了哪份提示词套餐（v89）：只认存在且公开（或自己的）那份，别的一律当没传 */
  promptId?: string | null;
  /** 参加哪一期命题（v94）：从 `/upload?topic=<id>` 进来时带上，服务端再校验一次 */
  topicId?: string | null;
}

/**
 * 封面取帧时间：0～60 秒之间的一位小数，脏数据一律落回默认 1 秒（不因为封面参数把交片拦下来）
 */
function parseCoverTime(raw: unknown, totalDuration: number): number {
  const n = typeof raw === "number" ? raw : Number(String(raw ?? "").replace(/[^\d.]/g, ""));
  if (!Number.isFinite(n) || n <= 0) return Math.min(1, Math.max(0, totalDuration - 0.2));
  return Math.min(Math.round(n * 10) / 10, Math.max(0, Math.min(60, totalDuration - 0.2)));
}

/** 分镜稿白名单字段 + 长度上限，避免把任意 JSON 塞进库里 */
function parseShotPlan(raw: unknown): Array<{ size: string; move: string; dur: number; action: string }> | null {
  if (!Array.isArray(raw) || !raw.length) return null;
  const plan = raw
    .slice(0, 12)
    .map((it) => {
      const o = (it ?? {}) as Record<string, unknown>;
      const size = typeof o.size === "string" ? o.size.trim().slice(0, 12) : "";
      const move = typeof o.move === "string" ? o.move.trim().slice(0, 12) : "";
      const durRaw = typeof o.dur === "number" ? o.dur : Number(String(o.dur ?? "").replace(/[^\d.]/g, ""));
      const dur = Number.isFinite(durRaw) ? Math.min(60, Math.max(0, durRaw)) : 0;
      const action = typeof o.action === "string" ? o.action.trim().slice(0, 200) : "";
      return { size, move, dur, action };
    })
    .filter((it) => it.size || it.move || it.action);
  return plan.length ? plan : null;
}

/** 可选的可见性：公开进信息流；私密只有作者本人拿着链接能看 */
const VISIBILITIES = ["public", "private"] as const;
type Visibility = (typeof VISIBILITIES)[number];

function parseVisibility(raw: unknown): Visibility {
  if (raw == null || raw === "") return "public";
  if (typeof raw === "string" && (VISIBILITIES as readonly string[]).includes(raw)) return raw as Visibility;
  throw new BadRequest("可见性只能是 public 或 private");
}

/** 首页信息流：只出已发布、公开的成片 */
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const limit = Math.min(Number(url.searchParams.get("limit") ?? 24), 60);

    const rows = await db
      .select({
        id: videos.id,
        title: videos.title,
        description: videos.description,
        durationSec: videos.durationSec,
        width: videos.width,
        height: videos.height,
        publishedAt: videos.publishedAt,
        likeCount: videos.likeCount,
        commentCount: videos.commentCount,
        playCount: videos.playCount,
        outputAssetId: videos.outputAssetId,
        authorId: users.id,
        authorNickname: users.nickname,
      })
      .from(videos)
      .innerJoin(users, eq(users.id, videos.authorId))
      .where(and(eq(videos.status, "published"), eq(videos.visibility, "public")))
      .orderBy(desc(sql`coalesce(${videos.publishedAt}, ${videos.createdAt})`))
      .limit(limit);

    return ok({ videos: rows });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/** 投稿：建 video + clips + 渲染任务，成片由 worker 拼出来 */
export async function POST(req: Request) {
  try {
    const user = await requireUser();
    assertNotBanned(user);
    const body = await readJson<ComposeBody>(req);

    const title = body.title?.trim() ?? "";
    if (title.length < 2 || title.length > 60) throw new BadRequest("标题 2～60 个字");

    const visibility = parseVisibility(body.visibility);

    // 四维标签：A 视觉 / B 题材 / C 技法 / D 情绪 各最多一个；非法值直接忽略（不阻塞交片）
    // styleCode 是老入口，合并进 tagCodes 一起写，保证「一个维度一个标签」
    const tagCodes = normalizeTagCodes([
      ...(Array.isArray(body.tagCodes) ? body.tagCodes : []),
      body.styleCode ?? "",
    ]);

    const rawClips = body.clips ?? [];
    if (!rawClips.length) throw new BadRequest("至少选一个镜头");
    if (rawClips.length > LIMITS.maxClips) throw new BadRequest(`一条成片最多 ${LIMITS.maxClips} 个镜头`);

    const ids = rawClips.map((c) => c.assetId ?? "").filter(Boolean);
    if (ids.length !== rawClips.length) throw new BadRequest("有镜头没选素材");

    const owned = await db
      .select()
      .from(videoAssets)
      .where(and(inArray(videoAssets.id, ids), eq(videoAssets.ownerId, user.id)));
    const byId = new Map(owned.map((a) => [a.id, a]));

    let totalDuration = 0;
    const prepared = rawClips.map((c, index) => {
      const asset = byId.get(c.assetId!);
      if (!asset) throw new BadRequest(`第 ${index + 1} 个镜头不是你的素材`);
      const inSec = c.inSec ?? null;
      const outSec = c.outSec ?? null;
      if (inSec != null && outSec != null && outSec <= inSec) {
        throw new BadRequest(`第 ${index + 1} 个镜头的出点必须大于入点`);
      }
      const dur =
        inSec != null && outSec != null
          ? outSec - inSec
          : (asset.durationSec ?? 0) - (inSec ?? 0);
      if (dur <= 0.2) throw new BadRequest(`第 ${index + 1} 个镜头太短了（少于 0.2 秒）`);
      totalDuration += dur;
      return { asset, inSec, outSec, orderIndex: index };
    });

    if (totalDuration > LIMITS.maxTotalDurationSec) {
      throw new BadRequest(`素材总时长 ${Math.round(totalDuration)} 秒，超过 ${LIMITS.maxTotalDurationSec} 秒上限`);
    }

    // 自定义封面图（v59）：必须是自己上传的图片素材，传了就不抽帧；不合法就当没传
    let coverImage: { id: string; storageKey: string } | null = null;
    if (body.coverAssetId) {
      const [asset] = await db
        .select({ id: videoAssets.id, storageKey: videoAssets.storageKey, mime: videoAssets.mime })
        .from(videoAssets)
        .where(and(eq(videoAssets.id, String(body.coverAssetId)), eq(videoAssets.ownerId, user.id)))
        .limit(1);
      if (asset && (asset.mime ?? "").startsWith("image/")) coverImage = { id: asset.id, storageKey: asset.storageKey };
    }
    const coverTimeSec = parseCoverTime(body.coverTimeSec, totalDuration);

    // 提示词套餐（v89）：套用了哪份就挂哪份；传了不存在的 id 当没传（不因为一个可选字段拦交片）
    const promptId = await resolvePromptForVideo(body.promptId ?? null, user.id);

    // 参加命题（v94）：从命题页「我也要交」跳进来时挂上那一期。
    // 只认「真存在 + 在架 + 未截止」的命题，私密作品不挂（专题墙只列公开作品）；
    // 挂不上就当没参加，**不拦交片** —— 一条片子不该因为选题过期就交不上去。
    const topicId = await resolveTopicForSubmit(body.topicId ?? null, visibility);

    const videoId = await db.transaction(async (tx) => {
      const insertedVideo = await tx
        .insert(videos)
        .values({
          authorId: user.id,
          title,
          description: body.description?.trim() || null,
          status: "processing",
          visibility,
          // 出片前先拿一张顶上：用户传了封面图就用它，否则先用第一段素材当占位海报
          coverAssetId: coverImage?.id ?? prepared[0]!.asset.id,
          shotPlan: parseShotPlan(body.shotPlan),
          promptId,
          topicId,
        })
        .returning({ id: videos.id });

      const id = insertedVideo[0]!.id;

      await tx.insert(clipsTable).values(
        prepared.map((p) => ({
          videoId: id,
          assetId: p.asset.id,
          orderIndex: p.orderIndex,
          inSec: p.inSec,
          outSec: p.outSec,
        })),
      );

      await tx.insert(renderJobs).values({
        videoId: id,
        status: "queued",
        payload: {
          clips: prepared.map((p) => ({
            storageKey: p.asset.storageKey,
            inSec: p.inSec,
            outSec: p.outSec,
          })),
          coverTimeSec,
          coverImageKey: coverImage?.storageKey ?? null,
        },
      });

      for (const code of tagCodes) {
        const slug = code.toLowerCase();
        const existing = await tx.select({ id: tagsTable.id }).from(tagsTable).where(eq(tagsTable.slug, slug)).limit(1);
        let tagId = existing[0]?.id;
        if (!tagId) {
          const created = await tx
            .insert(tagsTable)
            .values({ name: tagLabel(code), slug })
            .onConflictDoNothing({ target: tagsTable.slug })
            .returning({ id: tagsTable.id });
          tagId = created[0]?.id;
          if (!tagId) {
            const again = await tx.select({ id: tagsTable.id }).from(tagsTable).where(eq(tagsTable.slug, slug)).limit(1);
            tagId = again[0]?.id;
          }
        }
        if (tagId) await tx.insert(videoTags).values({ videoId: id, tagId }).onConflictDoNothing();
      }

      return id;
    });

    // 13 章「刷片转投稿」的分子：投稿成功才记，失败不算
    try {
      await db.insert(events).values({
        userId: user.id,
        name: "video_submit",
        targetType: "video",
        targetId: videoId,
        meta: { clips: prepared.length, sec: Math.round(totalDuration), visibility, tags: tagCodes.length, topic: topicId ? 1 : 0 },
      });
    } catch {
      // 埋点不参与业务成败
    }

    // topicJoined 要让前端能确认「真挂上了」：深链带进来的命题有可能已经截止
    return ok({ videoId, totalDurationSec: totalDuration, topicJoined: !!topicId });
  } catch (err) {
    return toErrorResponse(err);
  }
}
