"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

type Msg = { tone: "ok" | "err"; text: string } | null;

/**
 * 自助注销：默认收起，展开后要输密码 + 手打「注销」两个字才允许提交。
 * 两次确认是故意的——注销不可逆，误点代价太大。
 */
export function DeleteAccount({ email }: { email: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [word, setWord] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);

  const canSubmit = password.length > 0 && word.trim() === "注销" && !busy;

  async function submit() {
    if (!canSubmit) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/auth/delete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error ?? "注销失败，等一下再试");
      router.replace("/");
      router.refresh();
    } catch (err) {
      setMsg({ tone: "err", text: (err as Error).message });
      setBusy(false);
    }
  }

  return (
    <div className="delbox">
      <button type="button" className="del-toggle" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        {open ? "收起注销" : "注销账号"}
      </button>

      {open ? (
        <div className="delpanel">
          <p className="del-lead">
            注销后不可恢复：昵称、简介、头像会被清空，邮箱 {email} 不能再登录，你的作品会转为不公开。评论与互评记录会保留但显示为「已注销用户」。
          </p>
          <label className="delfield">
            <span>输入密码确认</span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="当前密码"
              autoComplete="current-password"
            />
          </label>
          <label className="delfield">
            <span>
              手打「注销」两个字 <b>{word.trim() === "注销" ? "✓" : ""}</b>
            </span>
            <input value={word} onChange={(e) => setWord(e.target.value)} placeholder="注销" />
          </label>
          <div className="delrow">
            <button type="button" className="btn btn-danger btn-sm" onClick={() => void submit()} disabled={!canSubmit}>
              {busy ? "处理中…" : "确认注销"}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)} disabled={busy}>
              先不注销
            </button>
          </div>
          {msg ? <p className={`me-msg ${msg.tone}`}>{msg.text}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
