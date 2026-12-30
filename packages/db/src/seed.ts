import { eq } from "drizzle-orm";
import { db, pool } from "./client";
import { styleTagDict, topics } from "./schema";

/** 初始化基础数据：3 套皮肤对应的风格标签 + 1 条兜底命题（F-2.9） */
async function main() {
  await db
    .insert(styleTagDict)
    .values([
      { code: "noir", name: "夜场放映", tier: "free", sortOrder: 1 },
      { code: "film", name: "胶片暖调", tier: "free", sortOrder: 2 },
      { code: "paper", name: "极简纸张", tier: "free", sortOrder: 3 },
    ])
    .onConflictDoNothing();

  const existing = await db
    .select({ id: topics.id })
    .from(topics)
    .where(eq(topics.isFallback, true))
    .limit(1);

  if (!existing.length) {
    await db.insert(topics).values({
      title: "用一个镜头讲清一次犹豫",
      brief:
        "常驻兜底题：只用一个连续镜头，靠人物动作或景别变化说清「想走又没走」的瞬间；3～15 秒，1～3 个镜头，不许用旁白解释。",
      isFallback: true,
    });
  }

  console.log("seed done");
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
