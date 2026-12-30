"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

type Mode = "login" | "register";

export default function LoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [nickname, setNickname] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch(`/api/auth/${mode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, nickname }),
      });
      const data = (await res.json()) as { ok: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setError(data.error ?? "操作失败");
        return;
      }
      router.replace("/");
      router.refresh();
    } catch {
      setError("网络错误，稍后再试");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="page">
      <div className="crumb">
        <a href="/">首页</a>
        <span>/</span>
        <span>{mode === "login" ? "登录" : "注册"}</span>
      </div>

      <h1 style={{ fontFamily: "var(--serif)", fontSize: "clamp(26px,5.4vw,34px)", lineHeight: 1.3, margin: "0 0 10px" }}>
        {mode === "login" ? "回来继续拍。" : "先给自己留个名。"}
      </h1>
      <p className="muted" style={{ lineHeight: 1.8 }}>
        {mode === "login"
          ? "邮箱 + 密码，30 天内免登录。"
          : "M1 阶段先做邮箱注册；微信登录等资质到位再接，不用手机号。"}
      </p>

      <form onSubmit={submit} className="card" style={{ marginTop: 18, padding: 20, display: "grid", gap: 14 }}>
        <div className="field">
          <label htmlFor="email">邮箱</label>
          <input
            id="email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            autoComplete="email"
            placeholder="you@example.com"
          />
        </div>

        {mode === "register" ? (
          <div className="field">
            <label htmlFor="nickname">昵称（可留空，默认取邮箱前缀）</label>
            <input
              id="nickname"
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              maxLength={20}
              placeholder="会被别人看到的署名"
            />
          </div>
        ) : null}

        <div className="field" style={{ marginBottom: 0 }}>
          <label htmlFor="password">密码（至少 8 位）</label>
          <input
            id="password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={8}
            autoComplete={mode === "login" ? "current-password" : "new-password"}
          />
        </div>

        {error ? <p className="error">{error}</p> : null}

        <div className="sheet-actions" style={{ marginTop: 4 }}>
          <button className="btn btn-primary" disabled={loading} type="submit">
            {loading ? "处理中…" : mode === "login" ? "登录" : "注册并登录"}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              setMode(mode === "login" ? "register" : "login");
              setError(null);
            }}
          >
            {mode === "login" ? "还没有账号？去注册" : "已有账号？去登录"}
          </button>
        </div>
      </form>

      <div className="sheet-hint" style={{ textAlign: "left", marginTop: 16 }}>
        注册即表示同意社区公约：作品需自行声明 AI 生成；搬运、擦边、政治敏感内容会被下架。
      </div>
    </div>
  );
}
