import Link from "next/link";
import { effectiveTier } from "@repo/shared";
import { AVATAR_SKINS } from "@/lib/avatar-presets";
import { SKINS } from "@/lib/skins";
import { getCurrentUser } from "@/lib/auth";
import { SkinWall } from "@/components/skin-wall";
import { MemberPlans } from "@/components/member-plans";
import { PLANS, yuan } from "@/lib/orders";

export const metadata = { title: "会员 · 取景" };

function fmtDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const FREE = [
  "全部 L1～L5 学习内容与知识卡",
  "不限次「结构反馈」诊断（规则版，逐秒给证据）",
  "交片、互评、攒积分换推荐位",
  "6 款免费头像皮肤 + 上传自己的图",
];

const PRO = [
  "4 款会员头像皮肤（极光 / 冰淇淋 / 铬 / 暗夜金）",
  "AI 深度诊断：在规则之上，用模型把你的问题说成人话，并给下一版的具体改法",
  "诊断保留更久，可对比历史版本",
];

const FAQ = [
  {
    q: "免费版够用吗？",
    a: "够。学习内容、规则诊断、互评、推荐位全是免费的。会员只多两样：皮肤，和「把指标翻译成人话」的深度诊断。",
  },
  {
    q: "为什么诊断要分规则版和 AI 版？",
    a: "规则版在你交片后几秒就出结果：镜头时长、变化量、构图、声音，每条都有秒数证据，不依赖模型，也不会胡说。AI 版做的是解释和取舍建议 —— 它更会说人话，但你仍然要自己判断它对不对。",
  },
  {
    q: "现在能付钱吗？",
    a: "能下单，但还不能自动扣款：支付网关没接，这一版走人工对账。你在上面选一档 → 按订单号转账并备注 → 回来点「我已完成支付」→ 管理员确认到账后会员立刻生效，到期那天自动回落免费版（不会自动续费扣你钱）。",
  },
  {
    q: "会员到期会怎样？",
    a: "到期自动回到免费版：会员皮肤不再可选，深度诊断停止。学习内容、规则诊断、交片、互评、推荐位一样不受影响。想续就在会员页再下一单，续期从原来的到期时间往后接，不会把剩下的天数吞掉。",
  },
  {
    q: "会员会不会影响我的片被看见？",
    a: "不会。首页「互评推荐」只看你攒的积分，不看付费。付费买的是皮肤和解释，不买曝光。",
  },
];

