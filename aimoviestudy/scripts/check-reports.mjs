/**
 * 「我的举报」验收（v63）：**举报完能看见自己的举报，并且能看见处理结果**。
 *
 * 断三层：
 * ① 接口层 —— 未登录被拒、重复举报只记一次、别人的举报串不到我的列表；
 * ② 落库层 —— reports 行写对了，admin 下架后 handled/resolution 与目标可见性一起变；
 * ③ 呈现层 —— /me/reports 把「排队中 / 已下架 / 判定不违规」讲清楚，手机上不溢出。
 *
 * 用法：node scripts\check-reports.mjs
 * 前置：web 在 3000、PG 已启动。
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

const BASE = "http://127.0.0.1:3000";
const PASS = "pass12345";
const PSQL = "D:\\WORK\\doubaorj\\pgsql\\bin\\psql.exe";
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const DB = "daoyan_dev";
const TMP = "D:\\WORK\\doubaorj\\tmp";
const PROFILE = `${TMP}\\cdp-profile-reports`;
const PORT = 9358;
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
  const email = `rp${tag}@test.local`;
  const res = await fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASS, nickname }),
  });
  if (!res.ok) throw new Error(`注册失败 ${res.status} ${await res.text()}`);
  return { email, cookie: cookieOf(res), userId: sql(`select id from users where email='${email}'`) };
}

/** 用文字作品当被举报对象：交完即已发布，不用等渲染，拿它当靶子最省事 */
async function makePost(user, tag, title) {
  const res = await fetch(`${BASE}/api/posts`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: user.cookie },
    body: JSON.stringify({
      kind: "text",
      title,
      bodyText: `这是给举报功能当靶子的一段正文，${tag}。\n\n第二段随便写点，凑够四十个字的下限就没问题了，剩下的都是废话。`,
      visibility: "public",
    }),
  });
  const json = await res.json();
  if (!res.ok || !json.ok || !json.videoId) throw new Error(`造作品失败 ${res.status} ${JSON.stringify(json)}`);
  return json.videoId;
}

