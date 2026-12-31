"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { SKINS, resolveSkin } from "@/lib/skins";

/**
 * 会员页的皮肤墙：6 套皮肤横滑预览，点一下就地换色（不用跳去「我的」）。
 *
 * 和 theme-picker 的区别：那边是设置面板（含纹理、版式），这边是「卖点展示」——
 * 大图、能滑动、点免费的直接生效，点会员的（在支付没接、又不是会员/管理员时）
 * 只给一句实话，不假装能买。
 */
export function SkinWall({
  current,
  canUsePro,
}: {
  current: string | null;
  canUsePro: boolean;
}) {
  const router = useRouter();
  const [active, setActive] = useState(() => resolveSkin(current));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);

  // 进来时把「在用」那张滚到眼前：6 套横滑，默认停在第 1 张会让人以为自己用的是夜场放映
  useEffect(() => {
    const track = trackRef.current;
    const card = track?.querySelector<HTMLElement>(".skinwall-card.on");
    if (!track || !card) return;
    track.scrollLeft = Math.max(0, card.offsetLeft - track.offsetLeft - 8);
  }, []);

  async function pick(code: string) {
    const skin = SKINS.find((s) => s.code === code);
    if (!skin || busy || code === active) return;
    if (skin.tier === "pro" && !canUsePro) {
      setMsg("「" + skin.name + "」是会员皮肤，支付还没接通 —— 现在能用的只有免费那 3 套。");
      return;
    }
    const html = document.documentElement;
    const prev = html.dataset.skin ?? active;
    setBusy(true);
    setMsg(null);
    html.dataset.skin = code;
    setActive(code);
    try {
      const res = await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ skin: code }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error ?? "没换成功，等一下再试");
      setMsg("整站换成「" + skin.name + "」了，去首页看看效果。");
      router.refresh();
    } catch (err) {
      html.dataset.skin = prev;
      setActive(prev);
      setMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="skinwall">
      <div className="skinwall-track" ref={trackRef}>
        {SKINS.map((s) => {
          const on = s.code === active;
          const locked = s.tier === "pro" && !canUsePro;
          const [bg, card, ink, accent] = s.swatch;
          return (
            <button
              key={s.code}
              type="button"
              className={"skinwall-card" + (on ? " on" : "") + (locked ? " locked" : "")}
              style={{ background: bg, color: ink }}
              onClick={() => void pick(s.code)}
              disabled={busy}
              aria-pressed={on}
            >
              <span className="skinwall-shot" aria-hidden>
                <span className="skinwall-window" style={{ background: card }}>
                  <span className="skinwall-bar" style={{ background: accent }} />
                  <span className="skinwall-line" style={{ background: ink }} />
                  <span className="skinwall-line short" style={{ background: ink }} />
                  <span className="skinwall-line tiny" style={{ background: accent }} />
                </span>
              </span>
              <span className="skinwall-foot">
                <b>{s.name}</b>
                {on ? <i className="skinwall-tag on">在用</i> : null}
                {s.tier === "pro" ? <i className="skinwall-tag">会员</i> : null}
                {!on && s.tier === "free" ? <i className="skinwall-tag free">免费</i> : null}
              </span>
              <span className="skinwall-pitch" style={{ opacity: 0.72 }}>
                {s.pitch}
              </span>
            </button>
          );
        })}
      </div>
      <p className="skinwall-note">
        横着划能看完 6 套。点免费的直接就换；会员 3 套（黑白 / 雨夜霓虹 / 报纸）等支付接通，
        想先把外观调细一点可以去
        <a href="/me">「我的 → 外观」</a>，那边还有背景纹理和作品页封面版式 8 种。
      </p>
      {msg ? <p className="skinwall-msg">{msg}</p> : null}
    </div>
  );
}
