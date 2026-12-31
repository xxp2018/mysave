/**
 * 数据看板「DAU + 专题转化」验收（v64）。
 *
 * 断三层：
 * ① 口径层 —— 看板里的 DAU 是「按北京时间切天、去重人数」，新来 3 个人就 +3；
 * ② 转化层 —— 专题页 → 点作品 → 互评 三级能算到同一个人（人数口径，不是事件条数）；
 * ③ 呈现层 —— 7 根柱子画出来、桌面不溢出、手机上改单列；专题页真的在打点。
 *
 * 用法：node scripts\check-dashboard.mjs
 * 前置：web 在 3000、PG 已启动。
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

const BASE = "http://127.0.0.1:3000";
const PASS = "pass12345";
const PSQL = "D:\\WORK\\doubaorj\\pgsql\\bin\\psql.exe";
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const DB = "daoyan_dev";
const TMP = "D:\\WORK\\doubaorj\\tmp";
const PROFILE = `${TMP}\\cdp-profile-dashboard`;
const PORT = 9359;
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

async function register(tag, nickname) {
  const email = `db${tag}@test.local`;
  const res = await fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASS, nickname }),
  });
  if (!res.ok) throw new Error(`注册失败 ${res.status} ${await res.text()}`);
  return { email, cookie: cookieOf(res), userId: sql(`select id from users where email='${email}'`) };
}

/** 打点：登录用户带 cookie，匿名只带 meta.vid（看板靠这两样认人） */
async function fire(user, name, { vid, topic, videoId } = {}) {
  const res = await fetch(`${BASE}/api/events`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(user ? { cookie: user.cookie } : {}) },
    body: JSON.stringify({
      events: [
        {
          name,
          targetType: name.startsWith("topic") ? "topic" : "video",
          targetId: videoId,
          meta: { ...(vid ? { vid } : {}), ...(topic ? { topic } : {}) },
        },
      ],
    }),
  });
  if (!res.ok) throw new Error(`打点失败 ${name} ${res.status} ${await res.text()}`);
}

/** 看板页（要 admin 身份） */
async function dashboardHtml(admin) {
  const res = await fetch(`${BASE}/admin`, { headers: { cookie: admin.cookie } });
  if (!res.ok) throw new Error(`打开 /admin 失败 ${res.status}`);
  return (await res.text()).replace(/<!--.*?-->/g, "");
}

/** 卡片上的大字（如今日 DAU = 12） */
function cardValue(html, key) {
  const m = html.match(new RegExp(`data-metric="${key}"[\\s\\S]*?<b>([^<]*)</b>`));
  return m ? m[1].trim() : null;
}

/** 卡片下面那句人话，用来核对分子分母 */
function cardHint(html, key) {
  const m = html.match(new RegExp(`data-metric="${key}"[\\s\\S]*?class="db-hint">([^<]*)</p>`));
  return m ? m[1].trim() : null;
}

