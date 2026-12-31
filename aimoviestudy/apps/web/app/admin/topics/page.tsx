import { notFound } from "next/navigation";
import Link from "next/link";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { topics, videos } from "@repo/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { AdminTopics, type TopicRow } from "@/components/admin-topics";

export const metadata = { title: "专题配置 · 取景" };
export const dynamic = "force-dynamic";

export default async function AdminTopicsPage() {
  const me = await getCurrentUser();
  if (!me || (me.role !== "admin" && me.role !== "moderator")) notFound();

  const rows = await db
    .select({
      id: topics.id,
      title: topics.title,
      brief: topics.brief,
      rules: topics.rules,
      activeDate: topics.activeDate,
      isFallback: topics.isFallback,
      deadlineAt: topics.deadlineAt,
      featuredRank: topics.featuredRank,
      status: topics.status,
      count: sql<number>`count(${videos.id})::int`,
    })
    .from(topics)
    .leftJoin(videos, and(eq(videos.topicId, topics.id), eq(videos.status, "published")))
    .groupBy(topics.id)
    .orderBy(sql`${topics.featuredRank} asc nulls last`, desc(topics.activeDate), desc(topics.createdAt))
    .limit(100);

  const list: TopicRow[] = rows.map((t) => ({
    id: t.id,
    title: t.title,
    brief: t.brief,
    rules: (t.rules ?? null) as Record<string, unknown> | null,
    activeDate: t.activeDate,
    isFallback: t.isFallback,
    deadlineAt: t.deadlineAt ? t.deadlineAt.toISOString() : null,
    featuredRank: t.featuredRank,
    status: t.status,
    count: Number(t.count),
  }));

  return (
    <>
      <div className="crumb">
        <Link href="/">首页</Link>
        <span>/</span>
        <Link href="/admin">审核与数据</Link>
        <span>/</span>
        <span>专题配置</span>
      </div>

      <div className="adm-head">
        <h1>专题配置</h1>
        <p className="adm-lead">
          一条专题就是一期命题：说明、三段约束（镜头数 / 时长 / 画幅）、生效日期、截止、推荐位。空日期的就是常驻题，
          截止一过专题页就关掉交片口。推荐位 1–9 同一个位置只能站一期。
        </p>
      </div>

      <AdminTopics rows={list} />
    </>
  );
}
