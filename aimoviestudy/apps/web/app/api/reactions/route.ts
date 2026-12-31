import { and, eq, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { favorites, likes, videos } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { assertCanInteract } from "@/lib/dispose";
import { BadRequest, ok, readJson, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const KINDS = ["like", "favorite"] as const;

interface ReactionBody {
  videoId?: string;
  kind?: string;
}

/**
 * 点赞 / 收藏，一个接口两种动作，都是「点第二次就取消」。
 * 点赞数用 videos.like_count 冗余字段，切换时同事务里 ±1，读路径不聚合。
 */
export async function POST(req: Request) {
  try {
    const me = await requireUser();
    const body = await readJson<ReactionBody>(req);

    const videoId = (body.videoId ?? "").trim();
    if (!videoId) throw new BadRequest("缺少作品 ID");

    const kind = (body.kind ?? "").trim();
    if (!(KINDS as readonly string[]).includes(kind)) throw new BadRequest("动作不对");

    const found = await db
      .select({ id: videos.id, visibility: videos.visibility, status: videos.status })
      .from(videos)
      .where(eq(videos.id, videoId))
      .limit(1);
    const v = found[0];
    if (!v) throw new BadRequest("作品不存在");
    if (v.status !== "published" || v.visibility === "private") throw new BadRequest("这条还没公开");

    const t = kind === "like" ? likes : favorites;
    const existing = await db
      .select({ userId: t.userId })
      .from(t)
      .where(and(eq(t.userId, me.id), eq(t.videoId, videoId)))
      .limit(1);
    const active = existing.length > 0;

    // 禁言只掐「新增互动」：取消自己以前的赞/收藏仍然放行，不然记录会一直挂着
    if (!active) assertCanInteract(me);

    await db.transaction(async (tx) => {
      if (active) {
        await tx.delete(t).where(and(eq(t.userId, me.id), eq(t.videoId, videoId)));
      } else {
        await tx.insert(t).values({ userId: me.id, videoId });
      }
      if (kind === "like") {
        await tx
          .update(videos)
          .set({
            likeCount: active ? sql`greatest(${videos.likeCount} - 1, 0)` : sql`${videos.likeCount} + 1`,
          })
          .where(eq(videos.id, videoId));
      }
    });

    const after = await db
      .select({ likeCount: videos.likeCount })
      .from(videos)
      .where(eq(videos.id, videoId))
      .limit(1);

    return ok({
      [kind === "like" ? "liked" : "favorited"]: !active,
      likeCount: after[0]?.likeCount ?? 0,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
