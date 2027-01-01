/**
 * 观看历史验收（v78）。
 *
 * 断四层：
 * ① 记什么：只在作品页记「点开看过」；刷片流不算；匿名不记；同一人同一条只留一行，
 *    再看一次 +1 并把时间顶到最新，标签页内重复导航不重复记；
 * ② 看得到什么：列表按最近看的倒序，反复看的有「看过 N 次」，转私密/下架的老片留在历史里
 *    但明确标「打不开」，别人看不到我的历史；
 * ③ 删得掉：单条移出、一键清空都走两步（先改文案再确认），第一次点不会真删；
 * ④ 外观：桌面/手机都不横向溢出，/me 有入口。
 *
 * 用法：node scripts\check-watches.mjs
 * 前置：web 在 3000、PG 已启动、迁移已跑（0024_watch_history）。
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

const BASE = "http://127.0.0.1:3000";
const PASS = "pass12345";
const PSQL = "D:\\WORK\\doubaorj\\pgsql\\bin\\psql.exe";
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const DB = "daoyan_dev";
const TMP = "D:\\WORK\\doubaorj\\tmp";
const PROFILE = `${TMP}\\cdp-profile-watches`;
const PORT = 9363;
const DESIGN = "D:\\WORK\\doubaosoft\\aimoviestudy\\design";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok, extra });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`);
}

/** psql -c 在 GBK 控制台带中文会报 invalid byte sequence，统一走 UTF-8 临时文件 */
const sqlFile = `${TMP}\\wv78-sql.sql`;
function sql(q) {
  writeFileSync(sqlFile, q + "\n", "utf8");
  const r = spawnSync(PSQL, ["-h", "127.0.0.1", "-U", "postgres", "-d", DB, "-t", "-A", "-f", sqlFile], {
    env: { ...process.env, PGPASSWORD: "postgres", PGCLIENTENCODING: "UTF8" },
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
  const email = `wv${tag}@test.local`;
  const res = await fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASS, nickname }),
  });
  if (!res.ok) throw new Error(`注册失败 ${res.status} ${await res.text()}`);
  return { email, cookie: cookieOf(res), userId: sql(`select id from users where email='${email}'`) };
}

async function makePost(user, title) {
  const res = await fetch(`${BASE}/api/posts`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: user.cookie },
    body: JSON.stringify({
      kind: "text",
      title,
      bodyText: `验收观看历史用的靶子作品，${title}。\n\n正文凑够四十个字下限，剩下的随便写写，别当正经片子看。`,
      visibility: "public",
    }),
  });
  const json = await res.json();
  if (!res.ok || !json.videoId) throw new Error(`造作品失败 ${res.status} ${JSON.stringify(json)}`);
  return json.videoId;
}

