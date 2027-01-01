import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { fetchMyPromptLikes } from "@/lib/prompts";
import { PromptCard, type PromptView } from "@/components/prompt-card";

export const metadata = { title: "我收藏的套餐 · 取景" };
export const dynamic = "force-dynamic";

function whenLabel(d: Date): string {
  const days = Math.floor((Date.now() - d.getTime()) / 86400000);
  if (days <= 0) return "今天";
  if (days === 1) return "昨天";
  if (days < 30) return `${days} 天前`;
  return d.toISOString().slice(0, 10);
}

/**
 * 我收藏的套餐（v90）
 *
 * 「收藏」在这套产品里是「留着以后用」，不是点赞。所以这一页要按收藏时间倒序、
 * 并且能直接一键套用回创作台 —— 收藏完还得翻墙再找一遍就白收藏了。
 *
 * 注意：这里不放进 /me 首页入口 —— /me 体系正在被另一路改动，入口只挂在套餐墙自己身上。
 */
export default async function MyPromptLikesPage() {
  const me = await getCurrentUser();
  if (!me) redirect("/login");

  const list = await fetchMyPromptLikes(me.id);
  const cards: PromptView[] = list.map((i) => ({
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
    // 从「我收藏的」进来的，一定是收藏过的：直接点亮，避免出现「已收藏还能再收藏一次」的怪状态
    liked: true,
    samples: i.samples,
    createdAt: whenLabel(i.createdAt),
  }));

  const tools = [...new Set(cards.map((c) => c.tool).filter(Boolean))];

  return (
    <>
      <div className="crumb">
        <Link href="/prompts">提示词套餐</Link>
        <span>/</span>
        <span>我收藏的</span>
      </div>

      <Link href="/prompts" className="pm-back">
        ← 回套餐墙
      </Link>

      <h1 className="pm-title">我收藏的套餐</h1>
      <p className="pm-intro">
        收藏是「留着以后用」—— 按收藏时间排，最近存的在上面。看中哪套直接一键套用，全文会进你的创作台。
        {tools.length > 0 ? `你存下的写法有：${tools.join("、")}。` : ""}
      </p>

      {cards.length === 0 ? (
        <div className="card" style={{ padding: 28 }}>
          <p style={{ margin: 0, color: "var(--ink2)", lineHeight: 1.9 }}>
            还没收藏过套餐。在套餐墙上看到合用的，点一下「收藏」，它就留在这里了 —— 不用马上用，等要拍的时候再翻出来。
          </p>
          <div className="row" style={{ marginTop: 18 }}>
            <Link href="/prompts" className="btn btn-primary">
              去墙上找一套
            </Link>
          </div>
        </div>
      ) : (
        <>
          <p className="pm-result">共 {cards.length} 套</p>
          <div className="pm-grid">
            {cards.map((c) => (
              <PromptCard key={c.id} p={c} />
            ))}
          </div>
        </>
      )}
    </>
  );
}
