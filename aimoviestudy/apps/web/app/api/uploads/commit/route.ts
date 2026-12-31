import { eq } from "drizzle-orm";
import { db } from "@repo/db";
import { videoAssets } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { BadRequest, fail, ok, toErrorResponse } from "@/lib/http";
import { probeVideo } from "@/lib/probe";
import { LIMITS, storageDriver } from "@/lib/storage";
import { UPLOAD_QUOTA, durationReason, monthReason, precheckQuota, quotaSnapshot } from "@/lib/quota";
import { tosDelete, tosHead, tosSignedGetUrl } from "@/lib/tos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 对象存储直传第二步：文件已经在 TOS 上了，这里只做"验货 + 落库"。
 * POST /api/uploads/commit { assetId, key, mime }
 *
 * 三道校验和走服务端中转时一模一样：大小、能不能读出视频流、时长/月度额度。
 * 任何一道不过就把对象删掉，不给白占空间的机会。
 */
export async function POST(req: Request) {
  try {
    if (storageDriver() !== "tos") return fail("当前不是对象存储模式", 501);

    const user = await requireUser();
    const body = (await req.json()) as { assetId?: string; key?: string; mime?: string | null };
    const assetId = body.assetId?.trim();
    const key = body.key?.trim();
    if (!assetId || !key) throw new BadRequest("缺 assetId 或 key");

    // key 必须落在本人目录下，且文件名就是服务端发出去的那个 assetId：防冒用别人的对象
    const pattern = new RegExp(`^uploads/${user.id}/${assetId}\\.([a-z0-9]{2,5})$`);
    if (!pattern.test(key)) return fail("存储路径不合法", 400);

    // 同一个 assetId 重复 commit：不重复入库，也不删对象
    const [dup] = await db.select({ id: videoAssets.id }).from(videoAssets).where(eq(videoAssets.id, assetId)).limit(1);
    if (dup) return fail("这个素材已经入库了", 409, { assetId: dup.id });

    const before = await quotaSnapshot(user.id);
    const blocked = precheckQuota(before);
    if (blocked) {
      await tosDelete(key);
      return fail(blocked, 429, { quota: { ...UPLOAD_QUOTA, ...before } });
    }

    const head = await tosHead(key);
    if (!head || head.size <= 0) return fail("对象不存在或为空", 422);
    if (head.size > LIMITS.maxAssetBytes) {
      await tosDelete(key);
      return fail(`单个素材不能超过 ${LIMITS.maxAssetBytes / 1024 / 1024}MB`, 413);
    }

    // ffprobe 直接读预签名 URL，不落盘：直传的最大好处就是服务端不碰文件
    let info;
    try {
      info = await probeVideo(tosSignedGetUrl(key, 600));
    } catch (err) {
      await tosDelete(key);
      return fail("这个文件读不出视频流，可能不是视频或已损坏", 422, {
        detail: err instanceof Error ? err.message : String(err),
      });
    }

    if (info.durationSec <= 0 || info.width <= 0) {
      await tosDelete(key);
      return fail("视频时长为 0 或没有画面，换一个文件试试", 422);
    }

    const tooLong = durationReason(info.durationSec);
    if (tooLong) {
      await tosDelete(key);
      return fail(tooLong, 429, { quota: { ...UPLOAD_QUOTA, ...before } });
    }
    const overMonth = monthReason(before, info.durationSec);
    if (overMonth) {
      await tosDelete(key);
      return fail(overMonth, 429, { quota: { ...UPLOAD_QUOTA, ...before } });
    }

    const inserted = await db
      .insert(videoAssets)
      .values({
        id: assetId,
        ownerId: user.id,
        kind: "upload",
        status: "ready",
        storageKey: key,
        mime: body.mime ?? head.contentType,
        sizeBytes: head.size,
        durationSec: info.durationSec,
        width: info.width,
        height: info.height,
        rotation: info.rotation,
        hasAudio: info.hasAudio,
        probeJson: { ...info, via: "tos-direct" },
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
