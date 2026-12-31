/**
 * 动态流的验收（v61）：**关注 / 推荐 两个 tab，推荐按「互动分 ÷ 时间衰减」排，剔除自己和已关注的人**。
 *
 * 断三层：
 * ① 口径层 —— /api/discover 的排序能用页面上写死的那条公式复算出来，不是黑箱；
 * ② 关系层 —— 登录后自己的片不出现；关注的作者先从推荐里消失、再出现在「关注」tab（闭环）；
 * ③ 呈现层 —— 真浏览器：两个 tab 都在、点「推荐」URL 跟着变、桌面与手机都不横向溢出。
 *
 * 用法：node scripts\check-discover.mjs
 * 前置：web 在 3000（生产构建已重启）、PG 已启动。
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

const BASE = "http://127.0.0.1:3000";
const PASS = "pass12345";
const PSQL = "D:\\WORK\\doubaorj\\pgsql\\bin\\psql.exe";
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const DB = "daoyan_dev";
const PROFILE = "D:\\WORK\\doubaorj\\tmp\\cdp-profile-discover";
const PORT = 9356;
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
  return r.stdout.trim();
}

function cookieOf(res) {
  const raw = res.headers.getSetCookie?.() ?? [res.headers.get("set-cookie")];
  return raw.filter(Boolean).map((c) => c.split(";")[0]).join("; ");
}

const near = (a, b, tol) => Math.abs(a - b) <= tol;

/** 页面文案里写死的那条公式，原样复算 */
function scoreOf(it) {
  const t = new Date(it.publishedAt ?? it.createdAt).getTime();
  const hours = Math.max(0, (Date.now() - t) / 3600_000);
  return (it.likeCount * 3 + it.commentCount * 5 + 1) / Math.pow(hours + 2, 0.7);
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

const TABS = `(() => {
  const nav = document.querySelector(".dyntabs");
  const tabs = [...document.querySelectorAll(".dtab")].map((a) => ({ text: a.textContent.trim(), on: a.className.includes("on"), href: a.getAttribute("href") }));
  const rows = document.querySelectorAll(".fwrow").length;
  return {
    hasNav: !!nav, tabs, rows,
    scrollW: document.documentElement.scrollWidth, innerW: innerWidth,
    on: (document.querySelector(".dtab.on") || {}).textContent?.trim() ?? null,
    href: location.pathname + location.search,
    note: (document.querySelector(".me-hint-row") || {}).textContent?.replace(/\\s+/g, " ").trim().slice(0, 50) ?? null,
  };
})()`;

try {
  /* ---------- ① 口径层 ---------- */
  const anon = await (await fetch(`${BASE}/api/discover?limit=12`)).json();
  if (!anon.ok) throw new Error(`/api/discover 失败 ${JSON.stringify(anon)}`);
  check("① 匿名就能拿到推荐（不登录也能看）", (anon.items ?? []).length > 0, `items=${anon.items?.length} authors=${anon.authors?.length}`);
  check("② 推荐里同时给了作品与作者", (anon.authors ?? []).length > 0 && (anon.items ?? []).length > 0, `authors=${anon.authors?.length}`);

  const scores = anon.items.map(scoreOf);
  const monotonic = scores.every((s, i) => i === 0 || scores[i - 1] >= s - 1e-9);
  check("③ 排序=互动分÷时间衰减（页面上写的那条公式能复算出来）", monotonic, scores.slice(0, 4).map((s) => s.toFixed(2)).join(" ≥ "));

  const publishedBad = sql(
    `select count(*) from videos where id in (${anon.items.map((i) => `'${i.id}'`).join(",")}) and (status <> 'published' or visibility <> 'public')`,
  );
  check("④ 只推已发布 + 公开的片", publishedBad === "0", `违规=${publishedBad}`);

  /* ---------- ② 关系层 ---------- */
  const login = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "e2e72586@test.local", password: PASS }),
  });
  if (!login.ok) throw new Error(`登录测试账号失败 ${login.status}`);
  const cookie = cookieOf(login);
  const meId = sql(`select id from users where email='e2e72586@test.local'`);

  const mine = await (await fetch(`${BASE}/api/discover?limit=24`, { headers: { cookie } })).json();
  check("⑤ 登录后推荐里不含自己的片", !mine.items.some((i) => i.authorId === meId), `viewer=${mine.viewer === meId}`);

  const followedIds = new Set(
    sql(`select followee_id from follows where follower_id='${meId}'`)
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean),
  );
  check("⑥ 登录后推荐里不含已关注的人", !mine.items.some((i) => followedIds.has(i.authorId)), `已关注=${followedIds.size} 位`);

  // 闭环：关注一个推荐里的作者 → 他的片从推荐消失，但出现在「关注」页
  const target = mine.items.find((i) => !followedIds.has(i.authorId) && i.authorId !== meId);
  if (!target) throw new Error("推荐里没有可关注的新作者，无法验闭环");
  const wasFollowing = followedIds.has(target.authorId);
  if (!wasFollowing) {
    const f = await fetch(`${BASE}/api/users/${target.authorId}/follow`, { method: "POST", headers: { cookie } });
    const fj = await f.json();
    if (!f.ok || fj.following !== true) throw new Error(`关注失败 ${JSON.stringify(fj)}`);
  }
  const afterFollow = await (await fetch(`${BASE}/api/discover?limit=24`, { headers: { cookie } })).json();
  check(
    "⑦ 关注了就立刻从推荐里撤掉（不重复推同一个人）",
    !afterFollow.items.some((i) => i.authorId === target.authorId),
    `作者=${target.authorName}`,
  );
  const followingPage = await (await fetch(`${BASE}/following`, { headers: { cookie } })).text();
  check("⑧ 关注 tab 里能读到这位作者（跨 tab 闭环）", followingPage.includes(target.authorName), `作者=${target.authorName}`);

  // 复原
  if (!wasFollowing) {
    await fetch(`${BASE}/api/users/${target.authorId}/follow`, { method: "POST", headers: { cookie } });
  }

  /* ---------- 页面层（HTML） ---------- */
  const anonFollowing = await (await fetch(`${BASE}/following`)).text();
  const anonRecommend = await (await fetch(`${BASE}/following?tab=recommend`)).text();
  check("⑨ 未登录进「关注」给登录引导，但有「先看推荐」的出口", anonFollowing.includes("登录 / 注册") && anonFollowing.includes("先看推荐"), "");
  check("⑩ 未登录也能看「推荐」，口号是能复算的那条公式", anonRecommend.includes("值得点开") && anonRecommend.includes("时间衰减"), "");
  check("⑪ 推荐页作者带「＋ 关注」按钮（能直接形成关注闭环）", anonRecommend.includes("＋ 关注"), "");

  /* ---------- ③ 呈现层 ---------- */
  await withPage(async (ws) => {
    await send(ws, "Network.enable");
    const [cname, ...crest] = cookie.split("=");
    await send(ws, "Network.setCookie", { name: cname, value: crest.join("="), domain: "127.0.0.1", path: "/" });

    // 桌面
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await send(ws, "Page.navigate", { url: `${BASE}/following` });
    await sleep(2400);
    const d1 = await evalJs(ws, TABS);
    console.log("\n[桌面 · /following]", JSON.stringify(d1));
    check("⑫ 桌面上是「关注 | 推荐 | 刷片」三条，关注默认选中", d1.hasNav && d1.tabs.length === 3 && (d1.on ?? "").startsWith("关注"), `tabs=${d1.tabs.map((t) => t.text).join(" / ")} on=${d1.on}`);
    check("⑬ 桌面浏览关注流不横向溢出", d1.scrollW <= d1.innerW + 1, `scrollW=${d1.scrollW} innerW=${d1.innerW}`);

    const switched = await evalJs(ws, `(async () => {
      const a = [...document.querySelectorAll(".dtab")].find((x) => x.textContent.trim().startsWith("推荐"));
      a.click();
      await new Promise((r) => setTimeout(r, 1800));
      return { href: location.pathname + location.search, on: (document.querySelector(".dtab.on") || {}).textContent?.trim(), rows: document.querySelectorAll(".fwrow").length, note: (document.querySelector(".me-hint-row") || {}).textContent?.replace(/\\s+/g, " ").trim().slice(0, 40) };
    })()`);
    check("⑭ 点「推荐」URL 变成 ?tab=recommend 且高亮跟着换", switched.href.includes("tab=recommend") && (switched.on ?? "").startsWith("推荐"), `${switched.href} on=${switched.on}`);
    check("⑮ 推荐里真的出了片子", switched.rows > 0, `rows=${switched.rows}`);
    check("⑯ 页面上写清排序口径（不让人猜）", (switched.note ?? "").includes("点赞") || (switched.note ?? "").includes("时间衰减"), switched.note ?? "");

    const shotD = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync(`${DESIGN}\\v61-discover-desk.png`, Buffer.from(shotD.data, "base64"));

    // 手机
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
    await send(ws, "Page.navigate", { url: `${BASE}/following?tab=recommend` });
    await sleep(2400);
    const m = await evalJs(ws, TABS);
    console.log("\n[手机 · /following?tab=recommend]", JSON.stringify(m));
    check("⑰ 手机上三条 tab 都在、不横向溢出", m.hasNav && m.tabs.length === 3 && m.scrollW <= m.innerW + 1, `scrollW=${m.scrollW} innerW=${m.innerW}`);
    check("⑱ 手机上推荐页同样是推荐态", (m.on ?? "").startsWith("推荐") && m.rows > 0, `on=${m.on} rows=${m.rows}`);

    const shotM = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync(`${DESIGN}\\v61-discover-mobile.png`, Buffer.from(shotM.data, "base64"));
  });
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false, extra: err.message });
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
