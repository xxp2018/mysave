import { and, eq, inArray } from "drizzle-orm";
import { db } from "@repo/db";
import { events, tags as tagsTable, videoAssets, videoImages, videoTags, videos } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { assertNotBanned } from "@/lib/dispose";
import { BadRequest, ok, readJson, toErrorResponse } from "@/lib/http";
import { POST_LIMITS, isPostKind } from "@/lib/posts";
import { resolveTopicForSubmit } from "@/lib/topic-join";
import { normalizeTagCodes, tagLabel } from "@/content/tag-dict";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface PostBody {
  kind?: string;
  title?: string;
  description?: string;
  /** 文字作品的正文；图集作品留空 */
  bodyText?: string;
  /** 图集的图（按翻页顺序）；文字作品最多传 1 张当封面 */
  assetIds?: unknown;
  visibility?: string;
  topicId?: string | null;
  tagCodes?: unknown;
  styleCode?: string;
}

const VISIBILITIES = ["public", "private"] as const;
type Visibility = (typeof VISIBILITIES)[number];

function parseVisibility(raw: unknown): Visibility {
  if (raw == null || raw === "") return "public";
  if (typeof raw === "string" && (VISIBILITIES as readonly string[]).includes(raw)) return raw as Visibility;
  throw new BadRequest("可见性只能是 public 或 private");
}

/** 图 id 去重保序：同一张图点两次只留一次 */
function parseAssetIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const it of raw) {
    if (typeof it !== "string") continue;
    const id = it.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * 图文投稿（v62）：图集 / 文字两种作品。
 * 跟视频投稿分开是因为这条链路不进 worker —— 没有拼接、没有转码，传完就是已发布，
 * 所以也不会有「处理中」这一段。视频仍然走 POST /api/videos。
 */
export async function POST(req: Request) {
  try {
    const user = await requireUser();
    assertNotBanned(user);
    const body = await readJson<PostBody>(req);

    const kindRaw = body.kind;
    if (!isPostKind(kindRaw)) throw new BadRequest("作品类型只能是 gallery（图集）或 text（文字）");

    const title = body.title?.trim() ?? "";
    if (title.length < 2 || title.length > 60) throw new BadRequest("标题 2～60 个字");

    const visibility = parseVisibility(body.visibility);
    const assetIds = parseAssetIds(body.assetIds);

    const bodyText = (body.bodyText ?? "").replace(/\r\n/g, "\n").trim();
    if (kindRaw === "text") {
      if (bodyText.length < POST_LIMITS.bodyMin) throw new BadRequest(`正文至少 ${POST_LIMITS.bodyMin} 个字`);
      if (bodyText.length > POST_LIMITS.bodyMax) throw new BadRequest(`正文最多 ${POST_LIMITS.bodyMax} 个字`);
      if (assetIds.length > 1) throw new BadRequest("文字作品最多配 1 张封面图");
    } else {
      if (assetIds.length < POST_LIMITS.galleryMin) throw new BadRequest(`图集至少 ${POST_LIMITS.galleryMin} 张图`);
      if (assetIds.length > POST_LIMITS.galleryMax) throw new BadRequest(`图集最多 ${POST_LIMITS.galleryMax} 张图`);
    }

    // 图必须是自己的、必须是图片：视频素材混进来会让作品页出现黑框
    if (assetIds.length) {
      const owned = await db
        .select({ id: videoAssets.id, mime: videoAssets.mime })
        .from(videoAssets)
        .where(and(inArray(videoAssets.id, assetIds), eq(videoAssets.ownerId, user.id)));
      const byId = new Map(owned.map((a) => [a.id, a]));
      for (const [i, id] of assetIds.entries()) {
        const asset = byId.get(id);
        if (!asset) throw new BadRequest(`第 ${i + 1} 张图不是你的素材`);
        if (!(asset.mime ?? "").startsWith("image/")) throw new BadRequest(`第 ${i + 1} 张不是图片`);
      }
    }

    // 命题（v95）：图集 / 文字也能参加，门槛与视频共用一套 ——
    // 命题真存在 + 还在架没过截止 + 作品公开，任一不满足就当没参加，**不拦发布**。
    // （v62 那版只查「库里有没有这个 id」，结果是能挂到已下线 / 已截止的期，私密作品也照挂。）
    const topicId = await resolveTopicForSubmit(body.topicId, visibility);

    const tagCodes = normalizeTagCodes([
      ...(Array.isArray(body.tagCodes) ? body.tagCodes : []),
      body.styleCode ?? "",
    ]);

    const now = new Date();
    const videoId = await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(videos)
        .values({
          authorId: user.id,
          kind: kindRaw,
          title,
          description: body.description?.trim() || null,
          bodyText: kindRaw === "text" ? bodyText : null,
          status: "published",
          visibility,
          moderation: "pass",
          publishedAt: now,
          topicId,
          // 图集第一张兼作封面；文字作品可以不配图，卡片位显示「无封面」文字块
          coverAssetId: kindRaw === "gallery" ? assetIds[0]! : (assetIds[0] ?? null),
          // 图集没有时长和画幅：列表页按 16:9 固定位显示，作品页按图自身比例排
          durationSec: 0,
        })
        .returning({ id: videos.id });

      const id = inserted[0]!.id;

      if (kindRaw === "gallery") {
        await tx.insert(videoImages).values(
          assetIds.map((assetId, orderIndex) => ({ videoId: id, assetId, orderIndex })),
        );
      }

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

    // 13 章「刷片转投稿」的分子：图文一次就算交片，meta 里带 kind 便于分渠道看
    try {
      await db.insert(events).values({
        userId: user.id,
        name: "video_submit",
        targetType: "video",
        targetId: videoId,
        meta: {
          kind: kindRaw,
          images: kindRaw === "gallery" ? assetIds.length : 0,
          chars: bodyText.length,
          visibility,
          topic: topicId ? 1 : 0,
        },
      });
    } catch {
      // 埋点不参与业务成败
    }

    return ok({
      videoId,
      kind: kindRaw,
      images: kindRaw === "gallery" ? assetIds.length : 0,
      topicJoined: !!topicId,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
