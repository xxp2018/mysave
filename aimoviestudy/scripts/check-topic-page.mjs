/**
 * 专题页同题墙翻页 + 记住排序验收（v77）。
 *
 * 断三层：
 * ① 一页 24 条不再硬截断：第 2 页拿得到第 25–30 条，两页不重复，末页没有「看更早的」；
 * ② 翻页与筛选不互相踩：`sort=comments&page=2` 仍是评论序的后半段，页码越界给一句人话 + 回第 1 页；
 * ③ 记住排序：URL 没写 sort 时沿用上次选的（从「专题目录」点进来不该每次都先看「最新提交」），
 *    写了就听 URL 的；桌面与手机都不横向溢出。
 *
 * 用法：node scripts\check-topic-page.mjs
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
const PROFILE = `${TMP}\\cdp-profile-topicpage`;
const PORT = 9362;
const DESIGN = "D:\\WORK\\doubaosoft\\aimoviestudy\\design";
const N = 30;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok, extra });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`);
}

/** psql -c 在 GBK 下带中文会报 invalid byte sequence，统一走 UTF-8 临时文件 */
let sqlFile = `${TMP}\\tfv77-sql.sql`;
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
  const email = `tf${tag}@test.local`;
  const res = await fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASS, nickname }),
  });
  if (!res.ok) throw new Error(`注册失败 ${res.status} ${await res.text()}`);
  return { email, cookie: cookieOf(res), userId: sql(`select id from users where email='${email}'`) };
}

async function makeTopic(admin, title, brief) {
  const res = await fetch(`${BASE}/api/admin/topics`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: admin.cookie },
    body: JSON.stringify({ title, brief }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.id) throw new Error(`建专题失败 ${res.status} ${JSON.stringify(json)}`);
  return json.id;
}

async function makePost(user, title, topicId) {
  const res = await fetch(`${BASE}/api/posts`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: user.cookie },
    body: JSON.stringify({
      kind: "text",
      title,
      bodyText: `翻页用的靶子作品，${title}。\n\n正文凑够四十个字下限，剩下的随便写写，别当正经片子看。`,
      visibility: "public",
    }),
  });
  const json = await res.json();
  if (!res.ok || !json.videoId) throw new Error(`造作品失败 ${res.status} ${JSON.stringify(json)}`);
  sql(`update videos set topic_id='${topicId}' where id='${json.videoId}'`);
  return json.videoId;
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

const tag = String(Date.now()).slice(-6);
let topicId = null;

/** 读一面墙：作品顺序、标题行、翻页条、chip 选中态 */
async function readWall(ws, query) {
  return evalJs(
    ws,
    `(async () => {
      const r = await fetch("${BASE}/topic?${query}");
      const raw = await r.text();
      const t = raw.replace(/<!--.*?-->/g, "");
      const ids = [...new Set([...t.matchAll(/\\/watch\\/([0-9a-f-]{36})/g)].map((m) => m[1]))];
      const pager = (/<nav[^>]*data-pager[^>]*>([\\s\\S]*?)<\\/nav>/.exec(t) || [])[1];
      const link = (attr) => {
        const inPager = (new RegExp('<' + 'a[^>]*' + attr + '[^>]*>').exec(pager || "") || [])[0];
        // 空页时整条 pager 不渲染，「回到第 1 页」在空态卡片里，得从全文找
        return inPager || (new RegExp('<' + 'a[^>]*' + attr + '[^>]*>').exec(t) || [])[0] || "";
      };
      const href = (s) => (/href="([^"]*)"/.exec(s) || [])[1] || "";
      return {
        status: r.status,
        ids,
        sub: (/data-wall-sub[^>]*>([\\s\\S]*?)<\\/span>/.exec(t) || [])[1] || "",
        hasPager: !!pager,
        nextHref: href(link("data-next")),
        prevHref: href(link("data-prev")),
        firstHref: href(link("data-first")),
        empty: /第 \\d+ 页没有作品了/.test(t),
        chips: [...t.matchAll(/<a[^>]*data-chip="([^"]+)"[^>]*>/g)].map((m) => ({
          key: /data-chip="([^"]+)"/.exec(m[0])[1],
          on: /data-on="1"/.test(m[0]),
        })),
      };
    })()`,
  );
}

