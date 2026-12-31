import { db } from "@repo/db";
import { videoAssets } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { fail, ok, toErrorResponse } from "@/lib/http";
import { probeVideo } from "@/lib/probe";
import { publishUpload, removeStorageFile, resolveStoragePath, saveUploadStream } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 封面图上限 8MB：一张 1280×720 的 jpg 通常 100～400KB，够用且不会被人拿来当图床 */
const MAX_COVER_BYTES = 8 * 1024 * 1024;
const COVER_MIME = ["image/jpeg", "image/png", "image/webp"];

/**
 * 上传自定义封面图（v59「上传作品时可以设置封面」）。
 * 请求体直接是图片二进制：POST /api/uploads/image?filename=cover.jpg
 * 与素材上传分开，是因为封面不占「每天几条、每月多少秒」的视频额度，也不经过 ffprobe 视频流校验。
 */
export async function POST(req: Request) {
  try {
    const user = await requireUser();

    const url = new URL(req.url);
    const fileName = url.searchParams.get("filename") ?? "cover.jpg";
    const declaredLength = Number(req.headers.get("content-length") ?? 0);
    if (declaredLength > MAX_COVER_BYTES) {
      return fail(`封面图不能超过 ${MAX_COVER_BYTES / 1024 / 1024}MB`, 413);
    }

    const mime = (req.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (!COVER_MIME.includes(mime)) return fail("封面图只收 JPG / PNG / WebP", 415);
    if (!req.body) return fail("请求体为空", 400);

    const saved = await saveUploadStream(req.body, { userId: user.id, fileName, mime });
    const abs = resolveStoragePath(saved.storageKey);

    // 能读到尺寸就记下（ffprobe 对图片也能返回宽高），读不到也不拦 —— 反正 worker 会统一压成 1280×720
    let width = 0;
    let height = 0;
    try {
      const info = await probeVideo(abs);
      width = info.width;
      height = info.height;
    } catch {
      /* 图片探测失败不阻塞上传 */
    }

    try {
      await publishUpload(saved.storageKey, abs, mime);
    } catch (err) {
      await removeStorageFile(saved.storageKey);
      return fail("封面图转存对象存储失败，稍后重试", 502, {
        detail: err instanceof Error ? err.message : String(err),
      });
    }

    const inserted = await db
      .insert(videoAssets)
      .values({
        id: saved.assetId,
        ownerId: user.id,
        kind: "cover",
        status: "ready",
        storageKey: saved.storageKey,
        mime,
        sizeBytes: saved.sizeBytes,
        durationSec: 0,
        width,
        height,
        rotation: 0,
        hasAudio: false,
      })
      .returning();

    return ok({ asset: inserted[0] });
  } catch (err) {
    return toErrorResponse(err);
  }
}
