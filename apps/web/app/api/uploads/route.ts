import { desc, eq } from "drizzle-orm";
import { db } from "@repo/db";
import { videoAssets } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { BadRequest, fail, ok, toErrorResponse } from "@/lib/http";
import { probeVideo } from "@/lib/probe";
import { LIMITS, resolveStoragePath, saveUploadStream } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 我的素材列表（投稿页选片用） */
export async function GET() {
  try {
    const user = await requireUser();
    const rows = await db
      .select()
      .from(videoAssets)
      .where(eq(videoAssets.ownerId, user.id))
      .orderBy(desc(videoAssets.createdAt))
      .limit(50);
    return ok({ assets: rows });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * 上传单个素材：请求体直接是文件二进制（不做 multipart，避免整段进内存）
 * POST /api/uploads?filename=clip1.mp4
 */
export async function POST(req: Request) {
  try {
    const user = await requireUser();

    const url = new URL(req.url);
    const fileName = url.searchParams.get("filename") ?? "clip.mp4";
    const declaredLength = Number(req.headers.get("content-length") ?? 0);
    if (declaredLength > LIMITS.maxAssetBytes) {
      return fail(`单个素材不能超过 ${LIMITS.maxAssetBytes / 1024 / 1024}MB`, 413);
    }
    if (!req.body) throw new BadRequest("请求体为空");

    const saved = await saveUploadStream(req.body, {
      userId: user.id,
      fileName,
      mime: req.headers.get("content-type"),
    });

    const abs = resolveStoragePath(saved.storageKey);
    let info;
    try {
      info = await probeVideo(abs);
    } catch (err) {
      return fail(`这个文件读不出视频流，可能不是视频或已损坏`, 422, {
        detail: err instanceof Error ? err.message : String(err),
      });
    }

    if (info.durationSec <= 0 || info.width <= 0) {
      return fail("视频时长为 0 或没有画面，换一个文件试试", 422);
    }

    const inserted = await db
      .insert(videoAssets)
      .values({
        id: saved.assetId,
        ownerId: user.id,
        kind: "upload",
        status: "ready",
        storageKey: saved.storageKey,
        mime: req.headers.get("content-type"),
        sizeBytes: saved.sizeBytes,
        durationSec: info.durationSec,
        width: info.width,
        height: info.height,
        rotation: info.rotation,
        hasAudio: info.hasAudio,
        probeJson: { ...info },
      })
      .returning();

    return ok({ asset: inserted[0] });
  } catch (err) {
    return toErrorResponse(err);
  }
}
