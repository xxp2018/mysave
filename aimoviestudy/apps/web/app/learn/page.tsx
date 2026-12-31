import Link from "next/link";
import { L1_CARDS, L2_CARDS, LEVELS } from "@/content/learn";
import { glossify } from "@/lib/glossify";

export const metadata = { title: "学习路径 · 取景" };

export default function LearnPage() {
  return (
    <>
      <div className="crumb">
        <Link href="/">首页</Link>
        <span>/</span>
        <span>学习路径</span>
      </div>

      <div className="topic-hero">
        <h1>用镜头说话</h1>
        <p className="muted" style={{ maxWidth: "34em", marginTop: 0, marginBottom: 16, lineHeight: 1.85 }}>
          L1 这一关只解决一件事：让每个镜头都有目的。5 张卡读完约 50 分钟，读完就能交第一支三镜短片。
        </p>
        <div className="chiprow">
          <span className="chip">
            <b>L1</b>
          </span>
          <span className="chip">5 个知识点</span>
          <span className="chip">约 50 分钟</span>
          <span className="chip">出口作业 A1 · 3 个镜头</span>
        </div>
        <div className="row">
          <Link href="/learn/l1-1" className="btn btn-primary">
            从第一张开始
          </Link>
          <Link href="/glossary" className="btn btn-ghost">
            术语词典
          </Link>
        </div>
      </div>

      <section style={{ marginTop: 28 }}>
        <div className="sec-head">
          <h2 className="sec-title">5 张卡</h2>
          <span className="sec-sub">每张一个知识点 · 读完自检</span>
        </div>
        <div className="lgrid">
          {L1_CARDS.map((c) => (
            <Link key={c.slug} href={`/learn/${c.slug}`} className="lcard">
              <div className="lcard-media">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={c.cover} alt={c.title} />
                <span className="lcard-code">{c.code}</span>
              </div>
              <div className="lcard-body">
                <h3 className="lcard-title">{c.title}</h3>
                <p className="lcard-lead">{glossify(c.lead, { max: 2 })}</p>
                <div className="lcard-foot">
                  <span>{c.tag}</span>
                  <span>·</span>
                  <span>{c.minutes} 分钟</span>
                  <span>·</span>
                  <span>{c.points.length} 个要点</span>
                </div>
              </div>
            </Link>
          ))}
        </div>
      </section>

      <section>
        <div className="sec-head">
          <h2 className="sec-title">出口作业 A1</h2>
          <span className="sec-sub">学完这一关，用一条片子证明你懂了</span>
        </div>
        <div className="card fbcard">
          <div className="fbhead">
            <b>用 3 个镜头表达一种情绪</b>
            <span className="tag accent">不许用台词</span>
          </div>
          <div className="fblist">
            <div className="fbitem">
              <i>01</i>
              <span>
                <b>三选一：焦躁 / 期待 / 失落。</b>
                选定之后不许换，情绪一变，镜头就白排了。
              </span>
            </div>
            <div className="fbitem">
              <i>02</i>
              <span>
                <b>每镜必须能说出「为什么是这个景别、为什么动或不动」。</b>
                这三句话写不出，说明还在凭感觉拍。
              </span>
            </div>
            <div className="fbitem">
              <i>03</i>
              <span>
                <b>交分镜说明 + 成片。</b>
                成片走「开拍 · 交一条」，分镜说明写在简介里，评的人会照着对。
              </span>
            </div>
          </div>
          <div className="fbfoot">
            交完片子会收到一条基础结构反馈：镜头为什么没接上、情绪落在第几镜、哪一镜可以删。
          </div>
          <div className="sheet-actions" style={{ marginTop: 12 }}>
            <Link href="/upload" className="btn btn-primary">
              去交作业
            </Link>
            <Link href="/topic" className="btn btn-ghost">
              先看别人怎么解
            </Link>
          </div>
        </div>
      </section>

      <section id="l2">
        <div className="sec-head">
          <h2 className="sec-title">L2 画分镜</h2>
          <span className="sec-sub">先上 3 张 · 读完就能拆稿交作业 A2</span>
        </div>
        <p className="muted" style={{ maxWidth: "36em", lineHeight: 1.85, marginTop: 0 }}>
          L1 教你怎么看一个镜头，L2 教你把它写成能拍的东西：一句话拆成镜头、六项要素写全、火柴人也能画分镜。
          L2-3 空间连续性、L2-4 分镜节奏在写，先学这三张就够交第一份 8 格稿。
        </p>
        <div className="lgrid" style={{ marginTop: 14 }}>
          {L2_CARDS.map((c) => (
            <Link key={c.slug} href={`/learn/${c.slug}`} className="lcard">
              <div className="lcard-media">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={c.cover} alt={c.title} />
                <span className="lcard-code">{c.code}</span>
              </div>
              <div className="lcard-body">
                <h3 className="lcard-title">{c.title}</h3>
                <p className="lcard-lead">{glossify(c.lead, { max: 2 })}</p>
                <div className="lcard-foot">
                  <span>{c.tag}</span>
                  <span>·</span>
                  <span>{c.minutes} 分钟</span>
                  <span>·</span>
                  <span>{c.points.length} 个要点</span>
                </div>
              </div>
            </Link>
          ))}
        </div>

        <div className="card fbcard" style={{ marginTop: 18 }}>
          <div className="fbhead">
            <b>出口作业 A2 · 8 格分镜稿</b>
            <span className="tag accent">不用拍，先交稿</span>
          </div>
          <div className="fblist">
            <div className="fbitem">
              <i>01</i>
              <span>
                <b>8 格，每格六要素写全。</b>
                景别、机位、运动、时长、画面内容、声音，缺一项就是没写完。
              </span>
            </div>
            <div className="fbitem">
              <i>02</i>
              <span>
                <b>在创作台里画，导出分镜包。</b>
                每镜自动生成对应工具的提示词，还能导出一张长图给评审看。
              </span>
            </div>
            <div className="fbitem">
              <i>03</i>
              <span>
                <b>交稿后按镜回填成片，拿看片诊断。</b>
                稿子和成片对不上的地方，正是最该练的地方。
              </span>
            </div>
          </div>
          <div className="sheet-actions" style={{ marginTop: 12 }}>
            <Link href="/upload" className="btn btn-primary">
              去画 8 格
            </Link>
            <Link href="/learn/l2-5" className="btn btn-ghost">
              先学分镜稿画法
            </Link>
          </div>
        </div>
      </section>

      <section>
        <div className="sec-head">
          <h2 className="sec-title">后面还有 5 关</h2>
          <span className="sec-sub">32 个知识点 · 全部学完约 6～8 小时</span>
        </div>
        <div className="card" style={{ padding: "6px 18px" }}>
          {LEVELS.filter((l) => l.code !== "L1").map((l) => (
            <div key={l.code} className="rrow" style={{ padding: "11px 0" }}>
              <i style={{ width: 26 }}>{l.code}</i>
              {l.ready ? (
                <Link href={l.href ?? "/learn"} style={{ color: "var(--accent)" }}>
                  {l.name}
                </Link>
              ) : (
                <span style={{ color: "var(--ink3)" }}>{l.name}</span>
              )}
              <span className="n">
                {l.points} 点 · {l.minutes} 分钟 {l.ready ? "" : "· 待上线"}
              </span>
            </div>
          ))}
        </div>
      </section>

      <section>
        <div className="sec-head">
          <h2 className="sec-title">卡住了？</h2>
          <span className="sec-sub">20 个词，3 行讲清</span>
        </div>
        <Link href="/glossary" className="card" style={{ display: "block", padding: "16px 20px", color: "inherit" }}>
          <b style={{ fontFamily: "var(--serif)", fontSize: 15 }}>术语词典：景别、越轴、J Cut、匹配剪辑…</b>
          <div className="muted" style={{ marginTop: 6 }}>
            分散在正文里的词，这里都能查到；每条带一句「看片时看哪里」。
          </div>
        </Link>
      </section>
    </>
  );
}
