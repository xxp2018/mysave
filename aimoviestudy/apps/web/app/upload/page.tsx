"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { STYLES } from "@/content/styles";
import { TAG_DIMS, optionsOfDim } from "@/content/tag-dict";
import { ShotPlan, type ShotDraft } from "@/components/shot-plan";
import { QuickShoot } from "@/components/quick-shoot";
import { trackOnce } from "@/lib/track";

interface AssetDto {
  id: string;
  durationSec: number;
  width: number;
  height: number;
  hasAudio: boolean;
  sizeBytes: number;
}

interface ClipRow {
  key: string;
  name: string;
  progress: number;
  status: "uploading" | "ready" | "error";
  error?: string;
  asset?: AssetDto;
  inSec: string;
  outSec: string;
}

/** /api/topics/<id> 回来的命题（v94）：只带展示要用的字段 + 能不能交 */
interface JoinTopic {
  id: string;
  title: string;
  brief: string | null;
  shots: string;
  duration: string;
  ratio: string;
  deadlineLabel: string;
  closed: boolean;
}

const MAX_ASSET_MB = 300;
const MAX_TOTAL_SEC = 600;
const MAX_CLIPS = 12;

/** 交片表单的本地草稿：存文字与选择，外加已传好的镜头（素材本体在对象存储，这里只记 asset id） */
const META_DRAFT_KEY = "qj_upload_meta_v1";
/** 一条已上传就绪的镜头，存进草稿用；asset 是服务端回来的 DTO，画面尺寸/时长/有无音轨都在里面 */
interface DraftClip {
  name: string;
  asset: AssetDto;
  inSec: string;
  outSec: string;
}
interface MetaDraft {
  title: string;
  description: string;
  visibility: "public" | "private";
  styleCode: string;
  tagPick: { B: string; C: string; D: string };
  rows: DraftClip[];
  at: number;
}

function readMetaDraft(): MetaDraft | null {
  try {
    const raw = localStorage.getItem(META_DRAFT_KEY);
    if (!raw) return null;
    const d = JSON.parse(raw) as Partial<MetaDraft>;
    if (!d || typeof d.at !== "number") return null;
    // 只认带 asset.id 的镜头：坏数据当没传过，免得恢复出一排点不开的空槽
    const rows: DraftClip[] = Array.isArray(d.rows)
      ? d.rows
          .filter((c): c is DraftClip => !!c && !!c.asset && typeof c.asset.id === "string" && Number(c.asset.durationSec) > 0)
          .map((c) => ({
            name: typeof c.name === "string" ? c.name : "已传镜头",
            asset: c.asset,
            inSec: typeof c.inSec === "string" ? c.inSec : "",
            outSec: typeof c.outSec === "string" ? c.outSec : "",
          }))
          .slice(0, 12)
      : [];
    const filled =
      (d.title ?? "").trim() ||
      (d.description ?? "").trim() ||
      (d.styleCode ?? "") ||
      d.tagPick?.B ||
      d.tagPick?.C ||
      d.tagPick?.D ||
      rows.length;
    // 什么都没填就别弹「上次写到一半」，那是噪音
    if (!filled) return null;
    return {
      title: d.title ?? "",
      description: d.description ?? "",
      visibility: d.visibility === "private" ? "private" : "public",
      styleCode: d.styleCode ?? "",
      tagPick: { B: d.tagPick?.B ?? "", C: d.tagPick?.C ?? "", D: d.tagPick?.D ?? "" },
      rows,
      at: d.at,
    };
  } catch {
    return null;
  }
}

/** 服务端上传风控的额度快照（口径在 lib/quota.ts） */
interface QuotaInfo {
  maxAssetSec: number;
  perDay: number;
  perMonthSec: number;
  todayCount: number;
  monthSec: number;
}