export default async function ProPage() {
  const proSkins = AVATAR_SKINS.filter((s) => s.pro);
  const me = await getCurrentUser();
  const canUsePro = !!me && (me.tier === "pro" || me.role === "admin");

  // v82：会员现在是真能买的（人工对账）—— 所以这一页不再只是「看权益」，要能下单
  const isPro = !!me && (effectiveTier(me) === "pro" || me.role === "admin");
  const memberNote = !me
    ? "登录后可以下单，也可以先看完再决定。"
    : me.role === "admin"
      ? "管理员账号默认按会员处理，不用买。"
      : isPro
        ? me.tierExpiresAt
          ? `到期时间 ${fmtDay(new Date(me.tierExpiresAt))}，到期自动回落免费版。`
          : "没有到期时间（不会掉）。"
        : `月付 ${yuan(PLANS.monthly.priceFen)} 或年付 ${yuan(PLANS.yearly.priceFen)}，随时可以变。`;

  const planCards = [PLANS.monthly, PLANS.yearly].map((p) => ({
    key: p.key,
    label: p.label,
    tagline: p.tagline,
    priceLabel: yuan(p.priceFen),
    perks: p.perks,
  }));

  return (
    <>
      <div className="crumb">
        <Link href="/">首页</Link>
        <span>/</span>
        <span>会员</span>
      </div>

      <div className="topic-hero">
        <h1>会员只卖两样东西</h1>
        <p className="muted" style={{ maxWidth: "36em", marginTop: 0, marginBottom: 16, lineHeight: 1.85 }}>
          皮肤，和把诊断说成人话。学习、交片、互评、推荐位，全部免费 —— 这个站不靠卖曝光赚钱。
        </p>
        <div className="chiprow">
          <span className="chip">人工对账</span>
          <span className="chip">不自动续费</span>
          <span className="chip">到期自动回落</span>
        </div>
        <div className="row">
          <Link href="/upload" className="btn btn-ghost">
            先去交一条
          </Link>
          <Link href="/me/orders" className="btn btn-ghost">
            我的订单
          </Link>
          <Link href="/me" className="btn btn-ghost">
            回「我的」
          </Link>
        </div>
      </div>

      <section className="me-sec" style={{ marginTop: 8 }} data-membership>
        <div className="sec-head">
          <h2 className="sec-title">买会员</h2>
          <span className="sec-sub">
            {yuan(PLANS.monthly.priceFen)}/月 或 {yuan(PLANS.yearly.priceFen)}/年 · 下单后按订单号转账，管理员确认到账即生效
          </span>
        </div>
        <MemberPlans plans={planCards} signedIn={!!me} isPro={isPro} memberNote={memberNote} />
      </section>

      <section className="me-sec" style={{ marginTop: 8 }}>
        <div className="sec-head">
          <h2 className="sec-title">免费版 vs 会员</h2>
          <span className="sec-sub">差的不是内容，是解释</span>
        </div>
        <div className="gridw">
          <article className="scard">
            <div className="scard-top g8">
              <small>FREE</small>
              <span>免费版</span>
            </div>
            <div className="scard-body">
              <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 2, fontSize: "var(--text-sm)" }}>
                {FREE.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
              <p className="muted" style={{ margin: "8px 0 0", fontSize: "var(--text-xs)", lineHeight: 1.8 }}>
                现在注册就是免费版，不用等。
              </p>
            </div>
          </article>

          <article className="scard">
            <div className="scard-top g2">
              <small>PRO</small>
              <span>会员</span>
            </div>
            <div className="scard-body">
              <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 2, fontSize: "var(--text-sm)" }}>
                {PRO.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
              <p className="muted" style={{ margin: "8px 0 0", fontSize: "var(--text-xs)", lineHeight: 1.8 }}>
                {yuan(PLANS.monthly.priceFen)}/月 或 {yuan(PLANS.yearly.priceFen)}/年，人工对账开通，不自动续费。
              </p>
            </div>
          </article>
        </div>
      </section>

      <section style={{ marginTop: 32 }}>
        <div className="sec-head">
          <h2 className="sec-title">整站皮肤</h2>
          <span className="sec-sub">
            {SKINS.length} 套 · 免费 {SKINS.filter((s) => s.tier !== "pro").length} + 会员{" "}
            {SKINS.filter((s) => s.tier === "pro").length} · 点一下就地换色
          </span>
        </div>
        <SkinWall current={me?.skin ?? null} canUsePro={canUsePro} />
      </section>

      <section style={{ marginTop: 32 }}>
        <div className="sec-head">
          <h2 className="sec-title">会员头像</h2>
          <span className="sec-sub">{proSkins.length} 款 · 头像用纯 CSS 渐变，不占存储</span>
        </div>
        <div className="pro-skins">
          {proSkins.map((s) => (
            <div key={s.key} className="pro-skin">
              <span
                className="ava"
                style={{
                  width: 54,
                  height: 54,
                  fontSize: 22,
                  background: s.bg,
                  color: s.darkGlyph ? "rgba(20,20,22,0.82)" : "#fff",
                }}
                aria-hidden
              >
                取
              </span>
              <span className="pro-skin-name">{s.label}</span>
            </div>
          ))}
        </div>
      </section>

      <section style={{ marginTop: 32 }}>
        <div className="sec-head">
          <h2 className="sec-title">常见疑问</h2>
          <span className="sec-sub">先想清楚再决定要不要买</span>
        </div>
        <div className="stack" style={{ gap: 10 }}>
          {FAQ.map((f) => (
            <details key={f.q} className="card" style={{ padding: "14px 18px" }}>
              <summary style={{ cursor: "pointer", fontSize: "var(--text-sm)", fontWeight: 500 }}>{f.q}</summary>
              <p className="muted" style={{ margin: "10px 0 0", fontSize: "var(--text-xs)", lineHeight: 1.95 }}>
                {f.a}
              </p>
            </details>
          ))}
        </div>
      </section>
    </>
  );
}
