"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

/**
 * 图文创作台（v62）：图集 / 文字两种作品。
 * 跟视频创作台分开：这里没有拆镜、没有回填、没有渲染 —— 选好图 / 写完正文，交完就是已发布。
 *
 * v63：图集支持一次多选 / 拖拽批量传图 ——
 *  - 选完立刻出缩略图（带「上传中」遮罩），不等服务器回包，几张一起以 3 并发传；
 *  - 单张失败只标那一张「重传」，不用把别的重选一遍；
 *  - accept 放宽成 image/*：手机上系统相册的多选器只认 image/*，写死 MIME 会被降级成单选。
 */

type Kind = "gallery" | "text";

interface Img {
  key: string;
  url: string;
  name: string;
  /** 上传时用的 content-type：有些手机浏览器 file.type 为空，得按扩展名兜底推出来 */
  mime: string;
  status: "uploading" | "done" | "failed";
  assetId?: string;
  error?: string;
  file: File;
}

const MAX_IMAGES = 12;
const MIN_IMAGES = 2;
const BODY_MIN = 40;
const BODY_MAX = 5000;
const MAX_BYTES = 8 * 1024 * 1024;
const ACCEPT_MIME = /^image\/(jpeg|png|webp)$/;
const EXT_MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};
/** 同时传几张：太多会挤占带宽，3 张在手机 4G 上也够快 */
const CONCURRENCY = 3;
/** 单张图最多试几次（网络抖动自动重试） */
const UPLOAD_TRIES = 2;

let keySeq = 0;
function nextKey(): string {
  keySeq += 1;
  return `img-${Date.now()}-${keySeq}`;
}

/** 有些安卓浏览器/微信里的 file.type 是空串或 image/jpg，按扩展名兜底认成 JPEG/PNG/WebP */
function resolveMime(file: File): string | null {
  if (ACCEPT_MIME.test(file.type)) return file.type;
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  return EXT_MIME[ext] ?? null;
}

/** 同一张图去重的指纹：有的浏览器会把累计的 FileList 重复交给 change */
function fileSig(f: { name: string; size: number; lastModified: number }): string {
  return `${f.name}|${f.size}|${f.lastModified}`;
}

