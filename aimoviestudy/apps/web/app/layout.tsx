import type { Metadata } from "next";
import "./globals.css";
import "./legal.css";
import "./admin.css";
import "./reactions.css";
import "./home.css";
import "./feed.css";
import "./dynamic.css";
import "./post.css";
import "./reports.css";
import "./diagnosis.css";
import "./orders.css";
import "./prompts.css";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { notifications, topics, videos } from "@repo/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { AppShell, type HotTopic, type ShellUser } from "@/components/app-shell";
import { skinStylesheet, resolveSkin, resolveTexture } from "@/lib/skins";

export const metadata: Metadata = {
  title: "取景 · 学导演，直接用你自己的 AI 工具拍",
  description: "学镜头、写分镜、交片子，被同行认真评一次。会员只多两样：皮肤与 AI 深度诊断。",
};

/** 右栏热门专题：按已发布作品数排序，取前 5 条 */
async function getHotTopics(): Promise<HotTopic[]> {
  try {
    const rows = await db
      .select({
        id: topics.id,
        title: topics.title,
        count: sql<number>`count(${videos.id})::int`,
      })
      .from(topics)
      .leftJoin(videos, and(eq(videos.topicId, topics.id), eq(videos.status, "published")))
      .where(eq(topics.status, "open"))
      .groupBy(topics.id, topics.title)
      .orderBy(desc(sql`count(${videos.id})`))
      .limit(5);
    return rows.map((r) => ({ id: r.id, title: r.title, count: Number(r.count) }));
  } catch {
    return [];
  }
}

/** 左栏「消息」未读角标 */
async function getUnread(userId: string): Promise<number> {
  try {
    const rows = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(notifications)
      .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
    return Number(rows[0]?.n ?? 0);
  } catch {
    return 0;
  }
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const me = await getCurrentUser();
  const [hotTopics, unread] = await Promise.all([getHotTopics(), me ? getUnread(me.id) : Promise.resolve(0)]);
  const user: ShellUser | null = me
    ? { id: me.id, nickname: me.nickname, email: me.email, avatarUrl: me.avatarUrl, points: me.points, level: me.level }
    : null;
  // 外观皮肤：登录用户跟着账号走，未登录一律默认（夜场放映）。
  // 变量表内联在 <head>，data-skin 直接在 html 上渲染，首屏不会闪一下再变色。
  const skin = resolveSkin(me?.skin);
  const texture = resolveTexture(me?.bgTexture);

  return (
    <html lang="zh-CN" data-skin={skin} data-texture={texture} suppressHydrationWarning>
      <head>
        <link
          rel="stylesheet"
          href="https://miaoda.feishu.cn/fonts/css2?family=Noto+Serif+SC:wght@500;600;700;900&family=Noto+Sans+SC:wght@300;400;500;700&family=JetBrains+Mono:wght@400;600&display=swap"
        />
        <style id="skin-vars" dangerouslySetInnerHTML={{ __html: skinStylesheet() }} />
      </head>
      <body>
        <AppShell user={user} hotTopics={hotTopics} unread={unread}>
          {children}
        </AppShell>
      </body>
    </html>
  );
}
