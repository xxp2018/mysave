import Link from "next/link";
import { getCurrentUser } from "@/lib/auth";

/** 顶部导航：右上是登录态入口，服务端渲染，不需要客户端请求 */
export async function Nav() {
  const user = await getCurrentUser();

  return (
    <header className="nav">
      <div className="shell nav-inner">
        <Link href="/" className="brand">
          导演学习 · AI短片社区
        </Link>
        <Link href="/upload" className="btn btn-ghost" style={{ padding: "6px 10px" }}>
          投稿
        </Link>
        {user ? (
          <>
            <span className="tag" title="互评积分：评 3 条换 1 次推荐位">
              {user.points} 分
            </span>
            <span className="muted" title={user.email}>
              {user.nickname}
            </span>
            <form action="/api/auth/logout" method="post">
              <button type="submit" className="btn" style={{ padding: "6px 12px" }}>
                退出
              </button>
            </form>
          </>
        ) : (
          <Link href="/login" className="btn btn-primary" style={{ padding: "6px 14px" }}>
            登录 / 注册
          </Link>
        )}
      </div>
    </header>
  );
}
