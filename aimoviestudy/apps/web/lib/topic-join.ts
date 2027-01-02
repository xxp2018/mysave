import { eq } from "drizzle-orm";
import { db } from "@repo/db";
import { topics } from "@repo/db/schema";
import { isJoinable } from "@/lib/topic-rules";

/**
 * 交片时想把作品挂到哪一期命题上（v94）。
 *
 * 三条硬门槛，任一不满足就当「没参加」，**不拦交片**（跟 promptId 一样的容错口径：
 * 一个可选字段不该让整条片子交不上去）：
 *  ① 命题得真存在；② 还在架且没过截止；③ 作品必须是公开的 —— 专题墙只列公开作品，
 *    私密作品挂上去也看不着，挂了个空名字反而误导人。
 *
 * 返回能挂的 topic id，或 null。
 */
export async function resolveTopicForSubmit(
  raw: unknown,
  visibility: "public" | "private",
): Promise<string | null> {
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  if (!id) return null;
  if (visibility !== "public") return null;

  const [row] = await db
    .select({ id: topics.id, status: topics.status, deadlineAt: topics.deadlineAt })
    .from(topics)
    .where(eq(topics.id, id))
    .limit(1);
  if (!row) return null;
  return isJoinable(row.status, row.deadlineAt) ? row.id : null;
}
