"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Avatar } from "@/components/avatar";
import { DraftBadge } from "@/components/draft-badge";

export interface ShellUser {
  id: string;
  nickname: string;
  email: string;
  avatarUrl: string | null;
  points: number;
  level: number;
}

export interface HotTopic {
  id: string;
  title: string;
  count: number;
}

const I = {
  home: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M3 10.5 12 3l9 7.5V21H3z" />
    </svg>
  ),
  topic: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M3 10h18" />
    </svg>
  ),
  reels: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <rect x="4" y="3" width="16" height="18" rx="2" />
      <path d="m10 9 5 3-5 3z" fill="currentColor" stroke="none" />
    </svg>
  ),
  style: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <circle cx="9" cy="9" r="4" />
      <circle cx="16" cy="15" r="4" />
    </svg>
  ),
  pack: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M4 4h16v6H4zM4 14h16v6H4z" />
      <path d="M7 7h4M7 17h7" />
    </svg>
  ),
  learn: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z" />
      <path d="M20 18v3H6.5A2.5 2.5 0 0 1 4 18.5" />
      <path d="M8 7h8M8 11h6" />
    </svg>
  ),
  create: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M4 20h4L19 9a2 2 0 0 0-3-3L5 17v3z" />
      <path d="M14 6l3 3" />
    </svg>
  ),
  msg: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M21 12a8 8 0 0 1-8 8H8l-5 3 1.5-5A8 8 0 1 1 21 12z" />
    </svg>
  ),
  me: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" />
    </svg>
  ),
  follow: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M12 20s-7-4.4-7-9.3A4 4 0 0 1 12 7.6 4 4 0 0 1 19 10.7c0 4.9-7 9.3-7 9.3z" />
    </svg>
  ),
  plus: (size = 16) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M12 5v14M5 12h14" />
    </svg>
  ),
  search: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  ),
  arrow: (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="m9 6 6 6-6 6" />
    </svg>
  ),
};

