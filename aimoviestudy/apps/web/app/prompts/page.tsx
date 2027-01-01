import Link from "next/link";
import { getCurrentUser } from "@/lib/auth";
import { fetchPrompts } from "@/lib/prompts";
import { timeLabel } from "@/lib/me-format";
import { PromptCard, type PromptView } from "@/components/prompt-card";

export const metadata = { title: "提示词套餐 · 取景" };
export const dynamic = "force-dynamic";

/**
 * 套餐墙（v89，需求 F-5.8）
 *
 * 免费、作者署名、不售卖 —— 所以这张墙匿名也能看，不需要登录才给内容。
 * 排序两种：hot（获赞×2 + 套用）/ new（最新）。手机上单列，桌面上自适应多列。
 */
export default async function PromptsPage({ searchParams }: { searchParams: Promise<{ sort?: string }> }) {
  const me = await getCurrentUser();
  const sp = await searchParams;
  const sort = sp.sort === "new" ? "new" : "hot";
  const items = await fetchPrompts({ viewerId: me?.id ?? null, sort });

  const cards: PromptView[] = items.map((i) => ({
    id: i.id,
    title: i.title,
    body: i.body,
    preview: i.preview,
    authorId: i.authorId,
    authorName: i.authorName,
    authorAvatar: i.authorAvatar,
    tool: i.tool,
    aspect: i.aspect,
    durationSec: i.durationSec,
    shots: i.shots,
    copyCount: i.copyCount,
    likeCount: i.likeCount,
    liked: i.liked,
    samples: i.samples,
    createdAt: timeLabel(i.createdAt),
  }));

  return (
    <>
      <div className="crumb">
        <Link href="/">首页</Link>
        <span>/</span>
        <span>提示词套餐</span>
      </div>

      <div className="pm-hero">
        <div>
          <h1>提示词套餐</h1>
          <p>
            一套写法打了多少字、用了哪个工具、几镜几秒，别人踩过的坑都在这。看到合适的就「一键套用」——
            提示词会直接进你的创作台，改两个词就能用。
            <br />
            这里<b>不卖模板</b>：谁写的署谁的名，套用和收藏都不花钱。
          </p>
        </div>
        <div className="pm-sorts">
          <Link href="/prompts" className={sort === "hot" ? "on" : ""}>
            最有用
          </Link>
          <Link href="/prompts?sort=new" className={sort === "new" ? "on" : ""}>
            最新
          </Link>
        </div>
      </div>

      {cards.length === 0 ? (
        <div className="card" style={{ padding: 28 }}>
          <p style={{ margin: 0, color: "var(--ink2)", lineHeight: 1.9 }}>
            还没有人存套餐。你在创作台把分镜稿写顺了，点一下「存成提示词套餐」，这套写法就留在这了 ——
            下次自己顺手，别人也能少试几遍。
          </p>
          <div className="row" style={{ marginTop: 18 }}>
            <Link href="/upload" className="btn btn-primary">
              去创作台写一套
            </Link>
          </div>
        </div>
      ) : (
        <div className="pm-grid">
          {cards.map((c) => (
            <PromptCard key={c.id} p={c} />
          ))}
        </div>
      )}
    </>
  );
}
