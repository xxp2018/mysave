/**
 * 播放器自适应画幅的验收（v58）。
 *
 * 需求口径：作品详情页的播放器不能只会「手机大小」——
 * 9:16 的片子保持竖框、不补黑边；16:9 的片子要铺到内容列，不能缩成缩略图。
 *
 * 做法：先找库里已有的横屏成片；没有就现造一条（ffmpeg 1920×1080 3s → 注册新号 → 上传 → 投稿 → 等 worker 出片），
 * 再用真浏览器（headless Edge + CDP）在桌面 1280 和手机 390 两个视口量 DOM 的宽高比，
 * 顺便验「画幅标注」和「镜头构成里的输出规格」是不是写出了真实尺寸。
 *
 * 用法：node scripts\check-frame.mjs
 * 前置：web 在 3000（生产构建已重启）、worker 在跑、PG 已启动、ffmpeg 在 D:\WORK\doubaorj\ffmpeg\bin
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const BASE = "http://127.0.0.1:3000";
const PASS = "pass12345";
const FF = "D:\\WORK\\doubaorj\\ffmpeg\\bin\\ffmpeg.exe";
const PSQL = "D:\\WORK\\doubaorj\\pgsql\\bin\\psql.exe";
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const DB = "daoyan_dev";
const DIR = "D:\\WORK\\doubaorj\\storage\\_frame";
const PROFILE = "D:\\WORK\\doubaorj\\tmp\\cdp-profile-frame";
const PORT = 9347;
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

async function login(email) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASS }),
  });
  if (!r.ok) throw new Error(`登录失败 ${email} ${r.status}`);
  return cookieOf(r);
}

/**
 * 现造一条成片：wide = 1920×1080（16:9），tall = 1080×1920（9:16）。
 * 两个样本都现造，是为了同时验新版 worker 的横屏画幅与竖屏画幅两条路径都没坏。
 */
async function makeVideo(kind) {
  const wide = kind === "wide";
  const size = wide ? "1920x1080" : "1080x1920";
  const title = wide ? "画幅验收：16:9 横屏片" : "画幅验收：9:16 竖屏片";

  mkdirSync(DIR, { recursive: true });
  const file = `${DIR}\\${kind}.mp4`;
  const gen = spawnSync(FF, [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", `testsrc2=size=${size}:rate=30:duration=3`,
    "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ar", "48000", "-shortest", file,
  ], { encoding: "utf8" });
  if (gen.status !== 0) throw new Error(`ffmpeg 造 ${size} 素材失败: ${gen.stderr}`);
  console.log(`造 ${size} 素材，投稿等出片 …`);

  const email = `frame${Math.floor(Math.random() * 99999)}@test.local`;
  const reg = await fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASS, nickname: "画幅验收" }),
  });
  if (!reg.ok) throw new Error(`注册失败 ${reg.status} ${await reg.text()}`);
  const cookie = cookieOf(reg);

  const up = await fetch(`${BASE}/api/uploads?filename=${kind}.mp4`, {
    method: "POST",
    headers: { cookie, "content-type": "video/mp4" },
    body: readFileSync(file),
  });
  const upJson = await up.json();
  if (!up.ok) throw new Error(`上传失败: ${JSON.stringify(upJson)}`);
  const asset = upJson.asset;
  check(
    `⓪ ${size} 素材入库（ffprobe 认得出原始尺寸）`,
    asset.width === (wide ? 1920 : 1080) && asset.height === (wide ? 1080 : 1920),
    `${asset.width}×${asset.height}`,
  );

  const post = await fetch(`${BASE}/api/videos`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({
      title,
      description: "check-frame 自动生成的素材，用来验播放器会不会缩成缩略图 / 补黑边。",
      visibility: "public",
      clips: [{ assetId: asset.id }],
    }),
  });
  const postJson = await post.json();
  if (!post.ok) throw new Error(`投稿失败: ${JSON.stringify(postJson)}`);
  const videoId = postJson.videoId;

  let got = null;
  for (let i = 0; i < 90; i++) {
    const st = sql(
      `select status || '|' || coalesce(output_asset_id,'') || '|' || width || 'x' || height from videos where id='${videoId}'`,
    );
    if (st.startsWith("published") && st.split("|")[1]) {
      got = st.split("|")[2];
      break;
    }
    if (st.startsWith("rejected")) throw new Error(`拼接失败：${st}`);
    await sleep(2000);
  }
  if (!got) throw new Error("等成片超时（worker 没在跑？）");
  console.log(`成片已出：${videoId} → ${got}`);
  check(
    `${wide ? "㉑ 横屏素材出 1920×1080 成片" : "㉒ 竖屏素材出 1080×1920 成片"}（worker 画幅归一化）`,
    got === (wide ? "1920x1080" : "1080x1920"),
    got,
  );
  return videoId;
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

