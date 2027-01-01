/**
 * 提示词套餐（v89）验收。
 *
 * 断六层：
 * ① 免费公开：匿名也能看套餐墙与详情（F-5.8「免费内容、作者署名」），但写操作要登录；
 * ② 创建：标题/正文长度卡得住，params 只存白名单字段，私密套餐旁人看不到但作者看得到；
 * ③ 套用：copyCount 真 +1、返回的正文与库一致（这是「有没有用」最硬的信号）；
 * ④ 收藏：toggle 一次加一次减、重复点不会把计数点爆，匿名点不了；
 * ⑤ 样片：只认「已发布且公开」的作品；别人家的作品不能拿来当自己的实测；
 * ⑥ 页面：套餐墙（匿名可见、排序 tab、手机不横溢）、详情（全文/参数/收藏/样片）、
 *    点「一键套用」真的带着套餐跳到创作台（/upload?fromPrompt=…）。
 *
 * 用法：node scripts\check-prompts.mjs
 * 前置：PG 启动、web 在 3000（v89 已构建）、已跑 0027 迁移
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const BASE = "http://127.0.0.1:3000";
const PASS = "pass12345";
const ROOT = "D:\\WORK\\doubaosoft\\aimoviestudy";
const RUNTIME = "D:\\WORK\\doubaorj";
const PSQL = `${RUNTIME}\\pgsql\\bin\\psql.exe`;
const TMP = `${RUNTIME}\\tmp`;
const DB = "daoyan_dev";
const DESIGN = `${ROOT}\\design`;
const CHROME = [
  `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
].find((p) => fs.existsSync(p));
const PROFILE = `${TMP}\\cdp-profile-prompts`;
const PORT = 9384;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`);
}

/* ---------------- 库 ---------------- */
const sqlFile = `${TMP}\\pm89-sql.sql`;
function sql(q) {
  fs.mkdirSync(TMP, { recursive: true });
  fs.writeFileSync(sqlFile, q + "\n", "utf8");
  const r = spawnSync(PSQL, ["-h", "127.0.0.1", "-U", "postgres", "-d", DB, "-t", "-A", "-q", "-v", "ON_ERROR_STOP=1", "-f", sqlFile], {
    env: { ...process.env, PGPASSWORD: "postgres", PGCLIENTENCODING: "UTF8" },
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`psql 失败: ${r.stderr}`);
  return r.stdout.replace(/\r/g, "").trim();
}

/* ---------------- HTTP ---------------- */
function cookieOf(res) {
  const raw = res.headers.getSetCookie?.() ?? [res.headers.get("set-cookie")];
  return raw.filter(Boolean).map((c) => c.split(";")[0]).join("; ");
}
async function register(tag, nickname) {
  const email = `pm${tag}@test.local`;
  const res = await fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASS, nickname }),
  });
  if (!res.ok) throw new Error(`注册失败 ${res.status} ${await res.text()}`);
  return { email, cookie: cookieOf(res), userId: sql(`select id from users where email='${email}'`) };
}
const jsonPost = (url, cookie, body) =>
  fetch(`${BASE}${url}`, {
    method: "POST",
    headers: { ...(cookie ? { cookie } : {}), "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
async function list(sort = "hot", cookie = null) {
  const res = await fetch(`${BASE}/api/prompts?sort=${sort}`, { headers: cookie ? { cookie } : {} });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
async function detail(id, cookie = null) {
  const res = await fetch(`${BASE}/api/prompts/${id}`, { headers: cookie ? { cookie } : {} });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

/* ---------------- CDP ---------------- */
let msgId = 0;
const pending = new Map();
function send(ws, method, params = {}) {
  const id = ++msgId;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}
async function evalJs(ws, expression) {
  const out = await send(ws, "Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (out.exceptionDetails) throw new Error(JSON.stringify(out.exceptionDetails));
  return out.result.value;
}
async function goto(ws, url, wait = 3200) {
  await send(ws, "Page.navigate", { url });
  await sleep(wait);
  for (let i = 0; i < 20; i++) {
    const st = await evalJs(ws, `JSON.stringify({r: document.readyState, n: document.body ? document.body.innerText.length : 0})`).catch(() => null);
    if (st && JSON.parse(st).r === "complete" && JSON.parse(st).n > 0) return;
    await sleep(300);
  }
}
async function withPage(cookie, fn) {
  fs.mkdirSync(PROFILE, { recursive: true });
  const child = spawn(
    CHROME,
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
    const ws = new WebSocket(list.find((t) => t.type === "page").webSocketDebuggerUrl);
    await new Promise((ok, no) => {
      ws.onopen = ok;
      ws.onerror = no;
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
    if (cookie) {
      const [cn, ...cv] = cookie.split("=");
      await send(ws, "Network.setCookie", { name: cn, value: cv.join("="), url: BASE, path: "/" });
    }
    return await fn(ws);
  } finally {
    try {
      child.kill();
    } catch {}
  }
}

/* ---------------- 造数据 ---------------- */
const tag = String(Date.now()).slice(-6);
let author = null;
let fan = null;
let promos = {};
let videoId = null;
const TITLE_A = "四镜讲清一次争吵 · 可灵";
const TITLE_B = "雨夜霓虹 · 3 镜 15 秒开场 · 即梦";
const BODY_A = "全景固定交代空间，真实光影，皮肤与毛发有细节，不要塑料感，8 秒，竖屏 9:16。";
const BODY_B = [
  "【镜 1 · 全景 · 固定 · 4 秒】",
  "雨夜街口，霓虹灯管在积水里拉出长条倒影，路人打伞从画面右侧走过；不要出现清晰人脸，镜头留一点呼吸感，胶片颗粒，冷青主调。",
  "",
  "【镜 2 · 中景 · 慢推 · 5 秒】",
  "她站在店门口，手插在外套口袋里，雨珠挂在发梢，侧脸被霓虹染成粉红；推到肩膀位置停住，浅景深，背景灯牌虚化成几团色块。",
  "",
  "【镜 3 · 特写 · 固定 · 6 秒】",
  "手把一张湿掉的纸片塞进信箱，纸边被雨水泡软，指节泛红；收尾不要切走，留一秒空镜再把画面压暗。",
  "",
  "参数：9:16 / 24fps / 浅景深 / 冷青 + 暖粉双光源 / 拒绝塑料感与过度磨皮。",
].join("\n");

try {
  fs.mkdirSync(DESIGN, { recursive: true });
  author = await register(tag, `套餐${tag.slice(-3)}`);
  fan = await register(`${tag}b`, `路人${tag.slice(-3)}`);

  // 作品（当实测样片用）：先造一条「已发布公开」的假作品，不需要真素材
  videoId = sql(
    `insert into videos (author_id, title, status, visibility, published_at) values ('${author.userId}','套餐样片-${tag}','published','public',now()) returning id`,
  );

  /* ---------- ① 免费公开 + 写操作要登录 ---------- */
  const anonList = await list("hot", null);
  check("① 匿名也能看套餐墙（免费公开内容）", anonList.status === 200 && Array.isArray(anonList.body.items), `HTTP ${anonList.status}`);
  const anonCreate = await jsonPost("/api/prompts", null, { title: TITLE_A, body: BODY_A });
  check("② 匿名发布套餐 401", anonCreate.status === 401, `HTTP ${anonCreate.status}`);

  /* ---------- ② 创建 ---------- */
  const tooShortTitle = await jsonPost("/api/prompts", author.cookie, { title: "短", body: BODY_A });
  const tooShortBody = await jsonPost("/api/prompts", author.cookie, { title: TITLE_A, body: "太短" });
  check("③ 标题太短 / 正文太短都拦得住（400）", tooShortTitle.status === 400 && tooShortBody.status === 400, `${tooShortTitle.status}/${tooShortBody.status}`);

  const createA = await jsonPost("/api/prompts", author.cookie, {
    title: TITLE_A,
    body: BODY_A,
    params: { tool: "可灵", aspect: "9:16", durationSec: 8, shots: 1, evil: "不该落库" },
  });
  const bodyA = await createA.json().catch(() => ({}));
  promos.a = bodyA.id;
  check("④ 正常发布：返回 id，库里 visibility=public", createA.status === 200 && !!promos.a && sql(`select visibility from prompts where id='${promos.a}'`) === "public");
  check(
    "⑤ params 只存白名单字段（客户端塞的杂字段不落库）",
    sql(`select params->>'tool' from prompts where id='${promos.a}'`) === "可灵" &&
      sql(`select coalesce(params->>'evil','') from prompts where id='${promos.a}'`) === "",
  );

  const createB = await jsonPost("/api/prompts", author.cookie, {
    title: TITLE_B,
    body: BODY_B,
    params: { tool: "即梦", durationSec: 15, shots: 3, sampleVideoId: videoId },
  });
  promos.b = (await createB.json().catch(() => ({})))?.id;
  check("⑥ 带自己的作品当样片：videos.prompt_id 被指到这份套餐", sql(`select coalesce(prompt_id,'') from videos where id='${videoId}'`) === promos.b);

  const priv = await jsonPost("/api/prompts", author.cookie, { title: "私密套餐（只有我看得到）", body: BODY_A, visibility: "private" });
  promos.priv = (await priv.json().catch(() => ({})))?.id;
  const anonPriv = await detail(promos.priv, null);
  const ownPriv = await detail(promos.priv, author.cookie);
  check(
    "⑦ 私密套餐旁人 404、作者自己看得到（不泄露存在性）",
    anonPriv.status === 404 && ownPriv.status === 200,
    `匿名 ${anonPriv.status} / 作者 ${ownPriv.status}`,
  );
  const anonList2 = await list("new", null);
  check("⑧ 私密套餐不出现在墙上的列表里", !anonList2.body.items.some((i) => i.id === promos.priv));

  /* ---------- ③ 套用 ---------- */
  const before = Number(sql(`select copy_count from prompts where id='${promos.a}'`));
  const copy1 = await jsonPost(`/api/prompts/${promos.a}/copy`, fan.cookie);
  const copyBody = await copy1.json().catch(() => ({}));
  check(
    "⑨ 套用：copyCount +1，并且返回的正文与库里一致",
    copy1.status === 200 && Number(sql(`select copy_count from prompts where id='${promos.a}'`)) === before + 1 && copyBody.body === BODY_A,
    `${before} → ${sql(`select copy_count from prompts where id='${promos.a}'`)}`,
  );
  const anonCopy = await jsonPost(`/api/prompts/${promos.a}/copy`, null);
  check("⑩ 匿名也能套用（内容免费，只是不计归属）", anonCopy.status === 200);
  const copyPrivAnon = await jsonPost(`/api/prompts/${promos.priv}/copy`, null);
  check("⑪ 私密套餐匿名套用 404", copyPrivAnon.status === 404, `HTTP ${copyPrivAnon.status}`);

  /* ---------- ④ 收藏 ---------- */
  const like1 = await (await jsonPost(`/api/prompts/${promos.a}/like`, fan.cookie)).json().catch(() => ({}));
  const afterLike1 = Number(sql(`select like_count from prompts where id='${promos.a}'`));
  const like2 = await (await jsonPost(`/api/prompts/${promos.a}/like`, fan.cookie)).json().catch(() => ({}));
  const afterLike2 = Number(sql(`select like_count from prompts where id='${promos.a}'`));
  check(
    "⑫ 收藏 toggle：一次 +1、再点 -1，count 不会点爆",
    like1.liked === true && afterLike1 === 1 && like2.liked === false && afterLike2 === 0,
    `${afterLike1} → ${afterLike2}`,
  );
  const anonLike = await jsonPost(`/api/prompts/${promos.a}/like`, null);
  check("⑬ 匿名收藏 401（收藏是「我的」事，要有身份）", anonLike.status === 401, `HTTP ${anonLike.status}`);

  // 高赞套餐：两个不同的人各点一次，用来验排序
  await jsonPost(`/api/prompts/${promos.b}/like`, fan.cookie);
  await jsonPost(`/api/prompts/${promos.b}/like`, author.cookie);
  const hotList = await list("hot", fan.cookie);
  const idxA = hotList.body.items.findIndex((i) => i.id === promos.a);
  const idxB = hotList.body.items.findIndex((i) => i.id === promos.b);
  check(
    "⑭ 「最有用」把获赞+套用高的排在前面（B 有两赞，A 零赞）",
    idxB >= 0 && (idxA === -1 || idxB < idxA),
    `B#${idxB} / A#${idxA}`,
  );

  /* ---------- ⑤ 样片只认已发布公开 ---------- */
  const d1 = await detail(promos.b, fan.cookie);
  check(
    "⑮ 详情带出实测样片（那条已发布公开的作品）",
    d1.status === 200 && (d1.body.prompt?.samples ?? []).some((s) => s.id === videoId),
    `样片 ${(d1.body.prompt?.samples ?? []).length} 条`,
  );
  sql(`update videos set visibility='private' where id='${videoId}'`);
  const d2 = await detail(promos.b, fan.cookie);
  check(
    "⑯ 作品转私密后不再当样片展示",
    !(d2.body.prompt?.samples ?? []).some((s) => s.id === videoId),
    `样片 ${(d2.body.prompt?.samples ?? []).length} 条`,
  );
  sql(`update videos set visibility='public' where id='${videoId}'`);

  const foreign = await jsonPost("/api/prompts", fan.cookie, {
    title: "借别人的样片试试（会被忽略）",
    body: BODY_B,
    params: { sampleVideoId: videoId },
  });
  promos.foreign = (await foreign.json().catch(() => ({})))?.id;
  check(
    "⑰ 拿别人的作品当样片不认（不绑定、也不改那条作品）",
    !!promos.foreign && sql(`select coalesce(prompt_id,'') from videos where id='${videoId}'`) === promos.b,
    `作品的 prompt_id 仍是 ${sql(`select coalesce(prompt_id,'') from videos where id='${videoId}'`).slice(0, 8)}`,
  );

  /* ---------- ⑥ 页面 ---------- */
  await withPage(null, async (ws) => {
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1120, deviceScaleFactor: 1, mobile: false });
    await goto(ws, `${BASE}/prompts`, 3600);
    const ui = await evalJs(
      ws,
      `(() => {
        const cards = [...document.querySelectorAll(".pm-card")];
        const hit = cards.find((c) => (c.innerText || "").includes("${TITLE_B}"));
        return {
          cards: cards.length,
          hero: (document.querySelector(".pm-hero p")?.textContent || "").replace(/\\s+/g, " ").trim(),
          sorts: [...document.querySelectorAll(".pm-sorts a")].map((a) => a.textContent.trim()),
          hasHit: !!hit,
          hitBtns: hit ? [...hit.querySelectorAll("button")].map((b) => b.textContent.trim()) : [],
          hitChips: hit ? [...hit.querySelectorAll(".pm-chip")].map((c) => c.textContent.trim()) : [],
          scrollW: document.documentElement.scrollWidth,
          innerW: innerWidth,
        };
      })()`,
    );
    check("⑱ 套餐墙匿名可见，卡片上有名字与两个排序入口", ui.cards >= 2 && ui.hasHit && ui.sorts.join() === "最有用,最新", `${ui.cards} 张卡`);
    check("⑲ 墙上写明「不卖模板」这笔红线", (ui.hero ?? "").includes("不卖模板"), (ui.hero ?? "").slice(0, 40));
    check(
      "⑳ 卡片带参数 chips 与「一键套用 / 收藏」两个按钮",
      ui.hitChips.some((c) => c.includes("写法")) && ui.hitBtns.includes("一键套用") && ui.hitBtns.some((b) => b.includes("收藏")),
      `${ui.hitChips.join(" | ")} · ${ui.hitBtns.join(" / ")}`,
    );
    check("㉑ 桌面 1280 不横溢", ui.scrollW <= ui.innerW + 1, `${ui.scrollW}/${ui.innerW}`);

    await evalJs(ws, `(() => { const h = document.querySelector("header, .top, .nav"); if (h) h.style.display = "none"; if (document.activeElement) document.activeElement.blur(); window.scrollTo(0,0); return 1 })()`);
    await sleep(400);
    const shot1 = await send(ws, "Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(`${DESIGN}\\v89-wall.png`, Buffer.from(shot1.data, "base64"));

    // 详情
    await goto(ws, `${BASE}/prompts/${promos.b}`, 3200);
    const dt = await evalJs(
      ws,
      `(() => {
        const pre = document.querySelector(".pm-body");
        return {
          title: (document.querySelector(".pm-detail h1")?.textContent || "").trim(),
          bodyText: pre ? pre.textContent.length : 0,
          sampleCount: document.querySelectorAll(".pm-sample").length,
          btns: [...document.querySelectorAll(".pm-actions button")].map((b) => b.textContent.trim()),
        };
      })()`,
    );
    check(
      "㉒ 详情页：标题、正文全文、样片、套用/收藏按钮都在",
      dt.title === TITLE_B && dt.bodyText > 30 && dt.sampleCount >= 1 &&
        dt.btns.some((b) => b.includes("一键套用")) && dt.btns.some((b) => b.includes("收藏")),
      `${dt.title} · 正文 ${dt.bodyText} 字 · 样片 ${dt.sampleCount} · ${dt.btns.join("/")}`,
    );
    await evalJs(ws, `(() => { const h = document.querySelector("header, .top, .nav"); if (h) h.style.display = "none"; if (document.activeElement) document.activeElement.blur(); window.scrollTo(0,0); return 1 })()`);
    await sleep(400);
    const shot2 = await send(ws, "Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(`${DESIGN}\\v89-detail.png`, Buffer.from(shot2.data, "base64"));

    // 点「一键套用」→ 应该带着套餐跳到创作台
    await evalJs(ws, `(() => { const b = [...document.querySelectorAll(".pm-actions button")].find((x) => x.textContent.includes("一键套用")); if (b) b.click(); return 1 })()`);
    let url = "";
    for (let i = 0; i < 24; i++) {
      await sleep(500);
      url = await evalJs(ws, `location.pathname + location.search`);
      if (url.includes("/upload")) break;
    }
    check("㉓ 点「一键套用」带着这份套餐跳进创作台（/upload?fromPrompt=…）", url.startsWith("/upload") && url.includes(`fromPrompt=${promos.b}`), url);

    // 创作台顶部要有「你在套用…」的说明
    let banner = "";
    for (let i = 0; i < 10; i++) {
      await sleep(400);
      banner = await evalJs(ws, `(document.querySelector(".sp-pack-lead")?.textContent || "").replace(/\\s+/g, " ").trim()`);
      if (banner.includes("套用")) break;
    }
    check("㉔ 创作台顶部说清了「你在套用哪份套餐」", banner.includes("套用") && banner.includes(TITLE_B), banner.slice(0, 60));

    await evalJs(ws, `(() => { const h = document.querySelector("header, .top, .nav"); if (h) h.style.display = "none"; if (document.activeElement) document.activeElement.blur(); window.scrollTo(0,0); return 1 })()`);
    await sleep(400);
    const shot4 = await send(ws, "Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(`${DESIGN}\\v89-upload-banner.png`, Buffer.from(shot4.data, "base64"));

    // 手机视口
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await goto(ws, `${BASE}/prompts`, 3000);
    const mob = await evalJs(
      ws,
      `(() => ({ scrollW: document.documentElement.scrollWidth, innerW: innerWidth, cols: getComputedStyle(document.querySelector(".pm-grid")).gridTemplateColumns.split(" ").length }))()`,
    );
    check("㉕ 手机 390：卡片单列、页面不横溢", mob.scrollW <= mob.innerW + 1 && mob.cols === 1, `${mob.scrollW}/${mob.innerW} · ${mob.cols} 列`);
    const shot3 = await send(ws, "Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(`${DESIGN}\\v89-wall-mobile.png`, Buffer.from(shot3.data, "base64"));
  });
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false });
} finally {
  if (process.env.KEEP) {
    console.log(`\n[保留现场] author=${author?.email} promos=${JSON.stringify(promos)} video=${videoId}`);
  } else {
    try {
      for (const id of Object.values(promos)) {
        if (id) {
          sql(`delete from prompt_likes where prompt_id='${id}'`);
          sql(`delete from prompts where id='${id}'`);
        }
      }
      if (videoId) sql(`delete from videos where id='${videoId}'`);
      const n = sql(`with d as (delete from prompt_likes where user_id in (select id from users where email ~ '^pm[0-9]{6}b?@test\\.local$') returning 1) select count(*) from d`);
      const u = sql(`with d as (delete from users where email ~ '^pm[0-9]{6}b?@test\\.local$' returning 1) select count(*) from d`);
      console.log(`\n[清理] 删除 ${u} 个测试账号、${n} 条收藏、4 份套餐、1 条样片作品`);
    } catch (e) {
      console.log(`\n[清理失败] ${e.message}`);
    }
  }
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