/** 站内骨架：桌面左栏 + 中间主列 + 右栏，移动端顶部栏 + 底部 Tab。所有页面共用。 */
export function AppShell({
  user,
  hotTopics,
  unread = 0,
  children,
}: {
  user: ShellUser | null;
  hotTopics: HotTopic[];
  unread?: number;
  children: React.ReactNode;
}) {
  const pathname = usePathname() || "/";
  const [toast, setToast] = useState("");
  const [demoOpen, setDemoOpen] = useState(false);
  const [q, setQ] = useState("");

  // 顶栏搜索框回填：在 /search?q= 时显示当前关键词
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.location.pathname !== "/search") return;
    setQ(new URLSearchParams(window.location.search).get("q") ?? "");
  }, [pathname]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 2200);
    return () => clearTimeout(t);
  }, [toast]);

  const soon = (name: string) => () => setToast(`${name} · 下一期开放`);

  const isOn = (href: string) => (href === "/" ? pathname === "/" : pathname.startsWith(href));

  const railItem = (href: string | null, label: string, icon: React.ReactNode, extra?: React.ReactNode) => {
    const cls = `rail-link${href && isOn(href) ? " on" : ""}`;
    if (!href) {
      return (
        <button key={label} type="button" className={cls} onClick={soon(label)} style={{ width: "100%", textAlign: "left" }}>
          {icon}
          {label}
          {extra}
        </button>
      );
    }
    return (
      <Link key={label} href={href} className={cls}>
        {icon}
        {label}
        {extra}
      </Link>
    );
  };

  return (
    <>
      <div className={`app${pathname.startsWith("/admin") ? " admin-mode" : ""}`}>
        <aside className="rail">
          <Link href="/" className="rail-logo">
            <span className="brand-mark" style={{ width: 22, height: 22 }} />
            取景
          </Link>
          <nav className="rail-nav">
            {railItem("/", "首页", I.home)}
            {railItem("/topic", "专题", I.topic)}
            {railItem("/reels", "精选", I.reels)}
            {railItem(user ? "/following" : "/login", "关注", I.follow)}
            {railItem("/learn", "学习", I.learn)}
            {railItem("/style", "风格馆", I.style)}
            {railItem("/prompts", "套餐", I.pack)}
            {railItem("/upload", "创作台", I.create)}
            {railItem(
              user ? "/messages" : null,
              "消息",
              I.msg,
              unread > 0 ? <span className="cnt unread-dot">{unread > 99 ? "99+" : unread}</span> : undefined,
            )}
            {railItem("/me", "我的", I.me, user ? <span className="cnt">{user.points}分</span> : undefined)}
          </nav>
          <Link href="/upload" className="rail-cta">
            {I.plus()}开拍
            {user ? <DraftBadge /> : null}
          </Link>
          <div className="rail-foot">
            <div>© 2026 取景 · 个人学导演与 AI 短片社区</div>
            <div>
              <Link href="/about">关于</Link> · <Link href="/terms">用户协议</Link> · <Link href="/privacy">隐私政策</Link>
            </div>
            <div style={{ marginTop: 6, opacity: 0.7 }}>本站不提供视频生成，仅提供学习、分镜工具与点评</div>
          </div>
        </aside>

        <div className="main">
          <header className="topbar">
            <Link href="/" className="brand">
              <span className="brand-mark" />
              取景
            </Link>
            <form
              className="searchbox"
              action="/search"
              method="get"
              onSubmit={(e) => {
                const el = e.currentTarget.elements.namedItem("q") as HTMLInputElement | null;
                if (!el || !el.value.trim()) e.preventDefault();
              }}            >
              {I.search}
              <input
                type="search"
                name="q"
                placeholder="搜命题、片子、风格、术语…"
                aria-label="搜索"
                defaultValue={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </form>
            {user ? (
              <>
                <Link href="/messages" className={`iconbtn msgbtn${pathname.startsWith("/messages") ? " on" : ""}`} aria-label="消息">
                  {I.msg}
                  {unread > 0 ? <span className="msgbtn-dot" aria-hidden /> : null}
                </Link>
                <span className="tag accent" style={{ flex: "none" }} title="互评积分：评 3 条换 1 次推荐位">
                  {user.points} 分
                </span>
                <Link
                  href="/me"
                  className="topbar-me"
                  aria-label="我的"
                  title={user.nickname}
                >
                  <Avatar nickname={user.nickname} avatarUrl={user.avatarUrl} size={24} />
                  <span>{user.nickname}</span>
                </Link>
                <form action="/api/auth/logout" method="post" style={{ flex: "none" }}>
                  <button type="submit" className="btn btn-ghost btn-sm">
                    退出
                  </button>
                </form>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="iconbtn"
                  aria-label="演示"
                  onClick={() => setDemoOpen(true)}
                >
                  <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                    <circle cx="12" cy="12" r="9" />
                    <path d="M12 8h.01M11 12h1v4h1" />
                  </svg>
                </button>
                <Link href="/login" className="btn btn-primary btn-sm" style={{ flex: "none" }}>
                  登录 / 注册
                </Link>
              </>
            )}
          </header>

          {children}

          <footer>
            <div className="foot-links">
              <Link href="/about">关于取景</Link>
              <Link href="/terms">用户协议</Link>
              <Link href="/privacy">隐私政策</Link>
              <Link href="/rules">社区公约</Link>
              <Link href="/rules#ai">AI 内容标识说明</Link>
            </div>
            <div className="foot-note">
              本站为个人学导演与 AI 短片社区，不提供视频生成服务。用户作品由其自行使用第三方工具生成，平台仅提供学习内容、分镜工具与点评。
              <br />
              所有 AI 生成内容需主动声明并标识，违规内容将被下架。
            </div>
          </footer>
        </div>

        <aside className="rightbar" style={pathname.startsWith("/admin") ? { display: "none" } : undefined}>
          <div className="rblock">
            <h3>我的进度</h3>
            {/* v89：类名不能叫 ring —— Tailwind v4 的 .ring 工具类是「1px 白圈 box-shadow」，会把环形进度框成一个白框 */}
            <div className="prog-ring">
              <svg className="ring-svg" viewBox="0 0 36 36">
                <circle cx="18" cy="18" r="15" fill="none" stroke="#26262A" strokeWidth="3" />
                <circle
                  cx="18"
                  cy="18"
                  r="15"
                  fill="none"
                  style={{ stroke: "var(--accent)" }}
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeDasharray="94.2"
                  strokeDashoffset={94.2 * (1 - Math.min(1, (user?.level ?? 1) / 6))}
                  transform="rotate(-90 18 18)"
                />
              </svg>
              <div className="ring-txt">
                <b>{user ? `L${user.level} 关卡进行中` : "还没开始"}</b>
                <small>{user ? `互评积分 ${user.points} · 评 3 条换 1 次推荐` : "登录后记录你的进度"}</small>
              </div>
            </div>
            <Link href={user ? "/upload" : "/login"} className="btn btn-ghost btn-sm" style={{ width: "100%" }}>
              {user ? "去交一条" : "登录后开始"}
            </Link>
          </div>

          <div className="rblock">
            <h3>热门专题</h3>
            {hotTopics.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--ink3)" }}>还没有专题，第一条命题正在路上。</div>
            ) : (
              hotTopics.map((t, i) => (
                <Link key={t.id} href={`/topic?t=${t.id}`} className="rrow">
                  <i>{String(i + 1).padStart(2, "0")}</i>
                  {t.title}
                  <span className="n">{t.count}</span>
                </Link>
              ))
            )}
          </div>

          <div className="rblock">
            <h3>今日一镜</h3>
            <div style={{ fontSize: 13, lineHeight: 1.6, marginBottom: 10 }}>用俯拍表现压迫感</div>
            <div style={{ fontSize: 11.5, color: "var(--ink3)", marginBottom: 12 }}>30 秒可完成 · 连拍 3 天解锁「构图手感」</div>
            <button type="button" className="btn btn-ghost btn-sm" style={{ width: "100%" }} onClick={soon("今日一镜")}>
              去练
            </button>
          </div>

          <div className="rblock">
            <h3>新人必看</h3>
            <Link href="/learn/l1-1" className="rrow">
              先读 L1 五张卡（50 分钟）
            </Link>
            <Link href="/learn#l2" className="rrow">
              再读 L2 三张，学画分镜（38 分钟）
            </Link>
            <Link href="/glossary" className="rrow">
              术语词典：20 个词 3 行讲清
            </Link>
            <Link href="/topic" className="rrow">
              看同题别人怎么解
            </Link>
          </div>
        </aside>
      </div>

      <nav className="tabbar">
        <Link href="/" className={`tab${pathname === "/" ? " on" : ""}`}>
          {I.home}
          首页
        </Link>
        <Link href="/topic" className={`tab${pathname.startsWith("/topic") ? " on" : ""}`}>
          {I.topic}
          专题
        </Link>
        <div className="tab-cam">
          <Link href="/upload" className="cam-btn" aria-label="开拍">
            {I.plus(24)}
          </Link>
          {user ? <DraftBadge variant="cam" /> : null}
          <span>开拍</span>
        </div>
        <Link href="/reels" className={`tab${pathname.startsWith("/reels") ? " on" : ""}`}>
          {I.reels}
          精选
        </Link>
        <Link href="/me" className={`tab${pathname.startsWith("/me") ? " on" : ""}`}>
          {user ? (
            <span className="tab-ava" aria-hidden>
              <Avatar nickname={user.nickname} avatarUrl={user.avatarUrl} size={18} />
            </span>
          ) : (
            I.me
          )}
          我的
        </Link>
      </nav>

      {demoOpen ? <DemoSheet onClose={() => setDemoOpen(false)} /> : null}
      <div className={`toast${toast ? " on" : ""}`}>{toast}</div>
    </>
  );
}

