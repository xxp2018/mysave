import { eq } from "drizzle-orm";
import { db } from "@repo/db";
import { topics } from "@repo/db/schema";
import { fail, ok, toErrorResponse } from "@/lib/http";
import { deadlineOf, isJoinable, ruleOf } from "@/lib/topic-rules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 一期命题的公开信息（v94）。
 *
 * 谁用：`/upload?topic=<id>` 进来时，创作台要显示「正在参加：<标题>」和这一期的三条约束，
 * 还要知道「已经截止了吗」—— 截止了就不把这条作品挂上去，只当普通作品交。
 * 所以这里返回的是**同一份口径**（`lib/topic-rules`），不是另算一套。
 *
 * 不返回的东西：rules 原始 JSON、createdBy、内部字段。前端只要展示用的四个字段。
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const [row] = await db.select().from(topics).where(eq(topics.id, id)).limit(1);
    if (!row) return fail("这个命题不存在", 404);

    const deadline = deadlineOf(row.deadlineAt);
    return ok({
      topic: {
        id: row.id,
        title: row.title,
        brief: row.brief,
        shots: ruleOf(row.rules, "shots", "1～3 个镜头"),
        duration: ruleOf(row.rules, "duration", "3～15 秒"),
        ratio: ruleOf(row.rules, "ratio", "1080×1920 竖屏"),
        deadlineLabel: deadline.label,
        // 运营下线（status=closed）或过了截止时间，都算交不进去了
        closed: !isJoinable(row.status, row.deadlineAt),
        isFallback: row.isFallback,
      },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