export default function PostUploadPage() {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  // 上传回调是异步的，必须有一份同步的当前列表，否则连点多选时张数会数错
  const imagesRef = useRef<Img[]>([]);

  const [kind, setKind] = useState<Kind>("gallery");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [bodyText, setBodyText] = useState("");
  const [images, setImagesState] = useState<Img[]>([]);
  const [visibility, setVisibility] = useState<"public" | "private">("public");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const uploading = images.filter((it) => it.status === "uploading").length;
  const failed = images.filter((it) => it.status === "failed").length;
  const doneImages = images.filter((it) => it.status === "done" && it.assetId);

  function setImages(next: Img[]): void {
    imagesRef.current = next;
    setImagesState(next);
  }

  function patchImage(key: string, patch: Partial<Img>): void {
    imagesRef.current = imagesRef.current.map((it) => (it.key === key ? { ...it, ...patch } : it));
    setImagesState(imagesRef.current);
  }

  // 从 /upload 的 tab 点进来会带 ?kind=text，用它决定先显示哪种表单
  useEffect(() => {
    const k = new URLSearchParams(window.location.search).get("kind");
    if (k === "text" || k === "gallery") setKind(k);
  }, []);

  // 预览用的 objectURL 是页面自己建的，卸载时还回去，免得越堆越多
  useEffect(() => {
    return () => {
      for (const img of imagesRef.current) URL.revokeObjectURL(img.url);
      imagesRef.current = [];
    };
  }, []);

  function switchKind(next: Kind): void {
    if (next === kind) return;
    setKind(next);
    setError(null);
    setNotice(null);
    // 文字作品只配 1 张封面：从图集切过去时只留第一张，别让人以为剩下的也会发出去
    if (next === "text" && imagesRef.current.length > 1) {
      const [first, ...rest] = imagesRef.current;
      for (const it of rest) URL.revokeObjectURL(it.url);
      setImages(first ? [first] : []);
      setNotice("文字作品只配 1 张封面，已只保留第一张");
    }
  }

  async function uploadOne(key: string, file: File, mime: string): Promise<void> {
    let lastErr = "图传不上去";
    // 手机网络容易抖一下：网络层失败 / 5xx / 429 自动再试一次，别让用户在缩略图上手动点
    for (let attempt = 1; attempt <= UPLOAD_TRIES; attempt += 1) {
      let retryable = true;
      try {
        const res = await fetch(`/api/uploads/image?filename=${encodeURIComponent(file.name)}`, {
          method: "POST",
          headers: { "content-type": mime },
          body: file,
        });
        const data = (await res.json().catch(() => ({}))) as { ok?: boolean; asset?: { id: string }; error?: string };
        if (res.ok && data.ok && data.asset) {
          patchImage(key, { status: "done", assetId: data.asset.id, error: undefined });
          return;
        }
        if (res.status === 401) {
          retryable = false;
          lastErr = "请先登录再发作品";
        } else {
          retryable = res.status >= 500 || res.status === 408 || res.status === 429;
          lastErr = data.error ?? `图传不上去（${res.status}）`;
        }
      } catch {
        lastErr = "网络断了，没传上";
      }
      if (!retryable || attempt === UPLOAD_TRIES) break;
      await new Promise((r) => setTimeout(r, 500 * attempt));
    }
    patchImage(key, { status: "failed", error: lastErr, assetId: undefined });
  }

  /** 简单的并发池：同时最多 CONCURRENCY 张，保持选图顺序 */
  async function runPool(items: Img[]): Promise<void> {
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < items.length) {
        const item = items[cursor]!;
        cursor += 1;
        await uploadOne(item.key, item.file, item.mime);
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, () => worker()));
  }

  function addFiles(files: FileList | File[] | null): void {
    if (!files) return;
    // 先拷成数组再清 input：FileList 是活的，先把 input.value 置空会把 files 一起清掉
    const list = Array.from(files);
    if (fileRef.current) fileRef.current.value = "";
    if (!list.length) return;
    setError(null);
    setNotice(null);

    const limit = kind === "text" ? 1 : MAX_IMAGES;
    const cur = imagesRef.current;
    const room = limit - cur.length;
    if (room <= 0) {
      setError(kind === "text" ? "文字作品最多配 1 张封面" : `图集最多 ${MAX_IMAGES} 张`);
      return;
    }

    const picked = list.slice(0, room);
    const notes: string[] = [];
    const accepted: Img[] = [];
    const seen = new Set(cur.map((it) => fileSig(it.file)));
    for (const file of picked) {
      const sig = fileSig(file);
      // 有的手机浏览器会把累计的 FileList 反复交给 change，同一张图只收一次
      if (seen.has(sig)) continue;
      const mime = resolveMime(file);
      if (!mime) {
        const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
        notes.push(/^(heic|heif)$/.test(ext) ? `${file.name} 是 HEIC，相册里先转成 JPG` : `${file.name} 不是 JPG / PNG / WebP`);
        continue;
      }
      if (file.size > MAX_BYTES) {
        notes.push(`${file.name} 超过 8MB`);
        continue;
      }
      seen.add(sig);
      accepted.push({
        key: nextKey(),
        url: URL.createObjectURL(file),
        name: file.name,
        mime,
        status: "uploading",
        file,
      });
    }
    if (list.length > room) {
      notes.push(`${kind === "text" ? "封面只留 1 张" : `图集最多 ${MAX_IMAGES} 张`}，多出的 ${list.length - room} 张没收`);
    }

    if (accepted.length) {
      setImages([...cur, ...accepted]);
      void runPool(accepted);
    }
    if (notes.length) {
      setError(`有 ${notes.length} 张没收：${notes.slice(0, 3).join("；")}${notes.length > 3 ? " 等" : ""}`);
    }
  }

  function retryImage(key: string): void {
    const target = imagesRef.current.find((it) => it.key === key);
    if (!target || target.status === "uploading" || target.status === "done") return;
    setError(null);
    patchImage(key, { status: "uploading", error: undefined });
    void uploadOne(key, target.file, target.mime);
  }

  function removeImage(key: string): void {
    const target = imagesRef.current.find((it) => it.key === key);
    if (target) URL.revokeObjectURL(target.url);
    setImages(imagesRef.current.filter((it) => it.key !== key));
  }

  /** 调整翻页顺序：往前后挪一位 */
  function moveImage(key: string, delta: number): void {
    const cur = imagesRef.current;
    const idx = cur.findIndex((it) => it.key === key);
    const to = idx + delta;
    if (idx < 0 || to < 0 || to >= cur.length) return;
    const next = [...cur];
    [next[idx], next[to]] = [next[to]!, next[idx]!];
    setImages(next);
  }

  async function submit(): Promise<void> {
    setError(null);
    setNotice(null);
    if (title.trim().length < 2) {
      setError("标题至少 2 个字");
      return;
    }
    if (uploading > 0) {
      setError(kind === "text" ? "封面还在传，稍等一下" : `还有 ${uploading} 张图在传，等传完`);
      return;
    }
    if (failed > 0) {
      setError(kind === "text" ? "封面没传成功，重传或删掉再发" : `有 ${failed} 张图没传成功，重传或删掉再发`);
      return;
    }
    if (kind === "gallery" && doneImages.length < MIN_IMAGES) {
      setError(`图集至少 ${MIN_IMAGES} 张图`);
      return;
    }
    if (kind === "text" && bodyText.trim().length < BODY_MIN) {
      setError(`正文至少 ${BODY_MIN} 个字`);
      return;
    }

    setBusy(true);
    try {
      const assetIds =
        kind === "gallery" ? doneImages.map((i) => i.assetId!) : doneImages.slice(0, 1).map((i) => i.assetId!);
      const res = await fetch("/api/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind,
          title: title.trim(),
          description: description.trim() || undefined,
          bodyText: kind === "text" ? bodyText.trim() : undefined,
          assetIds,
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
          <div className="postfield">
            <span className="postfield-t">图（{images.length}/{MAX_IMAGES}）</span>
            <div
              className={"postthumbs" + (dragOver ? " is-drag" : "")}
              onDragOver={(e) => {
                e.preventDefault();
                if (!dragOver) setDragOver(true);
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                addFiles(e.dataTransfer.files);
              }}
            >
              {images.map((img, i) => (
                <div className={"postthumb" + (img.status === "failed" ? " is-fail" : "")} key={img.key}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={img.url} alt={img.name} />
                  {i === 0 ? <em className="postthumb-cover">封面</em> : null}
                  {img.status === "uploading" ? <span className="postthumb-state">上传中…</span> : null}
                  {img.status === "failed" ? (
                    <button
                      type="button"
                      className="postthumb-retry"
                      title={img.error ?? "没传上"}
                      onClick={() => retryImage(img.key)}
                    >
                      没传上 · 重传
                    </button>
                  ) : null}
                  <div className="postthumb-btns">
                    <span>
                      <button type="button" onClick={() => moveImage(img.key, -1)} disabled={i === 0} aria-label="往前挪">
                        ‹
                      </button>
                      <button
                        type="button"
                        onClick={() => moveImage(img.key, 1)}
                        disabled={i === images.length - 1}
                        aria-label="往后挪"
                      >
                        ›
                      </button>
                    </span>
                    <button type="button" onClick={() => removeImage(img.key)} aria-label={`删掉第 ${i + 1} 张`}>
                      删
                    </button>
                  </div>
                </div>
              ))}
              {images.length < MAX_IMAGES ? (
                <button type="button" className="postthumb-add" onClick={() => fileRef.current?.click()}>
                  <span aria-hidden="true">+</span>
                  <em>{images.length ? "继续加" : "批量选图"}</em>
                </button>
              ) : null}
            </div>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => addFiles(e.target.files)}
            />
            <span className="postcount">
              {uploading > 0
                ? `正在传 ${uploading} 张…`
                : failed > 0
                  ? `${failed} 张没传上，点缩略图上的「重传」`
                  : "可一次多选 / 把图拖进来；JPG / PNG / WebP，单张 ≤ 8MB，按顺序翻页"}
            </span>
          </div>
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

            <div className="postfield">
              <span className="postfield-t">封面图（选填，一张）</span>
              <div className="postthumbs">
                {images.map((img) => (
                  <div className={"postthumb" + (img.status === "failed" ? " is-fail" : "")} key={img.key}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={img.url} alt={img.name} />
                    {img.status === "uploading" ? <span className="postthumb-state">上传中…</span> : null}
                    {img.status === "failed" ? (
                      <button
                        type="button"
                        className="postthumb-retry"
                        title={img.error ?? "没传上"}
                        onClick={() => retryImage(img.key)}
                      >
                        没传上 · 重传
                      </button>
                    ) : null}
                    <div className="postthumb-btns">
                      <span />
                      <button type="button" onClick={() => removeImage(img.key)}>
                        删
                      </button>
                    </div>
                  </div>
                ))}
                {images.length === 0 ? (
                  <button type="button" className="postthumb-add" onClick={() => fileRef.current?.click()}>
                    <span aria-hidden="true">+</span>
                    <em>选封面</em>
                  </button>
                ) : null}
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => addFiles(e.target.files)}
              />
              {uploading > 0 ? <span className="postcount">正在传封面…</span> : null}
            </div>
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