/** 未登录时的「这是什么」说明弹层，替代原型的演示胶囊 */
function DemoSheet({ onClose }: { onClose: () => void }) {
  return (
    <>
      <div className="mask on" onClick={onClose} />
      <div className="sheet on" role="dialog" aria-modal="true">
        <div className="sheet-grip" />
        <h2>取景 · 这是什么</h2>
        <p className="lead">
          一个给个人学导演用的短片社区：学镜头、写分镜、交片子、被同行认真评一次。画面用你自己的 AI 工具出。
        </p>
        <div className="fbitem" style={{ borderBottom: "1px dashed rgba(244,242,238,.06)" }}>
          <i>01</i>
          <span>
            <b>投稿</b>：多段素材按顺序拼成一条 1080×1920 成片，自动转码。
          </span>
        </div>
        <div className="fbitem" style={{ borderBottom: "1px dashed rgba(244,242,238,.06)" }}>
          <i>02</i>
          <span>
            <b>互评</b>：认认真真评别人的片（≥10 字）得积分，3 分换 1 次 24 小时推荐位。
          </span>
        </div>
        <div className="fbitem">
          <i>03</i>
          <span>
            <b>会员只多两样</b>：皮肤与 AI 深度诊断。其余功能全部免费，不卖上传额度。
          </span>
        </div>
        <div className="sheet-actions">
          <Link href="/login" className="btn btn-primary">
            登录 / 注册，开始交片
          </Link>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            先看看别人怎么拍
          </button>
        </div>
        <div className="sheet-hint">当前是开发版，数据都在本机，随便试。</div>
      </div>
    </>
  );
}
