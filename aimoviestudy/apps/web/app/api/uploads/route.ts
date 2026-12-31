import { desc, eq } from "drizzle-orm";
import { db } from "@repo/db";
import { videoAssets } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { BadRequest, fail, ok, toErrorResponse } from "@/lib/http";
import { probeVideo } from "@/lib/probe";
import { LIMITS, publishUpload, removeStorageFile, resolveStoragePath, saveUploadStream } from "@/lib/storage";
import { UPLOAD_QUOTA, durationReason, monthReason, precheckQuota, quotaSnapshot } from "@/lib/quota";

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
    return ok({ assets: rows, quota: { ...UPLOAD_QUOTA, ...(await quotaSnapshot(user.id)) } });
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

    // 风控第一道：条数/月度额度先说清楚，别让人传完 30MB 才被拒
    const before = await quotaSnapshot(user.id);
    const blocked = precheckQuota(before);
    if (blocked) return fail(blocked, 429, { quota: { ...UPLOAD_QUOTA, ...before } });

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
      await removeStorageFile(saved.storageKey);
      return fail(`这个文件读不出视频流，可能不是视频或已损坏`, 422, {
        detail: err instanceof Error ? err.message : String(err),
      });
    }

    if (info.durationSec <= 0 || info.width <= 0) {
      await removeStorageFile(saved.storageKey);
      return fail("视频时长为 0 或没有画面，换一个文件试试", 422);
    }

    // 风控第二道：读完时长才能判断的两条 —— 单条上限、月度总额度
    const tooLong = durationReason(info.durationSec);
    if (tooLong) {
      await removeStorageFile(saved.storageKey);
      return fail(tooLong, 429, { quota: { ...UPLOAD_QUOTA, ...before } });
    }
    const overMonth = monthReason(before, info.durationSec);
    if (overMonth) {
      await removeStorageFile(saved.storageKey);
      return fail(overMonth, 429, { quota: { ...UPLOAD_QUOTA, ...before } });
    }

    // 三道路障都过了才把素材交出去：落 TOS 后删本地临时文件
    try {
      await publishUpload(saved.storageKey, abs, req.headers.get("content-type"));
    } catch (err) {
      await removeStorageFile(saved.storageKey);
      return fail("素材转存对象存储失败，稍后重试", 502, {
        detail: err instanceof Error ? err.message : String(err),
      });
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

    return ok({
      asset: inserted[0],
      quota: {
        ...UPLOAD_QUOTA,
        todayCount: before.todayCount + 1,
        monthSec: before.monthSec + info.durationSec,
      },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
