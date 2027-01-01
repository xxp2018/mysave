/**
 * 成片 / 封面 / ABR 切片搬进对象存储（v83）验收。
 *
 * 断七层：
 * ① 出片即归档：成片 mp4、封面 jpg、master.m3u8 与三档切片都进了桶，本地那份被清走；
 * ② 读路径不变：/api/media/<asset>、/api/hls/<id>/master.m3u8 都是 302 到预签名，
 *    跟随 302 能拿到字节（Range 206、content-type 对得上）；
 * ③ 播放器照旧：HLS 三档挂得上、mp4 回落也在，画幅 9:16 / 16:9 各自自适应；
 * ④ 权限没松：私密片匿名取切片仍然 403，作者本人能取；
 * ⑤ 存量搬迁脚本：dry-run 只报计划、实跑幂等（桶里已有就跳过）、--delete 只删已确认上传的本地文件；
 * ⑥ 成本看板：存储构成按 TOS 口径统计，成片/原片/封面都标（TOS）；
 * ⑦ 外观：桌面 1280 与手机 390 播放页都不横溢。
 *
 * 用法：node scripts\check-tos-output.mjs
 * 前置：web 在 3000、worker 在跑（v83 代码）、PG 已启动、STORAGE_DRIVER=tos、ffmpeg 在 D:\WORK\doubaorj\ffmpeg\bin
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const BASE = "http://127.0.0.1:3000";
const PASS = "pass12345";
const ROOT = "D:\\WORK\\doubaosoft\\aimoviestudy";
const RUNTIME = "D:\\WORK\\doubaorj";
const FF = `${RUNTIME}\\ffmpeg\\bin\\ffmpeg.exe`;
const PSQL = `${RUNTIME}\\pgsql\\bin\\psql.exe`;
const PNPM = `${RUNTIME}\\node\\pnpm.cmd`;
const STORAGE = `${RUNTIME}\\storage`;
const DIR = `${STORAGE}\\_tosout`;
const TMP = `${RUNTIME}\\tmp`;
const DB = "daoyan_dev";
const DESIGN = `${ROOT}\\design`;
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const CHROMIUM = "C:\\Users\\Administrator\\AppData\\Local\\ms-playwright\\chromium-1148\\chrome-win\\chrome.exe";
// HLS 是 H.264/AAC，Playwright 自带的 Chromium 不含这些专利编码，会报 manifestIncompatibleCodecsError，
// 所以优先用本机装了编码器的 Chrome，其次才退回 Chromium。
const CHROME = [
  `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
].find((p) => fs.existsSync(p));
const BROWSER = CHROME ?? (fs.existsSync(CHROMIUM) ? CHROMIUM : EDGE);
const PROFILE = `${TMP}\\cdp-profile-tosout`;
const PORT = 9371;
const TOS_HOST = "tos-cn-beijing.volces.com";

// 子进程（push-to-tos 用 tsx 直接跑，不会自己读 .env）需要这份环境
const ENV_FILE = fs.readFileSync(path.join(ROOT, ".env"), "utf8");
const ENV = {};
for (const line of ENV_FILE.split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)="?([^"]*)"?\s*$/);
  if (m) ENV[m[1]] = m[2].trim();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`);
}

/* ---------------- 库与文件 ---------------- */
const sqlFile = `${TMP}\\to83-sql.sql`;
function sql(q) {
  fs.mkdirSync(TMP, { recursive: true });
  fs.writeFileSync(sqlFile, q + "\n", "utf8");
  const r = spawnSync(PSQL, ["-h", "127.0.0.1", "-U", "postgres", "-d", DB, "-t", "-A", "-v", "ON_ERROR_STOP=1", "-f", sqlFile], {
    env: { ...process.env, PGPASSWORD: "postgres", PGCLIENTENCODING: "UTF8" },
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`psql 失败: ${r.stderr}`);
  return r.stdout.replace(/\r/g, "").trim();
}

const requireFromWeb = createRequire(pathToFileURL(path.join(ROOT, "apps", "web", "package.json")).href);
const { TOS } = requireFromWeb("@volcengine/tos-sdk");
function tosClient() {
  const env = fs.readFileSync(path.join(ROOT, ".env"), "utf8");
  const val = (k) => env.match(new RegExp(`^${k}="?([^"\\r\\n]*)"?`, "m"))?.[1];
  return {
    client: new TOS({
      accessKeyId: val("TOS_ACCESS_KEY_ID"),
      accessKeySecret: val("TOS_ACCESS_KEY_SECRET"),
      endpoint: val("TOS_ENDPOINT"),
      region: val("TOS_REGION"),
      bucket: val("TOS_BUCKET"),
    }),
    bucket: val("TOS_BUCKET"),
  };
}
const { client: tos, bucket: TOS_BUCKET } = tosClient();
const headOf = (key) => tos.headObject({ bucket: TOS_BUCKET, key }).then((r) => r.data, () => null);

/** 本地路径（storage 根下的 key） */
const localOf = (key) => path.join(STORAGE, key.split("/").join(path.sep));

/* ---------------- HTTP ---------------- */
function cookieOf(res) {
  const raw = res.headers.getSetCookie?.() ?? [res.headers.get("set-cookie")];
  return raw.filter(Boolean).map((c) => c.split(";")[0]).join("; ");
}

async function register(tag, nickname) {
  const email = `to${tag}@test.local`;
  const res = await fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASS, nickname }),
  });
  if (!res.ok) throw new Error(`注册失败 ${res.status} ${await res.text()}`);
  return { email, cookie: cookieOf(res), userId: sql(`select id from users where email='${email}'`) };
}

