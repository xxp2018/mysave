import { claimDiagnosisJob, claimJob, requeueStale } from "./queue";
import { renderJob } from "./jobs/render";
import { runDiagnosisJob } from "./jobs/diagnosis-job";

const POLL_INTERVAL_MS = Number(process.env.WORKER_POLL_MS ?? 2000);

let stopping = false;

async function loop(): Promise<void> {
  const recovered = await requeueStale();
  if (recovered) console.log(`[worker] 回收 ${recovered} 条超时任务`);

  console.log("[worker] 已启动，监听 render_jobs（拼接 / 转码）与 diagnoses（看片诊断）");

  while (!stopping) {
    try {
      // 出片优先：它是用户等待中的主链路
      const job = await claimJob();
      if (job) {
        const t0 = Date.now();
        await renderJob(job);
        console.log(`[worker] 渲染任务 ${job.id} 用时 ${Date.now() - t0}ms`);
        continue;
      }

      const diag = await claimDiagnosisJob();
      if (diag) {
        const t0 = Date.now();
        await runDiagnosisJob(diag);
        console.log(`[worker] 诊断任务 ${diag.id} 用时 ${Date.now() - t0}ms`);
        continue;
      }

      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
    } catch (err) {
      console.error("[worker] 轮询异常", err instanceof Error ? err.message : String(err));
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
  process.exit(0);
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    console.log(`[worker] 收到 ${signal}，处理完当前任务后退出`);
    stopping = true;
  });
}

loop().catch((err) => {
  console.error("[worker] 启动失败", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
