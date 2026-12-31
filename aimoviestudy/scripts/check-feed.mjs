/**
 * 刷片流的验收（v60）：**全屏上下滑 + 双击点赞 + 半屏评论 + 分享，按时间倒序，不做推荐算法**。
 *
 * 断三层：
 * ① 取数层 —— /api/feed 按「发布时间倒序」给公开已发布成片，偏移分页不重不漏；
 * ② 互动层 —— 双击点赞是「目标态」：重复点不会把赞取消；评论能发能读，计数跟着走；
 * ③ 呈现层 —— 真浏览器量：铺满视口、一屏一屏吸、双击出心、评论半屏、分享拿到 /watch/<id>。
 *
 * 用法：node scripts\check-feed.mjs
 * 前置：web 在 3000（生产构建已重启）、PG 已启动。
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

const BASE = "http://127.0.0.1:3000";
const PASS = "pass12345";
const PSQL = "D:\\WORK\\doubaorj\\pgsql\\bin\\psql.exe";
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const DB = "daoyan_dev";
const PROFILE = "D:\\WORK\\doubaorj\\tmp\\cdp-profile-feed";
const PORT = 9352;
const DESIGN = "D:\\WORK\\doubaosoft\\aimoviestudy\\design";
const PAGE = 8;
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

const near = (a, b, tol) => Math.abs(a - b) <= tol;

/* ------------------------- 浏览器侧 ------------------------- */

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

