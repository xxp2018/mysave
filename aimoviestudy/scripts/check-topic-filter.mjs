/**
 * 专题页同题墙筛选验收（v76）：**那排 chip 从「点了没反应的 span」变成真的服务端筛选。**
 *
 * 断四层：
 * ① 全是链接 —— 四个 chip（最新提交 / 最多互评 / 推荐位 / 只看三镜以内）都是可点的 <a>，
 *    href 里带 sort= / short=1，当前生效的那个带选中态（data-on="1"）；
 * ② 排序真的换 —— 最新按发布时间、最多互评按评论数、推荐位按 boost_until，同分退到发布时间；
 * ③ 三镜以内真的筛 —— 按分镜稿段数 1–3；没填分镜稿的算不出来，宁可不显示；
 * ④ 两维能叠加、手排位压过筛选 —— 勾着「三镜以内」再换排序不清掉筛选；v75 手排的位不被排序冲掉；
 *    桌面与手机都不横向溢出。
 *
 * 用法：node scripts\check-topic-filter.mjs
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
const PROFILE = `${TMP}\\cdp-profile-topicfilter`;
const PORT = 9361;
const DESIGN = "D:\\WORK\\doubaosoft\\aimoviestudy\\design";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok, extra });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`);
}

/** 走 -f 传 UTF-8 文件：psql -c 在 GBK 控制台下带中文会报 invalid byte sequence */
let sqlFile = `${TMP}\\tfv76-sql.sql`;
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

