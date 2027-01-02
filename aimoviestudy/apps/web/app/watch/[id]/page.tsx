import Link from "next/link";
import { notFound } from "next/navigation";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { db } from "@repo/db";
import { clips as clipsTable, comments, diagnoses, favorites, follows, likes, prompts as promptsTable, renderJobs, tags as tagsTable, topics, users, videoAssets, videoTags, videos } from "@repo/db/schema";
import type { DeepDiagnosisResult, DiagnosisResult } from "@repo/shared";
import { limitOf } from "@repo/shared";
import { STYLES } from "@/content/styles";
import { dimOfCode, labelOfSlug, type TagDim } from "@/content/tag-dict";
import { RenderPoller } from "@/components/render-poller";
import { Comments, type CommentItem } from "@/components/comments";
import { BoostButton } from "@/components/boost-button";
import { DiagnosisCard } from "@/components/diagnosis-card";
import { DeepDiagnosisCard } from "@/components/deep-diagnosis-card";
import { DeepDiagnoseButton } from "@/components/deep-diagnose-button";
import { RediagnoseButton } from "@/components/rediagnose-button";
import { VisibilityToggle } from "@/components/visibility-toggle";
import { FollowButton } from "@/components/follow-button";
import { ReportButton } from "@/components/report-button";
import { ReactionBar } from "@/components/reaction-bar";
import { PageViewTrack } from "@/components/page-view-track";
import { WatchMeter } from "@/components/watch-meter";
import { WatchTrack } from "@/components/watch-track";
import { HlsPlayer } from "@/components/hls-player";
import { getCurrentUser } from "@/lib/auth";
import { resolveCoverLayout } from "@/lib/cover-layouts";
import { fitFrame } from "@/lib/frame";
import { fetchPostImages, kindLabel } from "@/lib/posts";

export const dynamic = "force-dynamic";

