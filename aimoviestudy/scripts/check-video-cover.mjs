/**
 * 作品封面的验收（v59）：**封面默认横屏 16:9，上传作品时可以自己设封面**。
 *
 * 断三层：
 * ① 产物层 —— 不管素材是横是竖，出片后的封面一律 1280×720（ffprobe 量本地文件）；
 * ② 口径层 —— 不传就抽第 1 秒；传 coverTimeSec 能改动封面（两次封面字节不同）；
 *              传 coverAssetId（自己上传的图）也能改（封面与抽帧结果不同，且方图也压成 16:9）；
 * ③ 呈现层 —— 首页卡片封面位 ≈16:9（真浏览器量 .hcard-media / .reel / .thumb 的 rect）。
 *
 * 用法：node scripts\check-video-cover.mjs
 * 前置：web 在 3000（生产构建已重启）、worker 在跑、PG 已启动、ffmpeg/ffprobe 在 D:\WORK\doubaorj\ffmpeg\bin
 * 说明：本脚本验的是「作品封面」；用户主页背景图那条老脚本是 scripts\check-cover.mjs，别混。
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const BASE = "http://127.0.0.1:3000";
const PASS = "pass12345";
const FF = "D:\\WORK\\doubaorj\\ffmpeg\\bin\\ffmpeg.exe";
const FP = "D:\\WORK\\doubaorj\\ffmpeg\\bin\\ffprobe.exe";
const PSQL = "D:\\WORK\\doubaorj\\pgsql\\bin\\psql.exe";
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const STORAGE = "D:\\WORK\\doubaorj\\storage";
const DB = "daoyan_dev";
const DIR = "D:\\WORK\\doubaorj\\storage\\_cover";
const PROFILE = "D:\\WORK\\doubaorj\\tmp\\cdp-profile-cover";
const PORT = 9348;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok, extra });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`);
}

function sql(q) {
  const r = spawnSync(PSQL, ["-h", "127.0.0.1", "-U", "postgres", "-d", DB, "-t", "-A", "-c", q], {
    env: { ...process.env, PGPASSWORD: "postgres" },
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`psql 失败: ${r.stderr}`);
  return r.stdout.trim();
}

function cookieOf(res) {
  const raw = res.headers.getSetCookie?.() ?? [res.headers.get("set-cookie")];
  return raw.filter(Boolean).map((c) => c.split(";")[0]).join("; ");
}

/** 某条作品当前的封面：本地文件尺寸 + md5 */
function coverInfo(videoId) {
  const key = sql(
    `select coalesce(a.storage_key,'') from videos v left join video_assets a on a.id = v.cover_asset_id where v.id='${videoId}'`,
  );
  if (!key) return null;
  const file = `${STORAGE}\\${key.replace(/\//g, "\\")}`;
  const probe = spawnSync(
    FP,
    ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", file],
    { encoding: "utf8" },
  );
  const [w, h] = (probe.stdout ?? "").trim().split(",").map((n) => Number(n));
  let md5 = "";
  try {
    md5 = createHash("md5").update(readFileSync(file)).digest("hex");
  } catch {
    return null;
  }
  return { key, file, w, h, md5 };
}

async function uploadClip(cookie, file, name) {
  const up = await fetch(`${BASE}/api/uploads?filename=${name}`, {
    method: "POST",
    headers: { cookie, "content-type": "video/mp4" },
    body: readFileSync(file),
  });
  const j = await up.json();
  if (!up.ok) throw new Error(`素材上传失败: ${JSON.stringify(j)}`);
  return j.asset;
}

async function submit(cookie, opts) {
  const post = await fetch(`${BASE}/api/videos`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({
      title: opts.title,
      description: "check-video-cover 自动投稿，用来验封面口径。",
      visibility: "public",
      clips: [{ assetId: opts.assetId }],
      ...(opts.coverTimeSec != null ? { coverTimeSec: opts.coverTimeSec } : {}),
      ...(opts.coverAssetId ? { coverAssetId: opts.coverAssetId } : {}),
    }),
  });
  const j = await post.json();
  if (!post.ok || !j.videoId) throw new Error(`投稿失败: ${JSON.stringify(j)}`);
  return j.videoId;
}

async function waitPublished(videoId) {
  for (let i = 0; i < 90; i++) {
    const st = sql(`select status from videos where id='${videoId}'`);
    if (st === "published") return;
    if (st === "rejected") throw new Error("拼接失败");
    await sleep(2000);
  }
  throw new Error("等成片超时（worker 没在跑？）");
}

/* ------------------------- 浏览器侧测量 ------------------------- */

let msgId = 0;
const pending = new Map();
function send(ws, method, params = {}) {
  const id = ++msgId;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

async function withPage(fn) {
  mkdirSync(PROFILE, { recursive: true });
  const child = spawn(EDGE, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, "--hide-scrollbars", "about:blank",
  ], { stdio: "ignore" });
  try {
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(800) });
        if (r.ok) break;
      } catch {}
      await sleep(250);
    }
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    const page = list.find((t) => t.type === "page");
    if (!page) throw new Error("没有 page target");
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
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
    return await fn(ws);
  } finally {
    try { child.kill(); } catch {}
  }
}

