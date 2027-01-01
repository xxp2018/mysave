import Link from "next/link";
import { notFound } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { fetchPrompt } from "@/lib/prompts";
import { timeLabel } from "@/lib/me-format";
import { PromptDetailActions, PromptDetailParams } from "@/components/prompt-detail-actions";
import { PromptOwnerActions } from "@/components/prompt-owner-actions";
import type { PromptView } from "@/components/prompt-card";

export const dynamic = "force-dynamic";

/**
 * 套餐详情（v89）
 *
 * 一屏之内要能回答三个问题：这套写法是什么（全文）、谁写的、用它拍出来长什么样（实测样片）。
 * 私密套餐只有作者本人能打开，旁人直接 404（不泄露「存在但没公开」这件事）。
 */
export default async function PromptDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const me = await getCurrentUser();
  const card = await fetchPrompt(id, me?.id ?? null);
  if (!card) notFound();

  const p: PromptView = {
    id: card.id,
    title: card.title,
    body: card.body,
    preview: card.preview,
    authorId: card.authorId,
    authorName: card.authorName,
    authorAvatar: card.authorAvatar,
    tool: card.tool,
    aspect: card.aspect,
    durationSec: card.durationSec,
    shots: card.shots,
    copyCount: card.copyCount,
    likeCount: card.likeCount,
    liked: card.liked,
    samples: card.samples,
    createdAt: timeLabel(card.createdAt),
    visibility: card.visibility,
  };

  const isMine = me?.id === card.authorId;

  return (
    <>
      <div className="crumb">
        <Link href="/">首页</Link>
        <span>/</span>
        <Link href="/prompts">提示词套餐</Link>
        <span>/</span>
        <span>{card.title}</span>
      </div>

      <Link href="/prompts" className="pm-back">
        ← 回套餐墙
      </Link>

      <section className="card pm-detail">
        <div className="pm-author">
          {p.authorAvatar ? <img src={p.authorAvatar} alt="" /> : <span className="pm-ava" aria-hidden />}
          <Link href={`/u/${p.authorId}`} style={{ color: "inherit", textDecoration: "none" }}>
            {p.authorName ?? "一位同学"}
          </Link>
          <span>· {p.createdAt}存下这套</span>
          {isMine ? <span className="pm-chip">你写的</span> : null}
        </div>

        <h1>{p.title}</h1>
        <PromptDetailParams p={p} />

        <pre className="pm-body">{p.body}</pre>

        {p.samples.length > 0 ? (
          <>
            <h2 style={{ margin: "18px 0 2px", fontSize: 15 }}>用它拍出来的片</h2>
            <div className="pm-samples">
              {p.samples.map((s) => (
                <Link key={s.id} href={`/watch/${s.id}`} className="pm-sample">
                  {s.coverAssetId ? <img src={`/api/media/${s.coverAssetId}`} alt="" loading="lazy" /> : null}
                  <b>{s.title}</b>
                </Link>
              ))}
            </div>
          </>
        ) : (
          <p className="muted" style={{ margin: "14px 0 0", fontSize: 13, lineHeight: 1.8 }}>
            还没有用它拍出来的片。{isMine ? "交片时带上这份套餐，这里就会出现实测样片。" : "套用它拍完，交片时挂上这份套餐，这里就会有你那条。"}
          </p>
        )}

        <PromptDetailActions p={p} />

        {isMine ? <PromptOwnerActions p={p} /> : null}
      </section>
    </>
  );
}