function fmtDuration(sec?: number | null): string {
  if (!sec) return "--:--";
  const s = Math.round(sec);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

export default async function WatchPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  const rows = await db
    .select({ video: videos, nickname: users.nickname, authorCoverLayout: users.coverLayout })
    .from(videos)
    .innerJoin(users, eq(users.id, videos.authorId))
    .where(eq(videos.id, id))
    .limit(1);

  const row = rows[0];
  if (!row) notFound();
  const { video } = row;

  // v89：这条片用了哪份提示词套餐（只取标题，正文在套餐页看）
  const promptRef = video.promptId
    ? (
        await db
          .select({ id: promptsTable.id, title: promptsTable.title })
          .from(promptsTable)
          .where(eq(promptsTable.id, video.promptId))
          .limit(1)
      )[0] ?? null
    : null;
  // v94：这条片参加了哪一期命题（只取标题，点进去看那一期的同题墙）
  const topicRef = video.topicId
    ? (
        await db
          .select({ id: topics.id, title: topics.title })
          .from(topics)
          .where(eq(topics.id, video.topicId))
          .limit(1)
      )[0] ?? null
    : null;
  const coverLayout = resolveCoverLayout(row.authorCoverLayout);
  // 作品类型（v62）：图集 / 文字没有成片，播放器位置换成画廊或正文
  const isPost = video.kind === "gallery" || video.kind === "text";
  // 播放器按成片自身画幅定宽：9:16 保持手机大小，16:9 铺到内容列（v58）
  const fit = fitFrame(video.width, video.height);
  // c5「编号票根」的片号：用 id 前 4 位大写，稳定、不用改表
  const coverNo = String(video.id).replace(/-/g, "").slice(0, 4).toUpperCase();

  const [clipRows, jobRows, commentRows, diagRows, activeRows, deepRows, styleRows, me, postImages] = await Promise.all([
    db
      .select({
        orderIndex: clipsTable.orderIndex,
        inSec: clipsTable.inSec,
        outSec: clipsTable.outSec,
        width: videoAssets.width,
        height: videoAssets.height,
        durationSec: videoAssets.durationSec,
      })
      .from(clipsTable)
      .innerJoin(videoAssets, eq(videoAssets.id, clipsTable.assetId))
      .where(eq(clipsTable.videoId, id))
      .orderBy(clipsTable.orderIndex),
    db
      .select({ status: renderJobs.status, error: renderJobs.error })
      .from(renderJobs)
      .where(eq(renderJobs.videoId, id))
      .orderBy(desc(renderJobs.createdAt))
      .limit(1),
    db
      .select({
        id: comments.id,
        content: comments.content,
        parentId: comments.parentId,
        likeCount: comments.likeCount,
        createdAt: comments.createdAt,
        userId: comments.userId,
        nickname: users.nickname,
        avatarUrl: users.avatarUrl,
      })
      .from(comments)
      .innerJoin(users, eq(users.id, comments.userId))
      .where(and(eq(comments.videoId, id), eq(comments.status, "pass")))
      .orderBy(asc(comments.createdAt))
      .limit(200),
    db
      .select({ status: diagnoses.status, score: diagnoses.score })
      .from(diagnoses)
      .where(and(eq(diagnoses.videoId, id), eq(diagnoses.depth, "shallow"), eq(diagnoses.status, "done")))
      .orderBy(desc(diagnoses.createdAt))
      .limit(1),
    db
      .select({ status: diagnoses.status })
      .from(diagnoses)
      .where(and(eq(diagnoses.videoId, id), inArray(diagnoses.status, ["queued", "running"])))
      .orderBy(desc(diagnoses.createdAt))
      .limit(1),
    // v80 深度诊断：只取最新一份（会员跑的），有就渲染逐镜卡
    db
      .select({ score: diagnoses.score, createdAt: diagnoses.createdAt })
      .from(diagnoses)
      .where(and(eq(diagnoses.videoId, id), eq(diagnoses.depth, "deep"), eq(diagnoses.status, "done")))
      .orderBy(desc(diagnoses.createdAt))
      .limit(1),
    db
      .select({ name: tagsTable.name, slug: tagsTable.slug })
      .from(videoTags)
      .innerJoin(tagsTable, eq(tagsTable.id, videoTags.tagId))
      .where(eq(videoTags.videoId, id)),
    getCurrentUser(),
    fetchPostImages(id),
  ]);

  const job = jobRows[0] ?? null;
  const diag = diagRows[0] ?? null;
  const activeDiag = activeRows[0] ?? null;
  // 风格签：tags 里存的是风格馆的 code（小写 slug），对回风格馆那条
  const styleTag = styleRows
    .map((t) => STYLES.find((s) => s.code.toLowerCase() === t.slug))
    .find((s): s is (typeof STYLES)[number] => Boolean(s)) ?? null;
  // 另外三维（题材 B / 技法 C / 情绪 D）的标签签，点进去是风格馆的标签页
  const extraTags = styleRows
    .map((t) => ({ code: t.slug.toUpperCase(), label: labelOfSlug(t.slug), dim: dimOfCode(t.slug) }))
    .filter((t): t is { code: string; label: string; dim: TagDim } => !!t.label && !!t.dim && t.dim !== "A");
  // 仅自己可见：除作者本人外，拿着链接也打不开
  if (video.visibility === "private" && me?.id !== video.authorId) notFound();
  const analysis = (diag?.score as unknown as DiagnosisResult | null) ?? null;
  // v80 深度诊断（会员）：最新一份，别人看已发布公开片也能看到这份结论
  const deepResult = (deepRows[0]?.score as unknown as DeepDiagnosisResult | null) ?? null;
  const deepLimit = me ? limitOf(me, "diagnosis:deep") : 0;
  const playable = video.status === "published" && video.outputAssetId;
  const boosted = !!video.boostUntil && video.boostUntil.getTime() > Date.now();

  // 我有没有关注这位作者（自己的片子不用查）
  const myFollow =
    me && me.id !== video.authorId
      ? await db
          .select({ followerId: follows.followerId })
          .from(follows)
          .where(and(eq(follows.followerId, me.id), eq(follows.followeeId, video.authorId)))
          .limit(1)
      : [];
  const iFollow = myFollow.length > 0;

  // 我点过赞没、收藏过没（未登录就不查）
  const [myLike, myFav] = me
    ? await Promise.all([
        db.select({ userId: likes.userId }).from(likes).where(and(eq(likes.userId, me.id), eq(likes.videoId, id))).limit(1),
        db
          .select({ userId: favorites.userId })
          .from(favorites)
          .where(and(eq(favorites.userId, me.id), eq(favorites.videoId, id)))
          .limit(1),
      ])
    : [[], []];

  // 交片时存下来的分镜稿（可能没有，也可能被老数据写成奇怪形状，逐项兜住）
  const plan = Array.isArray(video.shotPlan)
    ? (video.shotPlan as Array<Record<string, unknown>>)
        .slice(0, 12)
        .map((s) => ({
          size: typeof s.size === "string" ? s.size : "",
          move: typeof s.move === "string" ? s.move : "",
          dur: Number.isFinite(Number(s.dur)) ? Number(s.dur) : 0,
          action: typeof s.action === "string" ? s.action : "",
        }))
    : [];
  const planTotalSec = plan.reduce((sum, s) => sum + s.dur, 0);
  const planDelta = plan.length - clipRows.length;
  // 回填是按镜序接的，所以"差的镜"就是稿子里排在后面的那几镜
  const missingSec =
    planDelta > 0 ? plan.slice(clipRows.length).reduce((sum, s) => sum + s.dur, 0) : 0;

  return (
    <>
      <PageViewTrack name="watch_open" targetId={video.id} />
      {playable ? <WatchMeter videoId={video.id} /> : null}
      {/* v78 观看历史：只在能看的作品页记一次，刷片流里滑过不算 */}
      {video.status === "published" ? <WatchTrack videoId={video.id} /> : null}
      <div className="crumb">
        <Link href="/">首页</Link>
        <span>/</span>
        <Link href="/topic">专题</Link>
        <span>/</span>
        <span>作品</span>
      </div>

      <div className={`coverhead cov-${coverLayout}`}>
        <span className="coverhead-no">N° {coverNo}</span>
        <h1 className="coverhead-title">{video.title}</h1>

        <p className="ai-note">
          <span className="ai-tag">AI 生成</span>
          作者用第三方 AI 工具生成，非真人实拍。
          <Link href="/rules#ai">标识说明</Link>
        </p>

        <div className="statrow cover-stat">
          {video.kind === "gallery" ? (
            <>
              <span>
                <b>{postImages.length}</b>张图
              </span>
              <span className="muted">首图当封面</span>
            </>
          ) : video.kind === "text" ? (
            <>
              <span>
                <b>{(video.bodyText ?? "").replace(/\s/g, "").length}</b>字
              </span>
              <span className="muted">{video.bodyText ? `${video.bodyText.split(/\n+/).length} 段` : "无正文"}</span>
            </>
          ) : (
            <>
              <span>
                <b>{video.durationSec ? Math.round(video.durationSec) + "s" : "--"}</b>时长
              </span>
              <span>
                <b>{clipRows.length}</b>个镜头
              </span>
            </>
          )}
          <span>
            <b>{video.commentCount}</b>条互评
          </span>
          <span className="statwho">
            <Link href={`/u/${video.authorId}`} className="statwho-name">
              {row.nickname}
            </Link>
            {me && me.id !== video.authorId ? (
              <FollowButton userId={video.authorId} initialFollowing={iFollow} />
            ) : null}
          </span>
          {boosted ? <span className="tag accent">★ 推荐位</span> : null}
          {isPost ? <span className="tag accent">{kindLabel(video.kind)}</span> : null}
        </div>
        {/* 风格/题材/情绪签单独一行：数据行不再混排胶囊，语义和视觉都分清 */}
        {styleTag || extraTags.length ? (
          <div className="cover-tags">
            {styleTag ? (
              <Link href={`/style#${styleTag.code}`} className="tag">
                {styleTag.code} {styleTag.name}
              </Link>
            ) : null}
            {extraTags.map((t) => (
              <Link key={t.code} href={`/style?d=${t.dim}&tag=${t.code.toLowerCase()}`} className="tag">
                {t.label}
              </Link>
            ))}
          </div>
        ) : null}
      </div>

      {playable || isPost ? (
        <ReactionBar
          videoId={video.id}
          initialLiked={myLike.length > 0}
          initialFavorited={myFav.length > 0}
          likeCount={video.likeCount}
          signedIn={!!me}
        />
      ) : null}

      {me?.id === video.authorId ? <VisibilityToggle videoId={video.id} visibility={video.visibility} /> : null}

      {video.kind === "gallery" ? (
        <section className="galwrap">
          <div className="sec-head">
            <h2 className="sec-title">图集 · {postImages.length} 张</h2>
            <span className="sec-sub">点图放大，左右翻</span>
          </div>
          <div className="gal">
            {postImages.map((img, i) => (
              <a key={img.assetId} className="galitem" href={`/api/media/${img.assetId}`} target="_blank" rel="noreferrer">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/media/${img.assetId}`} alt={`${video.title} 第 ${i + 1} 张`} loading={i > 1 ? "lazy" : undefined} />
                <i className="galno">{String(i + 1).padStart(2, "0")}</i>
              </a>
            ))}
          </div>
        </section>
      ) : video.kind === "text" ? (
        <section className="textwrap">
          {video.coverAssetId ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img className="textcover" src={`/api/media/${video.coverAssetId}`} alt={video.title} />
          ) : null}
          <div className="textbody">
            {(video.bodyText ?? "").split(/\n{2,}/).map((para, i) => (
              <p key={i}>{para}</p>
            ))}
          </div>
        </section>
      ) : playable ? (
        video.hlsManifest ? (
          <HlsPlayer
            src={`/api/hls/${video.id}/master.m3u8`}
            fallback={`/api/media/${video.outputAssetId}`}
            poster={video.coverAssetId ? `/api/media/${video.coverAssetId}` : undefined}
            shellStyle={fit.style}
            wide={fit.landscape}
            ar={fit.ar}
          />
        ) : (
          <div className={fit.landscape ? "playershell wide" : "playershell"} style={fit.style}>
            <video
              className="player"
              controls
              playsInline
              preload="metadata"
              poster={video.coverAssetId ? `/api/media/${video.coverAssetId}` : undefined}
              style={{ aspectRatio: String(fit.ar) }}
              src={`/api/media/${video.outputAssetId}`}
            />
          </div>
        )
      ) : (
        <RenderPoller videoId={video.id} initialJob={job ? { status: job.status, error: job.error } : null} />
      )}

      {playable ? (
        <p className={fit.landscape ? "frame-note wide" : "frame-note"}>
          {fit.width && fit.height ? `${fit.width}×${fit.height} · ${fit.ratioLabel} ${fit.orientation}` : "画幅未知，按 9:16 显示"}
        </p>
      ) : null}

      {video.description ? (
        <p className="muted" style={{ marginTop: 16, lineHeight: 1.8, whiteSpace: "pre-wrap", fontSize: 13.5 }}>
          {video.description}
        </p>
      ) : null}

      {topicRef ? (
        <p className="muted" data-topic-ref style={{ marginTop: 10, fontSize: 13, lineHeight: 1.8 }}>
          这条片参加命题{" "}
          <Link href={`/topic?t=${encodeURIComponent(topicRef.id)}`} style={{ color: "inherit" }}>
            「{topicRef.title}」
          </Link>
          —— 点开看这一期的同题墙，也能直接交一条自己的。
        </p>
      ) : null}

      {promptRef ? (
        <p className="muted" style={{ marginTop: 10, fontSize: 13, lineHeight: 1.8 }}>
          这条片用了提示词套餐{" "}
          <Link href={`/prompts/${promptRef.id}`} style={{ color: "inherit" }}>
            《{promptRef.title}》
          </Link>
          —— 点开能看它当时怎么写的，也能一键套到自己下一条。
        </p>
      ) : null}

      {!isPost && plan.length ? (
        <section style={{ marginTop: 28 }}>
          <div className="sec-head">
            <h2 className="sec-title">交片前写的分镜稿</h2>
            <span className="sec-sub">
              {plan.length} 镜 · 计划 {planTotalSec}s
            </span>
          </div>
          <div className="card planbox">
            <div className={`plandiff${planDelta === 0 ? " ok" : ""}`}>
              {planDelta === 0
                ? `规划 ${plan.length} 镜，回填 ${clipRows.length} 段 —— 跟计划一致`
                : planDelta > 0
                ? `规划 ${plan.length} 镜，回填 ${clipRows.length} 段 —— 少 ${planDelta} 镜，标「待补」的还没回填`
                : `规划 ${plan.length} 镜，回填 ${clipRows.length} 段 —— 比计划多 ${-planDelta} 段`}
            </div>
            {plan.map((s, i) => (
              <div key={i} className={`shotrow${i >= clipRows.length ? " todo" : ""}`}>
                <i>{String(i + 1).padStart(2, "0")}</i>
                <span>
                  <b>
                    {s.size || "未写景别"} · {s.move || "未写运镜"} · {s.dur}s
                    {i >= clipRows.length ? <span className="todo-tag">待补</span> : null}
                  </b>
                  <em>{s.action || "（这一镜没写动作）"}</em>
                </span>
              </div>
            ))}

            {planDelta > 0 ? (
              <div className="reshoot">
                <h4>
                  还差 {planDelta} 镜 · 合计 {missingSec}s
                </h4>
                <p>
                  上面标「待补」的就是没回填的镜。补完按镜序接到片尾再交一次；不打算补，就把稿子里这几镜删掉 —— 成片是什么，诊断就按什么算，稿子留着只会让两边对不上。
                  {planTotalSec <= 15
                    ? ` 补齐后全长 ${planTotalSec}s，还在 15 秒以内。`
                    : ` 补齐后全长 ${planTotalSec}s，超过 15 秒了，顺手砍掉一镜更稳。`}
                </p>
                {me && me.id === video.authorId ? (
                  <Link
                    href={`/upload?from=${video.id}${styleTag ? `&style=${styleTag.code}` : ""}`}
                    className="btn btn-primary reshoot-go"
                  >
                    按这份稿补交 →
                  </Link>
                ) : null}
              </div>
            ) : null}

            {planDelta < 0 ? (
              <div className="reshoot extra">
                <h4>多出 {-planDelta} 段计划外素材</h4>
                <p>
                  稿子只写了 {plan.length} 镜，实际切了 {clipRows.length} 段。想留下就把这几段补进分镜稿（创作台草稿还在你浏览器里）；不想留，下次剪的时候先按稿子过一遍。
                </p>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {!isPost && analysis ? <DiagnosisCard result={analysis} /> : null}

      {/* v80：免费卡判整片结构，深度卡判每一镜 —— 两张卡故意并排，免费那份先出现 */}
      {!isPost && deepResult ? (
        <DeepDiagnosisCard
          result={deepResult}
          videoId={video.id}
          reportHref={`/watch/${video.id}/report`}
        />
      ) : null}

      {me && me.id === video.authorId && playable ? (
        <DeepDiagnoseButton
          videoId={video.id}
          used={deepResult?.quota?.used ?? 0}
          limit={deepLimit > 0 ? deepLimit : (deepResult?.quota?.limit ?? 30)}
          needMember={deepLimit <= 0}
        />
      ) : null}

      {me && me.id === video.authorId && playable ? (
        <RediagnoseButton videoId={video.id} initialStatus={activeDiag?.status ?? null} />
      ) : null}

      {!isPost ? (
        <section style={{ marginTop: 28 }}>
          <div className="sec-head">
            <h2 className="sec-title">镜头构成</h2>
            <span className="sec-sub">{clipRows.length} 段 · 逐段归一化后拼接</span>
          </div>
          <div className="card fbcard">
            <div className="fblist">
              {clipRows.map((c) => (
                <div key={c.orderIndex} className="fbitem">
                  <i>{String(c.orderIndex + 1).padStart(2, "0")}</i>
                  <span>
                    <b>镜头 {c.orderIndex + 1}</b>　{c.width}×{c.height} · 原长 {fmtDuration(c.durationSec)}
                    {c.inSec != null || c.outSec != null
                      ? ` · 裁 ${c.inSec ?? 0}s → ${c.outSec != null ? `${c.outSec}s` : "结尾"}`
                      : " · 整段使用"}
                  </span>
                </div>
              ))}
            </div>
            <div className="fbfoot out-spec">
              输出规格：{fit.width && fit.height ? `${fit.width}×${fit.height}` : "1080×1920"} · {fit.ratioLabel} · 30fps · H.264 · AAC 48kHz 立体声
            </div>
          </div>
        </section>
      ) : null}

      {me && me.id === video.authorId && video.status === "published" ? (
        <BoostButton
          videoId={video.id}
          points={me.points}
          boostUntil={video.boostUntil ? video.boostUntil.toISOString() : null}
        />
      ) : null}

      <Comments videoId={video.id} initial={commentRows as CommentItem[]} currentUserId={me?.id ?? null} />

      {me ? <ReportButton targetType="video" targetId={video.id} /> : null}
    </>
  );
}