function fmtSec(sec: number): string {
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** 草稿时间写成 12-30 21:04，别让人盯着时间戳猜 */
function fmtWhen(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export default function UploadPage() {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<ClipRow[]>([]);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<"public" | "private">("public");
  const [styleCode, setStyleCode] = useState("");
  // 四维标签里除视觉之外的三个：题材 B / 技法 C / 情绪 D，各最多选一个
  const [tagPick, setTagPick] = useState<{ B: string; C: string; D: string }>({ B: "", C: "", D: "" });
  const [shotPlan, setShotPlan] = useState<ShotDraft[]>([]);
  // 一键开拍拆出来的稿：写进分镜稿时换 key 重挂一次 ShotPlan，让它按新稿初始化
  const [quickPlan, setQuickPlan] = useState<ShotDraft[] | null>(null);
  const [planKey, setPlanKey] = useState(0);
  // 从播放页「按这份稿补交」跳过来时，带的是上一条片子的分镜稿
  const [fromPlan, setFromPlan] = useState<{ plan: ShotDraft[]; title: string; clips: number } | null>(null);
  // v89：从套餐墙「一键套用」跳过来的那份套餐 —— 交片时挂上它，套餐页就会出现这条实测样片
  const [fromPrompt, setFromPrompt] = useState<{ id: string; title: string; body: string; tool: string } | null>(null);
  // v94：从命题页「我也要交」跳过来（/upload?topic=<id>），交片时挂到这一期
  const [joinTopic, setJoinTopic] = useState<JoinTopic | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quota, setQuota] = useState<QuotaInfo | null>(null);
  // 封面（v59）：默认横屏 16:9 —— 要么指定从成片第几秒抽一帧，要么自己传一张图
  const [coverTimeSec, setCoverTimeSec] = useState("1");
  const [coverAsset, setCoverAsset] = useState<{ id: string; url: string; name: string } | null>(null);
  const [coverBusy, setCoverBusy] = useState(false);
  const [coverError, setCoverError] = useState<string | null>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);
  // 交片表单的本地草稿（F-5.11）：分镜稿那块 ShotPlan 自己存，这里只管标题/说明/可见性/风格/四维标签
  const [draft, setDraft] = useState<{ at: number; label: string; clips: number } | null>(null);
  // 首帧不要存：那时 state 还是空的，一存就把上次的草稿抹了
  const skipFirstSave = useRef(true);

  // 进页面先问额度：剩几条、剩几分钟，写在上传框上面，别等被拒了才知道
  useEffect(() => {
    // 13 章「刷片转投稿」的分母一环：进了创作台就算进来过
    trackOnce("upload_open", "upload_open");
    let alive = true;
    fetch("/api/uploads")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { ok?: boolean; quota?: QuotaInfo } | null) => {
        if (alive && d?.quota) setQuota(d.quota);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  // 草稿回填：进页面先把上次写了一半的东西捞出来，问一句要不要接着写（不自动盖掉当前输入）
  useEffect(() => {
    const d = readMetaDraft();
    if (d) {
      setDraft({
        at: d.at,
        label: d.title.trim() || d.description.trim().slice(0, 16) || "（还没写标题）",
        clips: d.rows.length,
      });
    }
  }, []);

  // 改动就存：700ms 防抖，存文字与选择 + 已传好的镜头，删光了就清掉，省得下次弹一个空壳
  useEffect(() => {
    // 挂载那一次跳过：此时 state 全是空值，存下去等于把上次的草稿删了
    if (skipFirstSave.current) {
      skipFirstSave.current = false;
      return;
    }
    const timer = setTimeout(() => {
      const clips: DraftClip[] = rows
        .filter((r) => r.status === "ready" && r.asset)
        .map((r) => ({ name: r.name, asset: r.asset!, inSec: r.inSec, outSec: r.outSec }));
      const empty =
        !title.trim() &&
        !description.trim() &&
        !styleCode &&
        !tagPick.B &&
        !tagPick.C &&
        !tagPick.D &&
        clips.length === 0;
      try {
        if (empty) {
          localStorage.removeItem(META_DRAFT_KEY);
          return;
        }
        const payload: MetaDraft = {
          title,
          description,
          visibility,
          styleCode,
          tagPick,
          rows: clips,
          at: Date.now(),
        };
        localStorage.setItem(META_DRAFT_KEY, JSON.stringify(payload));
      } catch {
        // 隐私模式写不进去就算了，不打断交片
      }
    }, 700);
    return () => clearTimeout(timer);
  }, [title, description, visibility, styleCode, tagPick, rows]);

  // 补交入口：/upload?from=<videoId>&style=A9，把旧稿和风格一起带进来
  // 套用套餐进来的：/upload?fromPrompt=<promptId>，把那份写法带进来（v89）
  useEffect(() => {    const qs = new URLSearchParams(window.location.search);
    const from = qs.get("from");
    const style = qs.get("style");
    const promptId = qs.get("fromPrompt");
    if (style) setStyleCode(style);
    if (promptId) {
      fetch(`/api/prompts/${encodeURIComponent(promptId)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { ok?: boolean; prompt?: { id: string; title: string; body: string; tool?: string } } | null) => {
          if (!d?.ok || !d.prompt) return;
          setFromPrompt({ id: d.prompt.id, title: d.prompt.title, body: d.prompt.body, tool: d.prompt.tool ?? "" });
        })
        .catch(() => undefined);
    }
    if (!from) return;
    let alive = true;
    fetch(`/api/videos/${encodeURIComponent(from)}/shotplan`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { ok?: boolean; plan?: ShotDraft[]; title?: string; clips?: number } | null) => {
        if (!alive || !d?.ok || !Array.isArray(d.plan) || !d.plan.length) return;
        setFromPlan({ plan: d.plan, title: d.title ?? "上一条片子", clips: Number(d.clips ?? 0) });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  // 参加命题（v94）：从命题页「我也要交」跳过来时带 ?topic=<id>，先把这一期的标题与三条约束取回来
  useEffect(() => {
    const topicId = new URLSearchParams(window.location.search).get("topic");
    if (!topicId) return;
    let alive = true;
    fetch(`/api/topics/${encodeURIComponent(topicId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { ok?: boolean; topic?: JoinTopic } | null) => {
        if (!alive) return;
        if (d?.ok && d.topic) setJoinTopic(d.topic);
        else setJoinError("这一期命题没找到，可能是链接过期了 —— 这条会作为普通作品交");
      })
      .catch(() => {
        if (alive) setJoinError("命题信息没取到，这条会作为普通作品交");
      });
    return () => {
      alive = false;
    };
  }, []);

  /** 不参加了：把条收起来，URL 里的 ?topic= 也去掉（刷新后不再进这一期） */
  function leaveTopic() {
    setJoinTopic(null);
    setJoinError(null);
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete("topic");
      window.history.replaceState(null, "", `${url.pathname}${url.search}`);
    } catch {
      // 改不动 URL 也不影响当前这页
    }
  }

  /** 接着写：把草稿填回表单，提示条收起；草稿本身留着，改动继续自动存 */
  function resumeDraft() {
    const d = readMetaDraft();
    if (!d) {
      setDraft(null);
      return;
    }
    setTitle(d.title);
    setDescription(d.description);
    setVisibility(d.visibility);
    setStyleCode(d.styleCode);
    setTagPick(d.tagPick);
    // 已传好的镜头也一起回来：素材在服务端，这里只恢复引用和入出点，不用重传
    if (d.rows.length) {
      const stamp = Date.now();
      setRows(
        d.rows.map((c, i) => ({
          key: `d${stamp}-${i}`,
          name: c.name,
          progress: 1,
          status: "ready" as const,
          asset: c.asset,
          inSec: c.inSec,
          outSec: c.outSec,
        })),
      );
    }
    setError(null);
    setDraft(null);
  }

  /** 丢掉：本地那份一起删，下次进来不再弹 */
  function dropDraft() {
    try {
      localStorage.removeItem(META_DRAFT_KEY);
    } catch {
      // 写不进去也不影响当前这页
    }
    setDraft(null);
  }

  function patch(key: string, next: Partial<ClipRow>) {    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...next } : r)));
  }

  /**
   * 对象存储直传：先向服务端要一条限时 PUT 链接，浏览器把文件直接怼到 TOS，
   * 再回调 commit 让服务端验货落库（文件不经过 Next）。
   * 返回 "fallback" 表示后端没开直传（501），调用方退回服务端中转那条老路。
   */
  function uploadDirect(file: File, rowKey: string): Promise<"done" | "fallback"> {
    const qs = new URLSearchParams({ filename: file.name, size: String(file.size), mime: file.type || "" });
    return new Promise((resolve) => {
      fetch(`/api/uploads/presign?${qs.toString()}`, { method: "POST" })
        .then(async (r) => {
          if (r.status === 501) {
            resolve("fallback");
            return;
          }
          const p = (await r.json().catch(() => ({}))) as {
            ok?: boolean;
            assetId?: string;
            key?: string;
            uploadUrl?: string;
            error?: string;
            quota?: QuotaInfo;
          };
          if (!r.ok || !p.uploadUrl || !p.key || !p.assetId) {
            patch(rowKey, { status: "error", error: p.error ?? `签发上传地址失败（${r.status}）` });
            if (p.quota) setQuota(p.quota);
            resolve("done");
            return;
          }

          const xhr = new XMLHttpRequest();
          xhr.open("PUT", p.uploadUrl);
          xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
          xhr.upload.onprogress = (e) => {
            if (e.lengthComputable) patch(rowKey, { progress: e.loaded / e.total });
          };
          xhr.onload = async () => {
            if (xhr.status < 200 || xhr.status >= 300) {
              patch(rowKey, { status: "error", error: `对象存储上传失败（${xhr.status}）` });
              resolve("done");
              return;
            }
            patch(rowKey, { progress: 1 });
            try {
              const cr = await fetch("/api/uploads/commit", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ assetId: p.assetId, key: p.key, mime: file.type || null }),
              });
              const cd = (await cr.json()) as {
                ok?: boolean;
                asset?: AssetDto;
                error?: string;
                quota?: QuotaInfo;
              };
              if (cr.ok && cd.ok && cd.asset) {
                patch(rowKey, { status: "ready", asset: cd.asset });
                if (cd.quota) setQuota(cd.quota);
              } else {
                patch(rowKey, { status: "error", error: cd.error ?? `入库失败（${cr.status}）` });
                if (cd.quota) setQuota(cd.quota);
              }
            } catch {
              patch(rowKey, { status: "error", error: "入库请求失败" });
            }
            resolve("done");
          };
          xhr.onerror = () => {
            patch(rowKey, { status: "error", error: "对象存储网络中断" });
            resolve("done");
          };
          xhr.send(file);
        })
        .catch(() => resolve("fallback"));
    });
  }

  /** 服务端中转上传：文件先进 Next 再落存储，直传没开时的兜底 */
  function uploadProxy(file: File, key: string): Promise<void> {
    return new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `/api/uploads?filename=${encodeURIComponent(file.name)}`);
      xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) patch(key, { progress: e.loaded / e.total });
      };
      xhr.onload = () => {
        try {
          const data = JSON.parse(xhr.responseText) as {
            ok: boolean;
            asset?: AssetDto;
            error?: string;
            quota?: QuotaInfo;
          };
          if (xhr.status >= 200 && xhr.status < 300 && data.ok && data.asset) {
            patch(key, { status: "ready", progress: 1, asset: data.asset });
            if (data.quota) setQuota(data.quota);
          } else {
            patch(key, { status: "error", error: data.error ?? `上传失败（${xhr.status}）` });
            // 被额度拦下时把服务端的最新额度带回来，界面上的「还剩几条」跟着变
            if (data.quota) setQuota(data.quota);
          }
        } catch {
          patch(key, { status: "error", error: "服务端返回无法解析" });
        }
        resolve();
      };
      xhr.onerror = () => {
        patch(key, { status: "error", error: "网络中断" });
        resolve();
      };
      xhr.send(file);
    });
  }

  async function uploadOne(file: File): Promise<void> {
    const key = `${file.name}-${file.size}-${Math.random().toString(36).slice(2, 8)}`;
    setRows((prev) => [
      ...prev,
      { key, name: file.name, progress: 0, status: "uploading", inSec: "", outSec: "" },
    ]);

    const mode = await uploadDirect(file, key);
    if (mode === "fallback") await uploadProxy(file, key);
  }

  async function onPick(files: FileList | null) {
    if (!files?.length) return;
    setError(null);
    const list = Array.from(files);
    if (rows.length + list.length > MAX_CLIPS) {
      setError(`一条成片最多 ${MAX_CLIPS} 个镜头`);
      return;
    }
    for (const f of list) {
      if (f.size > MAX_ASSET_MB * 1024 * 1024) {
        setError(`${f.name} 超过 ${MAX_ASSET_MB}MB`);
        continue;
      }
      // 串行上传，避免同时占满上行带宽
      await uploadOne(f);
    }
    if (inputRef.current) inputRef.current.value = "";
  }

  function move(index: number, dir: -1 | 1) {
    const target = index + dir;
    if (target < 0 || target >= rows.length) return;
    setRows((prev) => {
      const next = [...prev];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item!);
      return next;
    });
  }

  const readyRows = rows.filter((r) => r.status === "ready" && r.asset);
  const totalSec = readyRows.reduce((sum, r) => {
    const inSec = r.inSec ? Number(r.inSec) : 0;
    const outSec = r.outSec ? Number(r.outSec) : (r.asset?.durationSec ?? 0);
    return sum + Math.max(0, outSec - inSec);
  }, 0);

  /**
   * 传一张自己的封面图（v59）。单独走 /api/uploads/image：不占视频条数/秒数额度，
   * 也不进 ffprobe 的视频流校验 —— 服务端只认 jpg/png/webp，出片时统一压成 1280×720。
   */
  async function uploadCover(file: File): Promise<void> {
    setCoverError(null);
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) {
      setCoverError("封面图只收 JPG / PNG / WebP");
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setCoverError("封面图别超过 8MB");
      return;
    }
    setCoverBusy(true);
    try {
      const res = await fetch(`/api/uploads/image?filename=${encodeURIComponent(file.name)}`, {
        method: "POST",
        headers: { "content-type": file.type },
        body: file,
      });
      const data = (await res.json()) as { ok?: boolean; asset?: { id: string }; error?: string };
      if (!res.ok || !data.ok || !data.asset) throw new Error(data.error ?? "封面传不上去");
      setCoverAsset((prev) => {
        if (prev) URL.revokeObjectURL(prev.url);
        return { id: data.asset!.id, url: URL.createObjectURL(file), name: file.name };
      });
    } catch (err) {
      setCoverError(err instanceof Error ? err.message : "封面传不上去");
    } finally {
      setCoverBusy(false);
    }
  }

  function clearCover(): void {
    setCoverAsset((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return null;
    });
    if (coverInputRef.current) coverInputRef.current.value = "";
  }

  async function submit() {
    setError(null);
    if (title.trim().length < 2) {
      setError("标题至少 2 个字");
      return;
    }
    if (!readyRows.length) {
      setError("还没有上传成功的镜头");
      return;
    }
    if (totalSec > MAX_TOTAL_SEC) {
      setError(`素材总时长 ${Math.round(totalSec)} 秒，超过 ${MAX_TOTAL_SEC} 秒`);
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/videos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim() || undefined,
          visibility,
          styleCode: styleCode || undefined,
          tagCodes: [styleCode, tagPick.B, tagPick.C, tagPick.D].filter(Boolean),
          // 只有真写了动作的分镜才算「规划过」，默认空壳不落库
          shotPlan: shotPlan.some((s) => s.action) ? shotPlan : undefined,
          clips: readyRows.map((r) => ({
            assetId: r.asset!.id,
            inSec: r.inSec ? Number(r.inSec) : null,
            outSec: r.outSec ? Number(r.outSec) : null,
          })),
          // 传了自己的封面图就用图；否则按选的秒数从成片里抽一帧
          coverAssetId: coverAsset?.id ?? null,
          coverTimeSec: coverAsset ? null : Number(coverTimeSec) || 1,
          // v89：这条片用了哪份提示词套餐（从套餐墙套用进来时带上）
          promptId: fromPrompt?.id ?? null,
          // v94：参加哪一期命题。截止了、或选了私密，就不挂（服务端还会再校验一遍）
          topicId: joinTopic && !joinTopic.closed && visibility === "public" ? joinTopic.id : null,
        }),
      });
      const data = (await res.json()) as { ok: boolean; videoId?: string; error?: string };
      if (!res.ok || !data.ok || !data.videoId) {
        setError(data.error ?? "投稿失败");
        return;
      }
      // 交成功了就把草稿删掉，下一条从干净的表单开始
      try {
        localStorage.removeItem(META_DRAFT_KEY);
      } catch {
        // 隐私模式删不掉也不影响，落库已经成功
      }
      setDraft(null);
      router.push(`/watch/${data.videoId}`);
    } catch {
      setError("网络错误");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="page">
      <div className="crumb">
        <a href="/">首页</a>
        <span>/</span>
        <span>开拍</span>
      </div>
      <h1 className="title-xl">开拍 · 交一条</h1>

      <nav className="posttabs">
        <a href="/upload" className="on">
          视频
        </a>
        <a href="/upload/post?kind=gallery">图集</a>
        <a href="/upload/post?kind=text">文字</a>
      </nav>
      <p className="muted" style={{ lineHeight: 1.8 }}>
        三步：<b>先拆镜</b>（写清每镜拍什么，拿走提示词去生成）→ <b>回填素材</b>（每镜一段，按序排好）→{" "}
        <b>交片</b>（系统把每段统一成 1080×1920 / 30fps 再拼成一条成片）。
        素材单段 ≤ {MAX_ASSET_MB}MB、最多 {MAX_CLIPS} 段。
      </p>

      {fromPrompt ? (
        <div className="sp-pack" style={{ marginBottom: 14 }}>
          <p className="sp-pack-lead" style={{ margin: 0 }}>
            你在套用《<b>{fromPrompt.title}</b>》这套写法{fromPrompt.tool ? `（${fromPrompt.tool}）` : ""}：
            全文已经取到了（浏览器允许时也放进了剪贴板），按镜粘进你的工具生成；这段片交上去时会挂上这份套餐，套餐页就会出现你这条实测样片。
          </p>
          <p className="muted" style={{ margin: "8px 0 0", fontSize: 12, lineHeight: 1.7 }}>
            这不是这条片必须遵守的稿子 —— 你写自己的分镜就行，套餐只表示「受了它启发」。
          </p>
          <div className="row" style={{ marginTop: 8, gap: 8 }}>
            <a href={`/prompts/${fromPrompt.id}`} className="btn btn-ghost btn-sm">
              回看这份套餐
            </a>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setFromPrompt(null)}>
              这条片不用它
            </button>
          </div>
        </div>
      ) : null}

      {/* 参加命题（v94）：这条片会挂到这一期，所以约束得摆在最上面 —— 交完才发现「要 1～3 镜」就晚了 */}
      {joinTopic ? (
        <div className={`joinbar${joinTopic.closed ? " is-closed" : ""}`} data-join-topic={joinTopic.id}>
          <span className="joinbar-t">
            正在参加：
            <b>{joinTopic.title}</b>
            <span className="muted"> · {joinTopic.deadlineLabel}</span>
          </span>
          <span className="chiprow joinbar-rules">
            <span className="chip">{joinTopic.shots}</span>
            <span className="chip">{joinTopic.duration}</span>
            <span className="chip">{joinTopic.ratio}</span>
          </span>
          {joinTopic.closed ? (
            <p className="joinbar-warn">
              这期已经截止了 —— 交上去不会进这一期，只作为普通作品发布。想参加当期，回{" "}
              <a href="/topic" style={{ color: "inherit" }}>
                专题页
              </a>{" "}
              看现在在收哪一期。
            </p>
          ) : visibility === "private" ? (
            <p className="joinbar-warn">
              你选了「仅自己可见」—— 私密作品不进专题墙，同题的人看不到。想让同题的人看到，交之前改成公开。
            </p>
          ) : (
            <p className="joinbar-note">
              交片后自动挂到这一期，同题墙里就能看到。标题请自拟（别照抄命题），说明里写清你这一镜怎么想的。
            </p>
          )}
          <div className="row" style={{ gap: 8, marginTop: 8 }}>
            <a href={`/topic?t=${encodeURIComponent(joinTopic.id)}`} className="btn btn-ghost btn-sm">
              回看这一期
            </a>
            <button type="button" className="btn btn-ghost btn-sm" onClick={leaveTopic}>
              不参加了
            </button>
          </div>
        </div>
      ) : joinError ? (
        <div className="draftbar" data-join-error>
          <span className="draftbar-t muted">{joinError}</span>
        </div>
      ) : null}

      {draft ? (
        <div className="draftbar">
          <span className="draftbar-t">
            上次写到一半：<b>{draft.label}</b>
            <span className="muted">
              {" "}
              · {fmtWhen(draft.at)} 存的{draft.clips ? ` · 已传 ${draft.clips} 镜` : ""}
            </span>
          </span>
          <span className="draftbar-act">
            <button className="btn btn-primary" onClick={resumeDraft}>
              接着写
            </button>
            <button className="btn btn-ghost" onClick={dropDraft}>
              丢掉
            </button>
          </span>
        </div>
      ) : null}

      <div className="stephead">
        <span className="stepno">1</span>
        <strong>先拆镜</strong>
        <span className="muted">新手建议 1–3 镜、总长 15 秒以内；不写也能直接跳去上传</span>
      </div>
      <QuickShoot
        onApply={(plan) => {
          setQuickPlan(plan);
          setPlanKey((k) => k + 1);
        }}
      />
      <ShotPlan
        key={planKey}
        styleCode={styleCode}
        onChange={setShotPlan}
        initialPlan={quickPlan ?? fromPlan?.plan}
        fromTitle={fromPlan?.title}
        fromFilled={fromPlan?.clips}
      />

      <div className="stephead">
        <span className="stepno">2</span>
        <strong>回填素材</strong>
        <span className="muted">第 1 段对应镜 1，依此类推</span>
      </div>

      <section className="card" style={{ marginTop: "var(--space-4)" }}>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <strong>镜头列表</strong>
          <span className="muted">
            合计 {fmtSec(totalSec)} / 上限 {fmtSec(MAX_TOTAL_SEC)}
          </span>
        </div>

        {quota ? (
          <p className="cl-quota">
            今天还能传 <b>{Math.max(0, quota.perDay - quota.todayCount)}</b> 条 · 本月还剩{" "}
            <b>{Math.floor(Math.max(0, quota.perMonthSec - quota.monthSec) / 60)}</b> 分 · 单条上限{" "}
            {quota.maxAssetSec} 秒
            <span className="cl-quota-why">（不卖条数，限的是存储与搬运）</span>
          </p>
        ) : null}

        <div className="divider" />

        {rows.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            还没有素材。点下面的按钮选视频文件。
          </p>
        ) : (
          <div className="stack" style={{ gap: "var(--space-3)" }}>
            {rows.map((r, i) => (
              <div key={r.key} className="clip-row">
                <strong className="muted">{i + 1}</strong>
                <div style={{ minWidth: 0 }}>
                  <div className="clip-name">{r.name}</div>
                  <div className="clip-meta muted">
                    {r.status === "uploading"
                      ? `上传中 ${Math.round(r.progress * 100)}%`
                      : r.status === "error"
                        ? `失败：${r.error}`
                        : `${r.asset ? `${r.asset.width}×${r.asset.height} · ${fmtSec(r.asset.durationSec)}` : ""}${r.asset && !r.asset.hasAudio ? " · 无音轨（自动补静音）" : ""}`}
                  </div>
                  {r.status === "uploading" ? (
                    <div className="clip-progress" role="progressbar" aria-label={`第 ${i + 1} 段上传进度`} aria-valuenow={Math.round(r.progress * 100)} aria-valuemin={0} aria-valuemax={100}>
                      <i style={{ width: `${Math.round(r.progress * 100)}%` }} />
                    </div>
                  ) : null}
                  {r.status === "ready" ? (
                    <div className="clip-cuts">
                      <label className="clip-cut muted">
                        入点
                        <input
                          className="input"
                          value={r.inSec}
                          onChange={(e) => patch(r.key, { inSec: e.target.value.replace(/[^\d.]/g, "") })}
                          placeholder="0"
                        />
                      </label>
                      <label className="clip-cut muted">
                        出点
                        <input
                          className="input"
                          value={r.outSec}
                          onChange={(e) => patch(r.key, { outSec: e.target.value.replace(/[^\d.]/g, "") })}
                          placeholder="整段"
                        />
                      </label>
                    </div>
                  ) : null}
                </div>
                <div className="clip-acts">
                  <button className="btn" title="上移一段" aria-label="上移一段" onClick={() => move(i, -1)} disabled={i === 0}>
                    ↑
                  </button>
                  <button
                    className="btn"
                    title="下移一段"
                    aria-label="下移一段"
                    onClick={() => move(i, 1)}
                    disabled={i === rows.length - 1}
                  >
                    ↓
                  </button>
                  <button
                    className="btn btn-ghost"
                    title="移除这段素材"
                    aria-label={`移除第 ${i + 1} 段素材`}
                    onClick={() => setRows((prev) => prev.filter((x) => x.key !== r.key))}
                  >
                    ×
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="row" style={{ marginTop: "var(--space-4)" }}>
          <input
            ref={inputRef}
            type="file"
            accept="video/*"
            multiple
            hidden
            onChange={(e) => void onPick(e.target.files)}
          />
          <button className="btn" onClick={() => inputRef.current?.click()}>
            + 选择视频
          </button>
          <span className="muted" style={{ fontSize: "var(--text-xs)" }}>
            支持 mp4 / mov / webm，串行上传
          </span>
        </div>
      </section>

      <div className="stephead">
        <span className="stepno">3</span>
        <strong>交片</strong>
        <span className="muted">标题、说明、可见性、风格 —— 标了风格才能被精选页筛到</span>
      </div>

      <section className="card stack" style={{ marginTop: "var(--space-4)" }}>
        <label className="stack" style={{ gap: "var(--space-2)" }}>
          <span className="muted">标题（2～60 字）</span>
          <input
            className="input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={60}
            placeholder="例如：他犹豫的那三秒"
          />
        </label>
        <label className="stack" style={{ gap: "var(--space-2)" }}>
          <span className="muted">创作说明（选填）</span>
          <textarea
            className="input"
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={500}
            placeholder="用了什么镜头语言？想表达什么？"
          />
        </label>

        {/* 封面：默认横屏 16:9 —— 指定抽帧秒数，或自己传一张图 */}
        <div className="stack" style={{ gap: "var(--space-2)" }}>
          <span className="muted">封面（默认横屏 16:9）</span>
          <div style={{ display: "flex", gap: 12, alignItems: "flex-start", flexWrap: "wrap" }}>
            <div
              style={{
                flex: "0 0 220px",
                maxWidth: "100%",
                aspectRatio: "16 / 9",
                borderRadius: 10,
                overflow: "hidden",
                border: "1px solid var(--line2)",
                background: "rgba(var(--overlay), .06)",
                display: "grid",
                placeItems: "center",
                textAlign: "center",
                padding: 8,
              }}
            >
              {coverAsset ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={coverAsset.url}
                  alt="封面预览"
                  style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                />
              ) : (
                <span className="muted" style={{ fontSize: "var(--text-xs)", lineHeight: 1.5 }}>
                  出片后从第 {coverTimeSec || "1"} 秒抽一帧
                  <br />
                  16:9 · 1280×720
                </span>
              )}
            </div>
            <div className="stack" style={{ gap: 8, flex: 1, minWidth: 220 }}>
              <div className="chiprow">
                <button
                  type="button"
                  className="chip"
                  onClick={() => coverInputRef.current?.click()}
                  disabled={coverBusy}
                >
                  {coverBusy ? "上传中…" : coverAsset ? "换一张封面图" : "上传封面图（选填）"}
                </button>
                {coverAsset ? (
                  <button type="button" className="chip" onClick={clearCover}>
                    改回自动抽帧
                  </button>
                ) : null}
              </div>
              <input
                ref={coverInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void uploadCover(f);
                }}
              />
              {coverAsset ? null : (
                <label className="stack" style={{ gap: 6 }}>
                  <span className="muted" style={{ fontSize: "var(--text-xs)" }}>
                    从成片第几秒抽一帧（0.5～60 秒，默认 1 秒）
                  </span>
                  <input
                    className="input"
                    type="number"
                    min={0.5}
                    max={60}
                    step={0.5}
                    value={coverTimeSec}
                    onChange={(e) => setCoverTimeSec(e.target.value)}
                    style={{ maxWidth: 120 }}
                  />
                </label>
              )}
              {coverError ? <p className="error">{coverError}</p> : null}
              <span className="muted" style={{ fontSize: "var(--text-xs)" }}>
                封面统一按 16:9 出（1280×720），信息流卡片上不补黑边。不设就默认从第 1 秒抽一帧；竖屏片子会取画面中间那块。
              </span>
            </div>
          </div>
        </div>

        {error ? <p className="error">{error}</p> : null}

        <div className="stack" style={{ gap: "var(--space-2)" }}>
          <span className="muted">谁可以看</span>
          <div className="vispick">
            <button
              type="button"
              className={`visopt${visibility === "public" ? " on" : ""}`}
              onClick={() => setVisibility("public")}
            >
              <b>公开</b>
              <span>进首页信息流和刷片，专题里也能被推荐</span>
            </button>
            <button
              type="button"
              className={`visopt${visibility === "private" ? " on" : ""}`}
              onClick={() => setVisibility("private")}
            >
              <b>仅自己可见</b>
              <span>只存在你的账号里，随时可以再改成公开</span>
            </button>
          </div>
        </div>

        <div className="stack" style={{ gap: "var(--space-2)" }}>
          <span className="muted">这条片用了哪种风格（选填）</span>
          <div className="chiprow">
            <button
              type="button"
              className={`chip${styleCode === "" ? " on" : ""}`}
              onClick={() => setStyleCode("")}
            >
              不标注
            </button>
            {STYLES.map((s) => (
              <button
                key={s.code}
                type="button"
                className={`chip${styleCode === s.code ? " on" : ""}`}
                onClick={() => setStyleCode(s.code)}
                title={s.mood}
              >
                {s.code} {s.name.split(/[·\s]/)[0]}
              </button>
            ))}
          </div>
          <span className="muted" style={{ fontSize: "var(--text-xs)" }}>
            标了风格，播放页会显示一枚风格签，别人点开能直接看这套参数和提示词。不标也可以交。{" "}
            <Link href="/style" style={{ color: "inherit", textDecoration: "underline" }}>
              先去风格馆
            </Link>
          </span>
        </div>

        {/* 四维标签的另外三维：题材 / 技法 / 情绪。一个维度只挂一个，可以不选 */}
        {(["B", "C", "D"] as const).map((dim) => {
          const meta = TAG_DIMS.find((d) => d.dim === dim)!;
          const opts = optionsOfDim(dim);
          const cur = tagPick[dim];
          return (
            <div className="stack" key={dim} style={{ gap: "var(--space-2)" }}>
              <span className="muted">
                {meta.label} · {meta.q}（选填，选一个）
              </span>
              <div className="chiprow">
                <button
                  type="button"
                  className={`chip${cur === "" ? " on" : ""}`}
                  onClick={() => setTagPick((p) => ({ ...p, [dim]: "" }))}
                >
                  不标注
                </button>
                {opts.map((o) => (
                  <button
                    key={o.code}
                    type="button"
                    className={`chip${cur === o.code ? " on" : ""}`}
                    onClick={() => setTagPick((p) => ({ ...p, [dim]: cur === o.code ? "" : o.code }))}
                    title={o.note}
                  >
                    {o.code} {o.name}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
        <span className="muted" style={{ fontSize: "var(--text-xs)" }}>
          四个维度各一个标签，作品才会被风格馆筛到。少标一个也能交，但筛选时就少了这一路入口。
        </span>

        <span className="muted" style={{ fontSize: "var(--text-xs)" }}>
          标题、说明、风格和标签会自己存在这台设备上；关掉页面再回来，顶上会问你要不要接着写。
        </span>

        <button className="btn btn-primary" onClick={() => void submit()} disabled={submitting}>
          {submitting ? "提交中…" : "提交并开始拼接"}
        </button>
      </section>
    </div>
  );
}