try {
  const uA = await register(tag, `翻${tag.slice(-3)}`);
  const admin = await register(`${tag}d`, `管${tag.slice(-3)}`);
  sql(`update users set role='admin' where id='${admin.userId}'`);

  topicId = await makeTopic(admin, `翻页${tag}`, "验同题墙翻页这一期");
  const ids = [];
  for (let i = 0; i < N; i++) ids.push(await makePost(uA, `片${String(i + 1).padStart(2, "0")}${tag}`, topicId));
  // 发布时间拉开：ids[0] 最新，越往后越旧，翻页顺序才是确定的
  ids.forEach((id, i) => sql(`update videos set published_at = now() - interval '${i} minute' where id='${id}'`));
  check(`① 造了 ${N} 条同题作品（超过一页的 24 条）`, sql(`select count(*) from videos where topic_id='${topicId}'`) === String(N));
  // 让「最多互评」有一个明确的头名：最后一条给 99 评
  sql(`update videos set comment_count=99 where id='${ids[N - 1]}'`);

  await withPage(async (ws) => {
    await send(ws, "Page.navigate", { url: `${BASE}/topic` });
    await sleep(1500);
    await evalJs(ws, `localStorage.removeItem("jq.topic.sort")`);

    /* ---------- ① 第一页 / 第二页 ---------- */
    const p1 = await readWall(ws, `t=${topicId}`);
    check(
      "② 第 1 页正好 24 条，标题行不写页码，墙底给出「看更早的 24 条」并指向 page=2",
      p1.ids.length === 24 &&
        !/第 \d+ 页/.test(p1.sub) &&
        p1.hasPager &&
        p1.nextHref.includes("page=2") &&
        p1.nextHref.includes(`t=${topicId}`) &&
        p1.prevHref === "",
      `${p1.ids.length} 条 / next=${p1.nextHref}`,
    );
    check("③ 第 1 页就是最新的 24 条（ids[0] 在头、ids[23] 收尾）", p1.ids.join(",") === ids.slice(0, 24).join(","));

    const p2 = await readWall(ws, `t=${topicId}&page=2`);
    check(
      "④ 第 2 页拿到剩下的 6 条，标题行写「第 2 页」，有上一页与回到最新",
      p2.ids.length === 6 &&
        p2.ids.join(",") === ids.slice(24).join(",") &&
        /第 2 页/.test(p2.sub) &&
        p2.prevHref.includes(`t=${topicId}`) &&
        !/page=/.test(p2.prevHref) &&
        p2.firstHref.includes(`t=${topicId}`) &&
        p2.nextHref === "",
      `${p2.ids.length} 条 / prev=${p2.prevHref}`,
    );
    check(
      "⑤ 两页没有重复（不会第 2 页又把头几条端上来）",
      p1.ids.filter((id) => p2.ids.includes(id)).length === 0,
    );

    /* ---------- ② 翻页 × 筛选 ---------- */
    const c1 = await readWall(ws, `t=${topicId}&sort=comments`);
    const c2 = await readWall(ws, `t=${topicId}&sort=comments&page=2`);
    check(
      "⑥ 翻页与「最多互评」叠加：99 评那条仍在第 1 页第一，第 2 页是评论序的后半段（不重复）",
      c1.ids[0] === ids[N - 1] &&
        c2.ids.length === 6 &&
        !c2.ids.includes(ids[N - 1]) &&
        c1.ids.filter((id) => c2.ids.includes(id)).length === 0 &&
        c2.chips.find((c) => c.key === "comments")?.on === true,
      `p2=${c2.ids.length} 条`,
    );

    const over = await readWall(ws, `t=${topicId}&page=9`);
    check(
      "⑦ 页码越界不崩：页面上给一句人话（第 9 页没有作品了）和一个回第 1 页的按钮",
      over.status === 200 && over.empty && over.firstHref.includes(`t=${topicId}`) && !/page=/.test(over.firstHref),
      `status=${over.status} empty=${over.empty}`,
    );

    /* ---------- ③ 记住排序 ---------- */
    await send(ws, "Page.navigate", { url: `${BASE}/topic?t=${topicId}&sort=comments` });
    await sleep(1600);
    const stored = await evalJs(ws, `localStorage.getItem("jq.topic.sort")`);
    await send(ws, "Page.navigate", { url: `${BASE}/topic?t=${topicId}` });
    await sleep(2600); // 客户端补参数后服务端再取一次 RSC
    const remembered = await evalJs(
      ws,
      `(() => ({ search: location.search, on: [...document.querySelectorAll(".filter a.fchip")].find((c) => c.getAttribute("data-on") === "1")?.textContent?.trim() || "" }))()`,
    );
    check(
      "⑧ 看过「最多互评」之后，从专题目录点进来（URL 没写 sort）会自动沿用上次的排序",
      stored === "comments" && remembered.search.includes("sort=comments") && remembered.on === "最多互评",
      JSON.stringify(remembered),
    );

    await send(ws, "Page.navigate", { url: `${BASE}/topic?t=${topicId}&sort=boost` });
    await sleep(2200);
    const explicit = await evalJs(
      ws,
      `(() => ({ search: location.search, on: [...document.querySelectorAll(".filter a.fchip")].find((c) => c.getAttribute("data-on") === "1")?.textContent?.trim() || "" }))()`,
    );
    check(
      "⑨ 地址栏写明了 sort 就听地址栏的（没被记忆覆盖成 comments）",
      explicit.search.includes("sort=boost") && explicit.on === "推荐位",
      JSON.stringify(explicit),
    );

    /* ---------- ④ 外观 ---------- */
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
    await send(ws, "Page.navigate", { url: `${BASE}/topic?t=${topicId}&sort=comments&page=2` });
    await sleep(2000);
    await evalJs(ws, `document.querySelector("[data-pager]")?.scrollIntoView({ block: "center" })`);
    await sleep(400);
    const desk = await evalJs(
      ws,
      `(() => {
        const p = document.querySelector("[data-pager]");
        const btns = [...p.querySelectorAll("a,span")];
        return {
          n: btns.length,
          rows: new Set(btns.map((b) => {
            const r = b.getBoundingClientRect();
            return Math.round((r.top + r.height / 2) / 8);
          })).size,
          right: Math.max(...btns.map((b) => Math.round(b.getBoundingClientRect().right))),
          innerW: innerWidth,
          scrollW: document.documentElement.scrollWidth,
          cards: document.querySelectorAll(".wall .wcard").length,
        };
      })()`,
    );
    console.log("[桌面]", JSON.stringify(desk));
    check(
      "⑩ 桌面上翻页条一行放得下（上一页 / 第 2 页 / 回到最新），6 张卡片，页面不横向溢出",
      desk.n === 3 && desk.rows === 1 && desk.right <= desk.innerW && desk.scrollW <= desk.innerW + 1 && desk.cards === 6,
      JSON.stringify(desk),
    );
    const shotD = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync(`${DESIGN}\\v77-topic-page-desk.png`, Buffer.from(shotD.data, "base64"));

    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
    await send(ws, "Page.navigate", { url: `${BASE}/topic?t=${topicId}&sort=comments&page=2` });
    await sleep(2000);
    await evalJs(ws, `document.querySelector("[data-pager]")?.scrollIntoView({ block: "center" })`);
    await sleep(400);
    const mob = await evalJs(
      ws,
      `(() => {
        const p = document.querySelector("[data-pager]");
        const btns = [...p.querySelectorAll("a,span")];
        return {
          n: btns.length,
          inside: btns.every((b) => b.getBoundingClientRect().right <= innerWidth + 1 && b.getBoundingClientRect().left >= -1),
          scrollW: document.documentElement.scrollWidth,
          innerW: innerWidth,
        };
      })()`,
    );
    console.log("[手机]", JSON.stringify(mob));
    check(
      "⑪ 手机 390 宽：翻页条每个按钮都收在屏内，页面不被撑宽",
      mob.n === 3 && mob.inside && mob.scrollW <= mob.innerW + 1,
      JSON.stringify(mob),
    );
    const shotM = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync(`${DESIGN}\\v77-topic-page-mobile.png`, Buffer.from(shotM.data, "base64"));
  });
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false, extra: err.message });
} finally {
  try {
    sql(`delete from events where meta ->> 'topic' in (select id::text from topics where brief = '验同题墙翻页这一期')`);
    sql(`delete from videos where topic_id in (select id from topics where brief = '验同题墙翻页这一期')`);
    sql(`delete from topics where brief = '验同题墙翻页这一期'`);
    const n = sql(`with d as (delete from users where email ~ '^tf[0-9]{6}d?@test\\.local$' returning 1) select count(*) from d`);
    console.log(`\n[清理] 删除 ${n} 个测试账号、本脚本造的专题及 ${N} 条作品`);
  } catch (e) {
    console.log(`\n[清理失败] ${e.message}`);
  }
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
