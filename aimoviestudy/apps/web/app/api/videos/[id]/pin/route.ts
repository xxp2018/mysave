import { and, eq, isNotNull, ne } from "drizzle-orm";
import { db } from "@repo/db";
import { videos } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { BadRequest, fail, ok, readJson, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";

const MAX_PINS = 3;

/** 只有公开已发布的片子能占主页置顶位（需求 F-3.13：最多 3 条，所有用户同权） */
async function loadOwnVideo(id: string, userId: string) {
  const rows = await db
    .select({
      id: videos.id,
      authorId: videos.authorId,
      status: videos.status,
      visibility: videos.visibility,
      pinPosition: videos.pinPosition,
    })
    .from(videos)
    .where(eq(videos.id, id))
    .limit(1);

  const v = rows[0];
  if (!v) throw new BadRequest("没有这条片子");
  // 直接把 403 作为返回值交回去，别让调用方再猜类型
  if (v.authorId !== userId) return { deny: fail("只能置顶自己的片子", 403) } as const;
  if (v.status !== "published" || v.visibility !== "public") throw new BadRequest("只有公开已发布的片子能置顶");
  return { video: v } as const;
}

/** 取这个人已经占掉的位子（排除自己这条，方便换位） */
async function takenPositions(userId: string, exceptVideoId: string) {
  const rows = await db
    .select({ id: videos.id, pin: videos.pinPosition })
    .from(videos)
    .where(and(eq(videos.authorId, userId), isNotNull(videos.pinPosition), ne(videos.id, exceptVideoId)));
  return new Set(rows.map((r) => Number(r.pin)));
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const me = await requireUser();
    const { id } = await params;
    const found = await loadOwnVideo(id, me.id);
    if ("deny" in found) return found.deny;
    const video = found.video;

    const body = await readJson<{ position?: unknown }>(req).catch(() => ({}) as { position?: unknown });

    const taken = await takenPositions(me.id, id);
    const wanted = Number(body.position);
    let position: number;
    if (Number.isInteger(wanted) && wanted >= 1 && wanted <= MAX_PINS) {
      if (taken.has(wanted)) return fail(`第 ${wanted} 位已经被别的片子占了，先取消那条`, 409);
      position = wanted;
    } else {
      // 没点名就找第一个空位；三个位子都满了就明说
      const free = [1, 2, 3].find((p) => !taken.has(p));
      if (!free) return fail(`主页最多置顶 ${MAX_PINS} 条，先取消一条`, 409);
      position = free;
    }

    if (video.pinPosition === position) return ok({ id, pinPosition: position });

    await db.update(videos).set({ pinPosition: position, updatedAt: new Date() }).where(eq(videos.id, id));
    return ok({ id, pinPosition: position });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const me = await requireUser();
    const { id } = await params;
    const found = await loadOwnVideo(id, me.id);
    if ("deny" in found) return found.deny;
    const video = found.video;

    if (video.pinPosition === null) return ok({ id, pinPosition: null });
    await db.update(videos).set({ pinPosition: null, updatedAt: new Date() }).where(eq(videos.id, id));
    return ok({ id, pinPosition: null });
  } catch (err) {
    return toErrorResponse(err);
  }
}
