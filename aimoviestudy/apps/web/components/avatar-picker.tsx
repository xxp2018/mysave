"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { AVATAR_PREFIX, AVATAR_SKINS, resolveAvatar } from "@/lib/avatar-presets";

type Msg = { tone: "ok" | "err"; text: string } | null;

/** 头像：6 款免费皮肤任选 + 上传自己的图（1MB 以内）；会员皮肤先展示不可选 */
export function AvatarPicker({ avatarUrl, nickname, isPro }: { avatarUrl: string | null; nickname: string; isPro: boolean }) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [current, setCurrent] = useState(avatarUrl ?? "");
  const { kind, skin: activeSkin } = resolveAvatar(current);

  // 免费和会员分成两排：手机上 10 颗挤成两行会把「会员」角标压到第一排左下角，读不清
  const freeSkins = AVATAR_SKINS.filter((s) => !s.pro);
  const proSkins = AVATAR_SKINS.filter((s) => s.pro);

  const renderSkin = (s: (typeof AVATAR_SKINS)[number]) => {
    const selected = kind === "preset" && activeSkin.key === s.key;
    const locked = s.pro && !isPro;
    return (
      <button
        key={s.key}
        type="button"
        className={`ava-skin${selected ? " on" : ""}${locked ? " locked" : ""}`}
        onClick={() => void pick(s.key)}
        disabled={busy}
        title={locked ? "会员皮肤" : s.label}
      >
        <span
          className="ava-skin-dot"
          style={{ background: s.bg, color: s.darkGlyph ? "rgba(20,20,22,0.82)" : "#fff" }}
          aria-hidden
        >
          {nickname.slice(0, 1)}
        </span>
        <span className="ava-skin-name">{s.label}</span>
        {locked ? <span className="ava-skin-lock">会员</span> : null}
      </button>
    );
  };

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

  async function pick(key: string) {
    if (busy) return;
    const skin = AVATAR_SKINS.find((s) => s.key === key);
    if (!skin) return;
    if (skin.pro && !isPro) {
      setMsg({ tone: "err", text: "会员皮肤：支付还没接，先看下权益" });
      router.push("/pro");
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      await patch({ avatar: `${AVATAR_PREFIX}${key}` });
      setCurrent(`${AVATAR_PREFIX}${key}`);
      setMsg({ tone: "ok", text: `换成「${skin.label}」了` });
      router.refresh();
    } catch (err) {
      setMsg({ tone: "err", text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function upload(file: File) {
    setBusy(true);
    setMsg(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/auth/avatar", { method: "POST", body: fd });
      const data = (await res.json()) as { ok?: boolean; error?: string; avatarUrl?: string };
      if (!res.ok || !data.ok) throw new Error(data.error ?? "传不上去，等一下再试");
      setCurrent(data.avatarUrl ?? "");
      setMsg({ tone: "ok", text: "换上新头像了" });
      router.refresh();
    } catch (err) {
      setMsg({ tone: "err", text: (err as Error).message });
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function reset() {
    if (busy) return;
    setBusy(true);
    setMsg(null);
    try {
      await patch({ avatar: "" });
      setCurrent("");
      setMsg({ tone: "ok", text: "恢复默认头像" });
      router.refresh();
    } catch (err) {
      setMsg({ tone: "err", text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ava-picker">
      <div className="ava-preview">
        {kind === "upload" && current ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img className="ava ava-img" src={current} alt={nickname} style={{ width: 64, height: 64 }} />
        ) : (
          <span
            className="ava"
            style={{
              width: 64,
              height: 64,
              fontSize: 27,
              background: activeSkin.bg,
              color: activeSkin.darkGlyph ? "rgba(20,20,22,0.82)" : "#fff",
            }}
            aria-hidden
          >
            {nickname.slice(0, 1)}
          </span>
        )}
        <div className="ava-preview-note">
          <b>头像</b>
          <span>6 款免费皮肤随便换，也可以上传自己的图（1MB 以内）。</span>
        </div>
      </div>

      <div className="ava-skins">
        {freeSkins.map(renderSkin)}
      </div>

      {proSkins.length ? (
        <div className="ava-skins ava-skins-pro">
          <span className="ava-pro-label">会员皮肤 · 支付没接，先看权益</span>
          {proSkins.map(renderSkin)}
        </div>
      ) : null}

      <div className="ava-actions">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => fileRef.current?.click()} disabled={busy}>
          {busy ? "处理…" : "上传自己的图"}
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void reset()} disabled={busy}>
          恢复默认
        </button>
        <span className="me-count">PNG / JPEG / WebP</span>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void upload(f);
          }}
        />
      </div>

      {msg ? <p className={`me-msg ${msg.tone}`}>{msg.text}</p> : null}
    </div>
  );
}
