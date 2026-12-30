import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { db } from "@repo/db";
import { diagnoses, videos } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { BadRequest, fail, ok, readJson, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 深度诊断（会员）每月 30 次；免费基础版不限额（PRD 15.5 / 11.8.3） */
const DEEP_MONTHLY_LIMIT = 30;

function monthStart(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export async function POST(req: Request) {
  try {
    const user = await requireUser();
    const body = await readJson<{ videoId?: string; level?: string }>(req);
    const videoId = (body.videoId ?? "").trim();
    const level = body.level === "deep" ? "deep" : "basic";
    if (!videoId) throw new BadRequest("缺少 videoId");

    const rows = await db
      .select({
        id: videos.id,
        authorId: videos.authorId,
        status: videos.status,
        outputAssetId: videos.outputAssetId,
        durationSec: videos.durationSec,
      })
      .from(videos)
      .where(eq(videos.id, videoId))
      .limit(1);

    const video = rows[0];
    if (!video) return fail("成片不存在", 404);
    if (video.authorId !== user.id) return fail("只能诊断自己的作品", 403);
    if (video.status !== "published" || !video.outputAssetId) {
      throw new BadRequest("这条成片还没渲染完，等出片后再诊断");
    }

    const monthCounts = await db
      .select({ depth: diagnoses.depth })
      .from(diagnoses)
      .where(and(eq(diagnoses.userId, user.id), gte(diagnoses.createdAt, monthStart())));
    const deepUsed = monthCounts.filter((r) => r.depth === "deep").length;
    const basicUsed = monthCounts.filter((r) => r.depth !== "deep").length;

    if (level === "deep") {
      // 付费钩子：额度与出口先做实，分析模块（景别/机位/越轴/逐镜改法）还没接
      if (deepUsed >= DEEP_MONTHLY_LIMIT) {
        return fail("本月 30 次深度诊断已用完，下月 1 日恢复", 402, {
          quota: { level: "deep", used: deepUsed, limit: DEEP_MONTHLY_LIMIT },
          exits: ["下月 1 日恢复", "开通会员后额度从 30 次起算"],
        });
      }
      return fail("深度诊断（景别/机位/逐镜改法/改进计划）还在开发，先用免费基础版", 402, {
        quota: { level: "deep", used: deepUsed, limit: DEEP_MONTHLY_LIMIT },
        exits: ["现在用免费基础版", "会员版上线后再来"],
      });
    }

    // 幂等：同一条成片已经有排队/进行中的诊断，就直接把那个 job 还回去
    const activeRows = await db
      .select({ id: diagnoses.id, status: diagnoses.status })
      .from(diagnoses)
      .where(and(eq(diagnoses.videoId, videoId), inArray(diagnoses.status, ["queued", "running"])))
      .orderBy(desc(diagnoses.createdAt))
      .limit(1);
    if (activeRows[0]) {
      return ok(
        {
          jobId: activeRows[0].id,
          status: activeRows[0].status,
          level,
          reused: true,
          quota: { level: "basic", used: basicUsed, limit: null },
        },
        { status: 202 },
      );
    }

    const inserted = await db
      .insert(diagnoses)
      .values({
        userId: user.id,
        videoId,
        assetId: video.outputAssetId,
        status: "queued",
        depth: "shallow",
        costTokens: 0,
      })
      .returning({ id: diagnoses.id, createdAt: diagnoses.createdAt });

    return ok(
      {
        jobId: inserted[0]!.id,
        status: "queued",
        level,
        quota: { level: "basic", used: basicUsed + 1, limit: null },
      },
      { status: 202 },
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
