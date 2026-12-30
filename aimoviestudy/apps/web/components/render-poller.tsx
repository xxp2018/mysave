"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

interface JobDto {
  status: string;
  error?: string | null;
}

/** 制作中时轮询任务状态，完成或彻底失败就刷新页面 */
export function RenderPoller({ videoId, initialJob }: { videoId: string; initialJob: JobDto | null }) {
  const router = useRouter();
  const [job, setJob] = useState<JobDto | null>(initialJob);
  const [ticks, setTicks] = useState(0);

  useEffect(() => {
    if (job?.status === "done") {
      router.refresh();
      return;
    }
    const timer = setInterval(async () => {
      try {
        const res = await fetch(`/api/videos/${videoId}`, { cache: "no-store" });
        const data = (await res.json()) as { ok: boolean; video?: { status: string }; job?: JobDto };
        if (data.ok) {
          setJob(data.job ?? null);
          setTicks((t) => t + 1);
          if (data.video?.status === "published" || data.video?.status === "draft") {
            router.refresh();
          }
        }
      } catch {
        /* 网络抖动忽略，下一轮继续 */
      }
    }, 2500);
    return () => clearInterval(timer);
  }, [videoId, job?.status, router]);

  return (
    <div className="card" style={{ marginTop: "var(--space-4)" }}>
      <div className="row">
        <span className="tag">{job?.status === "failed" ? "失败" : "制作中"}</span>
        <span className="muted">第 {ticks + 1} 次检查 · 每 2.5 秒自动刷新</span>
      </div>
      <p className="muted" style={{ marginBottom: 0, lineHeight: 1.8 }}>
        {job?.status === "failed"
          ? `拼接失败：${job.error ?? "未知原因"}。系统会自动重试，超过 3 次就退回草稿。`
          : "正在把每段素材统一成 1080×1920 / 30fps 再拼接，30 秒左右的成片通常 1～2 分钟出片。"}
      </p>
    </div>
  );
}
