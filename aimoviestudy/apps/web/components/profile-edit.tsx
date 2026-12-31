"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { TAG_DIMS, optionsOfDim, tagLabel } from "@/content/tag-dict";
import { LINK_KIND_OPTIONS, type LinkKind } from "@/lib/profile-links";
import { coverPosition, cropReadout, cropValue, cropY } from "@/lib/cover-crop";
import { COVER_TEMPLATES, findTemplate } from "@/lib/cover-templates";

/** 和 lib/cover-crop 的钳位保持一致，前端也要夹一次，免得拖动时算出负数 */
const clampY = (y: number) => Math.max(0, Math.min(100, y));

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
  coverTemplate,
  profileVisibility = "public",
  links,
  nicknameLockedDays = 0,
}: {
  nickname: string;
  bio: string;
  goodAt: string;
  coverUrl: string | null;
  coverCrop: string;
  /** 现成背景模板 id（需求 F-3.15），用了模板就以它为准 */
  coverTemplate?: string | null;
  /** 主页可见性（需求 F-3.16）：public 谁都能看 / friends 仅互关好友 */
  profileVisibility?: string;
  links: { kind: string; url: string }[];
  /** 昵称冷却还剩几天（>0 表示锁住，需求 F-3.10） */
  nicknameLockedDays?: number;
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
  const [tpl, setTpl] = useState<string | null>(coverTemplate ?? null);
  const [visibility, setVisibility] = useState(profileVisibility === "friends" ? "friends" : "public");
  const [coverBusy, setCoverBusy] = useState(false);
  const [coverMsg, setCoverMsg] = useState<Msg>(null);
  const coverInput = useRef<HTMLInputElement | null>(null);
  /** 当前选中的现成模板（有模板就不走图片取景那套） */
  const tplArt = findTemplate(tpl);

  /** 双端预览共用的样式：有模板就画模板，否则走图片取景 */
  const lookStyle = tplArt
    ? { backgroundImage: tplArt.image, backgroundSize: tplArt.size ?? "auto", backgroundPosition: "center" }
    : cover
      ? { backgroundImage: `url(${cover})`, backgroundPosition: coverPosition(crop) }
      : undefined;

  /** 主页可见性（需求 F-3.16）：点了立刻生效，不用等「保存资料」 */
  async function pickVisibility(next: "public" | "friends") {
    const prev = visibility;
    setVisibility(next);
    setCoverMsg(null);
    try {
      await patch({ profileVisibility: next });
      setCoverMsg({
        tone: "ok",
        text: next === "public" ? "主页已设为公开，谁都能看" : "主页已设为仅好友可见，只有互关的人能看",
      });
      router.refresh();
    } catch (err) {
      setVisibility(prev);
      setCoverMsg({ tone: "err", text: (err as Error).message });
    }
  }

  /** 一键套现成模板（需求 F-3.15）：点了就存，不用再点保存 */
  async function pickTemplate(id: string | null) {
    setCoverMsg(null);
    setCoverBusy(true);
    try {
      await patch({ coverTemplate: id });
      setTpl(id);
      setCoverMsg({
        tone: "ok",
        text: id ? "背景模板已换上，主页就是现在这个样子" : "已切回自己的图（没图就是默认渐变）",
      });
      router.refresh();
    } catch (err) {
      setCoverMsg({ tone: "err", text: (err as Error).message });
    } finally {
      setCoverBusy(false);
    }
  }

  /** 取景位置：拖拽调纵向百分比，松手才存；键盘上下键每次 5% 也能调 */
  const dragRef = useRef<{ startY: number; startPos: number; height: number } | null>(null);

  async function saveCrop(next: string) {
    const prev = crop;
    setCrop(next);
    setCoverMsg(null);
    try {
      await patch({ coverCrop: next });
      setCoverMsg({ tone: "ok", text: "取景位置已保存，主页上就是现在预览的样子" });
      router.refresh();
    } catch (err) {
      setCrop(prev);
      setCoverMsg({ tone: "err", text: (err as Error).message });
    }
  }

  function onDragStart(e: React.PointerEvent<HTMLDivElement>) {
    if (!cover) return;
    const box = e.currentTarget.getBoundingClientRect();
    dragRef.current = { startY: e.clientY, startPos: cropY(crop), height: box.height || 1 };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function onDragMove(e: React.PointerEvent<HTMLDivElement>) {
    const d = dragRef.current;
    if (!d) return;
    // 直接操纵手感：手指往上推 = 画面跟着上移 = 露出图片下段（百分比变大）
    const delta = ((e.clientY - d.startY) / d.height) * 100;
    setCrop(cropValue(d.startPos - delta));
  }

  function onDragEnd(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragRef.current) return;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // 指针已经释放过就忽略
    }
    void saveCrop(cropValue(cropY(crop)));
  }

  function onCropKey(e: React.KeyboardEvent<HTMLDivElement>) {
    if (!cover) return;
    const step = e.shiftKey ? 10 : 5;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const next = cropValue(clampY(cropY(crop) + (e.key === "ArrowDown" ? step : -step)));
      setCrop(next);
      void saveCrop(next);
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
      // 传了新图就用新图，模板让位（服务端 upload 时也会把 cover_template 清空）
      setTpl(null);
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
          <label htmlFor="me-nickname">
            昵称
            {nicknameLockedDays > 0 ? <span className="nk-lock">已锁定 · 还剩 {nicknameLockedDays} 天</span> : null}
          </label>
          <input
            id="me-nickname"
            value={nk}
            maxLength={20}
            onChange={(e) => setNk(e.target.value)}
            placeholder="别人在片子和互评里看到的名字"
            autoComplete="off"
            disabled={nicknameLockedDays > 0}
            aria-describedby="me-nickname-hint"
          />
          <span className="me-count" id="me-nickname-hint">
            {nicknameLockedDays > 0
              ? "昵称 30 天只能改 1 次（防冒充），到点自动解锁；简介和擅长风格随时能改。"
              : "昵称 30 天只能改 1 次，想好了再动；改完这段时间就不能再改了。"}
          </span>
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
          <div
            className={`cover-prev${cover && !tplArt ? " draggable" : ""}${tplArt ? " is-tpl" : ""}`}
            style={
              tplArt
                ? { backgroundImage: tplArt.image, backgroundSize: tplArt.size ?? "auto" }
                : cover
                  ? { backgroundImage: `url(${cover})`, backgroundPosition: coverPosition(crop) }
                  : undefined
            }
            onPointerDown={tplArt ? undefined : onDragStart}
            onPointerMove={tplArt ? undefined : onDragMove}
            onPointerUp={tplArt ? undefined : onDragEnd}
            onPointerCancel={tplArt ? undefined : onDragEnd}
            onKeyDown={tplArt ? undefined : onCropKey}
            role={cover && !tplArt ? "slider" : undefined}
            tabIndex={cover && !tplArt ? 0 : undefined}
            aria-label={cover && !tplArt ? "拖动调整背景图取景位置" : undefined}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={cover && !tplArt ? Math.round(cropY(crop)) : undefined}
            aria-valuetext={cover && !tplArt ? cropReadout(crop) : undefined}
          >
            {tplArt ? (
              <span className="cover-tpl-tag">正在用模板「{tplArt.name}」</span>
            ) : cover ? (
              <>
                <span className="cover-drag-hint">按住上下拖，挑出主体那一段</span>
                <span className="cover-y" style={{ top: `${cropY(crop) * 0.6 + 20}%` }}>
                  取景 {Math.round(cropY(crop))}%
                </span>
              </>
            ) : (
              <span>默认渐变，传一张横向图会更好看</span>
            )}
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

        {/* F-3.14：别人看到的样子 —— 桌面 16:9、手机 4:3，拖的同时就变 */}
        {cover || tplArt ? (
          <div className="cover-look">
            <div className="cover-look-item">
              <div className="cover-look-box desk">
                <i style={lookStyle} data-look="desk" />
              </div>
              <span>桌面 · 16:9</span>
            </div>
            <div className="cover-look-item">
              <div className="cover-look-box phone">
                <i style={lookStyle} data-look="phone" />
              </div>
              <span>手机 · 4:3</span>
            </div>
            <div className="cover-look-note">
              <b>{tplArt ? tplArt.name : cropReadout(crop)}</b>
              <span>
                {tplArt
                  ? `${tplArt.note}。模板是画出来的，两端都不用等图下完；想用自己的图随时传一张。`
                  : "拖完松手自动保存；手机竖屏两侧会被裁掉，把主体留在中间偏上最稳。"}
              </span>
            </div>
          </div>
        ) : null}

        {/* F-3.15：12 张现成电影感背景，不想传图的一键用 */}
        <div className="tpl-pick">
          <div className="tpl-pick-head">
            <b>或者直接用现成模板</b>
            <span>12 张，点一下就换上，不占你手机流量</span>
          </div>
          <div className="tpl-grid" role="list">
            {COVER_TEMPLATES.map((t) => (
              <button
                key={t.id}
                type="button"
                role="listitem"
                className={`tpl-card${tpl === t.id ? " on" : ""}`}
                onClick={() => void pickTemplate(t.id === tpl ? null : t.id)}
                disabled={coverBusy}
                aria-pressed={tpl === t.id}
                title={`${t.name} —— ${t.note}`}
              >
                <span
                  className="tpl-thumb"
                  style={{ backgroundImage: t.image, backgroundSize: t.size ?? "auto" }}
                  aria-hidden
                />
                <span className="tpl-name">{t.name}</span>
              </button>
            ))}
            <button
              type="button"
              className={`tpl-card tpl-none${tpl === null ? " on" : ""}`}
              onClick={() => void pickTemplate(null)}
              disabled={coverBusy || tpl === null}
              aria-pressed={tpl === null}
              title="不用模板，回到自己的图或默认渐变"
            >
              <span className="tpl-thumb" aria-hidden />
              <span className="tpl-name">不用模板</span>
            </button>
          </div>
        </div>
        {coverMsg ? <p className={`me-msg ${coverMsg.tone}`}>{coverMsg.text}</p> : null}
      </div>

      {/* F-3.16：主页可见性 —— 公开 / 仅互关好友 */}
      <div className="me-form">
        <h3 className="me-form-title">主页可见性</h3>
        <div className="vis-pick">
          <div className="tpl-pick-head">
            <b>谁能看我的主页</b>
            <span>只影响公开主页，作品详情页和评论不受影响</span>
          </div>
          <div className="vis-row" role="radiogroup" aria-label="主页可见性">
            <button
              type="button"
              role="radio"
              aria-checked={visibility === "public"}
              className={`vis-card${visibility === "public" ? " on" : ""}`}
              onClick={() => void pickVisibility("public")}
            >
              <b>公开</b>
              <span>登录的人都能看，适合攒作品集、求互评</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={visibility === "friends"}
              className={`vis-card${visibility === "friends" ? " on" : ""}`}
              onClick={() => void pickVisibility("friends")}
            >
              <b>仅好友可见</b>
              <span>只有互关的人能看到作品、分镜和收藏</span>
            </button>
          </div>
        </div>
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
