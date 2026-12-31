/**
 * AI 结构化反馈 v1 的「输出格式对照」验收（F-10.1 / F-10.2 / F-10.3）。
 *
 * 需求要的是：镜头数 / 平均镜长 / 镜长曲线 / 节奏 / 与命题的偏离度，
 * 再输出四段「你在表达什么 · 3 个具体问题 · 2 个可执行改法 · 1 部参考片」。
 * 这个脚本不去看卡片长什么样（那是 check-theme 的事），只把**接口吐出来的 JSON**
 * 按上面那张清单逐条比对，缺什么就红什么 —— 免得「页面上挺像」但字段其实没落地。
 *
 * 用法：pnpm exec node scripts\check-diagnosis.mjs
 * 前置：web 在 3000、worker 在跑、PG 已启动、ffmpeg 在 D:\WORK\doubaorj\ffmpeg\bin
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";

const BASE = process.argv[2] ?? "http://127.0.0.1:3000";
const EMAIL = process.argv[3] ?? null;
const PASS = "pass12345";
const FF = "D:\\WORK\\doubaorj\\ffmpeg\\bin\\ffmpeg.exe";
const PSQL = "D:\\WORK\\doubaorj\\pgsql\\bin\\psql.exe";
const DB = "daoyan_dev";
const DIR = "D:\\WORK\\doubaorj\\storage\\_diag";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok, extra });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`);
}

/** psql 取一列文本，省得为了验收再引一个 pg 客户端 */
function sql(q) {
  const r = spawnSync(PSQL, ["-h", "127.0.0.1", "-U", "postgres", "-d", DB, "-t", "-A", "-c", q], {
    env: { ...process.env, PGPASSWORD: "postgres" },
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`psql 失败: ${r.stderr}`);
  return r.stdout.trim();
}

/** 四段不等长：3.0 / 1.2 / 0.6 / 2.4 —— 故意做出「忽快忽慢」，好让节奏那几条规则有机会命中 */
const CLIPS = [
  { name: "d1.mp4", w: 1080, h: 1920, t: 3.0 },
  { name: "d2.mp4", w: 1080, h: 1920, t: 1.2 },
  { name: "d3.mp4", w: 1080, h: 1920, t: 0.6 },
  { name: "d4.mp4", w: 1080, h: 1920, t: 2.4 },
];

async function login(email) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASS }),
  });
  if (!r.ok) throw new Error(`登录失败 status=${r.status}`);
  const setCookie = r.headers.getSetCookie?.() ?? [r.headers.get("set-cookie")];
  const cookie = setCookie.map((c) => c.split(";")[0]).filter(Boolean).join("; ");
  if (!cookie) throw new Error("没拿到 session cookie");
  return cookie;
}

/** 默认开一个当天的新号：上传有「每天 5 条」的额度，用老账号会被自己的额度挡住 */
async function freshAccount() {
  const email = `diag${Math.floor(Math.random() * 99999)}@test.local`;
  const r = await fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASS, nickname: "诊断格式验收" }),
  });
  if (!r.ok) throw new Error(`注册失败 status=${r.status} ${await r.text()}`);
  return { email, cookie: await login(email) };
}

