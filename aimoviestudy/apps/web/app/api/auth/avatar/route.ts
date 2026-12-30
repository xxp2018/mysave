import { eq } from "drizzle-orm";
import { db } from "@repo/db";
import { users } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { AVATAR_MAX_BYTES, extFromImageMime, writeAvatarFile } from "@/lib/avatar-store";
import { BadRequest, fail, ok, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 看一眼文件头，别让改了后缀的假图混进来 */
function sniff(bytes: Uint8Array): string | null {
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (
    bytes.length > 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

/** 上传头像：PNG / JPEG / WebP，1MB 以内 */
export async function POST(req: Request) {
  try {
    const me = await requireUser();

    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      throw new BadRequest("没收到文件");
    }

    const file = form.get("file");
    // 不用 instanceof File：multipart 解析出的 File 可能是另一个类，换运行时就会判错
    if (!file || typeof file === "string" || typeof (file as Blob).arrayBuffer !== "function") {
      throw new BadRequest("没收到文件");
    }
    const blob = file as Blob;
    if (blob.size > AVATAR_MAX_BYTES) return fail("头像别超过 1MB", 413);

    const bytes = new Uint8Array(await blob.arrayBuffer());
    const mime = sniff(bytes);
    if (!mime) throw new BadRequest("只支持 PNG / JPEG / WebP");

    const ext = extFromImageMime(mime);
    if (!ext) throw new BadRequest("只支持 PNG / JPEG / WebP");

    await writeAvatarFile(me.id, ext, bytes);

    const avatarUrl = `/api/avatar/${me.id}?v=${Date.now()}`;
    await db.update(users).set({ avatarUrl, updatedAt: new Date() }).where(eq(users.id, me.id));

    return ok({ avatarUrl });
  } catch (err) {
    return toErrorResponse(err);
  }
}