async function measureCards(ws, w, h) {
  await send(ws, "Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: w < 600 });
  await send(ws, "Page.navigate", { url: `${BASE}/` });
  await sleep(2800);
  const expr = `(() => {
    const one = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const img = el.querySelector("img");
      return {
        sel, w: Math.round(r.width), h: Math.round(r.height),
        ar: r.height ? +(r.width / r.height).toFixed(3) : 0,
        imgNatural: img ? [img.naturalWidth, img.naturalHeight] : null,
        objectFit: img ? getComputedStyle(img).objectFit : null,
      };
    };
    return { innerW: window.innerWidth, hcard: one(".hcard-media"), reel: one(".reel"), thumb: one(".thumb") };
  })()`;
  const out = await send(ws, "Runtime.evaluate", { expression: expr, returnByValue: true });
  if (out.exceptionDetails) throw new Error(JSON.stringify(out.exceptionDetails));
  return out.result.value;
}

const near = (a, b, tol) => Math.abs(a - b) <= tol;

try {
  mkdirSync(DIR, { recursive: true });

  // 素材：1920×1080 横屏 3 秒 + 1080×1920 竖屏 3 秒（验「竖屏也出横封面」）
  for (const [file, size] of [[`${DIR}\\cover-wide.mp4`, "1920x1080"], [`${DIR}\\cover-tall.mp4`, "1080x1920"]]) {
    const gen = spawnSync(FF, [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", `testsrc2=size=${size}:rate=30:duration=3`,
      "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ar", "48000", "-shortest", file,
    ], { encoding: "utf8" });
    if (gen.status !== 0) throw new Error(`造素材失败: ${gen.stderr}`);
  }

  // 「用户自己传的封面」用一张 1200×1200 方图，故意不是 16:9
  const imgFile = `${DIR}\\cover-user.png`;
  const genImg = spawnSync(
    FF,
    ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=orange:s=1200x1200:d=1", "-frames:v", "1", imgFile],
    { encoding: "utf8" },
  );
  if (genImg.status !== 0) throw new Error(`造封面图失败: ${genImg.stderr}`);

  const email = `cover${Math.floor(Math.random() * 99999)}@test.local`;
  const reg = await fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASS, nickname: "封面验收" }),
  });
  if (!reg.ok) throw new Error(`注册失败 ${reg.status} ${await reg.text()}`);
  const cookie = cookieOf(reg);
  console.log(`账号 ${email}`);

  const wideAsset = await uploadClip(cookie, `${DIR}\\cover-wide.mp4`, "cover-wide.mp4");

  // —— A：完全不传封面参数 ——
  const idA = await submit(cookie, { title: "封面验收：默认横屏", assetId: wideAsset.id });
  await waitPublished(idA);
  const a = coverInfo(idA);
  if (!a) throw new Error("A 没拿到封面");
  check("① 不设封面也有封面（默认抽一帧当封面）", !!a.key, a.key);
  check("② 封面默认横屏 1280×720（不跟着素材尺寸走）", a.w === 1280 && a.h === 720, `${a.w}×${a.h}`);
  check("③ 封面记成 image/jpeg 的素材", sql(`select mime from video_assets where storage_key='${a.key}'`) === "image/jpeg", sql(`select mime from video_assets where storage_key='${a.key}'`));

  // —— B：指定第 2.4 秒抽帧 ——
  const idB = await submit(cookie, { title: "封面验收：指定第 2.4 秒", assetId: wideAsset.id, coverTimeSec: 2.4 });
  await waitPublished(idB);
  const b = coverInfo(idB);
  if (!b) throw new Error("B 没拿到封面");
  check("④ 指定的秒数生效（封面与默认那帧不是同一张）", !!b.md5 && b.md5 !== a.md5, `md5 ${a.md5.slice(0, 8)} vs ${b.md5.slice(0, 8)}`);
  check("⑤ 指定秒数抽出来的封面同样是 1280×720", b.w === 1280 && b.h === 720, `${b.w}×${b.h}`);

  // —— C：竖屏素材也要出 16:9 封面 ——
  const tallAsset = await uploadClip(cookie, `${DIR}\\cover-tall.mp4`, "cover-tall.mp4");
  const idC = await submit(cookie, { title: "封面验收：竖屏素材横封面", assetId: tallAsset.id });
  await waitPublished(idC);
  const c = coverInfo(idC);
  if (!c) throw new Error("C 没拿到封面");
  check("⑥ 竖屏成片的封面照样 16:9（1280×720，取画面中间）", c.w === 1280 && c.h === 720, `${c.w}×${c.h}`);

  // —— D：用户自己传的封面图 ——
  const imgUp = await fetch(`${BASE}/api/uploads/image?filename=cover-user.png`, {
    method: "POST",
    headers: { cookie, "content-type": "image/png" },
    body: readFileSync(imgFile),
  });
  const imgJson = await imgUp.json();
  if (!imgUp.ok) throw new Error(`封面图上传失败: ${JSON.stringify(imgJson)}`);
  check("⑦ 封面图能单独上传（kind=cover、mime=image/png）", imgJson.asset.kind === "cover" && imgJson.asset.mime === "image/png", `${imgJson.asset.kind} ${imgJson.asset.mime}`);

  const idD = await submit(cookie, { title: "封面验收：自己传的封面图", assetId: wideAsset.id, coverAssetId: imgJson.asset.id });
  await waitPublished(idD);
  const d = coverInfo(idD);
  if (!d) throw new Error("D 没拿到封面");
  check("⑧ 自己传的封面图真的顶上了（与默认、指定秒数都不同）", d.md5 !== a.md5 && d.md5 !== b.md5, `md5 ${d.md5.slice(0, 8)}`);
  check("⑨ 自己传的方图也被压成 16:9 的 1280×720", d.w === 1280 && d.h === 720, `${d.w}×${d.h}`);

  // —— 负向 ——
  const badUpload = await fetch(`${BASE}/api/uploads/image?filename=x.txt`, {
    method: "POST",
    headers: { cookie, "content-type": "text/plain" },
    body: Buffer.from("not an image"),
  });
  check("⑩ 封面图只收 jpg/png/webp（传 txt 返回 415）", badUpload.status === 415, `status=${badUpload.status}`);

  const idE = await submit(cookie, {
    title: "封面验收：借不存在的封面图",
    assetId: wideAsset.id,
    coverAssetId: "00000000-0000-0000-0000-000000000000",
  });
  await waitPublished(idE);
  const e = coverInfo(idE);
  check("⑪ 别人的/不存在的封面图被忽略，回落成抽帧（不挡交片）", !!e && e.md5 === a.md5, `md5 ${e ? e.md5.slice(0, 8) : "null"}`);

  // —— 呈现层 ——
  await withPage(async (ws) => {
    await send(ws, "Network.enable");
    const [name, ...rest] = cookie.split("=");
    await send(ws, "Network.setCookie", { name, value: rest.join("="), domain: "127.0.0.1", path: "/" });

    const desk = await measureCards(ws, 1280, 1000);
    console.log("\n[桌面 1280 · 首页卡片]", JSON.stringify(desk));
    check("⑫ 桌面「刚交的」横滑卡封面位 ≈16:9", !!desk.hcard && near(desk.hcard.ar, 16 / 9, 0.08), `ar=${desk.hcard ? desk.hcard.ar : "null"}`);
    check("⑬ 桌面刷片精选卡封面位 ≈16:9", !!desk.reel && near(desk.reel.ar, 16 / 9, 0.08), `ar=${desk.reel ? desk.reel.ar : "null"}`);
    check("⑭ 桌面今日命题三格封面位 ≈16:9", desk.thumb ? near(desk.thumb.ar, 16 / 9, 0.08) : true, desk.thumb ? `ar=${desk.thumb.ar}` : "这一栏没片，跳过");
    check("⑮ 卡片里的封面是 1280×720 真图（不是 9:16 被裁）", desk.hcard && desk.hcard.imgNatural ? desk.hcard.imgNatural[0] === 1280 && desk.hcard.imgNatural[1] === 720 : false, JSON.stringify(desk.hcard ? desk.hcard.imgNatural : null));
    check("⑯ 封面以 cover 填满卡位（不留黑边、不变形）", desk.hcard ? desk.hcard.objectFit === "cover" : false, desk.hcard ? desk.hcard.objectFit : "");

    const m = await measureCards(ws, 390, 900);
    console.log("\n[手机 390 · 首页卡片]", JSON.stringify(m));
    check("⑰ 手机上横滑卡封面位 ≈16:9 且不溢出视口", !!m.hcard && near(m.hcard.ar, 16 / 9, 0.08) && m.hcard.w <= 390, `ar=${m.hcard ? m.hcard.ar : "null"} w=${m.hcard ? m.hcard.w : "null"}`);
    check("⑱ 手机上刷片精选卡封面位 ≈16:9", !!m.reel && near(m.reel.ar, 16 / 9, 0.08), `ar=${m.reel ? m.reel.ar : "null"}`);

    const shot = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync("D:\\WORK\\doubaosoft\\aimoviestudy\\design\\v59-cover-mobile.png", Buffer.from(shot.data, "base64"));
  });

  console.log(`\nA 默认：${BASE}/watch/${idA}`);
  console.log(`B 指定秒：${BASE}/watch/${idB}`);
  console.log(`C 竖屏：${BASE}/watch/${idC}`);
  console.log(`D 自定义图：${BASE}/watch/${idD}`);
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false, extra: err.message });
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
if (failed.length) process.exitCode = 1;
