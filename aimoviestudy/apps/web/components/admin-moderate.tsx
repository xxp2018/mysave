"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useState } from "react";

export interface ReportRow {
  id: string;
  targetType: string;
  targetId: string;
  reason: string;
  detail: string | null;
  reporter: string;
  createdAt: string;
  targetLabel: string;
  targetNote: string;
}

export interface VideoRow {
  id: string;
  title: string;
  author: string;
  status: string;
  visibility: string;
  createdAt: string;
}

export interface AuditRow {
  id: string;
  action: string;
  targetId: string;
  actor: string;
  createdAt: string;
}

const STATUS_LABEL: Record<string, string> = {
  draft: "草稿",
  processing: "处理中",
  published: "已发布",
  rejected: "未通过",
  removed: "已处置",
};

const ACTION_LABEL: Record<string, string> = {
  report_removed: "举报→下架",
  report_ignored: "举报→忽略",
  report_restored: "举报→恢复",
  video_remove: "直接下架",
  video_restore: "恢复上架",
  user_mute: "禁言",
  user_unmute: "解除禁言",
  user_ban: "封禁账号",
  user_unban: "解封账号",
};

/**
 * 人审面板：两排动作按钮，点完立刻刷新。
 * 下架不等于删除——内容转 private，随时能恢复，这也是「先隐藏再人审」的落地。
 */
export function AdminModerate({
  reports,
  videos,
  audits,
}: {
  reports: ReportRow[];
  videos: VideoRow[];
  audits: AuditRow[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  async function act(kind: "report" | "video", id: string, action: "remove" | "ignore" | "restore") {
    if (busy) return;
    setBusy(`${kind}:${id}:${action}`);
    setMsg(null);
    try {
      const res = await fetch("/api/admin/moderate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind, id, action }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error ?? "操作失败");
      setMsg({ tone: "ok", text: action === "remove" ? "已下架（可恢复）" : action === "restore" ? "已恢复" : "已标记处理" });
      router.refresh();
    } catch (err) {
      setMsg({ tone: "err", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="adm">
      {msg ? <p className={`adm-msg ${msg.tone}`}>{msg.text}</p> : null}

      <section className="adm-sec">
        <div className="adm-sec-head">
          <h2>举报队列</h2>
          <span className="adm-count">{reports.length} 条待处理</span>
        </div>
        {reports.length === 0 ? (
          <p className="adm-empty">队列空了。举报 24 小时内同人同目标只记一次，不会堆重复单。</p>
        ) : (
          <div className="adm-list">
            {reports.map((r) => (
              <div className="adm-item" key={r.id}>
                <div className="adm-main">
                  <div className="adm-line">
                    <span className={`adm-badge ${r.targetType}`}>{r.targetType === "video" ? "作品" : "评论"}</span>
                    <b className="adm-title">{r.targetLabel}</b>
                    <span className="adm-reason">{r.reason}</span>
                    <span className="adm-flag">{r.targetNote}</span>
                  </div>
                  {r.detail ? <p className="adm-detail">「{r.detail}」</p> : null}
                  <p className="adm-meta">
                    举报人 {r.reporter} · {r.createdAt}
                    {r.targetType === "video" ? (
                      <>
                        {" · "}
                        <Link href={`/watch/${r.targetId}`} target="_blank">
                          看这条片 ↗
                        </Link>
                      </>
                    ) : null}
                  </p>
                </div>
                <div className="adm-actions">
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={busy !== null}
                    onClick={() => void act("report", r.id, "remove")}
                  >
                    {busy === `report:${r.id}:remove` ? "处理…" : "下架内容"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={busy !== null}
                    onClick={() => void act("report", r.id, "ignore")}
                  >
                    不违规，记录
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="adm-sec">
        <div className="adm-sec-head">
          <h2>最近交的作品</h2>
          <span className="adm-count">最多 16 条</span>
        </div>
        <div className="adm-list">
          {videos.map((v) => (
            <div className="adm-item" key={v.id}>
              <div className="adm-main">
                <div className="adm-line">
                  <b className="adm-title">{v.title}</b>
                  <span className={`adm-flag ${v.visibility === "public" ? "on" : ""}`}>
                    {v.visibility === "public" ? "公开" : v.visibility === "unlisted" ? "仅链接" : "已下架"}
                  </span>
                  <span className="adm-flag">{STATUS_LABEL[v.status] ?? v.status}</span>
                </div>
                <p className="adm-meta">
                  {v.author} · {v.createdAt} ·{" "}
                  <Link href={`/watch/${v.id}`} target="_blank">
                    打开 ↗
                  </Link>
                </p>
              </div>
              <div className="adm-actions">
                {v.visibility === "public" ? (
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={busy !== null}
                    onClick={() => void act("video", v.id, "remove")}
                  >
                    下架
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={busy !== null}
                    onClick={() => void act("video", v.id, "restore")}
                  >
                    恢复公开
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="adm-sec">
        <div className="adm-sec-head">
          <h2>最近动作</h2>
          <span className="adm-count">audit_logs 最近 10 条</span>
        </div>
        {audits.length === 0 ? (
          <p className="adm-empty">还没有处置记录。</p>
        ) : (
          <div className="adm-audits">
            {audits.map((a) => (
              <div className="adm-audit" key={a.id}>
                <span className="adm-audit-act">{ACTION_LABEL[a.action] ?? a.action}</span>
                <span className="adm-audit-id">{a.targetId.slice(0, 8)}…</span>
                <span className="adm-audit-who">{a.actor}</span>
                <span className="adm-audit-time">{a.createdAt}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
