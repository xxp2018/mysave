import Link from "next/link";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { tags, videoTags, videos } from "@repo/db/schema";
import { STYLES, STYLE_GROUPS, type StyleGroup } from "@/content/styles";
import { StyleCard } from "@/components/style-card";

export const metadata = { title: "风格馆 · 取景" };

export default function StylePage({ searchParams }: { searchParams: Promise<{ g?: string }> }) {
  return <StyleBody searchParams={searchParams} />;
}

async function StyleBody({ searchParams }: { searchParams: Promise<{ g?: string }> }) {
  const { g } = await searchParams;
  const active = (STYLE_GROUPS as string[]).includes(g ?? "") ? (g as StyleGroup) : null;
  const list = active ? STYLES.filter((s) => s.group === active) : STYLES;

  // 每种风格下有多少条公开片子（拍 → 标 → 筛 的闭环入口）
  const countByCode = new Map<string, number>();
  try {
    const rows = await db
      .select({ slug: tags.slug, n: sql<number>`count(*)::int` })
      .from(videoTags)
      .innerJoin(tags, eq(tags.id, videoTags.tagId))
      .innerJoin(videos, eq(videos.id, videoTags.videoId))
      .where(and(eq(videos.status, "published"), eq(videos.visibility, "public")))
      .groupBy(tags.slug);
    const codeBySlug = new Map(STYLES.map((s) => [s.code.toLowerCase(), s.code]));
    for (const r of rows) {
      const code = codeBySlug.get(r.slug);
      if (code) countByCode.set(code, r.n);
    }
  } catch {
    // 统计不上不影响看风格
  }

  return (
    <>
      <div className="crumb">
        <Link href="/">首页</Link>
        <span>/</span>
        <span>风格馆</span>
      </div>

      <div className="topic-hero">
        <h1>风格馆</h1>
        <p className="muted" style={{ maxWidth: "36em", marginTop: 0, marginBottom: 16, lineHeight: 1.85 }}>
          {STYLES.length} 种可以直接抄去用的影像风格。每种只给你三样：决定成败的参数、「能粘进 AI
          工具的提示词」、以及最容易翻车的地方。先想清楚要什么感觉，再动手。
        </p>
        <div className="chiprow">
          <Link href="/style" className={`chip${active ? "" : " on"}`}>
            全部 {STYLES.length}
          </Link>
          {STYLE_GROUPS.map((name) => (
            <Link key={name} href={`/style?g=${encodeURIComponent(name)}`} className={`chip${active === name ? " on" : ""}`}>
              {name} {STYLES.filter((s) => s.group === name).length}
            </Link>
          ))}
        </div>
        <div className="row">
          <Link href="/learn" className="btn btn-ghost">
            回 L1 学习路径
          </Link>
          <Link href="/upload" className="btn btn-ghost">
            去创作台交一条
          </Link>
        </div>
      </div>

      <section style={{ marginTop: 8 }}>
        <div className="gridw">
          {list.map((s) => (
            <StyleCard key={s.code} s={s} count={countByCode.get(s.code) ?? 0} />
          ))}
        </div>
      </section>

      <section style={{ marginTop: 32 }}>
        <div className="sec-head">
          <h2 className="sec-title">怎么用这些提示词</h2>
          <span className="sec-sub">三段式：风格 + 动作 + 约束</span>
        </div>
        <div className="card" style={{ padding: 20 }}>
          <ol style={{ margin: 0, paddingLeft: 20, lineHeight: 2 }}>
            <li>
              <b>先粘风格段</b>：风格卡里的提示词只管「看起来像什么」，不写剧情。
            </li>
            <li>
              <b>再写这一镜的动作</b>：谁、在哪、做什么、镜头怎么动。一句一动作，别写形容词堆砌。
            </li>
            <li>
              <b>最后加约束</b>：时长、画幅、不要字幕、不要水印、保持人物一致。约束写在最后，模型更容易守住。
            </li>
          </ol>
          <p className="muted" style={{ margin: "14px 0 0", fontSize: 13, lineHeight: 1.9 }}>
            风格是外壳，判断力才是内容。生成出来的第一版几乎一定不对，先问「这条片子想让人看见什么」，再回来调参数。
          </p>
        </div>
      </section>
    </>
  );
}
