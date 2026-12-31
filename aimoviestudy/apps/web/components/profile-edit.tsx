"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { TAG_DIMS, optionsOfDim, tagLabel } from "@/content/tag-dict";
import { LINK_KIND_OPTIONS, type LinkKind } from "@/lib/profile-links";

type Msg = { tone: "ok" | "err"; text: string } | null;

const GOOD_AT_MAX = 4;

type LinkDraft = { kind: LinkKind; url: string };

/** 「我的」页里的三块编辑：昵称 + 简介 + 擅长风格 + 外链 / 背景图 / 改密码 */
export function ProfileEdit({
  nickname,
  bio,
  goodAt,
  coverUrl,
  coverCrop,
  links,
}: {
  nickname: string;
  bio: string;
  goodAt: string;
  coverUrl: string | null;
  coverCrop: string;
  links: { kind: string; url: string }[];
}) {
  const router = useRouter();

  const [nk, setNk] = useState(nickname);
  const [bd, setBd] = useState(bio);
  const [tags, setTags] = useState<string[]>(
    goodAt
      .split(",")
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean),
  );
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileMsg, setProfileMsg] = useState<Msg>(null);

  // 外链固定两个槽位：空槽位提交时过滤掉，用户不用学「加一条」这种操作
  const [linkSlots, setLinkSlots] = useState<LinkDraft[]>(() => {
    const filled = links.filter((l) => l.url && l.kind).map((l) => ({ kind: l.kind as LinkKind, url: l.url }));
    const slots = [...filled];
    while (slots.length < 2) slots.push({ kind: slots.length === 0 ? "site" : "xhs", url: "" });
    return slots.slice(0, 2);
  });

  function setSlot(i: number, patch: Partial<LinkDraft>) {
    setLinkSlots((prev) => prev.map((s, idx) => (idx === i ? { ...s, ...patch } : s)));
  }

  const [cover, setCover] = useState<string | null>(coverUrl);
  const [crop, setCrop] = useState(coverCrop || "center");
  const [coverBusy, setCoverBusy] = useState(false);
  const [coverMsg, setCoverMsg] = useState<Msg>(null);
  const coverInput = useRef<HTMLInputElement | null>(null);

  /** 三种取景位置：手机竖屏会把两侧裁掉，先选好哪一段是主体 */
  async function saveCrop(next: string) {
    const prev = crop;
    setCrop(next);
    setCoverMsg(null);
    try {
      await patch({ coverCrop: next });
      setCoverMsg({ tone: "ok", text: "取景位置已保存，刷新就能看到" });
      router.refresh();
    } catch (err) {
      setCrop(prev);
      setCoverMsg({ tone: "err", text: (err as Error).message });
    }
  }

  const [cur, setCur] = useState("");
  const [nw, setNw] = useState("");
  const [cf, setCf] = useState("");
  const [savingPwd, setSavingPwd] = useState(false);
  const [pwdMsg, setPwdMsg] = useState<Msg>(null);

  function toggleTag(code: string) {
    setTags((prev) => {
      if (prev.includes(code)) return prev.filter((c) => c !== code);
      if (prev.length >= GOOD_AT_MAX) return prev;
      return [...prev, code];
    });
  }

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
      await patch({
        nickname: nk,
        bio: bd,
        goodAt: tags,
        links: linkSlots.filter((s) => s.url.trim()).map((s) => ({ kind: s.kind, url: s.url.trim() })),
      });
      setProfileMsg({ tone: "ok", text: "已保存，主页上的名字、擅长风格和外链跟着变了" });
      router.refresh();
    } catch (err) {
      setProfileMsg({ tone: "err", text: (err as Error).message });
    } finally {
      setSavingProfile(false);
    }
  }

  async function uploadCover(file: File) {
    setCoverMsg(null);
    setCoverBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/auth/cover", { method: "POST", body: fd });
      const data = (await res.json()) as { ok?: boolean; coverUrl?: string; error?: string };
      if (!res.ok || !data.ok || !data.coverUrl) throw new Error(data.error ?? "传不上去");
      setCover(data.coverUrl);
      setCoverMsg({ tone: "ok", text: "背景图已换上（横向图效果最好）" });
      router.refresh();
    } catch (err) {
      setCoverMsg({ tone: "err", text: (err as Error).message });
    } finally {
      setCoverBusy(false);
    }
  }

  async function clearCover() {
    setCoverMsg(null);
    setCoverBusy(true);
    try {
      const res = await fetch("/api/auth/cover", { method: "DELETE" });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error ?? "撤不掉");
      setCover(null);
      setCoverMsg({ tone: "ok", text: "已撤掉，主页回到默认渐变" });
      router.refresh();
    } catch (err) {
      setCoverMsg({ tone: "err", text: (err as Error).message });
    } finally {
      setCoverBusy(false);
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
        <h3 className="me-form-title">改昵称、简介与擅长风格</h3>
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

        <div className="field">
          <label>擅长风格（选 2–4 个，别人一眼知道你拍什么路数）</label>
          <div className="goodat">
            {TAG_DIMS.map((d) => (
              <div className="goodat-row" key={d.dim}>
                <span className="goodat-dim">
                  {d.dim} · {d.label}
                </span>
                <div className="chiprow">
                  {optionsOfDim(d.dim).map((o) => {
                    const on = tags.includes(o.code);
                    const full = !on && tags.length >= GOOD_AT_MAX;
                    return (
                      <button
                        key={o.code}
                        type="button"
                        className={`chip${on ? " on" : ""}${full ? " dim" : ""}`}
                        onClick={() => toggleTag(o.code)}
                        title={o.note}
                        aria-pressed={on}
                      >
                        {o.code} {o.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
          <span className="muted" style={{ fontSize: "var(--text-xs)" }}>
            已选 {tags.length}/{GOOD_AT_MAX}
            {tags.length ? `：${tags.map(tagLabel).join("、")}` : "（还没选）"}
          </span>
        </div>

        <div className="field">
          <label>外链（最多 2 条，主页上显示成可点的签）</label>
          <div className="links-edit">
            {linkSlots.map((slot, i) => (
              <div className="link-row" key={i}>
                <select
                  value={slot.kind}
                  onChange={(e) => setSlot(i, { kind: e.target.value as LinkKind })}
                  aria-label={`第 ${i + 1} 条外链的去处`}
                >
                  {LINK_KIND_OPTIONS.map((o) => (
                    <option key={o.kind} value={o.kind}>
                      {o.label}
                    </option>
                  ))}
                </select>
                <input
                  value={slot.url}
                  onChange={(e) => setSlot(i, { url: e.target.value })}
                  placeholder="https://…（不填就不显示）"
                  inputMode="url"
                  autoComplete="off"
                  aria-label={`第 ${i + 1} 条外链地址`}
                />
              </div>
            ))}
          </div>
          <span className="muted" style={{ fontSize: "var(--text-xs)" }}>
            只收 http(s) 地址；填了但地址不完整会存不上，不会静默丢掉。
          </span>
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

      <div className="me-form">
        <h3 className="me-form-title">主页背景图</h3>
        <div className="cover-edit">
          <div className="cover-prev" style={cover ? { backgroundImage: `url(${cover})` } : undefined}>
            {cover ? null : <span>默认渐变，传一张横向图会更好看</span>}
          </div>
          <div className="cover-acts">
            <input
              ref={coverInput}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void uploadCover(f);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => coverInput.current?.click()}
              disabled={coverBusy}
            >
              {coverBusy ? "处理中…" : cover ? "换一张" : "传背景图"}
            </button>
            {cover ? (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void clearCover()} disabled={coverBusy}>
                撤掉
              </button>
            ) : null}
            <span className="me-count">PNG / JPEG / WebP，3MB 以内；入库自动压成 WebP</span>
          </div>
        </div>
        {cover ? (
          <div className="cover-crop">
            <span className="muted">取景位置</span>
            <div className="chiprow">
              {([
                ["top", "上部"],
                ["center", "居中"],
                ["bottom", "下部"],
              ] as const).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  className={`chip${crop === k ? " on" : ""}`}
                  onClick={() => void saveCrop(k)}
                >
                  {label}
                </button>
              ))}
            </div>
            <span className="muted" style={{ fontSize: "var(--text-xs)" }}>
              手机竖屏会把两侧裁掉，选主体所在的那一段
            </span>
          </div>
        ) : null}
        {coverMsg ? <p className={`me-msg ${coverMsg.tone}`}>{coverMsg.text}</p> : null}
      </div>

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
