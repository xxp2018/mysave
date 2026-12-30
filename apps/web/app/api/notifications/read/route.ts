import { and, eq, inArray } from "drizzle-orm";
import { db } from "@repo/db";
import { notifications } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { BadRequest, ok, readJson, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 标记已读：传 ids 只标这几条，不传就全部标已读 */
export async function POST(req: Request) {
  try {
    const user = await requireUser();
    const body = await readJson<{ ids?: string[] }>(req);
    const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
    if (Array.isArray(body.ids) && ids.length === 0) throw new BadRequest("ids 为空");

    const where =
      ids.length > 0
        ? and(eq(notifications.userId, user.id), inArray(notifications.id, ids))
        : eq(notifications.userId, user.id);

    const updated = await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(where)
      .returning({ id: notifications.id });

    return ok({ updated: updated.length });
  } catch (err) {
    return toErrorResponse(err);
  }
}
