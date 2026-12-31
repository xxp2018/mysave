import { randomUUID } from "node:crypto";
import { requireUser } from "@/lib/auth";
import { BadRequest, fail, ok, toErrorResponse } from "@/lib/http";
import { LIMITS, extFromName, storageDriver } from "@/lib/storage";
import { UPLOAD_QUOTA, precheckQuota, quotaSnapshot } from "@/lib/quota";
import { tosDirectUploadEnabled, tosSignedPutUrl } from "@/lib/tos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 对象存储直传第一步：服务端只发"限时通行证"，文件本身不过 Next。
 * POST /api/uploads/presign?filename=clip1.mp4&size=12345678
 *
 * 浏览器拿到 uploadUrl 后自己 PUT 上去，再回调 /api/uploads/commit 落库。
 */
export async function POST(req: Request) {
  try {
    if (!tosDirectUploadEnabled()) {
      return fail("当前未开启对象存储直传，请走 /api/uploads", 501, { driver: storageDriver() });
    }

    const user = await requireUser();
    const before = await quotaSnapshot(user.id);
    const blocked = precheckQuota(before);
    if (blocked) return fail(blocked, 429, { quota: { ...UPLOAD_QUOTA, ...before } });

    const url = new URL(req.url);
    const fileName = url.searchParams.get("filename") ?? "clip.mp4";
    const declared = Number(url.searchParams.get("size") ?? 0);
    if (!Number.isFinite(declared) || declared <= 0) throw new BadRequest("缺少文件大小 size");
    if (declared > LIMITS.maxAssetBytes) {
      return fail(`单个素材不能超过 ${LIMITS.maxAssetBytes / 1024 / 1024}MB`, 413);
    }

    const assetId = randomUUID();
    const ext = extFromName(fileName, url.searchParams.get("mime"));
    const key = `uploads/${user.id}/${assetId}.${ext}`;
    const expiresSec = 900;

    return ok({
      assetId,
      key,
      uploadUrl: tosSignedPutUrl(key, expiresSec),
      expiresSec,
      maxBytes: LIMITS.maxAssetBytes,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
