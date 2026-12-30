import { eq } from "drizzle-orm";
import { db } from "@repo/db";
import { diagnoses, videos } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { fail, ok, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 轮询诊断进度：queued → running → done / failed */
export async function GET(_req: Request, ctx: { params: Promise<{ jobId: string }> }) {
  try {
    const user = await requireUser();
    const { jobId } = await ctx.params;

    const rows = await db
      .select({
        id: diagnoses.id,
        status: diagnoses.status,
        depth: diagnoses.depth,
        summary: diagnoses.summary,
        score: diagnoses.score,
        error: diagnoses.error,
        createdAt: diagnoses.createdAt,
        updatedAt: diagnoses.updatedAt,
        ownerId: diagnoses.userId,
        videoId: diagnoses.videoId,
        videoAuthor: videos.authorId,
        videoStatus: videos.status,
        visibility: videos.visibility,
      })
      .from(diagnoses)
      .leftJoin(videos, eq(videos.id, diagnoses.videoId))
      .where(eq(diagnoses.id, jobId))
      .limit(1);

    const row = rows[0];
    if (!row) return fail("诊断任务不存在", 404);

    // 自己的诊断随时能看；别人已发布且公开的成片也允许看（详情页就在展示这份结论）
    const mine = row.ownerId === user.id || row.videoAuthor === user.id;
    const publicVideo = row.videoStatus === "published" && row.visibility === "public";
    if (!mine && !publicVideo) return fail("没有权限查看这条诊断", 403);

    return ok({
      jobId: row.id,
      status: row.status,
      depth: row.depth,
      summary: row.summary,
      result: row.status === "done" ? row.score : null,
      error: row.error,
      videoId: row.videoId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
