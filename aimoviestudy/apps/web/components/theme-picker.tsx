"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { SKINS, resolveSkin } from "@/lib/skins";
import { COVER_LAYOUTS, resolveCoverLayout } from "@/lib/cover-layouts";
import { TEXTURES, resolveTexture } from "@/lib/skins";

type Msg = { tone: "ok" | "err"; text: string } | null;

/**
 * 外观：整站换色（背景、卡片、文字、主色）+ 作品页封面版式。
 * 头像那 6 款在 AvatarPicker 里，两者别混：这里改的是 html[data-skin]。
 *
 * 会员皮肤（mono/neon/news）：paywall 还没接，非会员点了是「去会员页」而不是报错；
 * 会员本人与管理员（开发/内测）可以直接换，服务端也有同样的拦截。
 */
export function ThemePicker({
  current,
  coverLayout,
  bgTexture,
  canUsePro,
}: {
  current: string | null;
  coverLayout: string | null;
  bgTexture: string | null;
  canUsePro: boolean;
}) {
  const router = useRouter();
  const [active, setActive] = useState(() => resolveSkin(current));
  const [layout, setLayout] = useState(() => resolveCoverLayout(coverLayout));
  const [texture, setTexture] = useState(() => resolveTexture(bgTexture));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);

  async function save(patch: Record<string, string>, optimistic: () => void, rollback: () => void) {
    setBusy(true);
    setMsg(null);
    optimistic();
    try {
      const res = await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error ?? "没存上，等一下再试");
      router.refresh();
      return true;
    } catch (err) {
      rollback();
      setMsg({ tone: "err", text: (err as Error).message });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function pickSkin(code: string) {
    if (busy || code === active) return;
    const skin = SKINS.find((s) => s.code === code);
    if (!skin) return;
    if (skin.tier === "pro" && !canUsePro) {
      setMsg({ tone: "err", text: "「" + skin.name + "」是会员皮肤，支付还没接，先看看会员页" });
      router.push("/pro");
      return;
    }
    const html = document.documentElement;
    const prev = html.dataset.skin ?? active;
    const okNow = await save(
      { skin: code },
      () => {
        html.dataset.skin = code;
        setActive(code);
      },
      () => {
        html.dataset.skin = prev;
        setActive(prev);
      },
    );
    if (okNow) setMsg({ tone: "ok", text: "整站换成「" + skin.name + "」了" });
  }

  async function pickLayout(code: string) {
    if (busy || code === layout) return;
    const next = COVER_LAYOUTS.find((c) => c.code === code);
    if (!next) return;
    const prev = layout;
    const okNow = await save({ coverLayout: code }, () => setLayout(code), () => setLayout(prev));
    if (okNow) setMsg({ tone: "ok", text: "作品页封面换成「" + next.name + "」了" });
  }

  async function pickTexture(code: string) {
    if (busy || code === texture) return;
    const next = TEXTURES.find((t) => t.code === code);
    if (!next) return;
    const prev = texture;
    const html = document.documentElement;
    const okNow = await save(
      { bgTexture: code },
      () => {
        html.dataset.texture = code;
        setTexture(code);
      },
      () => {
        html.dataset.texture = prev;
        setTexture(prev);
      },
    );
    if (okNow) setMsg({ tone: "ok", text: "背景纹理换成「" + next.name + "」了" });
  }
  const free = SKINS.filter((s) => s.tier !== "pro");
  const pro = SKINS.filter((s) => s.tier === "pro");

  return (
    <div className="theme-picker">
      <h3 className="theme-group">整站配色 · 免费</h3>
      <div className="theme-grid">
        {free.map((s) => {
          const on = s.code === active;
          const [bg, card, ink, accent] = s.swatch;
          return (
            <button
              key={s.code}
              type="button"
              className={"theme-tile" + (on ? " on" : "")}
              onClick={() => void pickSkin(s.code)}
              disabled={busy}
              aria-pressed={on}
            >
              <span className="theme-shot" style={{ background: bg }} aria-hidden>
                <span className="theme-shot-card" style={{ background: card }}>
                  <span className="theme-shot-line" style={{ background: ink }} />
                  <span className="theme-shot-line short" style={{ background: ink }} />
                  <span className="theme-shot-dot" style={{ background: accent }} />
                </span>
              </span>
              <span className="theme-meta">
                <b>
                  {s.name}
                  {on ? <i className="theme-on-tag">在用</i> : null}
                </b>
                <em>{s.pitch}</em>
              </span>
            </button>
          );
        })}
      </div>

      <h3 className="theme-group">
        会员皮肤 {canUsePro ? "· 已解锁" : "· 3 套"}
      </h3>
      <div className="theme-grid">
        {pro.map((s) => {
          const on = s.code === active;
          const locked = !canUsePro;
          const [bg, card, ink, accent] = s.swatch;
          return (
            <button
              key={s.code}
              type="button"
              className={"theme-tile" + (on ? " on" : "") + (locked ? " locked" : "")}
              onClick={() => void pickSkin(s.code)}
              disabled={busy}
              aria-pressed={on}
            >
              <span className="theme-shot" style={{ background: bg }} aria-hidden>
                <span className="theme-shot-card" style={{ background: card }}>
                  <span className="theme-shot-line" style={{ background: ink }} />
                  <span className="theme-shot-line short" style={{ background: ink }} />
                  <span className="theme-shot-dot" style={{ background: accent }} />
                </span>
                {locked ? <span className="theme-lock">会员</span> : null}
              </span>
              <span className="theme-meta">
                <b>
                  {s.name}
                  {on ? <i className="theme-on-tag">在用</i> : null}
                </b>
                <em>{s.pitch}</em>
              </span>
            </button>
          );
        })}
      </div>

      <p className="theme-note">
        换的是整站配色：底色、卡片、文字、主色一起变。头像皮肤在下面「头像」里单独换。
        {canUsePro ? null : "会员皮肤要等支付接通，现在先免费那 3 套。"}
      </p>

      <h3 className="theme-group">背景纹理 · 可单独挑</h3>
      <div className="theme-grid">
        {TEXTURES.map((t) => {
          const on = t.code === texture;
          return (
            <button
              key={t.code}
              type="button"
              className={"theme-tile tex-tile" + (on ? " on" : "")}
              onClick={() => void pickTexture(t.code)}
              disabled={busy}
              aria-pressed={on}
            >
              <span className="theme-shot" aria-hidden>
                <span
                  className="tex-layer"
                  style={{
                    backgroundImage: t.vars?.["--texture"] ?? "none",
                    backgroundSize: t.vars?.["--texture-size"] ?? "auto",
                    opacity: t.vars?.["--texture-opacity"] ?? "0",
                  }}
                />
              </span>
              <span className="theme-meta">
                <b>
                  {t.name}
                  {on ? <i className="theme-on-tag">在用</i> : null}
                </b>
                <em>{t.pitch}</em>
              </span>
            </button>
          );
        })}
      </div>
      <p className="theme-note">
        纹理是盖在整站背景上的一层质感，跟皮肤分开挑：「跟随皮肤」用手感最配的那层，也可以直接关掉。
      </p>
      <h3 className="theme-group">作品页封面版式 · 8 种</h3>
      <div className="layout-grid">
        {COVER_LAYOUTS.map((c) => {
          const on = c.code === layout;
          return (
            <button
              key={c.code}
              type="button"
              className={"layout-tile" + (on ? " on" : "")}
              onClick={() => void pickLayout(c.code)}
              disabled={busy}
              aria-pressed={on}
            >
              <span className={"layout-shot lshot-" + c.preview} aria-hidden>
                <span className="ls-line" />
                <span className="ls-line short" />
                <span className="ls-dot" />
              </span>
              <span className="layout-meta">
                <b>
                  {c.name}
                  {on ? <i className="theme-on-tag">在用</i> : null}
                </b>
                <em>{c.pitch}</em>
              </span>
            </button>
          );
        })}
      </div>
      <p className="theme-note">
        版式只改你作品详情页顶部的标题区（字号、对齐、题签、编号、竖排…），不动视频本身。
        别人打开你的片子看到的就是这个版式。
      </p>

      {msg ? <p className={"me-msg " + msg.tone}>{msg.text}</p> : null}
    </div>
  );
}
