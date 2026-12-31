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
  /**
   * v60：刷片流双击点赞要「一定点上」，不能因为点第二下就取消。
   * 传了 want 就按「目标状态」收敛（重复调用安全），不传还是老的切换语义。
   */
  want?: boolean;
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
    const want = typeof body.want === "boolean" ? body.want : null;
    // 目标状态已经达成：直接回当前计数，不写库（双击点赞会连打两次请求）
    const noop = want !== null && want === active;

    // 禁言只掐「新增互动」：取消自己以前的赞/收藏仍然放行，不然记录会一直挂着
    if (!noop && !active) assertCanInteract(me);

    if (!noop) {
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
    }

    const after = await db
      .select({ likeCount: videos.likeCount })
      .from(videos)
      .where(eq(videos.id, videoId))
      .limit(1);

    const nowActive = noop ? active : !active;
    return ok({
      [kind === "like" ? "liked" : "favorited"]: nowActive,
      likeCount: after[0]?.likeCount ?? 0,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