/** 从「打开专题页 8 人，其中 3 人点开……」里取两个数 */
function twoNumbers(hint) {
  const m = (hint ?? "").match(/(\d+)\s*人[，,].*?(\d+)\s*人/);
  return m ? { den: Number(m[1]), num: Number(m[2]) } : null;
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

async function loginInPage(ws, user) {
  const pairs = user.cookie.split("; ").map((kv) => {
    const [name, ...rest] = kv.split("=");
    return { name, value: rest.join("="), domain: "127.0.0.1", path: "/" };
  });
  await send(ws, "Network.enable");
  await send(ws, "Network.clearBrowserCookies");
  await send(ws, "Network.setCookies", { cookies: pairs });
}

const tag = String(Date.now()).slice(-6);
let userIds = [];
let anonA = null;
let anonB = null;

try {
  const u1 = await register(tag, `看板甲${tag.slice(-4)}`);
  const u2 = await register(`${tag}b`, `看板乙${tag.slice(-4)}`);
  const admin = await register(`${tag}c`, `看板管${tag.slice(-4)}`);
  const browserUser = await register(`${tag}d`, `看板丁${tag.slice(-4)}`);
  userIds = [u1.userId, u2.userId, admin.userId, browserUser.userId];
  sql(`update users set role='admin' where id='${admin.userId}'`);

  const topicId = sql(`select id from topics order by is_fallback asc, created_at desc limit 1`);
  if (!topicId) throw new Error("库里一个专题都没有，没法验收专题转化");

  /* ---------- ① 基线 ---------- */
  const before = await dashboardHtml(admin);
  const v0 = cardValue(before, "dau-today");
  check("① 看板能打开，有「今日活跃（DAU）」这张卡", v0 !== null, `value=${v0}`);
  check("② 卡片带「专题转化」两个口径", cardValue(before, "topic-open") !== null && cardValue(before, "topic-comment") !== null, "");
  const t0 = twoNumbers(cardHint(before, "topic-open"));
  const c0 = twoNumbers(cardHint(before, "topic-comment"));
  check("③ 专题转化的分子分母都写在卡下面（可复算）", !!t0 && !!c0, `${JSON.stringify(t0)} ${JSON.stringify(c0)}`);

  const dauBefore = Number(cardValue(before, "dau-today") ?? "0");
  const seriesBefore = (before.match(/data-dau="([^"]*)"/) ?? [])[1] ?? "";

  /* ---------- ② 打点 → 口径 ---------- */
  anonA = randomUUID();
  anonB = randomUUID();

  // 两个匿名访客都看了专题页，只有一个点开了作品
  await fire(null, "topic_view", { vid: anonA, topic: topicId });
  await fire(null, "topic_view", { vid: anonB, topic: topicId });
  await fire(null, "topic_open_video", { vid: anonA, topic: topicId, videoId: "x1" });

  // 登录用户：看了专题页 + 点开作品 + 真的在专题作品下留了互评（第三步靠库）
  await fire(u1, "topic_view", { topic: topicId });
  await fire(u1, "topic_open_video", { topic: topicId, videoId: "x2" });

  // 造一条挂在专题上的作品，让 u1 去评它（图文一次即发布，不用等渲染）
  const postRes = await fetch(`${BASE}/api/posts`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: u2.cookie },
    body: JSON.stringify({
      kind: "text",
      title: `专题转化的靶子 ${tag}`,
      bodyText: `这条是给数据看板当靶子的正文，${tag}。\n\n凑够四十个字下限，剩下的就随便写，别当成正经作品看。`,
      visibility: "public",
    }),
  });
  const postJson = await postRes.json();
  const postId = postJson.videoId;
  if (!postId) throw new Error(`造作品失败 ${JSON.stringify(postJson)}`);
  sql(`update videos set topic_id='${topicId}' where id='${postId}'`);

  const cRes = await fetch(`${BASE}/api/videos/${postId}/comments`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: u1.cookie },
    body: JSON.stringify({ content: "这个转场挺顺的，第二镜再长半秒会更稳" }),
  });
  check("④ 造一条挂在专题上的作品 + 一条互评", cRes.ok, `status=${cRes.status}`);
  check(
    "⑤ 互评落库状态是 pass（第三步只算在架互评）",
    sql(`select status from comments where video_id='${postId}'`) === "pass",
    sql(`select status from comments where video_id='${postId}'`),
  );

  const after = await dashboardHtml(admin);
  const dauAfter = Number(cardValue(after, "dau-today") ?? "0");
  check(
    "⑥ DAU 按人去重：新来 4 个人（2 匿名 + 1 登录 + 1 投稿人），今日活跃正好 +4",
    dauAfter === dauBefore + 4,
    `${dauBefore} → ${dauAfter}`,
  );

  const seriesAfter = (after.match(/data-dau="([^"]*)"/) ?? [])[1] ?? "";
  const arrB = seriesBefore.split(",").map(Number);
  const arrA = seriesAfter.split(",").map(Number);
  check(
    "⑦ 7 天柱状图有 7 个数，今天那根 +4，别的天不动（其他天是历史数据）",
    arrA.length === 7 && arrA[6] === arrB[6] + 4 && arrA.slice(0, 6).join() === arrB.slice(0, 6).join(),
    `${seriesAfter}`,
  );

  const t1 = twoNumbers(cardHint(after, "topic-open"));
  const c1 = twoNumbers(cardHint(after, "topic-comment"));
  check(
    "⑧ 专题页 → 点作品：分母 +3 人、分子 +2 人（2 匿名 + 1 登录，其中 2 人点开了）",
    !!t1 && t1.den === t0.den + 3 && t1.num === t0.num + 2,
    `${JSON.stringify(t0)} → ${JSON.stringify(t1)}`,
  );
  check(
    "⑨ 点作品 → 互评：分母 +2 人、分子 +1 人（登录那个人评了专题作品）",
    !!c1 && c1.den === c0.den + 2 && c1.num === c0.num + 1,
    `${JSON.stringify(c0)} → ${JSON.stringify(c1)}`,
  );
  check(
    "⑩ 专题转化的百分比是「人去重后相除」，不是事件条数",
    cardValue(after, "topic-open") === `${Math.round((t1.num / t1.den) * 1000) / 10}%`,
    `value=${cardValue(after, "topic-open")} calc=${Math.round((t1.num / t1.den) * 1000) / 10}%`,
  );

  const sectionTitles = [...after.matchAll(/class="db-gtitle">\s*([^<]+)</g)].map((m) => m[1].trim()).slice(0, 5);
  check(
    "⑪ 看板顺序：首页 4 指标 → 活跃与增长 → 专题转化 → 成长漏斗 → 产品健康度",
    sectionTitles.join("/") === "首页 4 指标/活跃与增长/专题转化/成长漏斗/产品健康度",
    sectionTitles.join("/"),
  );

  /* ---------- ③ 前端真的在打点 + 排版 ---------- */
  await withPage(async (ws) => {
    // 专题页打开 + 点开作品，各记一笔（这一层只有真浏览器能验）
    await loginInPage(ws, browserUser);
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
    await send(ws, "Page.navigate", { url: `${BASE}/topic` });
    await sleep(2600);
    const topicViewCount = sql(
      `select count(*) from events where user_id='${browserUser.userId}' and name='topic_view'`,
    );
    check("⑫ 打开专题页会记一笔 topic_view", topicViewCount === "1", `count=${topicViewCount}`);

    const clicked = await evalJs(ws, `(() => { const a = document.querySelector(".wcard"); if (!a) return "none"; a.click(); return a.getAttribute("href") || "ok"; })()`);
    await sleep(1800);
    const openCount = sql(
      `select count(*) from events where user_id='${browserUser.userId}' and name='topic_open_video'`,
    );
    check("⑬ 从同题墙点开作品会记一笔 topic_open_video", openCount === "1", `href=${clicked} count=${openCount}`);

    // 桌面看板
    await loginInPage(ws, admin);
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1200, deviceScaleFactor: 1, mobile: false });
    await send(ws, "Page.navigate", { url: `${BASE}/admin` });
    await sleep(2600);
    const d = await evalJs(ws, `(() => ({
      bars: document.querySelectorAll(".db-dau .db-day").length,
      todayBar: document.querySelectorAll(".db-dau .db-day.on").length,
      cardH: Math.round((document.querySelector(".db-dau .db-day.on .db-dcol i") || {}).getBoundingClientRect?.().height ?? 0),
      groups: [...document.querySelectorAll(".db-sec .db-gtitle")].map((e) => e.firstChild.textContent.trim()),
      scrollW: document.documentElement.scrollWidth, innerW: innerWidth,
    }))()`);
    console.log("[桌面 · /admin]", JSON.stringify(d));
    check("⑭ 桌面 7 根柱子，今天那根高亮且画出了高度", d.bars === 7 && d.todayBar === 1 && d.cardH > 0, `h=${d.cardH}`);
    check("⑮ 桌面不横向溢出，五个分组都在", d.scrollW <= d.innerW + 1 && d.groups.length === 5, `scrollW=${d.scrollW} groups=${d.groups.length}`);
    const shotD = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync(`${DESIGN}\\v64-dashboard-desk.png`, Buffer.from(shotD.data, "base64"));

    // 手机看板
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
    await send(ws, "Page.navigate", { url: `${BASE}/admin` });
    await sleep(2400);
    const m = await evalJs(ws, `(() => {
      const bar = document.querySelector(".db-dau");
      const grid = getComputedStyle(document.querySelector(".db-grid"));
      return {
        bars: document.querySelectorAll(".db-dau .db-day").length,
        barW: Math.round((bar || {}).getBoundingClientRect?.().width ?? 0),
        cols: grid.gridTemplateColumns.split(" ").length,
        scrollW: document.documentElement.scrollWidth, innerW: innerWidth,
      };
    })()`);
    console.log("[手机 · /admin]", JSON.stringify(m));
    check("⑯ 手机 7 根柱子收进 390 宽，指标卡改单列，不横向溢出", m.bars === 7 && m.barW <= 390 && m.cols === 1 && m.scrollW <= m.innerW + 1, `barW=${m.barW} cols=${m.cols} scrollW=${m.scrollW}`);
    const shotM = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync(`${DESIGN}\\v64-dashboard-mobile.png`, Buffer.from(shotM.data, "base64"));
  });
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false, extra: err.message });
} finally {
  // 测试账号删掉即级联带走作品/互评；打点行 user_id 是 set null，人已经不影响口径
  try {
    const n = sql(`with d as (delete from users where email like 'db%${tag}%@test.local' returning 1) select count(*) from d`);
    sql(`delete from events where meta ->> 'vid' in ('${anonA ?? ""}','${anonB ?? ""}')`);
    console.log(`\n[清理] 删除 ${n} 个测试账号及其作品/互评，并清掉两个匿名访客的打点`);
  } catch (e) {
    console.log(`\n[清理失败] ${e.message}`);
  }
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
