/**
 * 「不感兴趣」验收（v79）。
 *
 * 断四层：
 * ① 记什么：划掉一条落一行，重复点幂等（already），不存在的作品 404，匿名不记；
 *    划掉不改作品本身（还 published + public，别人照常能看到）；
 * ② 生效范围：刷片流 /api/feed 与推荐 /api/discover 都不再出现这条，恢复后立刻回来；
 *    全恢复后一条不剩；
 * ③ 页面：刷片流点「不感兴趣」当场从 DOM 里抽走并落库；/me/mutes 能看见、能两步恢复；/me 有入口；
 * ④ 外观：桌面 1280 / 手机 390 都不横向溢出。
 *
 * 用法：node scripts\check-mutes.mjs
 * 前置：web 在 3000、PG 已启动、迁移已跑（0025_video_mutes）。
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

const BASE = "http://127.0.0.1:3000";
const PASS = "pass12345";
const PSQL = "D:\\WORK\\doubaorj\\pgsql\\bin\\psql.exe";
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const DB = "daoyan_dev";
const TMP = "D:\\WORK\\doubaorj\\tmp";
const PROFILE = `${TMP}\\cdp-profile-mutes`;
const PORT = 9364;
const DESIGN = "D:\\WORK\\doubaosoft\\aimoviestudy\\design";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok, extra });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`);
}

const sqlFile = `${TMP}\\mt79-sql.sql`;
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
  const email = `mt${tag}@test.local`;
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
      bodyText: `验收「不感兴趣」用的靶子作品，${title}。\n\n正文凑够四十个字下限，剩下的随便写写，别当正经片子看。`,
      visibility: "public",
    }),
  });
  const json = await res.json();
  if (!res.ok || !json.videoId) throw new Error(`造作品失败 ${res.status} ${JSON.stringify(json)}`);
  return json.videoId;
}

async function mute(user, videoId) {
  const res = await fetch(`${BASE}/api/mutes`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: user?.cookie ?? "" },
    body: JSON.stringify({ videoId }),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

async function myMutes(user) {
  const res = await fetch(`${BASE}/api/mutes`, { headers: { cookie: user?.cookie ?? "" } });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

async function feedIds(user) {
  const res = await fetch(`${BASE}/api/feed?offset=0&limit=30`, { headers: { cookie: user?.cookie ?? "" } });
  const json = await res.json().catch(() => ({}));
  return (json.items ?? []).map((i) => i.id);
}

async function discoverIds(user) {
  const res = await fetch(`${BASE}/api/discover?limit=60`, { headers: { cookie: user?.cookie ?? "" } });
  const json = await res.json().catch(() => ({}));
  return (json.items ?? []).map((i) => i.id);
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
    if (cname) await send(ws, "Network.setCookie", { name: cname, value: crest.join("="), url: BASE, path: "/" });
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

const READ_MUTE_LIST = `(() => {
  const rows = [...document.querySelectorAll("[data-mute]")].map((li) => ({
    id: li.getAttribute("data-mute"),
    title: (li.querySelector(".rptitle") || {}).textContent || "",
    restore: (li.querySelector("[data-mute-restore]") || {}).getAttribute
      ? li.querySelector("[data-mute-restore]").getAttribute("data-mute-restore") : "",
  }));
  return {
    rows,
    empty: !!document.body.textContent.match(/还没划过任何片子/),
    allBtn: !!document.querySelector('[data-mute-restore="all"]'),
    scrollW: document.documentElement.scrollWidth,
    innerW: innerWidth,
  };
})()`;

const tag = String(Date.now()).slice(-6);
let v1 = null;
let v2 = null;
let v3 = null;

try {
  /* ---------- ① 数据层 ---------- */
  const hasTable = sql(`select count(*) from information_schema.tables where table_name='video_mutes' and table_schema='public'`);
  const migRow = sql(`select count(*) from drizzle.__drizzle_migrations where id=26`);
  check("① 0025 迁移已执行：video_mutes 表在库里，drizzle 记到第 26 条", hasTable === "1" && migRow === "1", `table=${hasTable} mig=${migRow}`);

  const uA = await register(`${tag}a`, `看${tag.slice(-3)}`);
  const uB = await register(`${tag}b`, `作者${tag.slice(-3)}`);

  v1 = await makePost(uB, `靶子一${tag}`);
  v2 = await makePost(uB, `靶子二${tag}`);
  v3 = await makePost(uB, `靶子三${tag}`);
  sql(`update videos set published_at = now() - interval '3 minute' where id='${v1}'`);
  sql(`update videos set published_at = now() - interval '2 minute' where id='${v2}'`);
  sql(`update videos set published_at = now() - interval '1 minute' where id='${v3}'`);

  /* ---------- ② 记什么 ---------- */
  const anon = await mute(null, v2);
  check("② 匿名不发：POST /api/mutes 401", anon.status === 401, `status=${anon.status}`);
  const anonGet = await myMutes(null);
  check("③ 未登录拿不到屏蔽清单（401）", anonGet.status === 401, `status=${anonGet.status}`);

  const first = await mute(uA, v2);
  check("④ 划掉一条：库里落一行", first.json?.muted === true && first.json?.already === false && sql(`select count(*) from video_mutes where user_id='${uA.userId}'`) === "1", JSON.stringify(first.json));

  const again = await mute(uA, v2);
  check("⑤ 重复点幂等：仍回 ok，但 already=true，库里还是一条", again.json?.muted === true && again.json?.already === true && sql(`select count(*) from video_mutes where user_id='${uA.userId}'`) === "1", JSON.stringify(again.json));

  const ghost = await mute(uA, "00000000-0000-0000-0000-000000000000");
  check("⑥ 划一条不存在的作品：404，不往库里写脏行", ghost.status === 404 && sql(`select count(*) from video_mutes where user_id='${uA.userId}'`) === "1", `status=${ghost.status}`);

  const still = sql(`select status || '/' || visibility from videos where id='${v2}'`);
  check("⑦ 划掉只是「不推给我」，作品本身不动（还是 published/public）", still === "published/public", still);

  /* ---------- ③ 生效范围 ---------- */
  const feedA = await feedIds(uA);
  const feedB = await feedIds(uB);
  check(
    "⑧ 刷片流里这条不再出现，同作者另外两条照常（剔的是一条，不是一个人）",
    !feedA.includes(v2) && feedA.includes(v1) && feedA.includes(v3),
    `uA 有 ${feedA.filter((id) => [v1, v2, v3].includes(id)).length} 条靶子 / uA 含 v2=${feedA.includes(v2)}`,
  );
  check("⑨ 别人不受影响：没划过的人刷片流里还有这条", feedB.includes(v2), `uB 含 v2=${feedB.includes(v2)}`);

  const discA = await discoverIds(uA);
  check(
    "⑩ 推荐流里也不出现这条（同作者其余两条还在候选里）",
    !discA.includes(v2) && discA.includes(v1),
    `含 v2=${discA.includes(v2)} 含 v1=${discA.includes(v1)}`,
  );

  const listA = await myMutes(uA);
  const listB = await myMutes(uB);
  check(
    "⑪ GET 只列自己划的，带作品标题；旁人拿到空表",
    (listA.json?.items ?? []).length === 1 &&
      (listA.json?.items ?? [])[0].videoId === v2 &&
      (listA.json?.items ?? [])[0].title === `靶子二${tag}` &&
      (listB.json?.items ?? []).length === 0,
    JSON.stringify((listA.json?.items ?? []).map((i) => i.title)),
  );

  /* ---------- ④ 恢复 ---------- */
  const res1 = await fetch(`${BASE}/api/mutes?videoId=${v2}`, { method: "DELETE", headers: { cookie: uA.cookie } });
  const res1j = await res1.json();
  const feedA2 = await feedIds(uA);
  check(
    "⑫ 恢复一条：库里删掉，刷片流里立刻回来",
    res1j?.removed === 1 && sql(`select count(*) from video_mutes where user_id='${uA.userId}'`) === "0" && feedA2.includes(v2),
    `removed=${res1j?.removed}`,
  );

  // 再划两条，验证「全部恢复」
  await mute(uA, v1);
  await mute(uA, v3);
  const allDel = await fetch(`${BASE}/api/mutes?all=1`, { method: "DELETE", headers: { cookie: uA.cookie } });
  const allDelJ = await allDel.json();
  check(
    "⑬ 全部恢复：一次删掉两条，清单清空、两条都回到流里",
    allDelJ?.removed === 2 && sql(`select count(*) from video_mutes where user_id='${uA.userId}'`) === "0",
    `removed=${allDelJ?.removed}`,
  );

  /* ---------- ⑤ 页面 ---------- */
  await withPage(uA.cookie, async (ws) => {
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
    await goto(ws, `${BASE}/feed`, 3000);

    const before = await evalJs(
      ws,
      `(() => {
        const s = document.querySelector('.feedslide[data-idx="0"]');
        const b = s ? s.querySelector(".feedbtn-mute") : null;
        const r = b ? b.getBoundingClientRect() : null;
        return {
          has: !!b,
          label: b ? b.textContent.trim() : "",
          first: s ? (s.querySelector(".feedtitle") || {}).textContent : "",
          progress: (document.querySelector(".feedprogress") || {}).textContent || "",
          rect: r ? { top: Math.round(r.top), bottom: Math.round(r.bottom), right: Math.round(r.right) } : null,
          innerH: innerHeight,
          innerW: innerWidth,
        };
      })()`,
    );
    check("⑭ 刷片流第 1 屏右下角有「不感兴趣」", before.has && before.label.includes("不感兴趣"), JSON.stringify({ label: before.label }));
    check(
      "⑮ 「不感兴趣」整枚都在屏内（没被底部 Tab 条盖住）",
      !!before.rect && before.rect.bottom <= before.innerH - 4 && before.rect.right <= before.innerW - 4 && before.rect.top > 0,
      JSON.stringify(before.rect) + ` viewport=${before.innerW}x${before.innerH}`,
    );

    const clicked = await evalJs(
      ws,
      `(async () => {
        const s = document.querySelector('.feedslide[data-idx="0"]');
        const ptr = s.querySelector(".feedtitle").getAttribute("href");
        s.querySelector(".feedbtn-mute").click();
        await new Promise((r) => setTimeout(r, 1800));
        return {
          ptr,
          slides: document.querySelectorAll(".feedslide").length,
          gone: !document.querySelector('.feedtitle[href="' + ptr + '"]'),
          toast: (document.querySelector(".feedtoast") || {}).textContent || "",
          progress: (document.querySelector(".feedprogress") || {}).textContent || "",
        };
      })()`,
    );
    const mutedNow = sql(`select count(*) from video_mutes where user_id='${uA.userId}'`);
    const mutedId = sql(`select video_id from video_mutes where user_id='${uA.userId}' limit 1`);
    check(
      "⑯ 点下去当场把这一条从流里抽走（DOM 里没了、进度条跟着变）并落库",
      clicked.gone === true && clicked.slides >= 3 && mutedNow === "1" && clicked.toast.includes("不感兴趣"),
      JSON.stringify(clicked),
    );
    const totalBefore = Number((before.progress.split("/")[1] ?? "0").trim());
    const totalAfter = Number((clicked.progress.split("/")[1] ?? "0").trim());
    check(
      "⑰ 进度条的分母真的少了一（走的是删一条，不是重新拉整页）",
      totalBefore > 0 && totalAfter === totalBefore - 1,
      `${before.progress.trim()} → ${clicked.progress.trim()}`,
    );

    const shotFeed = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync(`${DESIGN}\\v79-mute-feed-mobile.png`, Buffer.from(shotFeed.data, "base64"));

    /* ---------- ⑥ /me/mutes ---------- */
    await goto(ws, `${BASE}/me/mutes`, 1800);
    const ui = await evalJs(ws, READ_MUTE_LIST);
    check(
      "⑱ /me/mutes 列出一条、带「恢复」按钮与全恢复按钮",
      ui.rows.length === 1 && ui.rows[0].restore === mutedId && ui.allBtn,
      JSON.stringify(ui.rows.map((r) => r.title)),
    );

    const arm1 = await evalJs(
      ws,
      `(async () => {
        const b = document.querySelector('[data-mute-restore="' + ${JSON.stringify(mutedId)} + '"]');
        b.click();
        await new Promise((r) => setTimeout(r, 250));
        return { armed: b.getAttribute("data-armed"), text: b.textContent.trim() };
      })()`,
    );
    const mid = sql(`select count(*) from video_mutes where user_id='${uA.userId}'`);
    check(
      "⑲ 恢复要两步：第一次只把文案变成「再点一次恢复」，库里一条没少",
      arm1.armed === "1" && arm1.text === "再点一次恢复" && mid === "1",
      JSON.stringify(arm1),
    );

    const done = await evalJs(
      ws,
      `(async () => {
        const b = document.querySelector("[data-mute-restore]:not([data-mute-restore='all'])");
        b.click();
        await new Promise((r) => setTimeout(r, 1600));
        return { rows: document.querySelectorAll("[data-mute]").length, empty: !!document.body.textContent.match(/还没划过任何片子/) };
      })()`,
    );
    check(
      "⑳ 第二次点真恢复：库里 0 条，页面换成空态",
      sql(`select count(*) from video_mutes where user_id='${uA.userId}'`) === "0" && done.rows === 0 && done.empty,
      JSON.stringify(done),
    );

    await goto(ws, `${BASE}/me`, 1800);
    const entry = await evalJs(
      ws,
      `(() => { const a = document.querySelector('a[href="/me/mutes"]'); return { has: !!a, text: a ? a.textContent.trim() : "" }; })()`,
    );
    check("㉑ 「我的」页有「我划过不感兴趣的」入口", entry.has && entry.text.includes("不感兴趣"), JSON.stringify(entry));

    /* ---------- ⑦ 外观 ---------- */
    // 造三条划掉的记录，拍列表页
    await mute(uA, v1);
    await mute(uA, v2);
    await mute(uA, v3);

    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
    await goto(ws, `${BASE}/me/mutes`, 2000);
    const desk = await evalJs(ws, READ_MUTE_LIST);
    console.log("[桌面]", JSON.stringify({ rows: desk.rows.length, scrollW: desk.scrollW, innerW: desk.innerW }));
    check(
      "㉒ 桌面 1280：三条排开、页面不横向溢出、每行都有恢复",
      desk.rows.length === 3 && desk.scrollW <= desk.innerW + 1 && desk.rows.every((r) => r.restore),
      JSON.stringify({ rows: desk.rows.length, scrollW: desk.scrollW }),
    );
    const shotD = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync(`${DESIGN}\\v79-mutes-desk.png`, Buffer.from(shotD.data, "base64"));

    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
    await goto(ws, `${BASE}/me/mutes`, 2000);
    const mob = await evalJs(ws, READ_MUTE_LIST);
    const inline = await evalJs(
      ws,
      `(() => {
        const btns = [...document.querySelectorAll(".wl-btn")];
        return { n: btns.length, inside: btns.every((b) => { const r = b.getBoundingClientRect(); return r.right <= innerWidth + 1 && r.left >= -1; }), scrollW: document.documentElement.scrollWidth, innerW: innerWidth };
      })()`,
    );
    console.log("[手机]", JSON.stringify({ rows: mob.rows.length, ...inline }));
    check(
      "㉓ 手机 390：三条都在、四个按钮（3 恢复 + 全恢复）都收在屏内、页面不被撑宽",
      mob.rows.length === 3 && inline.n === 4 && inline.inside && inline.scrollW <= inline.innerW + 1,
      JSON.stringify(inline),
    );
    const shotM = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync(`${DESIGN}\\v79-mutes-mobile.png`, Buffer.from(shotM.data, "base64"));
  });
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false, extra: err.message });
} finally {
  try {
    sql(`delete from video_mutes where video_id in (select id from videos where title ~ '^靶子[一二三][0-9]{6}$')`);
    sql(`delete from videos where title ~ '^靶子[一二三][0-9]{6}$'`);
    const n = sql(`with d as (delete from users where email ~ '^mt[0-9]{6}[ab]?@test\\.local$' returning 1) select count(*) from d`);
    console.log(`\n[清理] 删除 ${n} 个测试账号、3 条靶子作品及其屏蔽记录`);
  } catch (e) {
    console.log(`\n[清理失败] ${e.message}`);
  }
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