async function measure(ws, url, w, h) {
  await send(ws, "Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: w < 600 });
  await send(ws, "Page.navigate", { url });
  await sleep(2800);
  const expr = `(() => {
    const shell = document.querySelector(".playershell");
    const v = document.querySelector(".playershell video");
    const note = document.querySelector(".frame-note");
    const spec = document.querySelector(".out-spec");
    if (!shell || !v) return { error: "没找到播放器" };
    const s = shell.getBoundingClientRect();
    const r = v.getBoundingClientRect();
    return {
      shellW: Math.round(s.width), shellH: Math.round(s.height),
      vidW: Math.round(r.width), vidH: Math.round(r.height),
      intrinsicW: v.videoWidth || 0, intrinsicH: v.videoHeight || 0,
      wide: shell.className.includes("wide"),
      maxW: getComputedStyle(shell).maxWidth,
      innerW: window.innerWidth, innerH: window.innerHeight,
      note: note ? note.textContent.trim() : null,
      spec: spec ? spec.textContent.trim() : null,
    };
  })()`;
  const out = await send(ws, "Runtime.evaluate", { expression: expr, returnByValue: true });
  if (out.exceptionDetails) throw new Error(JSON.stringify(out.exceptionDetails));
  return out.result.value;
}

const near = (a, b, tol) => Math.abs(a - b) <= tol;

try {
  const landscapeId = await makeVideo("wide");
  const portraitId = await makeVideo("tall");
  if (!portraitId) throw new Error("竖屏成片没拿到 id");

  const cookie = await login("e2e72586@test.local");

  await withPage(async (ws) => {
    await send(ws, "Network.enable");
    const [name, ...rest] = cookie.split("=");
    await send(ws, "Network.setCookie", { name, value: rest.join("="), domain: "127.0.0.1", path: "/" });

    // —— 桌面 · 横屏片 ——
    const desk = await measure(ws, `${BASE}/watch/${landscapeId}`, 1280, 1000);
    console.log(`\n[桌面 1280×1000 · 16:9 片]`, JSON.stringify(desk));
    check("① 横屏片不再被 430px 手机框缩住（宽度 > 430）", desk.shellW > 430, `shell=${desk.shellW}×${desk.shellH}`);
    check("② 横屏片宽度上限 880，不把整列拉爆", desk.shellW <= 882, `maxWidth=${desk.maxW}`);
    check("③ 外壳宽高比跟着成片走（≈16:9，容差 4%）", near(desk.shellW / desk.shellH, 16 / 9, 0.07), `${(desk.shellW / desk.shellH).toFixed(3)}`);
    check("④ video 元素宽高比 ≈ 16:9（没有被 max-height 压出黑边）",
      near(desk.vidW / desk.vidH, desk.intrinsicW / desk.intrinsicH, 0.06),
      `${(desk.vidW / desk.vidH).toFixed(3)} vs 素材 ${(desk.intrinsicW / desk.intrinsicH).toFixed(3)}`);
    check("⑤ 横屏片挂了 wide 修饰类", desk.wide === true, `class 含 wide=${desk.wide}`);
    check("⑥ 播放器下面标了真实画幅（1920×1080 · 16:9 横屏）",
      !!desk.note && /1920×1080/.test(desk.note) && /16:9/.test(desk.note) && /横屏/.test(desk.note), desk.note ?? "没找到标注");
    check("⑦ 镜头构成的「输出规格」写的是真实尺寸，不再是写死的 1080×1920",
      !!desk.spec && /1920×1080/.test(desk.spec), (desk.spec ?? "").slice(0, 40));

    // —— 手机 · 横屏片 ——
    const mWide = await measure(ws, `${BASE}/watch/${landscapeId}`, 390, 900);
    console.log(`\n[手机 390×900 · 16:9 片]`, JSON.stringify(mWide));
    check("⑧ 手机上横屏片占满内容宽（≈ 390 - 32 边距）", mWide.shellW >= 320 && mWide.shellW <= 360, `shell=${mWide.shellW}`);
    check("⑨ 手机上横屏比例仍是 16:9", near(mWide.vidW / mWide.vidH, mWide.intrinsicW / mWide.intrinsicH, 0.06), `${(mWide.vidW / mWide.vidH).toFixed(3)}`);

    // —— 桌面 · 竖屏片 ——
    const deskP = await measure(ws, `${BASE}/watch/${portraitId}`, 1280, 1000);
    console.log(`\n[桌面 1280×1000 · 9:16 片]`, JSON.stringify(deskP));
    check("⑩ 竖屏片仍保持「手机大小」（≤430）", deskP.shellW <= 430, `shell=${deskP.shellW}×${deskP.shellH}`);
    check("⑪ 竖屏片高不超过 74dvh 预算（900×0.74≈666，给 30 容差）", deskP.shellH <= 1000 * 0.74 + 30, `h=${deskP.shellH}`);
    check("⑫ 竖屏 video 比例 ≈ 9:16（不补黑边）",
      near(deskP.vidW / deskP.vidH, deskP.intrinsicW / deskP.intrinsicH, 0.06),
      `${(deskP.vidW / deskP.vidH).toFixed(3)}`);
    check("⑬ 竖屏片没有 wide 类", deskP.wide === false, `class 含 wide=${deskP.wide}`);
    check("⑭ 竖屏标注写 9:16 竖屏", !!deskP.note && /9:16/.test(deskP.note) && /竖屏/.test(deskP.note), deskP.note ?? "");

    // —— 手机 · 竖屏片 ——
    const mP = await measure(ws, `${BASE}/watch/${portraitId}`, 390, 900);
    console.log(`\n[手机 390×900 · 9:16 片]`, JSON.stringify(mP));
    check("⑮ 手机上竖屏片宽度不超过视口（无横向溢出）", mP.shellW <= 390 && mP.vidW <= 390, `shell=${mP.shellW} vid=${mP.vidW}`);
    check("⑯ 手机上竖屏片高度在视口内（900 × 0.74 ≈ 666 + 容差）", mP.shellH <= 900 * 0.74 + 30, `h=${mP.shellH}`);

    // 存一张图，方便人眼看
    const shot = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync("D:\\WORK\\doubaosoft\\aimoviestudy\\design\\v58-frame-mobile-portrait.png", Buffer.from(shot.data, "base64"));
  });

  console.log(`\n横屏片：${BASE}/watch/${landscapeId}`);
  console.log(`竖屏片：${BASE}/watch/${portraitId}`);
} catch (e) {
  console.error("FAILED: " + e.message);
  results.push({ name: "runner", ok: false, extra: e.message });
}

const bad = results.filter((r) => !r.ok);
console.log(`\n${bad.length ? "FAILED" : "ALL PASS"}  ${results.length - bad.length}/${results.length}`);
if (bad.length) process.exitCode = 1;
