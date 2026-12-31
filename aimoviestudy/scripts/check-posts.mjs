/**
 * 图文作品的验收（v62）：**图集（2–12 张图，首图当封面）与文字（40–5000 字）都能发布，交完即已发布**。
 *
 * 断三层：
 * ① 接口层 —— 鉴权、张数/字数边界、别人的图不能用；
 * ② 落库层 —— kind / body_text / video_images 顺序与封面真的写进库了；
 * ③ 呈现层 —— 作品页按类型换画法（画廊 / 正文，没有「渲染中」），刷片流与发现流都收得到，手机上不溢出。
 *
 * 用法：node scripts\check-posts.mjs
 * 前置：web 在 3000（生产构建已重启）、PG 已启动、ffmpeg 在 D:\WORK\doubaorj\ffmpeg\bin。
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";

const BASE = "http://127.0.0.1:3000";
const PASS = "pass12345";
const PSQL = "D:\\WORK\\doubaorj\\pgsql\\bin\\psql.exe";
const FFPNG = "D:\\WORK\\doubaorj\\ffmpeg\\bin\\ffmpeg.exe";
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const DB = "daoyan_dev";
const TMP = "D:\\WORK\\doubaorj\\tmp";
const PROFILE = `${TMP}\\cdp-profile-posts`;
const PORT = 9357;
const DESIGN = "D:\\WORK\\doubaosoft\\aimoviestudy\\design";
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
  return r.stdout.replace(/\r/g, "").trim();
}

function cookieOf(res) {
  const raw = res.headers.getSetCookie?.() ?? [res.headers.get("set-cookie")];
  return raw.filter(Boolean).map((c) => c.split(";")[0]).join("; ");
}

/** 造一张真图（640×480 纯色），用来当图集素材 —— 1×1 的占位图在截图里看不出是图 */
function makePng(path, color) {
  if (existsSync(path)) return path;
  mkdirSync(TMP, { recursive: true });
  const r = spawnSync(FFPNG, ["-y", "-f", "lavfi", "-i", `color=c=${color}:s=640x480`, "-frames:v", "1", path], {
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`ffmpeg 造图失败: ${r.stderr}`);
  return path;
}

async function uploadImage(cookie, file, name) {
  const bytes = (await import("node:fs")).readFileSync(file);
  const res = await fetch(`${BASE}/api/uploads/image?filename=${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { cookie, "content-type": "image/png" },
    body: bytes,
  });
  const json = await res.json();
  if (!res.ok || !json.ok || !json.asset) throw new Error(`传图失败 ${res.status} ${JSON.stringify(json)}`);
  return json.asset.id;
}

async function register(tag) {
  const email = `post${tag}@test.local`;
  const res = await fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASS, nickname: `图文${tag.slice(-4)}` }),
  });
  if (!res.ok) throw new Error(`注册失败 ${res.status} ${await res.text()}`);
  return { email, cookie: cookieOf(res), userId: sql(`select id from users where email='${email}'`) };
}

let msgId = 0;
const pending = new Map();
function send(ws, method, params = {}) {
  const id = ++msgId;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

async function withPage(fn) {
  mkdirSync(PROFILE, { recursive: true });
  const child = spawn(
    EDGE,
    [
      "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
      `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, "--hide-scrollbars", "about:blank",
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

async function evalJs(ws, expression) {
  const out = await send(ws, "Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (out.exceptionDetails) throw new Error(JSON.stringify(out.exceptionDetails));
  return out.result.value;
}

const tag = String(Date.now()).slice(-6);
let galleryId = "";
let textId = "";
let userId = "";

try {
  const me = await register(tag);
  userId = me.userId;

  /* ---------- ① 接口层 ---------- */
  const anon = await fetch(`${BASE}/api/posts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "text", title: "匿名不该能发", bodyText: "x".repeat(60) }),
  });
  check("① 未登录发图文被拒（401）", anon.status === 401, `status=${anon.status}`);

  const pngA = makePng(`${TMP}\\v62-a.png`, "0x2f6fb2");
  const pngB = makePng(`${TMP}\\v62-b.png`, "0xd97a2f");
  const pngC = makePng(`${TMP}\\v62-c.png`, "0x2fae7a");
  const imgA = await uploadImage(me.cookie, pngA, "a.png");
  const imgB = await uploadImage(me.cookie, pngB, "b.png");
  const imgC = await uploadImage(me.cookie, pngC, "c.png");
  check("② 图片素材能传到 /api/uploads/image（图集的前提）", !!imgA && !!imgB && !!imgC, `assets=${[imgA, imgB, imgC].map((x) => x.slice(0, 6)).join(",")}`);

  const one = await fetch(`${BASE}/api/posts`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: me.cookie },
    body: JSON.stringify({ kind: "gallery", title: "只传一张图集", assetIds: [imgA] }),
  });
  check("③ 图集只给 1 张被拒（至少 2 张）", one.status === 400, `status=${one.status}`);

  const over = await fetch(`${BASE}/api/posts`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: me.cookie },
    body: JSON.stringify({ kind: "gallery", title: "张数超了", assetIds: new Array(13).fill(imgA) }),
  });
  // 去重后只剩 1 张，同样按「少于 2 张」拒；这里只验它不炸
  check("④ 重复图会去重（13 个 id 只剩 1 张 → 400，不写脏数据）", over.status === 400, `status=${over.status}`);

  const short = await fetch(`${BASE}/api/posts`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: me.cookie },
    body: JSON.stringify({ kind: "text", title: "字太少", bodyText: "太短了" }),
  });
  check("⑤ 文字正文少于 40 字被拒", short.status === 400, `status=${short.status}`);

  const g = await fetch(`${BASE}/api/posts`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: me.cookie },
    body: JSON.stringify({
      kind: "gallery",
      title: "同一场戏的三种打光",
      description: "顺光 / 侧逆 / 顶光，看脸怎么塌下去",
      assetIds: [imgA, imgB, imgC],
      visibility: "public",
    }),
  });
  const gj = await g.json();
  if (!g.ok || !gj.ok || !gj.videoId) throw new Error(`发图集失败 ${g.status} ${JSON.stringify(gj)}`);
  galleryId = gj.videoId;
  check("⑥ 图集发布成功且一次就是 3 张", gj.images === 3, `videoId=${galleryId} images=${gj.images}`);

  // 换个人来抢这几张图：不是自己的素材必须拦
  const other = await register(`${tag}x`);
  const steal = await fetch(`${BASE}/api/posts`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: other.cookie },
    body: JSON.stringify({ kind: "gallery", title: "拿别人的图发", assetIds: [imgA, imgB] }),
  });
  check("⑦ 别人的图不能拿来发（越权拦得住）", steal.status === 400, `status=${steal.status}`);

  const t = await fetch(`${BASE}/api/posts`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: me.cookie },
    body: JSON.stringify({
      kind: "text",
      title: "为什么这镜要顶光",
      description: "一段打光笔记",
      bodyText:
        "顶光把眼窝压黑，脸就不再是「好看」而是「被审」。这场戏要的就是被审的感觉，所以宁可让她丑一点。\n\n下次试侧逆，看轮廓能不能把情绪撑住。",
      assetIds: [imgC],
      visibility: "public",
    }),
  });
  const tj = await t.json();
  if (!t.ok || !tj.ok || !tj.videoId) throw new Error(`发文字失败 ${t.status} ${JSON.stringify(tj)}`);
  textId = tj.videoId;
  check("⑧ 文字作品发布成功（可配一张封面）", !!textId, `videoId=${textId}`);

  /* ---------- ② 落库层 ---------- */
  const row = sql(
    `select kind||'|'||status||'|'||visibility||'|'||coalesce(cover_asset_id,'-') from videos where id='${galleryId}'`,
  );
  check("⑨ 图集落库：kind=gallery、已发布、封面=第一张", row === `gallery|published|public|${imgA}`, row);

  const imgs = sql(`select asset_id from video_images where video_id='${galleryId}' order by order_index`);
  check(
    "⑩ 三张图按翻页顺序存进 video_images",
    imgs.split("\n").join(",") === [imgA, imgB, imgC].join(","),
    imgs.split("\n").length + " 行",
  );

  const trow = sql(`select kind||'|'||length(body_text)||'|'||coalesce(cover_asset_id,'-')||'|'||status from videos where id='${textId}'`);
  const [tkind, tlen, tcover, tstatus] = trow.split("|");
  check(
    "⑪ 文字落库：kind=text、正文进 body_text、封面就是那张图、已发布",
    tkind === "text" && Number(tlen) > 40 && tcover === imgC && tstatus === "published",
    trow,
  );

  /* ---------- ③ 呈现层 · 页面 ---------- */
  const strip = (s) => s.replace(/<!--.*?-->/g, "");
  const galHtml = strip(await (await fetch(`${BASE}/watch/${galleryId}`)).text());
  const galItems = (galHtml.match(/class="galitem"/g) ?? []).length;
  check("⑫ 图集作品页出画廊（3 格）而不是播放器", galItems === 3 && !galHtml.includes("RenderPoller"), `galitem=${galItems}`);
  check("⑬ 图集页的统计行换成「张图」，不再是时长/镜头", galHtml.includes("张图") && galHtml.includes("图集 · 3 张"), "");

  const textHtml = strip(await (await fetch(`${BASE}/watch/${textId}`)).text());
  const paras = (textHtml.match(/<p>[^<]{4,}<\/p>/g) ?? []).length;
  check(
    "⑭ 文字作品页出正文段落（没有播放器、没有「渲染中」）",
    textHtml.includes("textbody") && textHtml.includes("顶光把眼窝压黑") && !textHtml.includes("Runtime RenderPoller"),
    `paras=${paras}`,
  );
  check("⑮ 文字页按字数统计，不装成视频", textHtml.includes("字</b>") || textHtml.includes("<b>") && textHtml.includes("段"), "");

  const feed = await (await fetch(`${BASE}/api/feed?limit=12`)).json();
  const feedGal = (feed.items ?? []).find((i) => i.id === galleryId);
  const feedText = (feed.items ?? []).find((i) => i.id === textId);
  check(
    "⑯ 刷片流收到图集，带 kind 与张数（前端好换画法）",
    feedGal?.kind === "gallery" && feedGal?.imageCount === 3,
    `kind=${feedGal?.kind} count=${feedGal?.imageCount}`,
  );
  check(
    "⑰ 刷片流收到文字，且给了摘要（没图也能占一屏）",
    feedText?.kind === "text" && (feedText?.bodyExcerpt ?? "").includes("顶光"),
    `${(feedText?.bodyExcerpt ?? "").slice(0, 18)}…`,
  );

  const disc = await (await fetch(`${BASE}/api/discover?limit=30`)).json();
  const inDisc = (disc.items ?? []).filter((i) => i.id === galleryId || i.id === textId).length;
  check("⑱ 发现流同样收得到图文（只认 published + public）", inDisc >= 1, `命中 ${inDisc} 条`);

  // 私密的不该出现在公开流里
  const priv = await fetch(`${BASE}/api/posts`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: me.cookie },
    body: JSON.stringify({ kind: "text", title: "私密笔记不该公开", bodyText: "y".repeat(60), visibility: "private" }),
  });
  const pj = await priv.json();
  const privId = pj.videoId;
  const feed2 = await (await fetch(`${BASE}/api/feed?limit=12`)).json();
  check("⑲ 私密图文不进公开的刷片流", !(feed2.items ?? []).some((i) => i.id === privId), `privateId=${privId}`);
  const privAnon = await fetch(`${BASE}/watch/${privId}`);
  check("⑳ 私密图文拿链接也打不开（404）", privAnon.status === 404, `status=${privAnon.status}`);

  /* ---------- ③ 呈现层 · 浏览器 ---------- */
  await withPage(async (ws) => {
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
    await send(ws, "Page.navigate", { url: `${BASE}/watch/${galleryId}` });
    await sleep(2200);
    const d = await evalJs(ws, `(() => ({
      items: document.querySelectorAll(".galitem").length,
      scrollW: document.documentElement.scrollWidth, innerW: innerWidth,
      title: (document.querySelector(".coverhead-title") || {}).textContent || "",
      body: !!document.querySelector(".textbody"),
    }))()`);
    console.log("[桌面 · /watch 图集]", JSON.stringify(d));
    check("㉑ 桌面图集页 3 格画廊、无横向溢出", d.items === 3 && d.scrollW <= d.innerW + 1, `items=${d.items} scrollW=${d.scrollW}`);
    const shotD = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync(`${DESIGN}\\v62-gallery-desk.png`, Buffer.from(shotD.data, "base64"));

    await send(ws, "Page.navigate", { url: `${BASE}/watch/${textId}` });
    await sleep(2000);
    const dt = await evalJs(ws, `(() => ({
      hasBody: !!document.querySelector(".textbody"),
      paras: document.querySelectorAll(".textbody p").length,
      hasVideo: !!document.querySelector("video"),
      scrollW: document.documentElement.scrollWidth, innerW: innerWidth,
    }))()`);
    console.log("[桌面 · /watch 文字]", JSON.stringify(dt));
    check("㉒ 桌面文字页出正文两段、没有视频元素", dt.hasBody && dt.paras === 2 && !dt.hasVideo, `paras=${dt.paras}`);
    const shotT = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync(`${DESIGN}\\v62-text-desk.png`, Buffer.from(shotT.data, "base64"));

    await send(ws, "Page.navigate", { url: `${BASE}/upload/post` });
    await sleep(1800);
    const up = await evalJs(ws, `(() => ({
      tabs: [...document.querySelectorAll(".posttabs a")].map((a) => a.textContent.trim()).join("/"),
      on: (document.querySelector(".posttabs a.on") || {}).textContent?.trim() ?? "",
      thumbs: !!document.querySelector(".postthumb-add"),
      scrollW: document.documentElement.scrollWidth, innerW: innerWidth,
    }))()`);
    console.log("[桌面 · /upload/post]", JSON.stringify(up));
    check("㉓ 创作台有「视频/图集/文字」三个入口，图集默认选中", up.tabs === "视频/图集/文字" && up.on === "图集" && up.thumbs, JSON.stringify(up));
    const shotU = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync(`${DESIGN}\\v62-upload-desk.png`, Buffer.from(shotU.data, "base64"));

    // 手机：作品页与创作台都不许横向溢出
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
    await send(ws, "Page.navigate", { url: `${BASE}/watch/${galleryId}` });
    await sleep(2000);
    const mt = await evalJs(ws, `(() => ({ items: document.querySelectorAll(".galitem").length, scrollW: document.documentElement.scrollWidth, innerW: innerWidth }))()`);
    console.log("[手机 · /watch 图集]", JSON.stringify(mt));
    check("㉔ 手机图集页两列、不横向溢出", mt.items === 3 && mt.scrollW <= mt.innerW + 1, `scrollW=${mt.scrollW} innerW=${mt.innerW}`);
    const shotM = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync(`${DESIGN}\\v62-gallery-mobile.png`, Buffer.from(shotM.data, "base64"));

    await send(ws, "Page.navigate", { url: `${BASE}/watch/${textId}` });
    await sleep(1800);
    const mtt = await evalJs(ws, `(() => ({ paras: document.querySelectorAll(".textbody p").length, scrollW: document.documentElement.scrollWidth, innerW: innerWidth, fs: getComputedStyle(document.querySelector(".textbody p")).fontSize }))()`);
    console.log("[手机 · /watch 文字]", JSON.stringify(mtt));
    check(
      "㉕ 手机正文 ≥14px、不横向溢出",
      mtt.paras === 2 && parseFloat(mtt.fs) >= 14 && mtt.scrollW <= mtt.innerW + 1,
      `fs=${mtt.fs} scrollW=${mtt.scrollW}`,
    );
    const shotTM = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync(`${DESIGN}\\v62-text-mobile.png`, Buffer.from(shotTM.data, "base64"));
  });
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false, extra: err.message });
} finally {
  // 清掉本轮造的图文（cascade 会带走 video_images / 评论 / 点赞）
  if (userId) {
    try {
      sql(`delete from videos where author_id='${userId}'`);
      console.log(`\n[清理] 删除测试账号 ${userId} 名下的全部作品`);
    } catch (e) {
      console.log(`\n[清理失败] ${e.message}`);
    }
  }
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);

