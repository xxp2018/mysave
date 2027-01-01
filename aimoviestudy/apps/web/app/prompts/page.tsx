import Link from "next/link";
import { getCurrentUser } from "@/lib/auth";
import { fetchPromptAspects, fetchPromptTools, fetchMyPromptLikes, fetchPrompts } from "@/lib/prompts";
import { PromptCard, type PromptView } from "@/components/prompt-card";

export const metadata = { title: "提示词套餐 · 取景" };
export const dynamic = "force-dynamic";

function whenLabel(d: Date): string {
  const days = Math.floor((Date.now() - d.getTime()) / 86400000);
  if (days <= 0) return "今天";
  if (days === 1) return "昨天";
  if (days < 30) return `${days} 天前`;
  return d.toISOString().slice(0, 10);
}

function toView(items: Awaited<ReturnType<typeof fetchPrompts>>): PromptView[] {
  return items.map((i) => ({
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
    createdAt: whenLabel(i.createdAt),
  }));
}

/** 拼一个只改了一两个参数的墙地址（排序、筛选要互相保留，不然点一下筛选就丢了排序） */
function wallUrl(cur: { sort: string; tool: string; aspect: string; q: string }, patch: Partial<typeof cur>): string {
  const next = { ...cur, ...patch };
  const qs = new URLSearchParams();
  if (next.sort === "new") qs.set("sort", "new");
  if (next.tool) qs.set("tool", next.tool);
  if (next.aspect) qs.set("aspect", next.aspect);
  if (next.q) qs.set("q", next.q);
  const s = qs.toString();
  return s ? `/prompts?${s}` : "/prompts";
}

/**
 * 套餐墙（v89，需求 F-5.8；v90 加筛选与搜索）
 *
 * 免费、作者署名、不售卖 —— 所以这张墙匿名也能看，不需要登录才给内容。
 * 排序两种：hot（获赞×2 + 套用）/ new（最新）。筛三种：工具 / 画幅 / 关键词，可叠加。
 * 手机上单列，桌面上自适应多列。
 */
export default async function PromptsPage({
  searchParams,
}: {
  searchParams: Promise<{ sort?: string; tool?: string; aspect?: string; q?: string }>;
}) {
  const me = await getCurrentUser();
  const sp = await searchParams;
  const sort = sp.sort === "new" ? "new" : "hot";
  const tool = (sp.tool ?? "").trim();
  const aspect = (sp.aspect ?? "").trim();
  const q = (sp.q ?? "").trim();
  const filtering = Boolean(tool || aspect || q);

  const [items, tools, aspects, myLikes] = await Promise.all([
    fetchPrompts({ viewerId: me?.id ?? null, sort, filter: { tool, aspect, q } }),
    fetchPromptTools(),
    fetchPromptAspects(),
    me ? fetchMyPromptLikes(me.id) : Promise.resolve([]),
  ]);
  const cards = toView(items);
  const cur = { sort, tool, aspect, q };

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
          <Link href={wallUrl(cur, { sort: "hot" })} className={sort === "hot" ? "on" : ""}>
            最有用
          </Link>
          <Link href={wallUrl(cur, { sort: "new" })} className={sort === "new" ? "on" : ""}>
            最新
          </Link>
        </div>
      </div>

      {me ? (
        <p className="pm-mine-line">
          <Link href="/me/prompts">我收藏的套餐（{myLikes.length}）</Link>
          <span>· 收藏是「留着以后用」，套用是「现在就拷进创作台」</span>
        </p>
      ) : null}

      <div className="pm-filter">
        <form action="/prompts" method="get" className="pm-search">
          {sort === "new" ? <input type="hidden" name="sort" value="new" /> : null}
          {tool ? <input type="hidden" name="tool" value={tool} /> : null}
          {aspect ? <input type="hidden" name="aspect" value={aspect} /> : null}
          <input type="search" name="q" defaultValue={q} placeholder="搜标题或正文里的词，比如「雨夜」「越轴」" />
          <button type="submit" className="btn btn-ghost btn-sm">
            搜
          </button>
        </form>

        <div className="pm-chips-row">
          <span className="pm-chips-lab">写法</span>
          <Link href={wallUrl(cur, { tool: "" })} className={`pm-pick${tool ? "" : " on"}`}>
            全部
          </Link>
          {tools.map((t) => (
            <Link key={t.tool} href={wallUrl(cur, { tool: t.tool })} className={`pm-pick${tool === t.tool ? " on" : ""}`}>
              {t.tool}
              <i>{t.count}</i>
            </Link>
          ))}
        </div>

        {aspects.length > 1 ? (
          <div className="pm-chips-row">
            <span className="pm-chips-lab">画幅</span>
            <Link href={wallUrl(cur, { aspect: "" })} className={`pm-pick${aspect ? "" : " on"}`}>
              全部
            </Link>
            {aspects.map((a) => (
              <Link key={a.aspect} href={wallUrl(cur, { aspect: a.aspect })} className={`pm-pick${aspect === a.aspect ? " on" : ""}`}>
                {a.aspect}
                <i>{a.count}</i>
              </Link>
            ))}
          </div>
        ) : null}
      </div>

      {cards.length === 0 ? (
        <div className="card" style={{ padding: 28 }}>
          {filtering ? (
            <>
              <p style={{ margin: 0, color: "var(--ink2)", lineHeight: 1.9 }}>
                这个条件下还没有套餐{tool ? `（写法：${tool}）` : ""}
                {aspect ? `（画幅：${aspect}）` : ""}
                {q ? `（关键词：${q}）` : ""}。
              </p>
              <div className="row" style={{ marginTop: 18 }}>
                <Link href="/prompts" className="btn btn-ghost">
                  清掉筛选，看全部
                </Link>
              </div>
            </>
          ) : (
            <>
              <p style={{ margin: 0, color: "var(--ink2)", lineHeight: 1.9 }}>
                还没有人存套餐。你在创作台把分镜稿写顺了，点一下「存成提示词套餐」，这套写法就留在这了 ——
                下次自己顺手，别人也能少试几遍。
              </p>
              <div className="row" style={{ marginTop: 18 }}>
                <Link href="/upload" className="btn btn-primary">
                  去创作台写一套
                </Link>
              </div>
            </>
          )}
        </div>
      ) : (
        <>
          <p className="pm-result">{filtering ? `筛出 ${cards.length} 套` : `共 ${cards.length} 套`}</p>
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