async function upload(cookie, path, name) {
  const buf = (await import("node:fs")).readFileSync(path);
  const r = await fetch(`${BASE}/api/uploads?filename=${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { cookie, "content-type": "video/mp4" },
    body: buf,
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`上传失败 ${name}: ${JSON.stringify(j)}`);
  return j.asset;
}

try {
  mkdirSync(DIR, { recursive: true });
  for (const c of CLIPS) {
    const out = `${DIR}\\${c.name}`;
    const r = spawnSync(FF, [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", `testsrc2=size=${c.w}x${c.h}:rate=30`,
      "-t", String(c.t), "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", out,
    ]);
    if (r.status !== 0) throw new Error(`ffmpeg 生成 ${c.name} 失败: ${r.stderr?.toString()}`);
  }
  check("造出 4 段不等长素材（3.0 / 1.2 / 0.6 / 2.4 秒）", true);

  const account = EMAIL ? { email: EMAIL, cookie: await login(EMAIL) } : await freshAccount();
  const cookie = account.cookie;
  check("登录拿到 session", true, account.email);

  const assets = [];
  for (const c of CLIPS) assets.push(await upload(cookie, `${DIR}\\${c.name}`, c.name));
  check("四段素材都入库（都有真时长）", assets.every((a) => a.durationSec > 0.4), assets.map((a) => a.durationSec).join(" / "));

  const body = {
    title: "结构化反馈格式对照",
    description: "自动验收：四段不等长，用来验 3 问题 / 2 改法 / 1 参考片",
    clips: assets.map((a) => ({ assetId: a.id, inSec: null, outSec: null })),
  };
  const vr = await fetch(`${BASE}/api/videos`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const vj = await vr.json();
  if (!vr.ok) throw new Error(`投稿失败: ${JSON.stringify(vj)}`);
  const videoId = vj.videoId;
  check("投稿成功（四镜合计 7.2s）", true, videoId);

  // 每条成片都会自动跑一遍浅诊断（F-10.12「基础反馈永远免费、人人都有」），
  // 所以这里不去抢 POST（会和自动那次撞车，导致 job 行被「只留最新一条」顶掉），
  // 直接等这条片子的自动诊断跑完，再从库里读它写进去的结构化结果。
  let result = null;
  let diagId = null;
  for (let i = 0; i < 40; i++) {
    await sleep(3000);
    const row = sql(
      `select id || '|' || coalesce(score::text,'') from diagnoses where video_id='${videoId}' and depth='shallow' and status='done' order by created_at desc limit 1`,
    );
    if (row) {
      const [id, scoreText] = [row.slice(0, row.indexOf("|")), row.slice(row.indexOf("|") + 1)];
      diagId = id;
      result = JSON.parse(scoreText);
      break;
    }
    const failed = sql(
      `select coalesce(error,'') from diagnoses where video_id='${videoId}' and status='failed' order by created_at desc limit 1`,
    );
    if (failed) throw new Error(`自动诊断失败: ${failed}`);
  }
  if (!result) throw new Error("120 秒内没等到自动诊断结果");
  check("成片一发布就自动出了浅诊断（不用用户点）", true, `diag=${diagId}`);

  // 手动「重新诊断」链路也要能走通：POST 拿 jobId → 轮询；
  // 万一被更新的一版取代（410），也算通过 —— 那说明结论已经更新，页面刷新即可
  const pr = await fetch(`${BASE}/api/diagnosis`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ videoId }),
  });
  const pj = await pr.json();
  check("手动重诊断能排上队（202 + jobId）", pr.status === 202 && !!pj.jobId, `status=${pr.status}`);
  if (pj.jobId) {
    let manual = "queued";
    for (let i = 0; i < 25; i++) {
      await sleep(2000);
      const r = await fetch(`${BASE}/api/diagnosis/${pj.jobId}`, { headers: { cookie } });
      const j = await r.json();
      if (r.status === 410 || j.superseded) { manual = "superseded"; break; }
      if (j.status === "done") { manual = "done"; break; }
      if (j.status === "failed") { manual = "failed"; break; }
    }
    check("手动重诊断的轮询有明确结局（done 或被更新的一版取代，而不是一直转圈）",
      manual === "done" || manual === "superseded", `结局=${manual}`);
  }

  // —— 格式对照：先查外壳 ——
  check("版本/档位/引擎对得上（version=1 · level=shallow · engine=rule-v1）",
    result.version === 1 && result.level === "shallow" && result.engine === "rule-v1",
    `v${result.version} ${result.level} ${result.engine}`);

  const shots = result.shots ?? [];
  check("① 镜头数有了（shots 数组 = 实际镜数）", shots.length >= 4, `shots=${shots.length}`);
  const durs = shots.map((s) => s.dur);
  const avg = durs.reduce((a, b) => a + b, 0) / Math.max(1, durs.length);
  check("② 镜长曲线有了（每镜都带 start/dur，能画柱状图）",
    shots.every((s) => typeof s.start === "number" && typeof s.dur === "number" && s.dur > 0),
    `durs=${durs.map((d) => d.toFixed(2)).join(" / ")}`);
  check("③ 平均镜长能从 shots 复算出来（与卡片口径一致）", avg > 0.4 && avg < 4,
    `avg=${avg.toFixed(2)}s total=${durs.reduce((a, b) => a + b, 0).toFixed(2)}s`);
  check("④ 节奏结论落在 headline 里（不猜情绪，只说结构）",
    typeof result.headline === "string" && result.headline.length >= 8, result.headline);

  // —— 四段输出 ——
  const problems = result.problems ?? [];
  check("⑤ 第二段：问题不超过 3 条且不少于 1 条", problems.length >= 1 && problems.length <= 3, `problems=${problems.length}`);
  check("⑥ 每条问题都带「证据 + 为什么 + 严重度」",
    problems.every((p) => p.title && p.evidence && p.why && ["high", "mid", "low"].includes(p.severity)),
    problems.map((p) => `${p.title}[${p.severity}]`).join(" | "));
  check("⑦ 证据能指到具体镜头或时间码（不是泛泛而谈）",
    problems.every((p) => /第\s*\d+\s*镜|\d+(\.\d+)?\s*s|镜头\s*\d+/.test(p.evidence)),
    "");

  const fixes = result.fixes ?? [];
  check("⑧ 第三段：改法正好 2 条以内且不少于 1 条", fixes.length >= 1 && fixes.length <= 2, `fixes=${fixes.length}`);
  check("⑨ 每条改法都是可执行动作（以动词开头，不是形容词）",
    fixes.every((f) => /^(去|加|换|提前|延后|压到|放到|砍|补|拆|重拍|提亮|降低|把|给|让|缩短|拉长|调)/.test(f.action)),
    fixes.map((f) => f.action.slice(0, 14)).join(" | "));
  check("⑩ 改法都指向某条问题（forProblem 对得上）",
    fixes.every((f) => f.forProblem && problems.some((p) => p.title.includes(f.forProblem) || f.forProblem.includes(p.title.slice(0, 2)))),
    fixes.map((f) => f.forProblem).join(" | "));

  check("⑪ 第四段：1 部参考片，带片名 / 看哪一场 / 为什么",
    !!result.refFilm && !!result.refFilm.title && !!result.refFilm.scene && !!result.refFilm.why,
    result.refFilm ? result.refFilm.title : "null");

  const checks = result.checks ?? [];
  check("⑫ 与命题的偏离度有了（checks 逐项打勾，含 detail）",
    checks.length > 0 && checks.every((c) => c.label && typeof c.pass === "boolean"),
    checks.map((c) => `${c.pass ? "✓" : "✕"}${c.label}`).join(" | "));
  check("⑬ 没挂命题时走全站通用口径（topicScope.bound=false）",
    result.topicScope && result.topicScope.bound === false, JSON.stringify(result.topicScope ?? null));

  check("⑭ 命中的规则 id 存住了（可复算、可 A/B）", Array.isArray(result.rules) && result.rules.length > 0,
    (result.rules ?? []).join(","));
  check("⑮ 下一步改什么（plan 按顺序给步骤）",
    Array.isArray(result.plan) && result.plan.length > 0 && result.plan.every((p) => p.step && p.action),
    (result.plan ?? []).map((p) => `${p.step}.${p.action.slice(0, 10)}`).join(" | "));
  check("⑯ 第一版没有上一版 → diff 为 null（第二次诊断才出对比）", result.diff == null, `diff=${JSON.stringify(result.diff ?? null)}`);

  // —— 明确「还欠什么」，别让格式对照变成自我感觉良好 ——
  const pending = [
    ["景别分布", "免费版按 11.8.6 不做景别判定，留给深度诊断（要逐帧看人）"],
    ["与命题关键词的匹配度", "已用 checks 做结构约束口径（镜头数/时长/画幅），语义关键词匹配留给深度版"],
  ];
  console.log("\n格式对照里尚未落地的项（都已在需求文档标注为深度版范围）：");
  for (const [k, why] of pending) console.log(`  ⏳ ${k} —— ${why}`);

  console.log(`\n这条片子：${BASE}/watch/${videoId}`);
} catch (e) {
  console.error("FAILED: " + e.message);
  results.push({ name: "runner", ok: false, extra: e.message });
}

const bad = results.filter((r) => !r.ok);
console.log(`\n${bad.length ? "FAILED" : "ALL PASS"}  ${results.length - bad.length}/${results.length}`);
if (bad.length) process.exitCode = 1;
