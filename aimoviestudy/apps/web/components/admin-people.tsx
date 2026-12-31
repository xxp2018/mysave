"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export interface PeopleRow {
  id: string;
  nickname: string;
  role: "user" | "moderator" | "admin";
  /** 已格式化的禁言到期时间；null = 没禁言 */
  muteUntil: string | null;
  /** 已格式化的封禁时间；null = 没封 */
  bannedAt: string | null;
  banReason: string | null;
  /** 公开作品数 */
  publicCount: number;
  joined: string;
}

type Action = "mute" | "unmute" | "ban" | "unban";

const ROLE_LABEL: Record<string, string> = { user: "普通", moderator: "审核", admin: "管理员" };

/**
 * 用户处置面板：禁言只掐互动，封禁连登录一起停。
 * 时间一律服务端算（浏览器时区不可信），这里只负责点按钮和给人看懂的结果。
 */
export function AdminPeople({ people }: { people: PeopleRow[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  async function act(id: string, action: Action, days?: number) {
    if (busy) return;
    let reason: string | null = null;
    if (action === "ban") {
      reason = window.prompt("封禁理由（会写进 audit_logs，本人登录时也能看到）：", "发布违规内容");
      if (reason === null) return;
    }
    setBusy(`${id}:${action}`);
    setMsg(null);
    try {
      const res = await fetch(`/api/admin/users/${id}/dispose`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, days, reason }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string; muteUntil?: string; note?: string };
      if (!res.ok || !data.ok) throw new Error(data.error ?? "操作失败");
      const text =
        action === "mute"
          ? `已禁言到 ${data.muteUntil ? new Date(data.muteUntil).toLocaleString("zh-CN", { hour12: false }) : "--"}`
          : action === "unmute"
            ? "已解除禁言"
            : action === "ban"
              ? "已封禁：会话踢下线，公开作品转 private"
              : (data.note ?? "已解封");
      setMsg({ tone: "ok", text });
      router.refresh();
    } catch (err) {
      setMsg({ tone: "err", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="adm-sec">
      <div className="adm-sec-head">
        <h2>用户处置</h2>
        <span className="adm-count">最近 20 个账号 · 禁言只掐互动，封禁连登录一起停</span>
      </div>
      {msg ? <p className={`adm-msg ${msg.tone}`}>{msg.text}</p> : null}
      <div className="adm-list">
        {people.map((p) => {
          const muted = !!p.muteUntil;
          const banned = !!p.bannedAt;
          return (
            <div className="adm-item" key={p.id}>
              <div className="adm-main">
                <div className="adm-line">
                  <b className="adm-title">{p.nickname}</b>
                  <span className="adm-flag">{ROLE_LABEL[p.role] ?? p.role}</span>
                  <span className={`adm-flag ${banned ? "" : "on"}`}>{banned ? `已封禁 · ${p.bannedAt}` : "正常"}</span>
                  {muted ? <span className="adm-reason">禁言至 {p.muteUntil}</span> : null}
                </div>
                {banned && p.banReason ? <p className="adm-detail">「{p.banReason}」</p> : null}
                <p className="adm-meta">
                  公开作品 {p.publicCount} 条 · 注册 {p.joined}
                </p>
              </div>
              <div className="adm-actions">
                {banned ? (
                  <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void act(p.id, "unban")}>
                    {busy === `${p.id}:unban` ? "处理…" : "解封"}
                  </button>
                ) : muted ? (
                  <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void act(p.id, "unmute")}>
                    {busy === `${p.id}:unmute` ? "处理…" : "解除禁言"}
                  </button>
                ) : (
                  <>
                    <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void act(p.id, "mute", 3)}>
                      {busy === `${p.id}:mute` ? "处理…" : "禁言 3 天"}
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void act(p.id, "mute", 7)}>
                      禁言 7 天
                    </button>
                  </>
                )}
                {!banned && p.role !== "admin" ? (
                  <button type="button" className="btn btn-danger btn-sm" disabled={busy !== null} onClick={() => void act(p.id, "ban")}>
                    封禁
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
