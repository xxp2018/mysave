import { and, eq, lt, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { diagnoses, renderJobs } from "@repo/db/schema";

export interface ClaimedJob {
  id: string;
  videoId: string;
  attempts: number;
  maxAttempts: number;
  payload: {
    clips?: Array<{ storageKey: string; inSec?: number | null; outSec?: number | null }>;
    /** 投稿时选的封面取帧秒数（默认 1 秒） */
    coverTimeSec?: number | null;
    /** 投稿时上传的自定义封面图（对象 key），有它就不用抽帧 */
    coverImageKey?: string | null;
  } | null;
}

/**
 * 用 FOR UPDATE SKIP LOCKED 抢一条待办，天然支持多 worker 并行不抢同一条。
 * 顺手把卡在 running 超过 15 分钟的任务当作超时回收，避免进程被杀后任务永久挂住。
 */
export async function claimJob(): Promise<ClaimedJob | null> {
  const rows = await db.execute<{
    id: string;
    video_id: string;
    attempts: number;
    max_attempts: number;
    payload: unknown;
  }>(sql`
    with picked as (
      select id from render_jobs
      where (
        status = 'queued'
        or (status = 'failed' and attempts < max_attempts)
        or (status = 'running' and started_at < now() - interval '15 minutes')
      )
      order by created_at
      limit 1
      for update skip locked
    )
    update render_jobs j
    set status = 'running', attempts = j.attempts + 1, started_at = now(), updated_at = now(), error = null
    from picked
    where j.id = picked.id
    returning j.id, j.video_id, j.attempts, j.max_attempts, j.payload
  `);

  const row = (rows as unknown as { rows: Array<Record<string, unknown>> }).rows?.[0];
  if (!row) return null;

  return {
    id: String(row.id),
    videoId: String(row.video_id),
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts),
    payload: (row.payload as ClaimedJob["payload"]) ?? null,
  };
}

/** 兜底清理：超时未回收的任务直接放回队列（worker 启动时跑一次） */
export async function requeueStale(): Promise<number> {
  const res = await db
    .update(renderJobs)
    .set({ status: "queued", updatedAt: new Date() })
    .where(and(eq(renderJobs.status, "running"), lt(renderJobs.startedAt, new Date(Date.now() - 15 * 60 * 1000))))
    .returning({ id: renderJobs.id });
  return res.length;
}

export async function markDone(jobId: string, outputPath: string): Promise<void> {
  await db
    .update(renderJobs)
    .set({ status: "done", outputPath, finishedAt: new Date(), updatedAt: new Date() })
    .where(eq(renderJobs.id, jobId));
}

export async function markFailed(jobId: string, error: string): Promise<void> {
  await db
    .update(renderJobs)
    .set({ status: "failed", error: error.slice(0, 2000), finishedAt: new Date(), updatedAt: new Date() })
    .where(eq(renderJobs.id, jobId));
}

/* ---------------------------------------------------------------------------
 * 诊断队列：不引 Redis，直接把 diagnoses 表当队列（status=queued 即待办）
 * ------------------------------------------------------------------------- */

export interface ClaimedDiagnosisJob {
  id: string;
  videoId: string | null;
  userId: string;
  depth: string;
}

/** 抢一条待诊断（同一时刻只有一个 worker 拿到它） */
export async function claimDiagnosisJob(): Promise<ClaimedDiagnosisJob | null> {
  const rows = await db.execute<{
    id: string;
    video_id: string | null;
    user_id: string;
    depth: string;
  }>(sql`
    with picked as (
      select id from diagnoses
      where status = 'queued'
      order by created_at
      limit 1
      for update skip locked
    )
    update diagnoses d
    set status = 'running', updated_at = now()
    from picked
    where d.id = picked.id
    returning d.id, d.video_id, d.user_id, d.depth
  `);

  const row = (rows as unknown as { rows: Array<Record<string, unknown>> }).rows?.[0];
  if (!row) return null;

  return {
    id: String(row.id),
    videoId: row.video_id == null ? null : String(row.video_id),
    userId: String(row.user_id),
    depth: String(row.depth),
  };
}

export async function finishDiagnosisJob(
  id: string,
  score: Record<string, unknown>,
  summary: string,
): Promise<void> {
  await db
    .update(diagnoses)
    .set({ status: "done", score, summary, error: null, updatedAt: new Date() })
    .where(eq(diagnoses.id, id));
}

export async function failDiagnosisJob(id: string, error: string): Promise<void> {
  await db
    .update(diagnoses)
    .set({ status: "failed", error: error.slice(0, 2000), updatedAt: new Date() })
    .where(eq(diagnoses.id, id));
}