/** 图文作品：交完即 published，不用等 worker */
async function makePost(user, title, topicId) {
  const res = await fetch(`${BASE}/api/posts`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: user.cookie },
    body: JSON.stringify({
      kind: "text",
      title,
      bodyText: `给同题墙筛选当靶子的正文，${title}。\n\n凑够四十个字下限，剩下的随便写，别当正经作品看。`,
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

/** 拉一个 URL 的 HTML，摘掉 React 插的 <!-- -->，返回「顺序里的作品 id」与 chip 状态 */
async function readWall(ws, query) {
  return evalJs(
    ws,
    `(async () => {
      const r = await fetch("${BASE}/topic?${query}");
      const raw = await r.text();
      const t = raw.replace(/<!--.*?-->/g, "");
      const ids = [...new Set([...t.matchAll(/\\/watch\\/([0-9a-f-]{36})/g)].map((m) => m[1]))];
      const chips = [...t.matchAll(/<a[^>]*data-chip="([^"]+)"[^>]*>/g)].map((m) => m[0]);
      const chips2 = chips.map((s) => ({
        key: /data-chip="([^"]+)"/.exec(s)[1],
        href: (/href="([^"]*)"/.exec(s) || [])[1] || "",
        on: /data-on="1"/.test(s),
      }));
      return { status: r.status, ids, chips: chips2, sub: (/data-wall-sub[^>]*>([\\s\\S]*?)<\\/span>/.exec(t) || [])[1] || "", rankBadge: /运营第\\s*\\d+\\s*位/.test(t) };
    })()`,
  );
}

try {
  const uA = await register(tag, `筛${tag.slice(-3)}`);
  const admin = await register(`${tag}d`, `管${tag.slice(-3)}`);
  sql(`update users set role='admin' where id='${admin.userId}'`);

  /* ---------- ① 四件不同「形状」的作品 ---------- */
  const title = `筛选${tag}`;
  topicId = await makeTopic(admin, title, "验同题墙筛选这一期");
  const p1 = await makePost(uA, `多评${tag}`, topicId);
  const p2 = await makePost(uA, `最新${tag}`, topicId);
  const p3 = await makePost(uA, `无分镜${tag}`, topicId);
  const p4 = await makePost(uA, `推荐位${tag}`, topicId);

  // 一件一件把形状拧成想要的样子：评论数、分镜稿段数、发布时间、推荐位有效期
  sql(`update videos set comment_count=3, shot_plan='[{"size":"中景"},{"size":"近景"},{"size":"特写"}]'::jsonb, published_at=now() - interval '3 day' where id='${p1}'`);
  sql(`update videos set comment_count=1, shot_plan='[{"size":"远景"},{"size":"全景"},{"size":"中景"},{"size":"近景"},{"size":"特写"}]'::jsonb, published_at=now() where id='${p2}'`);
  sql(`update videos set comment_count=0, shot_plan=null, published_at=now() - interval '1 day' where id='${p3}'`);
  sql(`update videos set comment_count=0, shot_plan='[{"size":"中景"},{"size":"近景"}]'::jsonb, published_at=now() - interval '2 day', boost_until=now() + interval '1 day' where id='${p4}'`);
  console.log(
    "[数据]",
    sql(`select string_agg(id::text || ':' || status || '/' || visibility || '/' || coalesce(topic_id::text,'-'), ' ' order by id) from videos where id in ('${p1}','${p2}','${p3}','${p4}')`),
  );
  const shapes = sql(
    `select string_agg(shape, ',') from (select comment_count::text || '/' || coalesce(jsonb_array_length(shot_plan)::text,'null') as shape from videos where id in ('${p1}','${p2}','${p3}','${p4}') order by 1) x`,
  )
    .split(",")
    .sort()
    .join(",");
  check(
    "① 造了四条形状不同的作品（3 评+3 镜 / 1 评+5 镜 / 0 评+没填分镜 / 0 评+2 镜+推荐位）",
    shapes === ["3/3", "1/5", "0/null", "0/2"].sort().join(","),
    shapes,
  );

  await withPage(async (ws) => {
    await send(ws, "Page.navigate", { url: `${BASE}/topic` });
    await sleep(1500);

    /* ---------- ② chip 是链接 ---------- */
    const base = await readWall(ws, `t=${topicId}`);
    console.log("[默认]", JSON.stringify(base));
    check(
      "② 四个 chip 都是可点的链接（href 带 sort= / short=1），默认停在「最新提交」选中态",
      base.chips.length === 4 &&
        base.chips.map((c) => c.key).join(",") === "latest,comments,boost,short" &&
        base.chips.filter((c) => c.on).length === 1 &&
        base.chips.find((c) => c.on)?.key === "latest" &&
        base.chips.every((c) => c.href.includes(`t=${topicId}`)) &&
        base.chips.find((c) => c.key === "short").href.includes("short=1"),
      JSON.stringify(base.chips),
    );
    check(
      "③ 默认「最新提交」：刚发的排最前，其余按发布时间倒序",
      base.ids.join(",") === [p2, p3, p4, p1].join(",") && /4 条作品/.test(base.sub),
      base.ids.map((x) => [p1, p2, p3, p4].indexOf(x)).join(","),
    );

    /* ---------- ③ 三种排序 ---------- */
    const byComments = await readWall(ws, `t=${topicId}&sort=comments`);
    check(
      "④ 最多互评：3 评的排第一，1 评的其次，两条 0 评的按发布时间退让",
      byComments.ids.join(",") === [p1, p2, p3, p4].join(",") &&
        byComments.chips.find((c) => c.on)?.key === "comments" &&
        /最多互评/.test(byComments.sub),
      byComments.ids.map((x) => [p1, p2, p3, p4].indexOf(x)).join(","),
    );

    const byBoost = await readWall(ws, `t=${topicId}&sort=boost`);
    check(
      "⑤ 推荐位：在推荐位上的那条排第一，其余仍按发布时间",
      byBoost.ids[0] === p4 && byBoost.ids.join(",") === [p4, p2, p3, p1].join(","),
      byBoost.ids.map((x) => [p1, p2, p3, p4].indexOf(x)).join(","),
    );

    /* ---------- ④ 三镜以内 ---------- */
    const shortOnly = await readWall(ws, `t=${topicId}&short=1`);
    check(
      "⑥ 只看三镜以内：只剩 3 镜与 2 镜那两条，5 镜和没填分镜稿的都不算（不瞎猜）",
      shortOnly.ids.length === 2 &&
        shortOnly.ids.includes(p1) &&
        shortOnly.ids.includes(p4) &&
        !shortOnly.ids.includes(p2) &&
        !shortOnly.ids.includes(p3) &&
        shortOnly.chips.find((c) => c.key === "short")?.on === true &&
        /三镜以内/.test(shortOnly.sub),
      JSON.stringify(shortOnly.ids),
    );

    /* ---------- ⑤ 叠加 ---------- */
    const both = await readWall(ws, `t=${topicId}&sort=comments&short=1`);
    check(
      "⑦ 两维能叠加：评论排序 + 三镜以内，两条都在，且切排序的链接仍带着 short=1（不留半截筛选）",
      both.ids.join(",") === [p1, p4].join(",") &&
        both.chips.find((c) => c.key === "comments").href.includes("short=1") &&
        both.chips.find((c) => c.key === "short").on,
      JSON.stringify(both.chips.map((c) => c.href)),
    );

    /* ---------- ⑥ 手排位压过排序 ---------- */
    sql(`update videos set topic_rank=1 where id='${p3}'`);
    const ranked = await readWall(ws, `t=${topicId}&sort=comments`);
    check(
      "⑧ 手排位优先于筛选：后台提到第 1 的那条，换「最多互评」也仍在第一，卡片上还挂着「运营第 N 位」",
      ranked.ids[0] === p3 && ranked.rankBadge === true,
      `${ranked.ids.map((x) => [p1, p2, p3, p4].indexOf(x)).join(",")} 徽标=${ranked.rankBadge}`,
    );
    sql(`update videos set topic_rank=null where id='${p3}'`);

    /* ---------- ⑦ 外观：桌面 / 手机各一张 ---------- */
    await send(ws, "Page.navigate", { url: `${BASE}/topic?t=${topicId}&sort=comments&short=1` });
    await sleep(2200);
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
    await send(ws, "Page.navigate", { url: `${BASE}/topic?t=${topicId}&sort=comments&short=1` });
    await sleep(1800);
    await evalJs(ws, `document.querySelector(".filter")?.scrollIntoView({ block: "center" })`);
    await sleep(400);
    const desk = await evalJs(
      ws,
      `(() => {
        const chips = [...document.querySelectorAll(".filter a.fchip")];
        return {
          n: chips.length,
          on: chips.filter((c) => c.classList.contains("on")).map((c) => c.textContent.trim()),
          tail: chips.length ? Math.round(chips[chips.length - 1].getBoundingClientRect().right) : 0,
          innerW: innerWidth,
          scrollW: document.documentElement.scrollWidth,
          rows: new Set(chips.map((c) => Math.round(c.getBoundingClientRect().top))).size,
          textDeco: chips.length ? getComputedStyle(chips[0]).textDecorationLine : "",
        };
      })()`,
    );
    console.log("[桌面]", JSON.stringify(desk));
    check(
      "⑨ 桌面上 chip 排成一行、叠加时「最多互评 + 三镜以内」两个同时高亮，链接没有下划线，页面不横向溢出",
      desk.n === 4 &&
        desk.on.join(",") === "最多互评,只看三镜以内" &&
        desk.textDeco !== "underline" &&
        desk.rows === 1 &&
        desk.scrollW <= desk.innerW + 1 &&
        desk.tail <= desk.innerW,
      JSON.stringify(desk),
    );
    const shotD = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync(`${DESIGN}\\v76-topic-filter-desk.png`, Buffer.from(shotD.data, "base64"));

    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
    await send(ws, "Page.navigate", { url: `${BASE}/topic?t=${topicId}&sort=comments&short=1` });
    await sleep(1800);
    await evalJs(ws, `document.querySelector(".filter")?.scrollIntoView({ block: "center" })`);
    await sleep(400);
    const mob = await evalJs(
      ws,
      `(() => {
        const wrap = document.querySelector(".filter");
        const chips = [...document.querySelectorAll(".filter a.fchip")];
        return {
          n: chips.length,
          wrapW: wrap ? Math.round(wrap.getBoundingClientRect().width) : 0,
          innerW: innerWidth,
          scrollW: document.documentElement.scrollWidth,
          rows: new Set(chips.map((c) => Math.round(c.getBoundingClientRect().top))).size,
        };
      })()`,
    );
    console.log("[手机]", JSON.stringify(mob));
    check(
      "⑩ 手机 390 宽：chip 收在屏内（可以折行），页面不被撑宽",
      mob.n === 4 && mob.wrapW <= mob.innerW && mob.scrollW <= mob.innerW + 1 && mob.rows <= 2,
      JSON.stringify(mob),
    );
    const shotM = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync(`${DESIGN}\\v76-topic-filter-mobile.png`, Buffer.from(shotM.data, "base64"));
  });
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false, extra: err.message });
} finally {
  try {
    // 这个脚本自己造的专题都带同一句 brief，历次跑挂了把垃圾留在「专题目录」里，顺手一并收掉
    sql(`delete from events where meta ->> 'topic' in (select id::text from topics where brief = '验同题墙筛选这一期')`);
    sql(`delete from videos where topic_id in (select id from topics where brief = '验同题墙筛选这一期')`);
    sql(`delete from topics where brief = '验同题墙筛选这一期'`);
    const n = sql(`with d as (delete from users where email ~ '^tf[0-9]{6}d?@test\\.local$' returning 1) select count(*) from d`);
    console.log(`\n[清理] 删除 ${n} 个测试账号、本脚本造的各期专题及其打点`);
  } catch (e) {
    console.log(`\n[清理失败] ${e.message}`);
  }
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
