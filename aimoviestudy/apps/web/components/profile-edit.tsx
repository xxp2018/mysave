"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

type Msg = { tone: "ok" | "err"; text: string } | null;

/** 「我的」页里的两块编辑：昵称 + 一句简介 / 改密码 */
export function ProfileEdit({ nickname, bio }: { nickname: string; bio: string }) {
  const router = useRouter();

  const [nk, setNk] = useState(nickname);
  const [bd, setBd] = useState(bio);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileMsg, setProfileMsg] = useState<Msg>(null);

  const [cur, setCur] = useState("");
  const [nw, setNw] = useState("");
  const [cf, setCf] = useState("");
  const [savingPwd, setSavingPwd] = useState(false);
  const [pwdMsg, setPwdMsg] = useState<Msg>(null);

  async function patch(body: Record<string, unknown>) {
    const res = await fetch("/api/auth/me", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok || !data.ok) throw new Error(data.error ?? "改不了，等一下再试");
    return data;
  }

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    setProfileMsg(null);
    setSavingProfile(true);
    try {
      await patch({ nickname: nk, bio: bd });
      setProfileMsg({ tone: "ok", text: "已保存，页面上的名字跟着变了" });
      router.refresh();
    } catch (err) {
      setProfileMsg({ tone: "err", text: (err as Error).message });
    } finally {
      setSavingProfile(false);
    }
  }

  async function savePassword(e: React.FormEvent) {
    e.preventDefault();
    setPwdMsg(null);
    if (nw !== cf) {
      setPwdMsg({ tone: "err", text: "两次新密码不一致" });
      return;
    }
    setSavingPwd(true);
    try {
      await patch({ currentPassword: cur, newPassword: nw });
      setCur("");
      setNw("");
      setCf("");
      setPwdMsg({ tone: "ok", text: "密码已换，下次用新密码登录" });
    } catch (err) {
      setPwdMsg({ tone: "err", text: (err as Error).message });
    } finally {
      setSavingPwd(false);
    }
  }

  return (
    <div className="me-edit">
      <form onSubmit={saveProfile} className="me-form">
        <h3 className="me-form-title">改昵称与简介</h3>
        <div className="field">
          <label htmlFor="me-nickname">昵称</label>
          <input
            id="me-nickname"
            value={nk}
            maxLength={20}
            onChange={(e) => setNk(e.target.value)}
            placeholder="别人在片子和互评里看到的名字"
            autoComplete="off"
          />
        </div>
        <div className="field">
          <label htmlFor="me-bio">一句简介</label>
          <input
            id="me-bio"
            value={bd}
            maxLength={120}
            onChange={(e) => setBd(e.target.value)}
            placeholder="你现在在练什么，比如「在练轴线」"
            autoComplete="off"
          />
        </div>
        <div className="me-form-foot">
          <button type="submit" className="btn btn-primary btn-sm" disabled={savingProfile}>
            {savingProfile ? "保存…" : "保存资料"}
          </button>
          <span className="me-count">
            {nk.length}/20 · {bd.length}/120
          </span>
        </div>
        {profileMsg ? <p className={`me-msg ${profileMsg.tone}`}>{profileMsg.text}</p> : null}
      </form>

      <form onSubmit={savePassword} className="me-form">
        <h3 className="me-form-title">改密码</h3>
        <div className="field">
          <label htmlFor="me-cur">当前密码</label>
          <input
            id="me-cur"
            type="password"
            value={cur}
            onChange={(e) => setCur(e.target.value)}
            autoComplete="current-password"
          />
        </div>
        <div className="field">
          <label htmlFor="me-nw">新密码（至少 8 位）</label>
          <input
            id="me-nw"
            type="password"
            value={nw}
            onChange={(e) => setNw(e.target.value)}
            autoComplete="new-password"
          />
        </div>
        <div className="field">
          <label htmlFor="me-cf">再输一次新密码</label>
          <input
            id="me-cf"
            type="password"
            value={cf}
            onChange={(e) => setCf(e.target.value)}
            autoComplete="new-password"
          />
        </div>
        <div className="me-form-foot">
          <button type="submit" className="btn btn-ghost btn-sm" disabled={savingPwd}>
            {savingPwd ? "换…" : "换密码"}
          </button>
          <span className="me-count">换完不用重新登录</span>
        </div>
        {pwdMsg ? <p className={`me-msg ${pwdMsg.tone}`}>{pwdMsg.text}</p> : null}
      </form>
    </div>
  );
}