async function watch(user, videoId) {
  const res = await fetch(`${BASE}/api/watches`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: user?.cookie ?? "" },
    body: JSON.stringify({ videoId }),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

async function myWatches(user) {
  const res = await fetch(`${BASE}/api/watches`, { headers: { cookie: user?.cookie ?? "" } });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

let msgId = 0;
const pending = new Map();
function send(ws, method, params = {}) {
  const id = ++msgId;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

async function withPage(cookie, fn) {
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
    if (cname) {
      const set1 = await send(ws, "Network.setCookie", { name: cname, value: crest.join("="), url: BASE, path: "/" });
      console.log("[cookie]", JSON.stringify(set1.result), cname);
    }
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

async function goto(ws, url, wait = 1600) {
  await send(ws, "Page.navigate", { url });
  await sleep(wait);
}

/** 历史列表页读取：每行一条，带次数与「打不开」提示 */
const READ_LIST = `(() => {
  const rows = [...document.querySelectorAll("[data-watch]")].map((li) => ({
    id: li.getAttribute("data-watch"),
    count: Number(li.getAttribute("data-count")),
    title: (li.querySelector(".rptitle") || {}).textContent || "",
    href: (li.querySelector("a.rptitle") || {}).getAttribute ? li.querySelector("a.rptitle").getAttribute("href") : "",
    badge: (li.querySelector(".wl-count") || {}).textContent || "",
    gone: (li.querySelector(".wl-gone") || {}).textContent || "",
    canReplay: !!li.querySelector("a[href^='/watch/'][class='wl-btn']"),
    removeId: (li.querySelector("[data-watch-remove]") || {}).getAttribute ? li.querySelector("[data-watch-remove]").getAttribute("data-watch-remove") : "",
  }));
  return {
    rows,
    sum: (document.querySelector(".rp-sum") || {}).textContent || "",
    empty: !!document.body.textContent.match(/还没看过任何片子/),
    allBtn: !!document.querySelector('[data-watch-remove="all"]'),
    head: (document.querySelector(".wl-head-sub") || {}).textContent || "",
    scrollW: document.documentElement.scrollWidth,
    innerW: innerWidth,
  };
})()`;

const tag = String(Date.now()).slice(-6);
let v1 = null;
let v2 = null;
let v3 = null;

try {
  /* ---------- ① 数据层已落 ---------- */
  const hasTable = sql(
    `select count(*) from information_schema.tables where table_name='video_watches' and table_schema='public'`,
  );
  const migRow = sql(`select count(*) from drizzle.__drizzle_migrations where id=25`);
  check("① 0024 迁移已执行：video_watches 表在库里，drizzle 记到第 25 条", hasTable === "1" && migRow === "1", `table=${hasTable} mig=${migRow}`);

  const uA = await register(`${tag}a`, `看${tag.slice(-3)}`);
  const uB = await register(`${tag}b`, `作者${tag.slice(-3)}`);
  const uC = await register(`${tag}c`, `旁人${tag.slice(-3)}`);

  v1 = await makePost(uB, `靶子一${tag}`);
  v2 = await makePost(uB, `靶子二${tag}`);
  v3 = await makePost(uB, `靶子三${tag}`);
  sql(`update videos set published_at = now() - interval '3 minute' where id='${v1}'`);
  sql(`update videos set published_at = now() - interval '2 minute' where id='${v2}'`);
  sql(`update videos set published_at = now() - interval '1 minute' where id='${v3}'`);

  /* ---------- ② 记什么 ---------- */
  const anon = await watch(null, v1);
  check("② 匿名不发：POST /api/watches 401，不往历史里塞匿名浏览", anon.status === 401, `status=${anon.status}`);
  const anonGet = await myWatches(null);
  check("③ 未登录连自己的历史也拿不到（401）", anonGet.status === 401, `status=${anonGet.status}`);

  const priv = await watch(uA, (sql(`select id from videos where id='${v3}'`) || "").trim());
  check("④ 能看的片子记一次就落库（watch_count=1）", priv.json?.saved === true && sql(`select watch_count from video_watches where user_id='${uA.userId}' and video_id='${v3}'`) === "1", JSON.stringify(priv.json));

  await watch(uA, v3);
  await watch(uA, v3);
  const dup = sql(
    `select count(*) || '/' || max(watch_count) from video_watches where user_id='${uA.userId}' and video_id='${v3}'`,
  );
  check("⑤ 同一条反复看只留一行，次数累加到 3", dup === "1/3", dup);

  sql(`update videos set visibility='private' where id='${v2}'`);
  const hidden = await watch(uA, v2);
  check(
    "⑥ 转私密的片子不记进历史（记下来用户回头点开是 404）",
    hidden.json?.skipped === true && sql(`select count(*) from video_watches where user_id='${uA.userId}' and video_id='${v2}'`) === "0",
    JSON.stringify(hidden.json),
  );
  sql(`update videos set visibility='public' where id='${v2}'`);

  await watch(uA, v2);
  await watch(uA, v1);
  // 时间拉开，倒序才是确定的：v1 最新看过、v3 最早
  sql(`update video_watches set watched_at = now() - interval '5 minute' where user_id='${uA.userId}' and video_id='${v3}'`);
  sql(`update video_watches set watched_at = now() - interval '3 minute' where user_id='${uA.userId}' and video_id='${v2}'`);

  const listA = await myWatches(uA);
  const idsA = (listA.json?.items ?? []).map((i) => i.videoId);
  check(
    "⑦ GET 拿到 3 条，按最近一次看的时间倒序（v1 在头、v3 在尾）",
    idsA.length === 3 && idsA.join(",") === [v1, v2, v3].join(","),
    idsA.join(","),
  );
  check(
    "⑧ 每条都带次数与可播放状态，count=3 那条标 3 次",
    (listA.json?.items ?? []).every((i) => typeof i.watchCount === "number" && i.playable === true) &&
      (listA.json?.items ?? []).find((i) => i.videoId === v3)?.watchCount === 3,
    JSON.stringify((listA.json?.items ?? []).map((i) => [i.videoId.slice(0, 6), i.watchCount])),
  );
  const listC = await myWatches(uC);
  check("⑨ 历史只自己看得见：旁人 uC 拿到空列表", (listC.json?.items ?? []).length === 0, JSON.stringify(listC.json));

  /* ---------- ③ 作品页上真会记（含标签页去重） ---------- */
  await withPage(uA.cookie, async (ws) => {
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
    await goto(ws, `${BASE}/watch/${v1}`, 2200);
    const diag = await evalJs(
      ws,
      `(async () => {
        const r = await fetch("/api/watches");
        const j = await r.json().catch(() => ({}));
        return { status: r.status, n: (j.items || []).length, ss: Object.keys(sessionStorage) };
      })()`,
    );
    console.log("[diagnose ⑩]", JSON.stringify(diag));
    const n1 = sql(`select watch_count from video_watches where user_id='${uA.userId}' and video_id='${v1}'`);
    check("⑩ 登录用户在作品页打开一次，历史里这条 +1", n1 === "2", `count=${n1}`);

    // 同标签页内再导航同一页：sessionStorage 记着「已上报」，不该再 +1
    await goto(ws, `${BASE}/`, 800);
    await goto(ws, `${BASE}/watch/${v1}`, 2200);
    const n2 = sql(`select watch_count from video_watches where user_id='${uA.userId}' and video_id='${v1}'`);
    check("⑪ 同一标签页内重复进出同一条不再累加（去重兜住 StrictMode 双执行）", n2 === "2", `count=${n2}`);

    /* ---------- ④ 列表页 ---------- */
    await goto(ws, `${BASE}/me/watches`, 1800);
    const ui = await evalJs(ws, READ_LIST);
    console.log("[列表]", JSON.stringify(ui.rows.map((r) => [r.id.slice(0, 6), r.count])));
    check(
      "⑫ /me/watches 三条按倒序排，反复看的那条挂「看过 3 次」徽章",
      ui.rows.length === 3 &&
        ui.rows.map((r) => r.id).join(",") === [v1, v2, v3].join(",") &&
        ui.rows.find((r) => r.id === v3)?.badge.includes("看过 3 次"),
      JSON.stringify(ui.rows.map((r) => r.badge)),
    );
    const sumNums = (ui.sum.match(/(\d+)条/g) ?? []).map((s) => Number(s.replace("条", "")));
    const wantReplay = ui.rows.filter((r) => r.count > 1).length;
    check(
      "⑬ 汇总条三个数与列表对得上（总条数 / 看过不止一次 / 打不开）",
      sumNums[0] === ui.rows.length && sumNums[1] === wantReplay && sumNums[2] === 0 && ui.allBtn,
      `${ui.sum.replace(/\s+/g, " ").trim()} want=${[ui.rows.length, wantReplay, 0].join("/")}`,
    );

    /* 转私密后仍留在历史里，但明确打不开 */
    sql(`update videos set visibility='private' where id='${v2}'`);
    await goto(ws, `${BASE}/me/watches`, 1800);
    const gone = await evalJs(ws, READ_LIST);
    const g2 = gone.rows.find((r) => r.id === v2);
    check(
      "⑭ 历史里的片子转私密后不消失，改标「转私密了」并关掉「再看一遍」",
      !!g2 && g2.gone.includes("转私密了") && g2.canReplay === false && g2.href === "",
      JSON.stringify(g2),
    );
    sql(`update videos set visibility='public' where id='${v2}'`);

    /* ---------- ⑤ 移出：两步 ---------- */
    await goto(ws, `${BASE}/me/watches`, 1800);
    const before = sql(`select count(*) from video_watches where user_id='${uA.userId}'`);
    const arm1 = await evalJs(
      ws,
      `(async () => {
        const b = document.querySelector('[data-watch-remove="${v3}"]');
        b.click();
        await new Promise((r) => setTimeout(r, 250));
        return { armed: b.getAttribute("data-armed"), text: b.textContent.trim() };
      })()`,
    );
    const mid = sql(`select count(*) from video_watches where user_id='${uA.userId}'`);
    check(
      "⑮ 移出第一次点只是「上膛」：文案变成再点一次移出，库里一条没少",
      arm1.armed === "1" && arm1.text === "再点一次移出" && before === mid && mid === "3",
      `${JSON.stringify(arm1)} rows=${mid}`,
    );
    const done = await evalJs(
      ws,
      `(async () => {
        const b = document.querySelector('[data-watch-remove="${v3}"]');
        b.click();
        await new Promise((r) => setTimeout(r, 1600));
        return { stillThere: !!document.querySelector('[data-watch="${v3}"]'), rows: document.querySelectorAll("[data-watch]").length };
      })()`,
    );
    check(
      "⑯ 第二次点真删：库里少一条，列表刷成两条，那条不再出现在页上",
      sql(`select count(*) from video_watches where user_id='${uA.userId}' and video_id='${v3}'`) === "0" &&
        sql(`select count(*) from video_watches where user_id='${uA.userId}'`) === "2" &&
        done.stillThere === false &&
        done.rows === 2,
      `${JSON.stringify(done)}`,
    );

    /* ---------- ⑥ 清空全部：同样两步 ---------- */
    const armAll = await evalJs(
      ws,
      `(async () => {
        const b = document.querySelector('[data-watch-remove="all"]');
        b.click();
        await new Promise((r) => setTimeout(r, 250));
        return { armed: b.getAttribute("data-armed"), text: b.textContent.trim() };
      })()`,
    );
    check(
      "⑰ 清空历史第一次点只上膛（文案「再点一次清空」），两条还在",
      armAll.armed === "1" && armAll.text === "再点一次清空" && sql(`select count(*) from video_watches where user_id='${uA.userId}'`) === "2",
      JSON.stringify(armAll),
    );
    const cleared = await evalJs(
      ws,
      `(async () => {
        document.querySelector('[data-watch-remove="all"]').click();
        await new Promise((r) => setTimeout(r, 1800));
        return { rows: document.querySelectorAll("[data-watch]").length, empty: !!document.body.textContent.match(/还没看过任何片子/) };
      })()`,
    );
    check(
      "⑱ 第二次点真清空：库里 0 条，页面换成空态（给去创作精选 / 刷片流的入口）",
      sql(`select count(*) from video_watches where user_id='${uA.userId}'`) === "0" && cleared.rows === 0 && cleared.empty,
      JSON.stringify(cleared),
    );

    /* ---------- ⑦ 入口 ---------- */
    await goto(ws, `${BASE}/me`, 1800);
    const entry = await evalJs(
      ws,
      `(() => {
        const a = document.querySelector('a[href="/me/watches"]');
        return { has: !!a, text: a ? a.textContent.trim() : "" };
      })()`,
    );
    check("⑲ 「我的」页有「我看过的片」入口", entry.has && entry.text.includes("我看过的片"), JSON.stringify(entry));

    /* ---------- ⑧ 外观 ---------- */
    // 造一份够看的历史：三条都重新看一遍
    for (const id of [v1, v2, v3]) await watch(uA, id);
    sql(`update video_watches set watched_at = now() - interval '9 minute' where user_id='${uA.userId}' and video_id='${v1}'`);
    sql(`update video_watches set watched_at = now() - interval '5 minute' where user_id='${uA.userId}' and video_id='${v2}'`);

    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
    await goto(ws, `${BASE}/me/watches`, 2000);
    const desk = await evalJs(ws, READ_LIST);
    console.log("[桌面]", JSON.stringify({ rows: desk.rows.length, scrollW: desk.scrollW, innerW: desk.innerW }));
    check(
      "⑳ 桌面 1280：三条排开、页面不横向溢出、每行都有「再看一遍」",
      desk.rows.length === 3 && desk.scrollW <= desk.innerW + 1 && desk.rows.every((r) => r.canReplay),
      JSON.stringify({ rows: desk.rows.length, scrollW: desk.scrollW, innerW: desk.innerW }),
    );
    const shotD = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync(`${DESIGN}\\v78-watches-desk.png`, Buffer.from(shotD.data, "base64"));

    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
    await goto(ws, `${BASE}/me/watches`, 2000);
    const mob = await evalJs(ws, READ_LIST);
    const inline = await evalJs(
      ws,
      `(() => {
        const btns = [...document.querySelectorAll(".wl-btn")];
        return {
          n: btns.length,
          inside: btns.every((b) => {
            const r = b.getBoundingClientRect();
            return r.right <= innerWidth + 1 && r.left >= -1;
          }),
          scrollW: document.documentElement.scrollWidth,
          innerW: innerWidth,
        };
      })()`,
    );
    console.log("[手机]", JSON.stringify({ rows: mob.rows.length, ...inline }));
    check(
      "㉑ 手机 390：三条都在、「再看一遍 / 移出」（外加清空）都收在屏内、页面不被撑宽",
      mob.rows.length === 3 && inline.n === 7 && inline.inside && inline.scrollW <= inline.innerW + 1,
      JSON.stringify(inline),
    );
    const shotM = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync(`${DESIGN}\\v78-watches-mobile.png`, Buffer.from(shotM.data, "base64"));
  });
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false, extra: err.message });
} finally {
  try {
    sql(`delete from video_watches where video_id in (select id from videos where title ~ '^靶子[一二三][0-9]{6}$')`);
    sql(`delete from videos where title ~ '^靶子[一二三][0-9]{6}$'`);
    const n = sql(`with d as (delete from users where email ~ '^wv[0-9]{6}[abc]?@test\\.local$' returning 1) select count(*) from d`);
    console.log(`\n[清理] 删除 ${n} 个测试账号、3 条靶子作品及其观看记录`);
  } catch (e) {
    console.log(`\n[清理失败] ${e.message}`);
  }
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
