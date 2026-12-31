"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

/**
 * 图文创作台（v62）：图集 / 文字两种作品。
 * 跟视频创作台分开：这里没有拆镜、没有回填、没有渲染 —— 选好图 / 写完正文，交完就是已发布。
 */

type Kind = "gallery" | "text";

interface Img {
  id: string;
  url: string;
  name: string;
}

const MAX_IMAGES = 12;
const MIN_IMAGES = 2;
const BODY_MIN = 40;
const BODY_MAX = 5000;

export default function PostUploadPage() {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);

  const [kind, setKind] = useState<Kind>("gallery");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [bodyText, setBodyText] = useState("");
  const [images, setImages] = useState<Img[]>([]);
  const [visibility, setVisibility] = useState<"public" | "private">("public");
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 从 /upload 的 tab 点进来会带 ?kind=text，用它决定先显示哪种表单
  useEffect(() => {
    const k = new URLSearchParams(window.location.search).get("kind");
    if (k === "text" || k === "gallery") setKind(k);
  }, []);

  // 预览用的 objectURL 是页面自己建的，卸载时还回去，免得越堆越多
  useEffect(() => {
    return () => {
      setImages((prev) => {
        for (const img of prev) URL.revokeObjectURL(img.url);
        return [];
      });
    };
  }, []);

  function switchKind(next: Kind): void {
    setKind(next);
    setError(null);
    setNotice(null);
  }

  async function addFiles(files: FileList | null): Promise<void> {
    if (!files || !files.length) return;
    setError(null);
    const room = (kind === "text" ? 1 : MAX_IMAGES) - images.length;
    if (room <= 0) {
      setError(kind === "text" ? "文字作品最多配 1 张封面" : `图集最多 ${MAX_IMAGES} 张`);
      return;
    }
    const picked = Array.from(files).slice(0, room);
    for (const file of picked) {
      if (!/^image\/(jpeg|png|webp)$/.test(file.type)) {
        setError("只收 JPG / PNG / WebP");
        continue;
      }
      if (file.size > 8 * 1024 * 1024) {
        setError("单张图别超过 8MB");
        continue;
      }
      setUploading((n) => n + 1);
      try {
        const res = await fetch(`/api/uploads/image?filename=${encodeURIComponent(file.name)}`, {
          method: "POST",
          headers: { "content-type": file.type },
          body: file,
        });
        const data = (await res.json()) as { ok?: boolean; asset?: { id: string }; error?: string };
        if (!res.ok || !data.ok || !data.asset) {
          if (res.status === 401) throw new Error("请先登录再发作品");
          throw new Error(data.error ?? "图传不上去");
        }
        const item: Img = { id: data.asset.id, url: URL.createObjectURL(file), name: file.name };
        setImages((prev) => [...prev, item]);
      } catch (err) {
        setError(err instanceof Error ? err.message : "图传不上去");
      } finally {
        setUploading((n) => Math.max(0, n - 1));
      }
    }
    if (fileRef.current) fileRef.current.value = "";
  }

  function removeImage(idx: number): void {
    setImages((prev) => {
      const target = prev[idx];
      if (target) URL.revokeObjectURL(target.url);
      return prev.filter((_, i) => i !== idx);
    });
  }

  /** 调整翻页顺序：往前挪一位 */
  function moveImage(idx: number, delta: number): void {
    setImages((prev) => {
      const next = [...prev];
      const to = idx + delta;
      if (to < 0 || to >= next.length) return prev;
      [next[idx], next[to]] = [next[to]!, next[idx]!];
      return next;
    });
  }

  async function submit(): Promise<void> {
    setError(null);
    setNotice(null);
    if (title.trim().length < 2) {
      setError("标题至少 2 个字");
      return;
    }
    if (kind === "gallery" && images.length < MIN_IMAGES) {
      setError(`图集至少 ${MIN_IMAGES} 张图`);
      return;
    }
    if (kind === "text" && bodyText.trim().length < BODY_MIN) {
      setError(`正文至少 ${BODY_MIN} 个字`);
      return;
    }
    if (uploading > 0) {
      setError("还有图在传，等它们传完");
      return;
    }

    setBusy(true);
    try {
      const res = await fetch("/api/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind,
          title: title.trim(),
          description: description.trim() || undefined,
          bodyText: kind === "text" ? bodyText.trim() : undefined,
          assetIds: kind === "gallery" ? images.map((i) => i.id) : images.slice(0, 1).map((i) => i.id),
          visibility,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; videoId?: string; error?: string };
      if (!res.ok || !data.ok || !data.videoId) {
        if (res.status === 401) throw new Error("请先登录再发作品");
        throw new Error(data.error ?? "发布失败");
      }
      router.push(`/watch/${data.videoId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "网络错误");
    } finally {
      setBusy(false);
    }
  }

  const chars = bodyText.replace(/\s/g, "").length;

  return (
    <div className="page">
      <div className="crumb">
        <a href="/">首页</a>
        <span>/</span>
        <span>发布图文</span>
      </div>

      <h1 className="title-xl">开拍 · 发一组图或一段字</h1>
      <p className="muted" style={{ lineHeight: 1.8 }}>
        图集：选 {MIN_IMAGES}～{MAX_IMAGES} 张图，第一张当封面。文字：写 {BODY_MIN}～{BODY_MAX} 字，可以配一张封面。
        两种都是<b>交完即发布</b>，不进渲染队列。
      </p>

      <nav className="posttabs">
        <a href="/upload">视频</a>
        <a href="/upload/post" className={kind === "gallery" ? "on" : ""} onClick={(e) => { e.preventDefault(); switchKind("gallery"); }}>
          图集
        </a>
        <a href="/upload/post" className={kind === "text" ? "on" : ""} onClick={(e) => { e.preventDefault(); switchKind("text"); }}>
          文字
        </a>
      </nav>

      <div className="postform">
        <label>
          标题（2～60 字）
          <input
            type="text"
            value={title}
            maxLength={60}
            placeholder={kind === "gallery" ? "这组图叫什么" : "这篇字叫什么"}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>

        <label>
          一句话说明（选填）
          <input
            type="text"
            value={description}
            maxLength={200}
            placeholder="给读者一句提示，比如「同一场戏的三种打光」"
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>

        {kind === "gallery" ? (
          <label>
            图（{images.length}/{MAX_IMAGES}）
            <div className="postthumbs">
              {images.map((img, i) => (
                <div className="postthumb" key={img.id}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={img.url} alt={img.name} />
                  <div className="postthumb-btns">
                    <span>
                      <button type="button" onClick={() => moveImage(i, -1)} aria-label="往前挪">
                        ‹
                      </button>
                      <button type="button" onClick={() => moveImage(i, 1)} aria-label="往后挪">
                        ›
                      </button>
                    </span>
                    <button type="button" onClick={() => removeImage(i)}>
                      删
                    </button>
                  </div>
                </div>
              ))}
              {images.length < MAX_IMAGES ? (
                <button type="button" className="postthumb-add" onClick={() => fileRef.current?.click()}>
                  +
                </button>
              ) : null}
            </div>
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple={kind === "gallery"}
              hidden
              onChange={(e) => void addFiles(e.target.files)}
            />
            <span className="postcount">{uploading > 0 ? `正在传 ${uploading} 张…` : "JPG / PNG / WebP，单张 ≤ 8MB，按顺序翻页"}</span>
          </label>
        ) : (
          <>
            <label>
              正文（{BODY_MIN}～{BODY_MAX} 字）
              <textarea
                value={bodyText}
                maxLength={BODY_MAX}
                placeholder={"把这段戏的想法写清楚：为什么这么打光、为什么切这个景别、下次要改什么。\n空行分段，手机上更好读。"}
                onChange={(e) => setBodyText(e.target.value)}
              />
              <span className="postcount">
                {chars} 字{chars < BODY_MIN ? `（还差 ${BODY_MIN - chars} 字）` : ""}
              </span>
            </label>

            <label>
              封面图（选填，一张）
              <div className="postthumbs">
                {images.map((img, i) => (
                  <div className="postthumb" key={img.id}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={img.url} alt={img.name} />
                    <div className="postthumb-btns">
                      <span />
                      <button type="button" onClick={() => removeImage(i)}>
                        删
                      </button>
                    </div>
                  </div>
                ))}
                {images.length === 0 ? (
                  <button type="button" className="postthumb-add" onClick={() => fileRef.current?.click()}>
                    +
                  </button>
                ) : null}
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                hidden
                onChange={(e) => void addFiles(e.target.files)}
              />
            </label>
          </>
        )}

        <label>
          谁能看
          <span style={{ display: "flex", gap: 10 }}>
            <button
              type="button"
              className={visibility === "public" ? "btn btn-primary" : "btn btn-ghost"}
              onClick={() => setVisibility("public")}
            >
              公开 · 进信息流
            </button>
            <button
              type="button"
              className={visibility === "private" ? "btn btn-primary" : "btn btn-ghost"}
              onClick={() => setVisibility("private")}
            >
              仅自己可见
            </button>
          </span>
        </label>

        {error ? <p className="posterr">{error}</p> : null}
        {notice ? <p className="postok">{notice}</p> : null}

        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <button type="button" className="btn btn-primary" disabled={busy || uploading > 0} onClick={() => void submit()}>
            {busy ? "发布中…" : kind === "gallery" ? "发布图集" : "发布文字"}
          </button>
          <a href="/upload" className="btn btn-ghost">
            去交视频
          </a>
        </div>
      </div>
    </div>
  );
}
