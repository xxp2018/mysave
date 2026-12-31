/**
 * 风格馆的四维筛选（A 视觉 / B 题材 / C 技法 / D 情绪）+ 按标签看作品。
 * 视觉维度就是原来的 14 张风格卡；B/C/D 各 5 个标签，点进去直接列出挂着这个标签的片子。
 */
import Link from "next/link";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { tags, videoTags, videos } from "@repo/db/schema";
import { STYLES, STYLE_GROUPS, type StyleGroup } from "@/content/styles";
import { TAG_DICT, TAG_DIMS, type TagDim, optionsOfDim, labelOfSlug } from "@/content/tag-dict";
import { StyleCard } from "@/components/style-card";
import { CuratedGrid } from "@/components/curated-grid";
import { fetchCuratedPage } from "@/lib/curated";
import "./style.css";

export const metadata = { title: "风格馆 · 取景" };

type Dim = "A" | "B" | "C" | "D";

export default function StylePage({
  searchParams,
}: {
  searchParams: Promise<{ g?: string; d?: string; tag?: string }>;
}) {
  return <StyleBody searchParams={searchParams} />;
}

async function StyleBody({
  searchParams,
}: {
  searchParams: Promise<{ g?: string; d?: string; tag?: string }>;
}) {
  const sp = await searchParams;
  const group = (STYLE_GROUPS as string[]).includes(sp.g ?? "") ? (sp.g as StyleGroup) : null;
  const dim: Dim = (["A", "B", "C", "D"] as string[]).includes(sp.d ?? "") ? ((sp.d as string) as Dim) : "A";
  const tagSlug = (sp.tag ?? "").trim().toLowerCase();

  // 每个标签下有多少条公开片子：一次查全，A/B/C/D 共用
  const countBySlug = new Map<string, number>();
  try {
    const rows = await db
      .select({ slug: tags.slug, n: sql<number>`count(*)::int` })
      .from(videoTags)
      .innerJoin(tags, eq(tags.id, videoTags.tagId))
      .innerJoin(videos, eq(videos.id, videoTags.videoId))
      .where(and(eq(videos.status, "published"), eq(videos.visibility, "public")))
      .groupBy(tags.slug);
    for (const r of rows) countBySlug.set(r.slug, r.n);
  } catch {
    // 统计不上不影响看风格
  }

  // ── 单个标签的作品列表 ──────────────────────────────────
  if (tagSlug) {
    const label = labelOfSlug(tagSlug);
    const def = TAG_DICT.find((t) => t.code.toLowerCase() === tagSlug);
    const style = STYLES.find((s) => s.code.toLowerCase() === tagSlug);
    const page = label
      ? await fetchCuratedPage(0, 24, { tagSlugs: [tagSlug] }).catch(() => ({ items: [], hasMore: false, nextOffset: 0 }))
      : { items: [], hasMore: false, nextOffset: 0 };

    return (
      <>
        <div className="crumb">
          <Link href="/">首页</Link>
          <span>/</span>
          <Link href="/style">风格馆</Link>
          <span>/</span>
          <span>{label ?? "未知标签"}</span>
        </div>

        <div className="topic-hero">
          <h1>{label ?? "这个标签还不存在"}</h1>
          <p className="muted" style={{ maxWidth: "38em", marginTop: 0, marginBottom: 16, lineHeight: 1.85 }}>
            {def?.note ?? style?.mood ?? "标签只在四维体系里选，不接受自由输入。"}
          </p>
          <div className="chiprow">
            <span className="tg-count-big">{countBySlug.get(tagSlug) ?? 0} 条作品挂着这个标签</span>
          </div>
          <div className="row">
            <Link href={`/style?d=${dim}`} className="btn btn-ghost">
              返回{TAG_DIMS.find((d) => d.dim === dim)?.label ?? "风格"}维度
            </Link>
            <Link href="/upload" className="btn btn-ghost">
              拍一条挂同一个标签
            </Link>
          </div>
        </div>

        {page.items.length === 0 ? (
          <section className="tg-empty">
            <p className="tg-empty-title">这个标签下还没有公开作品</p>
            <p className="tg-empty-body">
              标签是筛选项，不是荣誉。先有一条挂上这个标签的片子，这里才有内容。
            </p>
            <Link href="/upload" className="btn btn-primary">
              去创作台交一条
            </Link>
          </section>
        ) : (
          <section className="tg-works">
            <CuratedGrid initialItems={page.items} initialHasMore={page.hasMore} tagSlugs={[tagSlug]} />
          </section>
        )}
        {page.hasMore ? (
          <p className="muted" style={{ marginTop: 12, fontSize: 13 }}>
            只列了前 24 条。想继续翻，去
            <Link href="/reels" style={{ color: "inherit", textDecoration: "underline" }}>
              看完没
            </Link>
            的刷片区。
          </p>
        ) : null}
      </>
    );
  }

  // ── 维度列表页 ────────────────────────────────────────
  const activeDim = TAG_DIMS.find((d) => d.dim === dim)!;
  const list = dim === "A" ? (group ? STYLES.filter((s) => s.group === group) : STYLES) : [];

  return (
    <>
      <div className="crumb">
        <Link href="/">首页</Link>
        <span>/</span>
        <span>风格馆</span>
      </div>

      <div className="topic-hero">
        <h1>风格馆</h1>
        <p className="muted" style={{ maxWidth: "38em", marginTop: 0, marginBottom: 16, lineHeight: 1.85 }}>
          四个维度、每条作品每维只挂一个标签：<b>画面长什么样</b>（视觉）、<b>故事是什么</b>（题材）、
          <b>怎么拍</b>（技法）、<b>什么感觉</b>（情绪）。先选一个维度，再点进标签看别人怎么做到。
        </p>
        <div className="tg-dims" role="tablist" aria-label="标签维度">
          {TAG_DIMS.map((d) => {
            const n =
              d.dim === "A"
                ? STYLES.reduce((sum, s) => sum + (countBySlug.get(s.code.toLowerCase()) ?? 0), 0)
                : TAG_DICT.filter((t) => t.dim === d.dim).reduce(
                    (sum, t) => sum + (countBySlug.get(t.code.toLowerCase()) ?? 0),
                    0,
                  );
            return (
              <Link
                key={d.dim}
                href={d.dim === "A" ? "/style" : `/style?d=${d.dim}`}
                className={`tg-dim${dim === d.dim ? " on" : ""}`}
                role="tab"
                aria-selected={dim === d.dim}
              >
                <b>
                  {d.dim} · {d.label}
                </b>
                <span>{d.q}</span>
                <i>{n} 条作品</i>
              </Link>
            );
          })}
        </div>
        <div className="chiprow" style={{ marginTop: 14 }}>
          {dim === "A" ? (
            <>
              <Link href="/style" className={`chip${group ? "" : " on"}`}>
                全部 {STYLES.length}
              </Link>
              {STYLE_GROUPS.map((name) => (
                <Link key={name} href={`/style?g=${encodeURIComponent(name)}`} className={`chip${group === name ? " on" : ""}`}>
                  {name} {STYLES.filter((s) => s.group === name).length}
                </Link>
              ))}
            </>
          ) : (
            <span className="tg-hint">{activeDim.hint} · 点一个标签，看挂着它的作品</span>
          )}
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

      {dim === "A" ? (
        <section style={{ marginTop: 8 }}>
          <div className="gridw">
            {list.map((s) => (
              <StyleCard key={s.code} s={s} count={countBySlug.get(s.code.toLowerCase()) ?? 0} />
            ))}
          </div>
        </section>
      ) : (
        <section style={{ marginTop: 8 }}>
          <div className="tg-grid">
            {optionsOfDim(dim).map((o) => {
              const slug = o.code.toLowerCase();
              const n = countBySlug.get(slug) ?? 0;
              return (
                <Link key={o.code} href={`/style?d=${dim}&tag=${slug}`} className="tg-card">
                  <div className="tg-card-head">
                    <span className="tg-code">{o.code}</span>
                    <span className={`tg-n${n === 0 ? " zero" : ""}`}>{n} 条</span>
                  </div>
                  <b className="tg-name">{o.name}</b>
                  <p className="tg-note">{o.note}</p>
                  <span className="tg-go">{n === 0 ? "还没人挂 → 你可以是第一个" : "看这些片子 →"}</span>
                </Link>
              );
            })}
          </div>
        </section>
      )}

      <section style={{ marginTop: 32 }}>
        <div className="sec-head">
          <h2 className="sec-title">{dim === "A" ? "怎么用这些提示词" : "标签怎么选"}</h2>
          <span className="sec-sub">{dim === "A" ? "三段式：风格 + 动作 + 约束" : "按「观众先看到什么」倒着选"}</span>
        </div>
        <div className="card" style={{ padding: 20 }}>
          {dim === "A" ? (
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
          ) : (
            <ol style={{ margin: 0, paddingLeft: 20, lineHeight: 2 }}>
              <li>
                <b>先选情绪 D</b>：你希望观众看完剩下什么感觉，这一维最难编，也最决定片子像不像「你的」。
              </li>
              <li>
                <b>再选题材 B</b>：情绪靠什么故事承载。别先想「我要拍武侠」，先想「我要拍一口气没咽下去」。
              </li>
              <li>
                <b>最后定技法 C</b>：技法是为前两维服务的。手持不是风格，是「让观众跟着慌」的手段。
              </li>
            </ol>
          )}
          <p className="muted" style={{ margin: "14px 0 0", fontSize: 13, lineHeight: 1.9 }}>
            风格是外壳，判断力才是内容。生成出来的第一版几乎一定不对，先问「这条片子想让人看见什么」，再回来调参数。
          </p>
        </div>
      </section>
    </>
  );
}
