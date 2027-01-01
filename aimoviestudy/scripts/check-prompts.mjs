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
const jsonPatch = (url, cookie, body) =>
  fetch(`${BASE}${url}`, {
    method: "PATCH",
    headers: { ...(cookie ? { cookie } : {}), "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
const jsonDel = (url, cookie) => fetch(`${BASE}${url}`, { method: "DELETE", headers: cookie ? { cookie } : {} });
async function wall(qs, cookie = null) {
  const res = await fetch(`${BASE}/api/prompts?${qs}`, { headers: cookie ? { cookie } : {} });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const ids = (b) => (b.items ?? []).map((i) => i.id);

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

  /* ---------- ⑦ v90：作者改套餐 / 撤下（权限与口径） ---------- */
  const anonPatch = await jsonPatch(`/api/prompts/${promos.a}`, null, { title: "改个名" });
  const anonDel = await jsonDel(`/api/prompts/${promos.a}`, null);
  check("v90-1 匿名改/删套餐 401（内容免费，改的是别人的东西）", anonPatch.status === 401 && anonDel.status === 401, `${anonPatch.status}/${anonDel.status}`);

  const foreignPatch = await jsonPatch(`/api/prompts/${promos.foreign}`, author.cookie, { title: "抢别人的套餐改名" });
  const foreignDel = await jsonDel(`/api/prompts/${promos.foreign}`, author.cookie);
  check(
    "v90-2 非作者改/删 404（不告诉对方「存在但你没权限」）",
    foreignPatch.status === 404 && foreignDel.status === 404,
    `${foreignPatch.status}/${foreignDel.status}`,
  );
  check("v90-3 被拒的越权改名没落库", sql(`select title from prompts where id='${promos.foreign}'`) !== "抢别人的套餐改名");

  const shortPatch = await jsonPatch(`/api/prompts/${promos.a}`, author.cookie, { title: "短" });
  const okPatch = await jsonPatch(`/api/prompts/${promos.a}`, author.cookie, { title: "四镜讲清一次争吵 · 可灵（已改）" });
  check(
    "v90-4 作者改标题：长度校验仍生效（短标题 400）、正常修改落库",
    shortPatch.status === 400 && okPatch.status === 200 && sql(`select title from prompts where id='${promos.a}'`) === "四镜讲清一次争吵 · 可灵（已改）",
    `${shortPatch.status}/${okPatch.status}`,
  );

  const toPriv = await jsonPatch(`/api/prompts/${promos.a}`, author.cookie, { visibility: "private" });
  const privGone = await detail(promos.a, null);
  const privOnWall = (await wall("sort=new", null)).body.items.some((i) => i.id === promos.a);
  const toPub = await jsonPatch(`/api/prompts/${promos.a}`, author.cookie, { visibility: "public" });
  check(
    "v90-5 改成私密：旁人 404、墙上消失；改回公开就回来",
    toPriv.status === 200 && privGone.status === 404 && !privOnWall && toPub.status === 200,
    `私密后匿名 ${privGone.status} · 墙上 ${privOnWall ? "还在" : "已撤"}`,
  );

  /* ---------- ⑧ v90：筛选与搜索 ---------- */
  const byTool = await wall("tool=" + encodeURIComponent("可灵"));
  const byAspect = await wall("aspect=" + encodeURIComponent("9:16"));
  const byQ = await wall("q=" + encodeURIComponent("雨夜"));
  const byBoth = await wall(`tool=${encodeURIComponent("即梦")}&q=${encodeURIComponent("雨夜")}`);
  const byNothing = await wall("tool=" + encodeURIComponent("不存在的工具"));
  const wildcard = await wall("q=" + encodeURIComponent("%"));
  check("v90-6 按写法筛：只回这个工具的套餐", byTool.body.items.length >= 1 && byTool.body.items.every((i) => i.tool === "可灵"), `${byTool.body.items.length} 条`);
  check(
    "v90-7 按画幅筛：命中项的画幅都等于筛的值",
    byAspect.body.items.length >= 1 && byAspect.body.items.every((i) => i.aspect === "9:16"),
    `${byAspect.body.items.length} 条`,
  );
  check(
    "v90-8 关键词搜：命中标题或正文，定位到那句「雨夜」",
    ids(byQ.body).includes(promos.b) && ids(byQ.body).includes(promos.foreign) && !ids(byQ.body).includes(promos.a),
    `命中 ${byQ.body.items.length} 条`,
  );
  check("v90-9 写法 + 关键词可叠加（只要即梦那两个字的雨夜套餐）", ids(byBoth.body).length === 1 && ids(byBoth.body)[0] === promos.b, `${byBoth.body.items.length} 条`);
  check("v90-10 筛不到就真是空数组（不给全量兜底）", Array.isArray(byNothing.body.items) && byNothing.body.items.length === 0);
  check("v90-11 关键词里的 % 当普通字符用，不作通配符（搜 % 回 0 条）", wildcard.body.items.length === 0, `${wildcard.body.items.length} 条`);

  // 给 A 留一条收藏：下面的「真删」要验收藏行是否一起清掉，别留下点不开的壳
  await jsonPost(`/api/prompts/${promos.a}/like`, fan.cookie);
  check("v90-12 A 现在有 1 条收藏（用来验撤下时收藏行一起清）", sql(`select count(*) from prompt_likes where prompt_id='${promos.a}'`) === "1");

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

    /* ---------- v90：筛选项与搜索真的能点 ---------- */
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1120, deviceScaleFactor: 1, mobile: false });
    await goto(ws, `${BASE}/prompts`, 3200);
    const f0 = await evalJs(
      ws,
      `(() => ({
        hasFilter: !!document.querySelector(".pm-filter"),
        search: !!document.querySelector(".pm-search input[name=q]"),
        lab: [...document.querySelectorAll(".pm-chips-lab")].map((x) => x.textContent.trim()),
        picks: [...document.querySelectorAll(".pm-pick")].map((x) => x.textContent.trim()),
        mineLink: (document.querySelector(".pm-mine-line a")?.textContent || "").trim(),
      }))()`,
    );
    check("v90-13 墙上有搜索框 + 两行筛选项（写法 / 画幅）", f0.hasFilter && f0.search && f0.lab.includes("写法"), f0.lab.join(","));
    check(
      "v90-14 筛选项只列真有内容的（有「全部」+ 至少一个工具，带条数）",
      f0.picks[0] === "全部" && f0.picks.some((p) => /^\S+\d+$/.test(p.replace(/\s/g, ""))),
      f0.picks.slice(0, 4).join(" | "),
    );
    check("v90-15 匿名不显示「我收藏的套餐」入口（收藏要有身份）", f0.mineLink === "", f0.mineLink || "（无）");

    // 点「可灵」这一片 → URL 带 tool=、列表只剩这一种写法
    await evalJs(ws, `(() => { const a = [...document.querySelectorAll(".pm-pick")].find((x) => x.textContent.trim().startsWith("可灵")); if (a) a.click(); return 1 })()`);
    let fTool = { url: "", n: -1, tools: [] };
    for (let i = 0; i < 20; i++) {
      await sleep(400);
      fTool = await evalJs(
        ws,
        `(() => ({
          url: location.pathname + location.search,
          n: document.querySelectorAll(".pm-card").length,
          tools: [...document.querySelectorAll(".pm-card .pm-chip")].map((c) => c.textContent.trim()).filter((t) => t.startsWith("写法：")),
        }))()`,
      );
      if (fTool.url.includes("tool=") && fTool.n >= 1) break;
    }
    check(
      "v90-16 点「可灵」筛片：URL 带上 tool=，卡片只剩可灵的",
      fTool.url.includes("tool=%E5%8F%AF%E7%81%B5") || fTool.url.includes("tool=可灵"),
      `${fTool.url} · ${fTool.n} 张`,
    );
    check("v90-17 筛完的卡片确实都是「写法：可灵」", fTool.n >= 1 && fTool.tools.every((t) => t === "写法：可灵"), fTool.tools.join(" | "));

    // 排序要带着筛选走，不能一点「最新」就把筛选丢了
    await evalJs(ws, `(() => { const a = [...document.querySelectorAll(".pm-sorts a")].find((x) => x.textContent.trim() === "最新"); if (a) a.click(); return 1 })()`);
    let fSort = "";
    for (let i = 0; i < 16; i++) {
      await sleep(350);
      fSort = await evalJs(ws, `location.pathname + location.search`);
      if (fSort.includes("sort=new")) break;
    }
    check("v90-18 切排序时保留筛选条件（sort=new 与 tool= 同时存在）", fSort.includes("sort=new") && fSort.includes("tool="), fSort);

    // 搜索：输入关键词提交
    await goto(ws, `${BASE}/prompts?q=${encodeURIComponent("雨夜")}`, 3000);
    const fq = await evalJs(ws, `(() => ({ n: document.querySelectorAll(".pm-card").length, result: (document.querySelector(".pm-result")?.textContent || "").trim(), titles: [...document.querySelectorAll(".pm-card h2")].map((h) => h.textContent.trim()) }))()`);
    check("v90-19 搜「雨夜」：只剩命中的卡片，顶部写明筛出几条", fq.n >= 1 && fq.result.startsWith("筛出"), `${fq.n} 张 · ${fq.result}`);
    check(
      "v90-20 搜出来的卡片标题带这个关键词，且没把不相关的（四镜那条）带出来",
      fq.titles.some((t) => t.includes("雨夜")) && !fq.titles.some((t) => t.includes("四镜")),
      fq.titles.join(" | "),
    );

    // 筛空：文案要和「还没人存套餐」区分开
    await goto(ws, `${BASE}/prompts?tool=${encodeURIComponent("不存在的工具")}`, 2800);
    const fEmpty = await evalJs(
      ws,
      `(() => ({ n: document.querySelectorAll(".pm-card").length, text: (document.querySelector(".card")?.innerText || "").replace(/\\s+/g, " ").trim(), back: !!document.querySelector(".card a.btn") }))()`,
    );
    check(
      "v90-21 筛空时说「这个条件下还没有套餐」并给出清筛选的出口（不是「还没人存」）",
      fEmpty.n === 0 && fEmpty.text.includes("这个条件下还没有") && !fEmpty.text.includes("还没有人存套餐") && fEmpty.back,
      fEmpty.text.slice(0, 46),
    );

    await goto(ws, `${BASE}/prompts?tool=${encodeURIComponent("可灵")}`, 3000);
    await evalJs(ws, `(() => { const h = document.querySelector("header, .top, .nav"); if (h) h.style.display = "none"; if (document.activeElement) document.activeElement.blur(); window.scrollTo(0,0); return 1 })()`);
    await sleep(400);
    const shotF = await send(ws, "Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(`${DESIGN}\\v90-filter.png`, Buffer.from(shotF.data, "base64"));
  });

  /* ---------- v90：「我收藏的套餐」页 ---------- */
  await withPage(fan.cookie, async (ws) => {
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1120, deviceScaleFactor: 1, mobile: false });
    await goto(ws, `${BASE}/me/prompts`, 3600);
    const m0 = await evalJs(
      ws,
      `(() => ({
        title: (document.querySelector(".pm-title")?.textContent || "").trim(),
        crumb: (document.querySelector(".crumb")?.innerText || "").replace(/\\s+/g, " ").trim(),
        n: document.querySelectorAll(".pm-card").length,
        titles: [...document.querySelectorAll(".pm-card h2")].map((h) => h.textContent.trim()),
        btns: [...document.querySelectorAll(".pm-card .pm-foot button")].map((b) => b.textContent.trim()),
        intro: (document.querySelector(".pm-intro")?.textContent || "").replace(/\\s+/g, " ").trim(),
        scrollW: document.documentElement.scrollWidth,
        innerW: innerWidth,
      }))()`,
    );
    check(
      "v90-22 「我收藏的套餐」页：标题、面包屑、说明都在，收藏过的卡片列出来（不横溢）",
      m0.title === "我收藏的套餐" && m0.crumb.includes("我收藏的") && m0.n >= 2 && m0.scrollW <= m0.innerW + 1,
      `${m0.n} 张 · ${m0.crumb}`,
    );
    check("v90-23 这一页的卡片直接显示「已收藏」，不用再收藏一遍", m0.btns.filter((t) => t === "已收藏").length >= 1, m0.btns.join("/"));

    await evalJs(ws, `(() => { const h = document.querySelector("header, .top, .nav"); if (h) h.style.display = "none"; if (document.activeElement) document.activeElement.blur(); window.scrollTo(0,0); return 1 })()`);
    await sleep(400);
    const shotM = await send(ws, "Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(`${DESIGN}\\v90-mine.png`, Buffer.from(shotM.data, "base64"));

    // 在这一页直接取消收藏 → 刷新后它就不该在这了
    const clicked = await evalJs(
      ws,
      `(() => {
        const card = [...document.querySelectorAll(".pm-card")].find((c) => c.innerText.includes("${TITLE_B}"));
        if (!card) return 0;
        const b = [...card.querySelectorAll("button")].find((x) => x.textContent.trim() === "已收藏");
        if (!b) return 0;
        b.click();
        return 1;
      })()`,
    );
    await sleep(1200);
    await goto(ws, `${BASE}/me/prompts`, 2800);
    const m1 = await evalJs(ws, `(() => ({ n: document.querySelectorAll(".pm-card").length, titles: [...document.querySelectorAll(".pm-card h2")].map((h) => h.textContent.trim()) }))()`);
    check(
      "v90-24 在收藏页取消收藏后刷新，那条就从列表里消失（剩 1 张）",
      clicked === 1 && m1.n === 1 && !m1.titles.includes(TITLE_B),
      `${clicked ? "点到了" : "没找到按钮"} · 剩 ${m1.n} 张`,
    );
  });

  /* ---------- v90：作者在详情页能改、能撤（两步确认） ---------- */
  await withPage(author.cookie, async (ws) => {
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1120, deviceScaleFactor: 1, mobile: false });
    await goto(ws, `${BASE}/prompts/${promos.b}`, 3400);
    const o0 = await evalJs(
      ws,
      `(() => ({
        hasOwner: !!document.querySelector(".pm-owner"),
        btns: [...document.querySelectorAll(".pm-owner-bar button")].map((b) => b.textContent.trim()),
        editOpen: !!document.querySelector(".pm-edit"),
      }))()`,
    );
    check("v90-25 作者打开自己的套餐：出现「改一下 / 撤下这份套餐」，编辑区默认收起", o0.hasOwner && o0.btns.includes("改一下") && o0.btns.some((b) => b.includes("撤下")) && !o0.editOpen, o0.btns.join("/"));

    await evalJs(ws, `(() => { const b = [...document.querySelectorAll(".pm-owner-bar button")].find((x) => x.textContent.trim() === "改一下"); if (b) b.click(); return 1 })()`);
    await sleep(400);
    const o1 = await evalJs(
      ws,
      `(() => ({
        editOpen: !!document.querySelector(".pm-edit"),
        titleVal: document.querySelector(".pm-edit input")?.value || "",
        bodyLen: (document.querySelector(".pm-edit textarea")?.value || "").length,
        opts: [...document.querySelectorAll(".pm-edit select option")].map((o) => o.textContent.trim()),
      }))()`,
    );
    check(
      "v90-26 展开编辑：标题/正文带出原值，可见性两档（公开 / 私密）说人话",
      o1.editOpen && o1.titleVal === TITLE_B && o1.bodyLen === BODY_B.length && o1.opts.length === 2,
      `标题「${o1.titleVal}」· 正文 ${o1.bodyLen} 字`,
    );

    await evalJs(ws, `(() => { const h = document.querySelector("header, .top, .nav"); if (h) h.style.display = "none"; if (document.activeElement) document.activeElement.blur(); window.scrollTo(0, Math.max(0, document.body.scrollHeight - innerHeight)); return 1 })()`);
    await sleep(500);
    const shotO = await send(ws, "Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(`${DESIGN}\\v90-owner.png`, Buffer.from(shotO.data, "base64"));

    // 撤下要两步：第一次只是变红问一句，不能真删
    await evalJs(ws, `(() => { const b = [...document.querySelectorAll(".pm-owner-bar button")].find((x) => x.textContent.includes("撤下")); if (b) b.click(); return 1 })()`);
    await sleep(600);
    const o2 = await evalJs(ws, `(() => ({ btns: [...document.querySelectorAll(".pm-owner-bar button")].map((b) => b.textContent.trim()), still: true }))()`);
    const stillThere = sql(`select count(*) from prompts where id='${promos.b}'`);
    check(
      "v90-27 「撤下」第一次点只变红问「确定撤下？再点一次」，套餐还在库里",
      o2.btns.some((b) => b.includes("确定撤下")) && stillThere === "1",
      `${o2.btns.join("/")} · 库 ${stillThere} 行`,
    );
  });

  /* ---------- v90：撤下的两种结果（真删 / 只转私密） ---------- */
  const delFree = await jsonDel(`/api/prompts/${promos.a}`, author.cookie);
  const delFreeBody = await delFree.json().catch(() => ({}));
  const aRows = sql(`select count(*) from prompts where id='${promos.a}'`);
  const aLikes = sql(`select count(*) from prompt_likes where prompt_id='${promos.a}'`);
  check(
    "v90-28 撤下没人用的套餐＝真删，连收藏行一起清（不留点不开的壳）",
    delFree.status === 200 && delFreeBody.unlisted === false && aRows === "0" && aLikes === "0",
    `${aRows} 行套餐 / ${aLikes} 条收藏`,
  );

  const delUsed = await jsonDel(`/api/prompts/${promos.b}`, author.cookie);
  const delUsedBody = await delUsed.json().catch(() => ({}));
  const bVis = sql(`select visibility from prompts where id='${promos.b}'`);
  const bAnon = await detail(promos.b, null);
  const bOnWall = (await wall("sort=hot", null)).body.items.some((i) => i.id === promos.b);
  check(
    "v90-29 撤下有作品挂着的套餐＝只转私密：库里还在、样片记录留着、旁人 404、墙上消失",
    delUsed.status === 200 && delUsedBody.unlisted === true && Number(delUsedBody.samples) >= 1 && bVis === "private" && bAnon.status === 404 && !bOnWall,
    `samples=${delUsedBody.samples} / visibility=${bVis} / 匿名 ${bAnon.status}`,
  );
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