async function evalJs(ws, expression) {
  const out = await send(ws, "Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (out.exceptionDetails) throw new Error(JSON.stringify(out.exceptionDetails));
  return out.result.value;
}

async function openFeed(ws, w, h, cookie) {
  await send(ws, "Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: w < 600 });
  if (cookie) {
    const [name, ...rest] = cookie.split("=");
    await send(ws, "Network.enable");
    await send(ws, "Network.setCookie", { name, value: rest.join("="), domain: "127.0.0.1", path: "/" });
  }
  await send(ws, "Page.navigate", { url: `${BASE}/feed` });
  await sleep(2600);
}

const MEASURE = `(() => {
  const wrap = document.querySelector(".feedwrap");
  const sc = document.querySelector(".feedscroll");
  const slides = [...document.querySelectorAll(".feedslide")];
  const first = slides[0];
  const v = document.querySelector(".feedvideo");
  const rail = document.querySelector(".feedrail");
  const r = (el) => { const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }; };
  return {
    innerW: innerWidth, innerH: innerHeight,
    wrap: wrap ? r(wrap) : null,
    scrollH: sc ? sc.clientHeight : null,
    snap: sc ? getComputedStyle(sc).scrollSnapType : null,
    slides: slides.length,
    firstH: first ? r(first).h : null,
    video: v ? { ...r(v), fit: getComputedStyle(v).objectFit } : null,
    rail: rail ? r(rail) : null,
    progress: (document.querySelector(".feedprogress") || {}).textContent || null,
  };
})()`;

try {
  /* ---------- ① 取数层 ---------- */
  const p1 = await fetch(`${BASE}/api/feed?offset=0&limit=${PAGE}`);
  const j1 = await p1.json();
  if (!p1.ok || !j1.ok) throw new Error(`/api/feed 取数失败 ${p1.status} ${JSON.stringify(j1)}`);
  check("① 刷片流首屏一次给 8 条", (j1.items ?? []).length === PAGE, `items=${(j1.items ?? []).length}`);
  check("② 还有下一批时 hasMore=true、nextOffset=8", j1.hasMore === true && j1.nextOffset === PAGE, `hasMore=${j1.hasMore} next=${j1.nextOffset}`);

  const times = j1.items.map((i) => new Date(i.publishedAt).getTime());
  const desc = times.every((t, i) => i === 0 || times[i - 1] >= t);
  check("③ 严格按发布时间倒序（不是推荐排序）", desc, times.map((t) => new Date(t).toISOString().slice(5, 16)).join(" > "));

  const p2 = await fetch(`${BASE}/api/feed?offset=${PAGE}&limit=${PAGE}`);
  const j2 = await p2.json();
  const ids1 = new Set(j1.items.map((i) => i.id));
  const overlap = (j2.items ?? []).filter((i) => ids1.has(i.id));
  check("④ 第二页与第一页不重复（偏移分页对得上）", overlap.length === 0, `overlap=${overlap.length} page2=${(j2.items ?? []).length}`);
  check("⑤ 第二页的时间也在第一页之后（没混序）", (j2.items ?? []).length === 0 || j2.items[0].publishedAt <= j1.items[PAGE - 1].publishedAt, `p2 head=${j2.items[0]?.publishedAt ?? "无"}`);

  const bad = sql(
    `select count(*) from videos where id in (${j1.items.map((i) => `'${i.id}'`).join(",")}) and (status <> 'published' or visibility <> 'public')`,
  );
  check("⑥ 只给「已发布 + 公开」的片（草稿/私密不上流）", bad === "0", `违规=${bad}`);
  const playable = j1.items.filter((i) => i.outputAssetId || i.coverAssetId);
  check("⑦ 每条都能出画面（有成片或至少有封面）", playable.length === j1.items.length, `${playable.length}/${j1.items.length}`);
  check("⑧ 未登录时 liked 一律 false（不伪造我的赞）", j1.items.every((i) => i.liked === false), "ok");

  /* ---------- ② 互动层（登录后） ---------- */
  const email = `feed${Math.floor(Math.random() * 99999)}@test.local`;
  const reg = await fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASS, nickname: "刷片验收" }),
  });
  if (!reg.ok) throw new Error(`注册失败 ${reg.status} ${await reg.text()}`);
  const cookie = cookieOf(reg);
  console.log(`账号 ${email}`);

  const target = j1.items[0];
  const baseLike = Number(sql(`select like_count from videos where id='${target.id}'`));

  const like1 = await (
    await fetch(`${BASE}/api/reactions`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ videoId: target.id, kind: "like", want: true }),
    })
  ).json();
  check("⑨ 点赞回 liked=true 且计数 +1", like1.liked === true && like1.likeCount === baseLike + 1, `liked=${like1.liked} count=${like1.likeCount} base=${baseLike}`);

  const like2 = await (
    await fetch(`${BASE}/api/reactions`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ videoId: target.id, kind: "like", want: true }),
    })
  ).json();
  check("⑩ 重复点（双击的第二下）不会把赞取消", like2.liked === true && like2.likeCount === baseLike + 1, `liked=${like2.liked} count=${like2.likeCount}`);

  const feedAfterLike = await (await fetch(`${BASE}/api/feed?offset=0&limit=${PAGE}`, { headers: { cookie } })).json();
  const seen = feedAfterLike.items.find((i) => i.id === target.id);
  check("⑪ 登录用户再取流，这一条带 liked=true", !!seen && seen.liked === true, `liked=${seen?.liked}`);

  const off = await (
    await fetch(`${BASE}/api/reactions`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ videoId: target.id, kind: "like" }),
    })
  ).json();
  check("⑫ 不传 want 时还是老的切换语义（再点取消赞）", off.liked === false && off.likeCount === baseLike, `liked=${off.liked} count=${off.likeCount}`);
  // 复原成已赞，保证下面的浏览器双击是「从未赞到赞」
  await fetch(`${BASE}/api/reactions`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ videoId: target.id, kind: "like", want: true }),
  });
  await fetch(`${BASE}/api/reactions`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ videoId: target.id, kind: "like" }),
  });

  // 评论：挑一条别人的（不是自己发的）才计分，这里只验「能发能读、计数跟走」
  const commentTarget = j1.items[1];
  const beforeComments = Number(sql(`select comment_count from videos where id='${commentTarget.id}'`));
  const said = `刷片验收：这条的第三镜我不太信，光比人亮一档（${Date.now() % 1000}）`;
  const post = await fetch(`${BASE}/api/videos/${commentTarget.id}/comments`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ content: said }),
  });
  const postJson = await post.json();
  check("⑬ 半屏评论里能发出一条", post.ok && postJson.ok && !!postJson.comment?.id, `status=${post.status}`);
  const listJson = await (await fetch(`${BASE}/api/videos/${commentTarget.id}/comments`)).json();
  check("⑭ 发完再读能读到（评论列表回显）", (listJson.comments ?? []).some((c) => c.content === said), `total=${listJson.total}`);
  const afterComments = Number(sql(`select comment_count from videos where id='${commentTarget.id}'`));
  check("⑮ 作品上的评论数跟着 +1", afterComments === beforeComments + 1, `${beforeComments} → ${afterComments}`);

  /* ---------- ③ 呈现层 ---------- */
  await withPage(async (ws) => {
    // — 桌面 1280×1000 —
    await openFeed(ws, 1280, 1000, cookie);
    const d = await evalJs(ws, MEASURE);
    console.log("\n[桌面 1280 · /feed]", JSON.stringify(d));
    check("⑯ 刷片流铺满整个视口（盖住底栏与侧栏）", !!d.wrap && d.wrap.w === d.innerW && d.wrap.h === d.innerH, `${d.wrap?.w}×${d.wrap?.h}`);
    check("⑰ 一屏就是一个视口高（scroll-snap 才有得吸）", d.firstH === d.scrollH, `slide=${d.firstH} 容器=${d.scrollH}`);
    check("⑱ 容器开了竖向强制吸屏", (d.snap ?? "").includes("y") && (d.snap ?? "").includes("mandatory"), d.snap ?? "");
    check("⑲ 视频整条可见（contain，横片竖片都不裁）", d.video?.fit === "contain", d.video?.fit ?? "无视频");
    check("⑳ 右侧动作列在视口里（点赞/评论/分享都能点到）", !!d.rail && d.rail.x + d.rail.w <= d.innerW && d.rail.y >= 0, JSON.stringify(d.rail));
    check("㉑ 右下角有进度（1/8 这种）", /^1\/\d+$/.test(d.progress ?? ""), d.progress ?? "");

    // 滑一屏 → 吸到第二屏
    const afterScroll = await evalJs(ws, `(async () => {
      const sc = document.querySelector(".feedscroll");
      sc.scrollTop = sc.clientHeight;
      await new Promise((r) => setTimeout(r, 700));
      const scTop = sc.getBoundingClientRect().top;
      const s2 = document.querySelectorAll(".feedslide")[1];
      const b = s2.getBoundingClientRect();
      return { top: Math.round(b.top - scTop), progress: document.querySelector(".feedprogress").textContent };
    })()`);
    check("㉒ 往下滑一屏就停在第二屏（对齐误差 <4px）", Math.abs(afterScroll.top) < 4, `偏差=${afterScroll.top}px 进度=${afterScroll.progress}`);
    check("㉓ 进度跟着变 2/N", /^2\//.test(afterScroll.progress ?? ""), afterScroll.progress ?? "");

    // 回到第一屏，双击点赞
    const dbl = await evalJs(ws, `(async () => {
      const sc = document.querySelector(".feedscroll");
      sc.scrollTop = 0;
      await new Promise((r) => setTimeout(r, 500));
      const stage = document.querySelectorAll(".feedslide-stage")[0];
      const before = document.querySelectorAll(".feedrail")[0].querySelector("small").textContent;
      stage.click(); stage.click();
      await new Promise((r) => setTimeout(r, 140));
      const heart = !!document.querySelector(".fx-heart");
      await new Promise((r) => setTimeout(r, 900));
      const btn = document.querySelectorAll(".feedrail")[0].querySelector(".feedbtn");
      return { before, heart, after: btn.querySelector("small").textContent, on: btn.className.includes("on") };
    })()`);
    check("㉔ 双击会爆一颗心", dbl.heart === true, `heart=${dbl.heart}`);
    check("㉕ 双击之后变成已赞、计数 +1", dbl.on === true && Number(dbl.after) === Number(dbl.before) + 1, `${dbl.before} → ${dbl.after} on=${dbl.on}`);

    const dbl2 = await evalJs(ws, `(async () => {
      const stage = document.querySelectorAll(".feedslide-stage")[0];
      stage.click(); stage.click();
      await new Promise((r) => setTimeout(r, 900));
      const btn = document.querySelectorAll(".feedrail")[0].querySelector(".feedbtn");
      return { after: btn.querySelector("small").textContent, on: btn.className.includes("on") };
    })()`);
    check("㉖ 再双击一次不会把赞又取消（幂等）", dbl2.on === true && dbl2.after === dbl.after, `${dbl2.after} on=${dbl2.on}`);

    // 半屏评论
    const sheet = await evalJs(ws, `(async () => {
      const rail = document.querySelectorAll(".feedrail")[0];
      rail.querySelectorAll(".feedbtn")[1].click();
      await new Promise((r) => setTimeout(r, 900));
      const el = document.querySelector(".feedsheet");
      if (!el) return { open: false };
      const b = el.getBoundingClientRect();
      return { open: true, h: Math.round(b.height), ratio: +(b.height / innerHeight).toFixed(3), mask: !!document.querySelector(".feedmask") };
    })()`);
    check("㉗ 评论是半屏弹层（约六成视口高）", sheet.open && near(sheet.ratio, 0.62, 0.06), `ratio=${sheet.ratio}`);
    check("㉘ 弹层下面有遮罩（点外面能收）", sheet.mask === true, `mask=${sheet.mask}`);

    const posted = await evalJs(ws, `(async () => {
      const ta = document.querySelector(".feedsheet-form textarea");
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      setter.call(ta, "刷片验收：弹层里发一条，看看能不能上去。");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 120));
      const n0 = document.querySelectorAll(".feedcomment").length;
      document.querySelector(".feedsheet-form .btn-primary").click();
      await new Promise((r) => setTimeout(r, 1200));
      const n1 = document.querySelectorAll(".feedcomment").length;
      const msg = (document.querySelector(".feedsheet-msg") || {}).textContent || "";
      return { n0, n1, msg };
    })()`);
    check("㉙ 弹层里能发出一条并出现在列表里", posted.n1 === posted.n0 + 1, `${posted.n0} → ${posted.n1} 「${posted.msg}」`);

    // 分享（桌面没有 navigator.share，走剪贴板）
    const shared = await evalJs(ws, `(async () => {
      document.querySelector(".feedmask").click();
      await new Promise((r) => setTimeout(r, 400));
      window.__shared = null;
      if (!navigator.clipboard) Object.defineProperty(navigator, "clipboard", { value: {}, configurable: true });
      navigator.clipboard.writeText = async (t) => { window.__shared = t; };
      const rail = document.querySelectorAll(".feedrail")[0];
      rail.querySelectorAll(".feedbtn")[2].click();
      await new Promise((r) => setTimeout(r, 800));
      return { url: window.__shared, toast: (document.querySelector(".feedtoast") || {}).className || "" };
    })()`);
    const id0 = target.id;
    check("㉚ 分享给出的是这条片的作品页链接", (shared.url ?? "") === `${BASE}/watch/${id0}`, shared.url ?? "null");
    check("㉛ 分享成功有轻提示", (shared.toast ?? "").includes("on"), shared.toast);

    const shotD = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync(`${DESIGN}\\v60-feed-desk.png`, Buffer.from(shotD.data, "base64"));

    // — 手机 390×900 —
    await openFeed(ws, 390, 900, cookie);
    const m = await evalJs(ws, MEASURE);
    console.log("\n[手机 390 · /feed]", JSON.stringify(m));
    check("㉜ 手机上也是整屏铺满，不出现横向滚动", !!m.wrap && m.wrap.w === 390 && m.wrap.h === 900, `${m.wrap?.w}×${m.wrap?.h}`);
    check("㉝ 手机一屏也是满高", m.firstH === m.scrollH, `slide=${m.firstH} 容器=${m.scrollH}`);
    check("㉞ 手机视频不溢出视口", !!m.video && m.video.w <= 390 && m.video.h <= 900, JSON.stringify(m.video));
    check("㉟ 手机右侧动作列没被切掉", !!m.rail && m.rail.x + m.rail.w <= 390 && m.rail.y >= 0, JSON.stringify(m.rail));

    const shotM = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync(`${DESIGN}\\v60-feed-mobile.png`, Buffer.from(shotM.data, "base64"));
  });
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false, extra: err.message });
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
