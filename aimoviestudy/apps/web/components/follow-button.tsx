"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

/**
 * 关注按钮：一个接口切换关注/取消，成功后 refresh 一次让粉丝数跟着更新。
 * 只放在别人的主页和别人的播放页，自己的页面不渲染这个组件。
 */
export function FollowButton({
  userId,
  initialFollowing,
  size = "sm",
}: {
  userId: string;
  initialFollowing: boolean;
  size?: "sm" | "md";
}) {
  const router = useRouter();
  const [following, setFollowing] = useState(initialFollowing);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function toggle() {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(userId)}/follow`, { method: "POST" });
      const data = (await res.json()) as { ok?: boolean; following?: boolean; error?: string };
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      if (!res.ok || !data.ok) {
        setErr(data.error ?? "操作失败，再试一次");
        return;
      }
      setFollowing(Boolean(data.following));
      router.refresh();
    } catch {
      setErr("网络中断，再试一次");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className={`followbtn${following ? " on" : ""}${size === "md" ? " md" : ""}`}
        onClick={toggle}
        disabled={busy}
        aria-pressed={following}
        title={following ? "已关注，点一下取消" : "关注的作者有新片会出现在「关注」页"}
      >
        {following ? "已关注" : "＋ 关注"}
      </button>
      {err ? <span className="followerr">{err}</span> : null}
    </>
  );
}
