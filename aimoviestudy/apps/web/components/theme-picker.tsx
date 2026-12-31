"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { SKINS, resolveSkin } from "@/lib/skins";

type Msg = { tone: "ok" | "err"; text: string } | null;

/**
 * 外观皮肤：整站换色（背景、卡片、文字、主色），不是换头像。
 * 头像那 6 款在 AvatarPicker 里，两者别混：这里改的是 html[data-skin]。
 */
export function ThemePicker({ current }: { current: string | null }) {
  const router = useRouter();
  const [active, setActive] = useState(() => resolveSkin(current));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);

  async function pick(code: string) {
    if (busy || code === active) return;
    setBusy(true);
    setMsg(null);
    // 先在本地打上 data-skin，手感是「立刻变色」，再落库；失败回滚
    const html = document.documentElement;
    const prev = html.dataset.skin ?? active;
    html.dataset.skin = code;
    setActive(code);
    try {
      const res = await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ skin: code }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error ?? "换不了皮肤，等一下再试");
      const name = SKINS.find((s) => s.code === code)?.name ?? code;
      setMsg({ tone: "ok", text: `整站换成「${name}」了` });
      router.refresh();
    } catch (err) {
      html.dataset.skin = prev;
      setActive(prev);
      setMsg({ tone: "err", text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="theme-picker">
      <div className="theme-grid">
        {SKINS.map((s) => {
          const on = s.code === active;
          const [bg, card, ink, accent] = s.swatch;
          return (
            <button
              key={s.code}
              type="button"
              className={`theme-tile${on ? " on" : ""}`}
              onClick={() => void pick(s.code)}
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
      <p className="theme-note">
        换的是整站配色：底色、卡片、文字、主色一起变。头像皮肤在下面「头像」里单独换。
      </p>
      {msg ? <p className={`me-msg ${msg.tone}`}>{msg.text}</p> : null}
    </div>
  );
}