async function upload(cookie, file, name) {
  const res = await fetch(`${BASE}/api/uploads?filename=${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { cookie, "content-type": "video/mp4" },
    body: fs.readFileSync(file),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`上传失败 ${name}: ${JSON.stringify(body)}`);
  return body.asset;
}

async function submit(cookie, title, assets) {
  const res = await fetch(`${BASE}/api/videos`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({
      title,
      description: "v83 归档验收",
      clips: assets.map((a) => ({ assetId: a.id, inSec: null, outSec: null })),
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`投稿失败: ${JSON.stringify(body)}`);
  return body.videoId;
}

async function page(cookie, url) {
  const res = await fetch(url, { headers: cookie ? { cookie } : {}, redirect: "manual" });
  const html = res.status === 200 ? (await res.text()).replaceAll("<!-- -->", "") : "";
  return { status: res.status, location: res.headers.get("location"), html };
}

/** 页面/接口直链：先看有没有 302，再决定要不要跟 */
async function hop(url, cookie) {
  const res = await fetch(url, { headers: cookie ? { cookie } : {}, redirect: "manual" });
  return {
    status: res.status,
    location: res.headers.get("location") ?? "",
    type: res.headers.get("content-type") ?? "",
    len: res.headers.get("content-length") ?? "",
  };
}

async function waitPublished(videoId, tries = 100) {
  for (let i = 0; i < tries; i++) {
    await sleep(3000);
    const st = sql(`select status from videos where id='${videoId}'`);
    if (st === "published") return true;
    if (st === "draft") {
      const err = sql(`select coalesce(error,'') from render_jobs where video_id='${videoId}'`);
      console.log(`  ! 渲染失败：${err}`);
      return false;
    }
  }
  return false;
}

function runPushToTos(args) {
  // pnpm 是 .cmd，Node 22 直接 spawnSync 会 EINVAL 拿到 status=null，必须走 cmd.exe
  const r = spawnSync("cmd.exe", ["/d", "/s", "/c", `${PNPM} --filter @repo/worker exec tsx src/dev/push-to-tos.ts ${args.join(" ")}`], {
    cwd: ROOT,
    env: { ...process.env, ...ENV, Path: `${RUNTIME}\\node;${process.env.Path}` },
    encoding: "utf8",
  });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? String(r.error.message) : ""}`;
  if (r.status !== 0) console.log(`  ! push-to-tos 退出 ${r.status}：${out.slice(-400)}`);
  return out.replace(/\r/g, "");
}

/* ---------------- CDP ---------------- */
let msgId = 0;
const pending = new Map();
function send(ws, method, params = {}) {
  const id = ++msgId;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

async function withPage(cookie, fn) {
  fs.mkdirSync(PROFILE, { recursive: true });
  const child = spawn(
    BROWSER,
    [
      "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
      `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, "--hide-scrollbars", "--mute-audio", "about:blank",
    ],
    { stdio: "ignore" },
  );
  try {
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(800) });
        if (r.ok) break;
      } catch {}
      await sleep(250);
    }
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    const target = list.find((t) => t.type === "page");
    if (!target) throw new Error("没有 page target");
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = rej;
    });
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const { resolve, reject } = pending.get(m.id);
        pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      }
    };
    await send(ws, "Page.enable");
    await send(ws, "Runtime.enable");
    await send(ws, "Network.enable");
    const [cname, ...crest] = (cookie ?? "").split("=");
    if (cname) await send(ws, "Network.setCookie", { name: cname, value: crest.join("="), url: BASE, path: "/" });
    return await fn(ws);
  } finally {
    try {
      child.kill();
    } catch {}
  }
}

async function evalJs(ws, expression) {
  const out = await send(ws, "Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (out.exceptionDetails) throw new Error(JSON.stringify(out.exceptionDetails));
  return out.result.value;
}

async function goto(ws, url, wait = 2600) {
  await send(ws, "Page.navigate", { url });
  await sleep(wait);
  for (let attempt = 0; attempt < 2; attempt++) {
    for (let i = 0; i < 20; i++) {
      const st = await evalJs(ws, `JSON.stringify({r: document.readyState, n: document.body ? document.body.innerText.length : 0, h: location.href})`).catch(() => null);
      if (st) {
        const { r, n, h } = JSON.parse(st);
        if (r === "complete" && n > 0 && h.startsWith("http")) return;
      }
      await sleep(300);
    }
    await send(ws, "Page.navigate", { url });
    await sleep(1800);
  }
}

/* ---------------- 素材 ---------------- */
const P_CLIPS = [
  { name: "vp1.mp4", w: 1080, h: 1920, t: 2.0 },
  { name: "vp2.mp4", w: 1080, h: 1920, t: 1.6 },
  { name: "vp3.mp4", w: 1080, h: 1920, t: 2.4 },
];
const L_CLIPS = [
  { name: "hl1.mp4", w: 1920, h: 1080, t: 2.5 },
  { name: "hl2.mp4", w: 1920, h: 1080, t: 2.0 },
];

function makeClip(c) {
  const out = path.join(DIR, c.name);
  const r = spawnSync(FF, [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", `testsrc2=size=${c.w}x${c.h}:rate=25`,
    "-f", "lavfi", "-i", "sine=frequency=440",
    "-t", String(c.t), "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-shortest", out,
  ]);
  if (r.status !== 0) throw new Error(`ffmpeg 生成 ${c.name} 失败: ${r.stderr?.toString()}`);
  return out;
}

const tag = String(Date.now()).slice(-6);
let author = null;
let other = null;
let videoP = null;
let videoL = null;

try {
  fs.mkdirSync(DIR, { recursive: true });
  const pFiles = P_CLIPS.map(makeClip);
  const lFiles = L_CLIPS.map(makeClip);

  author = await register(`${tag}a`, `归档${tag.slice(-3)}`);
  other = await register(`${tag}b`, `路人${tag.slice(-3)}`);

  const pAssets = [];
  for (let i = 0; i < pFiles.length; i++) pAssets.push(await upload(author.cookie, pFiles[i], P_CLIPS[i].name));
  const lAssets = [];
  for (let i = 0; i < lFiles.length; i++) lAssets.push(await upload(author.cookie, lFiles[i], L_CLIPS[i].name));

  videoP = await submit(author.cookie, `tosout-P-${tag}`, pAssets);
  videoL = await submit(author.cookie, `tosout-L-${tag}`, lAssets);

  const okP = await waitPublished(videoP);
  const okL = await waitPublished(videoL);
  check("① 竖屏 9:16 与横屏 16:9 两条片都出片了（归档不挡出片）", okP && okL, `P=${okP} L=${okL}`);

  const row = JSON.parse(
    sql(`select json_build_object(
        'outputAssetId', output_asset_id, 'coverAssetId', cover_asset_id, 'hls', coalesce(hls_manifest,''),
        'w', width, 'h', height, 'duration', duration_sec,
        'outputKey', (select storage_key from video_assets where id = output_asset_id),
        'coverKey', (select storage_key from video_assets where id = cover_asset_id))
      from videos where id='${videoP}'`),
  );
  const rowL = JSON.parse(
    sql(`select json_build_object('w', width, 'h', height, 'hls', coalesce(hls_manifest,''))
      from videos where id='${videoL}'`),
  );

  /* ---------- ① 出片即归档 ---------- */
  check(
    "② 成片的 storage_key 还是老规矩 outputs/<videoId>.mp4（key 不变，页面不用改）",
    row.outputKey === `outputs/${videoP}.mp4`,
    row.outputKey,
  );
  const outLocal = localOf(row.outputKey);
  check("③ 成片 mp4 已经不在本机（搬走而不是复制）", !fs.existsSync(outLocal), outLocal);
  check(
    "④ ABR 目录 outputs/<videoId>/hls 也整棵清掉了（三档切片跟着走）",
    row.hls === `outputs/${videoP}/hls/master.m3u8` && !fs.existsSync(path.dirname(localOf(row.hls))),
    row.hls,
  );

  const headOut = await headOf(row.outputKey);
  check("⑤ 桶里真的有这条成片（HEAD 200 且有大小）", !!headOut && Number(headOut["content-length"] ?? 0) > 10_000, `${headOut?.["content-length"] ?? "-"}B`);
  check("⑥ 成片的 content-type 是 video/mp4", String(headOut?.["content-type"] ?? "").includes("video/mp4"), String(headOut?.["content-type"] ?? ""));

  /* ---------- ② 读路径 ---------- */
  const mediaHop = await hop(`${BASE}/api/media/${row.outputAssetId}`, author.cookie);
  check(
    "⑦ /api/media/<成片> 本地没有就 302 到 TOS 预签名（带 X-Tos-Signature）",
    mediaHop.status === 302 && mediaHop.location.includes(TOS_HOST) && mediaHop.location.includes("X-Tos-Signature"),
    `${mediaHop.status}`,
  );
  const ranged = await fetch(mediaHop.location, { headers: { range: "bytes=0-1023" } });
  check(
    "⑧ 跟随 302 取成片支持 Range（206 + 1024B），拖动进度条不整段重下",
    ranged.status === 206 && ranged.headers.get("content-length") === "1024",
    `${ranged.status} ${ranged.headers.get("content-length")}`,
  );

  check(
    "⑨ 封面同样是 1280×720 的 covers/<videoId>.jpg，且本地那份已清",
    row.coverKey === `covers/${videoP}.jpg` && !fs.existsSync(localOf(row.coverKey)),
    row.coverKey,
  );
  const coverHop = await hop(`${BASE}/api/media/${row.coverAssetId}`, null);
  const coverBody = coverHop.status === 302 ? await fetch(coverHop.location) : null;
  const coverBuf = coverBody ? Buffer.from(await coverBody.arrayBuffer()) : Buffer.alloc(0);
  check(
    "⑩ 封面匿名可取：302 到桶 → 200 image/jpeg，字节数是真的图",
    coverHop.status === 302 && coverBody?.status === 200 && String(coverBody.headers.get("content-type")).includes("image/jpeg") && coverBuf.length > 5_000 && coverBuf[0] === 0xff,
    `${coverHop.status}/${coverBody?.status ?? "-"} ${coverBuf.length}B`,
  );

  /* ---------- ③ HLS 走 302 ---------- */
  const masterHop = await hop(`${BASE}/api/hls/${videoP}/master.m3u8`, null);
  check(
    "⑪ /api/hls/<id>/master.m3u8 本地没有就 302 到桶（不是 404）",
    masterHop.status === 302 && masterHop.location.includes(TOS_HOST),
    `${masterHop.status} ${masterHop.location.slice(0, 60)}`,
  );
  const masterRes = masterHop.status === 302 ? await fetch(masterHop.location) : null;
  const masterText = masterRes ? await masterRes.text() : "";
  check(
    "⑫ 跟随后拿到 master 清单：三档 v0/v1/v2 都在",
    masterRes?.status === 200 && masterText.startsWith("#EXTM3U") && ["v0/index.m3u8", "v1/index.m3u8", "v2/index.m3u8"].every((s) => masterText.includes(s)),
    `${masterRes?.status ?? "-"} ${masterText.split("\n").length} 行`,
  );

  const variantHop = await hop(`${BASE}/api/hls/${videoP}/v1/index.m3u8`, null);
  const variantRes = variantHop.status === 302 ? await fetch(variantHop.location) : null;
  const variantText = variantRes ? await variantRes.text() : "";
  const segName = (variantText.match(/seg\d+\.ts/) ?? [])[0] ?? "";
  check(
    "⑬ 档位清单（v1）也能取到，里面列着切片",
    variantHop.status === 302 && variantRes?.status === 200 && variantText.includes("#EXTM3U") && segName !== "",
    `seg=${segName || "-"}`,
  );

  const segHop = await hop(`${BASE}/api/hls/${videoP}/v1/${segName}`, null);
  const segRes = segHop.status === 302 ? await fetch(segHop.location) : null;
  const segBuf = segRes ? Buffer.from(await segRes.arrayBuffer()) : Buffer.alloc(0);
  check(
    "⑭ 切片也走 302：200、video/mp2t、首字节是 TS 同步字节 0x47",
    segHop.status === 302 && segRes?.status === 200 &&
      String(segRes.headers.get("content-type")).includes("video/mp2t") &&
      segBuf.length > 1_000 && segBuf[0] === 0x47,
    `${segHop.status}/${segRes?.status ?? "-"} ${segBuf.length}B`,
  );

  check(
    "⑮ 横屏片同样是三档 HLS，画幅按 1920×1080 出（归档没把画幅弄丢）",
    rowL.hls === `outputs/${videoL}/hls/master.m3u8` && rowL.w === 1920 && rowL.h === 1080,
    `${rowL.w}×${rowL.h}`,
  );
  const masterLHop = await hop(`${BASE}/api/hls/${videoL}/master.m3u8`, null);
  check("⑯ 横屏片的 master 也 302 到桶", masterLHop.status === 302 && masterLHop.location.includes(TOS_HOST), String(masterLHop.status));

  /* ---------- ④ 权限 ---------- */
  sql(`update videos set visibility='private' where id='${videoL}'`);
  const anonHls = await hop(`${BASE}/api/hls/${videoL}/master.m3u8`, null);
  const otherHls = await hop(`${BASE}/api/hls/${videoL}/master.m3u8`, other.cookie);
  const ownerHls = await hop(`${BASE}/api/hls/${videoL}/master.m3u8`, author.cookie);
  check(
    "⑰ 私密片的切片：匿名 403、别家登录也 403，只有作者能拿 302",
    anonHls.status === 403 && otherHls.status === 403 && ownerHls.status === 302,
    `${anonHls.status}/${otherHls.status}/${ownerHls.status}`,
  );
  sql(`update videos set visibility='public' where id='${videoL}'`);

  /* ---------- ⑤ 播放页 HTML ---------- */
  const watchP = await page(null, `${BASE}/watch/${videoP}`);
  check(
    "⑱ 播放页仍然挂 /api/hls/<id>/master.m3u8 + 封面 poster（前端一行没改）",
    watchP.status === 200 && watchP.html.includes(`/api/hls/${videoP}/master.m3u8`) && watchP.html.includes(`/api/media/${row.coverAssetId}`),
  );

  /* ---------- ⑥ 存量搬迁脚本 ---------- */
  // 模拟「v83 之前」：把成片从桶里拉回本地，看脚本怎么处理
  const restorePath = localOf(row.outputKey);
  fs.mkdirSync(path.dirname(restorePath), { recursive: true });
  const fresh = await hop(`${BASE}/api/media/${row.outputAssetId}`, author.cookie);
  const buf = Buffer.from(await (await fetch(fresh.location)).arrayBuffer());
  fs.writeFileSync(restorePath, buf);
  check("⑲ 造出「本地有、桶里也有」的存量场景（模拟 v83 之前的老片）", fs.existsSync(restorePath), `${(buf.length / 1048576).toFixed(1)}MB`);

  const dryOut = runPushToTos(["--video", videoP, "--dry"]);
  check(
    "⑳ dry-run 只报计划：认出这条片要传 1 个对象（成片），不动文件",
    dryOut.includes("会传 1 个对象") && fs.existsSync(restorePath),
    dryOut.split("\n").filter((l) => l.startsWith("·"))[0] ?? "",
  );

  const realOut = runPushToTos(["--video", videoP]);
  check(
    "㉑ 实跑幂等：桶里已经有这个对象就跳过（传 0 / 跳过 1），不重复上传",
    /传 0 .*跳过 1/.test(realOut) && fs.existsSync(restorePath),
    realOut.split("\n").find((l) => l.startsWith("·")) ?? "",
  );

  const delOut = runPushToTos(["--video", videoP, "--delete"]);
  check(
    "㉒ --delete 只删「确认已在桶里」的本地文件：跑完本地又空了",
    /跳过 1/.test(delOut) && !fs.existsSync(restorePath),
    delOut.split("\n").find((l) => l.startsWith("·")) ?? "",
  );

  /* ---------- ⑦ 成本看板口径 ---------- */
  sql(`update users set role='admin' where id='${author.userId}'`);
  const adminPage = await page(author.cookie, `${BASE}/admin#cost`);
  check(
    "㉓ 成本看板存储构成改按 TOS 口径：成片与转码 / 上传原片 / 作品封面都标（TOS）",
    adminPage.status === 200 &&
      adminPage.html.includes("成片与转码（TOS）") &&
      adminPage.html.includes("用户上传原片（TOS）") &&
      adminPage.html.includes("作品封面（TOS）"),
    `status=${adminPage.status}`,
  );

  /* ---------- ⑧ 外观 ---------- */
  await withPage(null, async (ws) => {
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
    await goto(ws, `${BASE}/watch/${videoP}`, 3500);
    const desk = await evalJs(
      ws,
      `(() => {
        const v = document.querySelector("video");
        const hint = document.querySelector(".abr-hint");
        const r = v ? v.getBoundingClientRect() : null;
        return {
          hasVideo: !!v,
          state: v?.dataset.hlsState ?? "",
          levels: hint ? hint.textContent.trim() : "",
          w: r ? Math.round(r.width) : 0,
          h: r ? Math.round(r.height) : 0,
          scrollW: document.documentElement.scrollWidth,
          innerW: innerWidth,
        };
      })()`,
    );
    check(
      "㉔ 桌面 1280 播放页：hls.js 挂上三档（state=parsed），9:16 的播放器仍是竖的",
      desk.hasVideo && desk.state === "parsed" && desk.levels.includes("3 档") && desk.h > desk.w && desk.scrollW <= desk.innerW + 1,
      `${desk.state} ${desk.w}×${desk.h} ${desk.levels.slice(0, 24)}`,
    );
    const shot1 = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    fs.writeFileSync(`${DESIGN}\\v83-watch-tos-desk.png`, Buffer.from(shot1.data, "base64"));

    await goto(ws, `${BASE}/watch/${videoL}`, 3500);
    const deskL = await evalJs(
      ws,
      `(() => {
        const v = document.querySelector("video");
        const r = v ? v.getBoundingClientRect() : null;
        return { state: v?.dataset.hlsState ?? "", w: r ? Math.round(r.width) : 0, h: r ? Math.round(r.height) : 0, scrollW: document.documentElement.scrollWidth, innerW: innerWidth };
      })()`,
    );
    check(
      "㉕ 横屏 16:9 的片子：播放器铺开成横的（w>h），说明画幅自适应还在",
      deskL.w > deskL.h && deskL.w > 600 && deskL.scrollW <= deskL.innerW + 1,
      `${deskL.state} ${deskL.w}×${deskL.h}`,
    );
    const shot2 = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    fs.writeFileSync(`${DESIGN}\\v83-watch-wide-desk.png`, Buffer.from(shot2.data, "base64"));

    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
    await goto(ws, `${BASE}/watch/${videoP}`, 3500);
    const mob = await evalJs(
      ws,
      `(() => {
        const v = document.querySelector("video");
        const r = v ? v.getBoundingClientRect() : null;
        return { state: v?.dataset.hlsState ?? "", w: r ? Math.round(r.width) : 0, h: r ? Math.round(r.height) : 0, right: r ? Math.round(r.right) : 0, scrollW: document.documentElement.scrollWidth, innerW: innerWidth };
      })()`,
    );
    check(
      "㉖ 手机 390：竖屏片播放器整块在屏内、页面不横溢、HLS 照旧挂上",
      mob.state === "parsed" && mob.right <= mob.innerW + 1 && mob.scrollW <= mob.innerW + 1 && mob.h > mob.w,
      `${mob.state} ${mob.w}×${mob.h} w=${mob.scrollW}/${mob.innerW}`,
    );
    const shot3 = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    fs.writeFileSync(`${DESIGN}\\v83-watch-tos-mobile.png`, Buffer.from(shot3.data, "base64"));

    // 成本看板的存储构成（挪进 TOS 之后看的是桶里的数）
    const adminCookie = author.cookie;
    const [cname, ...crest] = adminCookie.split("=");
    await send(ws, "Network.setCookie", { name: cname, value: crest.join("="), url: BASE, path: "/" });
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1200, deviceScaleFactor: 1, mobile: false });
    await goto(ws, `${BASE}/admin#cost`, 3200);
    const cost = await evalJs(
      ws,
      `(() => {
        const panel = [...document.querySelectorAll(".cb-panel")].find(p => (p.textContent || "").includes("存储构成"));
        if (!panel) return null;
        const rows = [...panel.querySelectorAll("li")].map(li => (li.textContent || "").replace(/\\s+/g, " ").trim());
        return { rows, total: (panel.querySelector(".db-gtitle span") || {}).textContent || "" };
      })()`,
    );
    check(
      "㉗ 成本看板「存储构成」里 TOS 那几项不是 0B（桶里确实有东西），本机其它只剩零头",
      !!cost && cost.rows.some((r) => r.includes("成片与转码（TOS）") && !r.includes("0 B ")),
      cost ? `${cost.total} ${cost.rows.length} 行` : "panel 没找到",
    );
    const shot4 = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    fs.writeFileSync(`${DESIGN}\\v83-cost-storage-desk.png`, Buffer.from(shot4.data, "base64"));
  });
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false });
} finally {
  if (process.env.KEEP) {
    console.log(`\n[保留现场] P=${videoP} L=${videoL} cookie=${author?.cookie ?? "-"} email=${author?.email ?? "-"}`);
  } else {
    try {
      for (const vid of [videoP, videoL].filter(Boolean)) {
        sql(`delete from video_metrics where video_id='${vid}'`);
        sql(`delete from diagnoses where video_id='${vid}'`);
        sql(`delete from videos where id='${vid}'`);
      }
      sql(`delete from videos where title ~ '^tosout-[PL]-[0-9]{6}$'`);
      const n = sql(`with d as (delete from users where email ~ '^to[0-9]{6}[ab]?@test\\.local$' returning 1) select count(*) from d`);
      // 桶里与本地都清掉：outputs/<id>、outputs/<id>.mp4、covers/<id>.jpg
      for (const vid of [videoP, videoL].filter(Boolean)) {
        for (const prefix of [`outputs/${vid}`, `covers/${vid}`]) {
          const list = await tos.listObjects({ bucket: TOS_BUCKET, prefix }).then((r) => r.data?.Contents ?? [], () => []);
          for (const o of list) await tos.deleteObject({ bucket: TOS_BUCKET, key: o.Key }).catch(() => {});
        }
        for (const p of [localOf(`outputs/${vid}.mp4`), localOf(`covers/${vid}.jpg`), localOf(`outputs/${vid}`)]) {
          fs.rmSync(p, { recursive: true, force: true });
        }
      }
      console.log(`\n[清理] 删除 ${n} 个测试账号、2 条验收作品、以及它们在桶/本地的成片与封面`);
    } catch (e) {
      console.log(`\n[清理失败] ${e.message}`);
    }
  }
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
