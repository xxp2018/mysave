import { and, desc, eq } from "drizzle-orm";
import { db } from "@repo/db";
import { clips as clipsTable, diagnoses, renderJobs, users, videoAssets, videos } from "@repo/db/schema";
import { getCurrentUser, requireUser } from "@/lib/auth";
import { BadRequest, ok, readJson, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const me = await getCurrentUser();

    const rows = await db
      .select({
        video: videos,
        author: { id: users.id, nickname: users.nickname, avatarUrl: users.avatarUrl },
      })
      .from(videos)
      .innerJoin(users, eq(users.id, videos.authorId))
      .where(eq(videos.id, id))
      .limit(1);

    const row = rows[0];
    if (!row) return Response.json({ ok: false, error: "成片不存在" }, { status: 404 });
    // 仅自己可见：除了作者，接口也不该把内容吐出去
    if (row.video.visibility === "private" && me?.id !== row.video.authorId) {
      return Response.json({ ok: false, error: "成片不存在" }, { status: 404 });
    }

    const [clipRows, jobRows, diagRows] = await Promise.all([
      db
        .select({
          orderIndex: clipsTable.orderIndex,
          inSec: clipsTable.inSec,
          outSec: clipsTable.outSec,
          assetId: videoAssets.id,
          durationSec: videoAssets.durationSec,
          width: videoAssets.width,
          height: videoAssets.height,
        })
        .from(clipsTable)
        .innerJoin(videoAssets, eq(videoAssets.id, clipsTable.assetId))
        .where(eq(clipsTable.videoId, id))
        .orderBy(clipsTable.orderIndex),
      db
        .select({ status: renderJobs.status, error: renderJobs.error, updatedAt: renderJobs.updatedAt })
        .from(renderJobs)
        .where(eq(renderJobs.videoId, id))
        .orderBy(desc(renderJobs.createdAt))
        .limit(1),
      db
        .select({
          status: diagnoses.status,
          summary: diagnoses.summary,
          score: diagnoses.score,
          createdAt: diagnoses.createdAt,
        })
        .from(diagnoses)
        .where(and(eq(diagnoses.videoId, id), eq(diagnoses.depth, "shallow"), eq(diagnoses.status, "done")))
        .orderBy(desc(diagnoses.createdAt))
        .limit(1),
    ]);

    return ok({
      video: row.video,
      author: row.author,
      clips: clipRows,
      job: jobRows[0] ?? null,
      diagnosis: diagRows[0] ?? null,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/** 作者改可见性：public ↔ private。已发布的片子也能随时收回来 */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    const body = await readJson<{ visibility?: string }>(req);
    const visibility = body.visibility;
    if (visibility !== "public" && visibility !== "private") {
      throw new BadRequest("可见性只能是 public 或 private");
    }

    const updated = await db
      .update(videos)
      .set({ visibility })
      .where(and(eq(videos.id, id), eq(videos.authorId, user.id)))
      .returning({ id: videos.id, visibility: videos.visibility });

    if (!updated[0]) return Response.json({ ok: false, error: "只能改自己的作品" }, { status: 403 });
    return ok({ video: updated[0] });
  } catch (err) {
    return toErrorResponse(err);
  }
}
