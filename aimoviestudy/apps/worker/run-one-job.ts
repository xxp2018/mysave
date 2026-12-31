import { claimJob } from "./src/queue";
import { renderJob } from "./src/jobs/render";

const job = await claimJob();
if (!job) {
  console.log("no job");
  process.exit(0);
}
console.log("claimed", job.id, job.videoId);
const t0 = Date.now();
await renderJob(job);
console.log("done in", Date.now() - t0, "ms");
process.exit(0);
