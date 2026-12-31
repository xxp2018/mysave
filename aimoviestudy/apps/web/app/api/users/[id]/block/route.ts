import { and, eq } from "drizzle-orm";
import { db } from "@repo/db";
import { blocks, users } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { BadRequest, ok, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";

/**
 * 拉黑 / 解除拉黑（需求 F-3.16）：被拉黑的人看不到你的主页，你看不到对方的。
 * 做成双向生效，省掉「谁先拉黑谁」这种扯皮口径 —— 互相都看不到最省心。
 */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const me = await requireUser();
    const { id } = await params;
    if (id === me.id) throw new BadRequest("不能拉黑自己");

    const exists = await db.select({ id: users.id }).from(users).where(eq(users.id, id)).limit(1);
    if (!exists.length) throw new BadRequest("没有这个用户");

    await db.insert(blocks).values({ userId: me.id, blockedId: id }).onConflictDoNothing();
    return ok({ blocked: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const me = await requireUser();
    const { id } = await params;
    await db.delete(blocks).where(and(eq(blocks.userId, me.id), eq(blocks.blockedId, id)));
    return ok({ blocked: false });
  } catch (err) {
    return toErrorResponse(err);
  }
}