async function report(user, targetType, targetId, reason, detail) {
  const res = await fetch(`${BASE}/api/reports`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: user.cookie },
    body: JSON.stringify({ targetType, targetId, reason, detail }),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

async function myReports(user) {
  const res = await fetch(`${BASE}/api/reports`, { headers: { cookie: user.cookie } });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

async function moderate(admin, id, action, note) {
  const res = await fetch(`${BASE}/api/admin/moderate`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: admin.cookie },
    body: JSON.stringify({ kind: "report", id, action, note }),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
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

/** 把登录 cookie 塞进浏览器，才能看需要登录的页面 */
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
const strip = (s) => s.replace(/<!--.*?-->/g, "");
let reporterId = "";
let adminId = "";
let authorId = "";

try {
  const reporter = await register(tag, `举报人${tag.slice(-4)}`);
  const author = await register(`${tag}b`, `被举人${tag.slice(-4)}`);
  const admin = await register(`${tag}c`, `审核${tag.slice(-4)}`);
  reporterId = reporter.userId;
  authorId = author.userId;
  adminId = admin.userId;
  sql(`update users set role='admin' where id='${adminId}'`);

  /* ---------- ① 接口层 ---------- */
  const anon = await fetch(`${BASE}/api/reports`);
  check("① 未登录查「我的举报」被拒（401）", anon.status === 401, `status=${anon.status}`);

  const anonPage = await fetch(`${BASE}/me/reports`, { redirect: "manual" });
  check("② 未登录打开 /me/reports 被带去登录页", anonPage.status >= 300 && anonPage.status < 400, `status=${anonPage.status}`);

  const postId = await makePost(author, tag, "这条是拿来被举报的");
  const first = await report(reporter, "video", postId, "AI 内容未标识", "整条片子没标 AI 生成");
  check("③ 举报一条作品成功", first.status === 200 && first.json.already === false, `status=${first.status}`);

  const again = await report(reporter, "video", postId, "AI 内容未标识");
  check("④ 24 小时内重复举报只记一次（already=true）", again.status === 200 && again.json.already === true, JSON.stringify(again.json));

  const rowCount = sql(`select count(*) from reports where reporter_id='${reporterId}'`);
  check("⑤ 库里只有 1 条举报，没有重复单", rowCount === "1", `count=${rowCount}`);

  const mine = await myReports(reporter);
  const item = (mine.json.items ?? [])[0];
  check(
    "⑥ 我的举报能查到，带作品标题与「排队中」状态",
    mine.status === 200 && mine.json.items?.length === 1 && item.handled === false && item.videoTitle?.includes("被举报"),
    `title=${item?.videoTitle}`,
  );
  check("⑦ 举报原因与补充说明都记下来了", item.reason === "AI 内容未标识" && (item.detail ?? "").includes("没标"), `reason=${item.reason}`);

  const otherMine = await myReports(author);
  check("⑧ 别人的举报串不到我的列表（按人隔离）", (otherMine.json.items ?? []).length === 0, `count=${(otherMine.json.items ?? []).length}`);

  const dbRow = sql(`select target_type||'|'||handled::text||'|'||coalesce(resolution,'-') from reports where reporter_id='${reporterId}'`);
  check("⑨ 落库：target_type=video、还没处理、没有结论", dbRow === "video|false|-", dbRow);

  /* ---------- ② 处理 → 结果可见 ---------- */
  const queue = await (await fetch(`${BASE}/api/admin/moderate`, { headers: { cookie: admin.cookie } })).json();
  const inQueue = (queue.pendingReports ?? []).some((r) => r.id === item.id);
  check("⑩ 举报进了后台人审队列", inQueue, `queue=${(queue.pendingReports ?? []).length}`);

  const rm = await moderate(admin, item.id, "remove", "确认未标识 AI");
  check("⑪ 审核判「下架」成功", rm.status === 200 && rm.json.ok !== false, `status=${rm.status}`);

  const afterReport = sql(`select handled::text||'|'||coalesce(resolution,'-') from reports where id='${item.id}'`);
  const afterVis = sql(`select visibility from videos where id='${postId}'`);
  check("⑫ 举报变成已处理 + removed，被举报作品转 private", afterReport === "true|removed" && afterVis === "private", `${afterReport} / ${afterVis}`);

  const mine2 = await myReports(reporter);
  const item2 = (mine2.json.items ?? [])[0];
  check(
    "⑬ 查询接口跟着变：handled=true、resolution=removed、目标标成已下架",
    item2.handled === true && item2.resolution === "removed" && item2.targetState === "private",
    `state=${item2?.targetState}`,
  );

  // 评论举报：作者在自己的片下留言，举报人报这条评论，审核判「不违规」
  const myPost = await makePost(reporter, tag, "我的片，别人来评论");
  const cRes = await fetch(`${BASE}/api/videos/${myPost}/comments`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: author.cookie },
    body: JSON.stringify({ content: "这条我觉得构图很稳，就是光线有点平" }),
  });
  const cJson = await cRes.json();
  const commentId = cJson.comment?.id ?? cJson.id ?? sql(`select id from comments where video_id='${myPost}' limit 1`);
  check("⑭ 造一条互评当第二个靶子", !!commentId, `comment=${String(commentId).slice(0, 8)}`);

  await report(reporter, "comment", commentId, "广告引流", "像是来引流的");
  const mine3 = await myReports(reporter);
  const commentItem = (mine3.json.items ?? []).find((r) => r.targetType === "comment");
  check(
    "⑮ 互评举报带上「哪条片 + 评论摘要」",
    !!commentItem && commentItem.videoTitle === "我的片，别人来评论" && (commentItem.commentExcerpt ?? "").includes("构图很稳"),
    `${commentItem?.videoTitle} / ${commentItem?.commentExcerpt}`,
  );

  const keep = await moderate(admin, commentItem.id, "ignore", "看过，属于正常评价");
  check("⑯ 审核判「不违规」成功", keep.status === 200, `status=${keep.status}`);
  const cState = sql(`select status from comments where id='${commentId}'`);
  const keepRow = sql(`select handled::text||'|'||coalesce(resolution,'-') from reports where id='${commentItem.id}'`);
  check("⑰ 判定不违规：评论仍是 pass，举报标 ignored", cState === "pass" && keepRow === "true|ignored", `${cState} / ${keepRow}`);

  /* ---------- ③ 呈现层 ---------- */
  const mePage = strip(await (await fetch(`${BASE}/me`, { headers: { cookie: reporter.cookie } })).text());
  check("⑱ 「我的」页挂上了举报入口", mePage.includes("/me/reports"), "");

  await withPage(async (ws) => {
    await loginInPage(ws, reporter);
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
    await send(ws, "Page.navigate", { url: `${BASE}/me/reports` });
    await sleep(2400);
    const d = await evalJs(ws, `(() => ({
      rows: document.querySelectorAll(".rprow").length,
      badges: [...document.querySelectorAll(".rpbadge")].map((e) => e.textContent.trim()).join("/"),
      sum: (document.querySelector(".rp-sum") || {}).textContent || "",
      scrollW: document.documentElement.scrollWidth, innerW: innerWidth,
      excerpt: !!document.querySelector(".rpexcerpt"),
    }))()`);
    console.log("[桌面 · /me/reports]", JSON.stringify(d));
    check(
      "⑲ 桌面列表两条记录，徽章分别是「已下架」与「判定不违规」",
      d.rows === 2 && d.badges.includes("已下架") && d.badges.includes("判定不违规"),
      `badges=${d.badges}`,
    );
    check("⑳ 顶部汇总行与互评摘要都在，页面不横向溢出", d.sum.includes("条记录") && d.excerpt && d.scrollW <= d.innerW + 1, `scrollW=${d.scrollW}`);
    const shotD = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync(`${DESIGN}\\v63-reports-desk.png`, Buffer.from(shotD.data, "base64"));

    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
    await send(ws, "Page.navigate", { url: `${BASE}/me/reports` });
    await sleep(2000);
    const m = await evalJs(ws, `(() => ({
      rows: document.querySelectorAll(".rprow").length,
      thumbW: Math.round((document.querySelector(".rpthumb") || {}).getBoundingClientRect?.().width ?? 0),
      scrollW: document.documentElement.scrollWidth, innerW: innerWidth,
      titleFs: getComputedStyle(document.querySelector(".rptitle")).fontSize,
    }))()`);
    console.log("[手机 · /me/reports]", JSON.stringify(m));
    check(
      "㉑ 手机上缩略图收窄到 92px、标题 13px、不横向溢出",
      m.rows === 2 && m.thumbW === 92 && parseFloat(m.titleFs) === 13 && m.scrollW <= m.innerW + 1,
      `thumb=${m.thumbW} fs=${m.titleFs} scrollW=${m.scrollW}`,
    );
    const shotM = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync(`${DESIGN}\\v63-reports-mobile.png`, Buffer.from(shotM.data, "base64"));
  });
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false, extra: err.message });
} finally {
  // 删测试账号即级联带走举报、作品、互评
  try {
    const n = sql(`with d as (delete from users where email like 'rp%${tag}%@test.local' returning 1) select count(*) from d`);
    console.log(`\n[清理] 删除 ${n} 个测试账号及其举报/作品`);
  } catch (e) {
    console.log(`\n[清理失败] ${e.message}`);
  }
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
