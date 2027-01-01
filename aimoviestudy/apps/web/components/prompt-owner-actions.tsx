"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { PromptView } from "@/components/prompt-card";

/**
 * 作者自己的操作台（v90）：「改」与「撤下」。
 *
 * 两条取舍写在这里，免得以后又被人改回去：
 *  1. 不用 window.confirm —— 手机上的 confirm 会被部分浏览器拦掉，弹不出来就等于误删。
 *     撤下做两步点按：先变红问一句，再点才真发请求，5 秒不点自动收起。
 *  2. 撤下的结果分两种，前端要说清是哪种：真删（没作品挂着）／只从墙上撤下（有作品挂着，记录留着）。
 *     服务端返回 unlisted + samples，这里照着念，别自己猜。
 */
export function PromptOwnerActions({ p }: { p: PromptView }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(p.title);
  const [body, setBody] = useState(p.body);
  const [vis, setVis] = useState<"public" | "private">(p.visibility === "private" ? "private" : "public");
  const [saving, setSaving] = useState(false);
  const [asking, setAsking] = useState(false);
  const [retiring, setRetiring] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    if (saving) return;
    setSaving(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await fetch(`/api/prompts/${p.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: title.trim(), body: body.trim(), visibility: vis }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setErr(data.error ?? "没改成，稍后再试");
        return;
      }
      setMsg(vis === "private" ? "改好了，现在只有你自己看得见" : "改好了");
      router.refresh();
    } catch {
      setErr("网络不太好，再点一次保存");
    } finally {
      setSaving(false);
    }
  }

  async function retire() {
    if (retiring) return;
    setRetiring(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await fetch(`/api/prompts/${p.id}`, { method: "DELETE" });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        unlisted?: boolean;
        samples?: number;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setErr(data.error ?? "没撤下来，稍后再试");
        return;
      }
      if (data.unlisted) {
        // 有作品挂着它 —— 只从墙上撤下，别把别人的样片记录一起抹掉
        setMsg(`已经从墙上撤下了。还有 ${data.samples ?? 0} 条作品挂着这套写法，记录留着，别人看不到这份套餐了。`);
        setAsking(false);
        router.refresh();
      } else {
        setMsg("撤下了，这份套餐已删除");
        router.push("/prompts");
      }
    } catch {
      setErr("网络不太好，再点一次");
    } finally {
      setRetiring(false);
    }
  }

  return (
    <div className="pm-owner">
      <div className="pm-owner-bar">
        <span className="pm-owner-lab">这是你写的</span>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen((v) => !v)}>
          {open ? "收起编辑" : "改一下"}
        </button>
        <button
          type="button"
          className={`btn btn-ghost btn-sm${asking ? " is-danger" : ""}`}
          onClick={() => {
            if (!asking) {
              setAsking(true);
              // 5 秒没点第二次就收回，避免一个红按钮长期挂着等人误触
              window.setTimeout(() => setAsking(false), 5000);
              return;
            }
            void retire();
          }}
          disabled={retiring}
        >
          {retiring ? "正在撤下…" : asking ? "确定撤下？再点一次" : "撤下这份套餐"}
        </button>
      </div>

      {open ? (
        <div className="pm-edit">
          <label>
            <span>标题</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={60} />
          </label>
          <label>
            <span>提示词全文</span>
            <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={10} maxLength={6000} />
          </label>
          <label>
            <span>谁能看</span>
            <select value={vis} onChange={(e) => setVis(e.target.value as "public" | "private")}>
              <option value="public">公开 —— 挂在墙上，别人能套用</option>
              <option value="private">私密 —— 只有我自己看得见</option>
            </select>
          </label>
          <div className="pm-edit-foot">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void save()} disabled={saving}>
              {saving ? "正在保存…" : "保存"}
            </button>
            <span className="muted" style={{ fontSize: 12 }}>
              改完不影响已经套用过的人手里那份。
            </span>
          </div>
        </div>
      ) : null}

      {msg ? <span className="pm-msg">{msg}</span> : null}
      {err ? <span className="pm-msg is-err">{err}</span> : null}
    </div>
  );
}
