import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { db } from "@repo/db";
import { diagnoses, videoMetrics, videos } from "@repo/db/schema";
import { limitOf, type VideoMetricsData } from "@repo/shared";
import { requireUser } from "@/lib/auth";
import { BadRequest, fail, ok, readJson, toErrorResponse } from "@/lib/http";
import { buildDeepDiagnosis } from "@/lib/deep-diagnosis";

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
      // 额度由权益层给：free = 0，pro = 30（entitlements.ts 的 QUOTA 唯一开关）
      const limit = Math.min(limitOf(user, "diagnosis:deep"), DEEP_MONTHLY_LIMIT);
      if (limit <= 0) {
        return fail("深度诊断是会员专属（每月 30 次）；免费版的结构反馈不限额、每条片子都有", 402, {
          code: "need_member",
          quota: { level: "deep", used: deepUsed, limit: 0 },
          exits: ["先用免费基础版：3 个问题 + 2 个改法 + 1 部参考片", "开通会员后每月 30 次逐镜诊断"],
        });
      }
      if (deepUsed >= limit) {
        return fail("本月 30 次深度诊断已用完，下月 1 日恢复", 402, {
          code: "quota_exhausted",
          quota: { level: "deep", used: deepUsed, limit },
          exits: ["下月 1 日恢复", "免费基础版不限额，随时能跑"],
        });
      }

      // 复用已经量好的指标（schema 就写着"深度诊断复用同一份 metrics"），不重跑 ffmpeg：
      // 取最近两条，最新的当"这一版"，上一条当"上一次"，用来做逐镜对齐。
      const metricRows = await db
        .select({ metrics: videoMetrics.metrics, computedAt: videoMetrics.computedAt })
        .from(videoMetrics)
        .where(eq(videoMetrics.videoId, videoId))
        .orderBy(desc(videoMetrics.computedAt))
        .limit(2);

      if (!metricRows.length) {
        return fail("这条片还没量过指标：成片刚渲染完会自跑一次，等几秒再来", 400, {
          code: "no_metrics",
        });
      }

      const now = metricRows[0]!.metrics as unknown as VideoMetricsData;
      const prev = (metricRows[1]?.metrics ?? null) as VideoMetricsData | null;
      const quota = { used: deepUsed + 1, limit };
      const result = buildDeepDiagnosis({ now, prev, quota });

      // 每次深诊断留一行（不删旧行）：额度是按"本月建了几行"算的，删了额度就白给了
      const inserted = await db
        .insert(diagnoses)
        .values({
          userId: user.id,
          videoId,
          assetId: video.outputAssetId,
          status: "done",
          depth: "deep",
          score: result as unknown as Record<string, unknown>,
          summary: result.headline,
          costTokens: 0,
        })
        .returning({ id: diagnoses.id });

      return ok({ jobId: inserted[0]!.id, status: "done", level: "deep", quota, reused: false });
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
