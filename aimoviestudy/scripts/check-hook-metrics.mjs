import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

/**
 * v93 验收：学习钩子卡的埋点 + 看板「钩子卡点击率」。
 *
 * 分三层，各管一段：
 *  ① 接口层：白名单认这两个事件名、匿名也能记、脏名字进不来；
 *  ② 前端层（真浏览器）：卡一半进视口才记曝光、同一张卡一屏只记一次、点击记一条且不拦导航；
 *  ③ 看板层：管理员能看到新一组卡、数值 = 库里现算出来的比率（不硬编码）、非管理员打不开。
 *
 * 为什么要注入 vid：曝光是匿名的，库里只认 `meta.vid`（localStorage 里的浏览器 id）。
 * 不先把它钉成固定值，就没法分辨「这一条是不是我这次打开页面记的」。
 */

const BASE = "http://127.0.0.1:3000";
const PASS = "pass12345";
const PSQL = "D:\\WORK\\doubaorj\\pgsql\\bin\\psql.exe";
const CHROME = "C:\\Users\\Administrator\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe";
const DB = "daoyan_dev";
const TMP = "D:\\WORK\\doubaorj\\tmp";
const DESIGN = "D:\\WORK\\doubaosoft\\aimoviestudy\\design";
const PROFILE = `${TMP}\\cdp-profile-hookmetrics`;
const PORT = 9414;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok, extra });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`);
}

const sqlFile = `${TMP}\\hk93-sql.sql`;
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

const TAG = String(Date.now()).slice(-6);
/** 注入到浏览器里的匿名 id：长度 > 8，track.ts 才认 */
const VID = `hk93vid${TAG}`;

async function register(prefix, nickname) {
  const email = `hk93${TAG}${prefix}@test.local`;
  const res = await fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASS, nickname }),
  });
  if (!res.ok) throw new Error(`注册失败 ${res.status} ${await res.text()}`);
  return { email, cookie: cookieOf(res), userId: sql(`select id from users where email='${email}'`) };
}

async function postEvents(cookie, events) {
  const res = await fetch(`${BASE}/api/events`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: JSON.stringify({ events }),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {}
  return { status: res.status, json };
}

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

/** 开一个页面：优先注入 vid，再导航 */
async function withPage({ cookie, vid, url, width = 1280, height = 1000, fn }) {
  mkdirSync(PROFILE, { recursive: true });
  const child = spawn(CHROME, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, "about:blank",
  ], { stdio: "ignore" });
  try {
    for (let i = 0; i < 40; i += 1) {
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
    await send(ws, "Network.enable");
    if (vid) {
      await send(ws, "Page.addScriptToEvaluateOnNewDocument", {
        source: `try { localStorage.setItem('qj_vid', '${vid}'); } catch (e) {}`,
      });
    }
    if (cookie) {
      const [cname, ...crest] = cookie.split("=");
      await send(ws, "Network.setCookie", { name: cname, value: crest.join("="), domain: "127.0.0.1", path: "/" });
    }
    await send(ws, "Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
    await send(ws, "Page.navigate", { url });
    await sleep(2800);
    return await fn(ws);
  } finally {
    try { child.kill(); } catch {}
  }
}

const impOf = (kind) =>
  Number(
    sql(
      `select count(*) from events where name='hook_impression' and meta->>'vid'='${VID}'${
        kind ? ` and meta->>'kind'='${kind}'` : ""
      }`,
    ) || "0",
  );
const clickOf = () =>
  Number(sql(`select count(*) from events where name='hook_click' and meta->>'vid'='${VID}'`).trim() || "0");

/** 库里现算某一型的「点击 ÷ 被看到」，返回百分比字符串（跟看板同一个口径、同一个窗口） */
function ctrFromDb(kind) {
  const row = sql(
    `select
       count(*) filter (where name='hook_impression')::int || '|' ||
       count(*) filter (where name='hook_click')::int
     from events
     where name in ('hook_impression','hook_click')
       and created_at >= now() - interval '7 days'
       and coalesce(meta->>'kind','')='${kind}'`,
  );
  const [imp, clk] = row.split("|").map((n) => Number(n || "0"));
  if (!imp) return { imp, clk, text: "--" };
  return { imp, clk, text: `${Math.round((clk / imp) * 1000) / 10}%` };
}

/** 从看板 HTML 里取某张卡的数值（`<b>` 里那个） */
function cardValue(html, key) {
  const m = html.match(new RegExp(`data-metric="${key}"[\\s\\S]{0,600}?<b>([^<]*)</b>`));
  return m ? m[1] : null;
}

try {
  /* ---------- ① 接口层：白名单 ---------- */
  const anonImp = await postEvents(null, [
    { name: "hook_impression", targetType: "feed_hook", targetId: "learn:L1-1", meta: { kind: "learn", code: "L1-1", vid: VID, bad: [1, 2], obj: { a: 1 } } },
  ]);
  check("① 匿名就能记曝光（分母不该只算登录用户）", anonImp.status === 200, `status=${anonImp.status} ${JSON.stringify(anonImp.json)}`);
  check("② 曝光真落库、kind 与 targetId 都对", impOf("learn") === 1 && sql(`select target_id from events where name='hook_impression' and meta->>'vid'='${VID}'`) === "learn:L1-1", `imp=${impOf("learn")}`);

  const anonClick = await postEvents(null, [
    { name: "hook_click", targetType: "feed_hook", targetId: "topic:TOPIC", meta: { kind: "topic", code: "TOPIC", vid: VID } },
  ]);
  check("③ 点击也认、匿名同样能记", anonClick.status === 200 && clickOf() === 1, `status=${anonClick.status} click=${clickOf()}`);

  const bogus = await postEvents(null, [{ name: "hook_bogus", meta: { vid: VID } }]);
  check(
    "④ 脏事件名进不来（白名单挡住，库里查不到）",
    sql(`select count(*) from events where name='hook_bogus'`) === "0",
    `status=${bogus.status} ${JSON.stringify(bogus.json)}`,
  );
  check("⑤ meta 只留扁平标量（数组/对象被丢掉，不会把整段 JSON 写进库）", (() => {
    const arr = sql(`select count(*) from events where name='hook_impression' and meta ? 'bad'`);
    const obj = sql(`select count(*) from events where name='hook_impression' and meta ? 'obj'`);
    return arr === "0" && obj === "0";
  })(), "");

  /* ---------- ② 前端层：真浏览器里的曝光与点击 ---------- */
  // 先把上一段用 SQL 造的两条清掉，免得和「这次打开页面记了几条」混在一起
  sql(`delete from events where meta->>'vid'='${VID}'`);

  await withPage({
    vid: VID,
    url: `${BASE}/following?tab=recommend`,
    fn: async (ws) => {
      const first = await evalJs(ws, `(() => {
        const hooks = [...document.querySelectorAll('.hook')];
        return { n: hooks.length, codes: hooks.map((h) => h.dataset.hook) };
      })()`);
      check("⑥ 推荐流里确实有钩子卡（拿不到卡就没法验证埋点）", first.n >= 2, `hooks=${first.n} ${first.codes.slice(0, 3).join(" ")}`);

      // 第 1 张卡滚进视口中间：一半以上可见 → 记一次曝光
      await evalJs(ws, `(() => {
        const a = document.querySelectorAll('.hook')[0];
        a && a.scrollIntoView({ block: 'center', behavior: 'instant' });
        return true;
      })()`);
      await sleep(1400);
      check("⑦ 卡进视口才记曝光（不是页面一打开就把分母全灌上）", impOf("") === 1, `imp=${impOf("")}`);
      check("⑧ 记的是这一张卡：kind=learn、code 与卡一致", impOf("learn") === 1 && sql(`select target_id from events where name='hook_impression' and meta->>'vid'='${VID}'`) === first.codes[0], `${first.codes[0]}`);
      check("⑨ target_type 标成 feed_hook（看板按类型筛得出来）", sql(`select target_type from events where name='hook_impression' and meta->>'vid'='${VID}'`) === "feed_hook", "");

      // 滚走再滚回来：同一张卡只记一次
      await evalJs(ws, `window.scrollTo({ top: 0, behavior: 'instant' })`);
      await sleep(700);
      await evalJs(ws, `(() => {
        const a = document.querySelectorAll('.hook')[0];
        a && a.scrollIntoView({ block: 'center', behavior: 'instant' });
        return true;
      })()`);
      await sleep(1200);
      check("⑩ 同一张卡反复进出视口只记一次（一屏一次，不刷分母）", impOf("") === 1, `imp=${impOf("")}`);

      // 滚到第 2 张（命题卡）→ 记它的曝光
      await evalJs(ws, `(() => {
        const a = document.querySelectorAll('.hook')[1];
        a && a.scrollIntoView({ block: 'center', behavior: 'instant' });
        return true;
      })()`);
      await sleep(1400);
      check("⑪ 第 2 张（命题卡）进视口也记，且 kind=topic", impOf("topic") === 1 && impOf("") === 2, `imp=${impOf("")} topic=${impOf("topic")}`);

      check("⑫ 两型的 code 分开记（learn:L1-x / topic:TOPIC）", (() => {
        const codes = sql(`select string_agg(target_id, ',') from events where name='hook_impression' and meta->>'vid'='${VID}'`).split(",");
        return codes.every((c) => /^(learn:l\d-\d+|topic:TOPIC)$/i.test(c));
      })(), "");

      // 点第一张卡：记点击 + 真的跳走（埋点不该拦导航）
      const jumped = await evalJs(ws, `(async () => {
        const a = document.querySelectorAll('.hook')[0];
        if (!a) return { ok: false };
        const want = a.getAttribute('href');
        a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
        await new Promise((r) => setTimeout(r, 1800));
        return { ok: true, want, got: location.pathname + location.search };
      })()`);
      await sleep(900);
      check("⑬ 点卡记一条点击", clickOf() === 1, `click=${clickOf()}`);
      check(
        "⑭ 点击的 target 与卡一致、meta.kind 跟着走",
        sql(`select target_id || '|' || coalesce(meta->>'kind','') from events where name='hook_click' and meta->>'vid'='${VID}'`) === `${first.codes[0]}|learn`,
        `${first.codes[0]}|learn`,
      );
      check("⑮ 埋点没拦导航：点完真进了那张卡（不是点了没反应）", jumped.ok && jumped.want === jumped.got, `${jumped.want} → ${jumped.got}`);
    },
  });

  /* ---------- ③ 看板层：数值必须是库里现算的 ---------- */
  const admin = await register("a", `看板${TAG}`);
  sql(`update users set role='admin' where id='${admin.userId}'`);
  const plain = await register("v", `普通${TAG}`);

  const adminHtml = await (await fetch(`${BASE}/admin`, { headers: { cookie: admin.cookie } })).text();
  check("⑯ 管理员能打开 /admin", adminHtml.includes("数据看板"), `len=${adminHtml.length}`);
  check("⑰ 看板多了一组「学习钩子卡（动态流）」", adminHtml.includes("学习钩子卡（动态流）"), "");
  check("⑱ 三张卡都在（合计 / 知识卡 / 命题卡）", ["hook-ctr", "hook-learn", "hook-topic"].every((k) => adminHtml.includes(`data-metric="${k}"`)), "");

  const learn = ctrFromDb("learn");
  const topic = ctrFromDb("topic");
  check(
    "⑲ 知识卡数值 = 库里现算的 点击÷被看到（不硬编码）",
    cardValue(adminHtml, "hook-learn") === learn.text,
    `页面=${cardValue(adminHtml, "hook-learn")} 库=${learn.clk}/${learn.imp}=${learn.text}`,
  );
  check(
    "⑳ 命题卡数值也对得上",
    cardValue(adminHtml, "hook-topic") === topic.text,
    `页面=${cardValue(adminHtml, "hook-topic")} 库=${topic.clk}/${topic.imp}=${topic.text}`,
  );
  const sumImp = learn.imp + topic.imp;
  const sumClk = learn.clk + topic.clk;
  const sumText = sumImp ? `${Math.round((sumClk / sumImp) * 1000) / 10}%` : "--";
  check(
    "㉑ 合计那张 = 两型相加（不是各自平均）",
    cardValue(adminHtml, "hook-ctr") === sumText,
    `页面=${cardValue(adminHtml, "hook-ctr")} 应为 ${sumClk}/${sumImp}=${sumText}`,
  );
  check(
    "㉒ 卡片上写清了分母口径（一半进视口才算看到、一屏一次）",
    adminHtml.includes("一半进视口才算看到") || adminHtml.includes("卡片一半进视口才算看到"),
    "",
  );
  check("㉓ 没有「未标型」的多余行（钩子卡一定带 kind，不该出现兜底行）", !adminHtml.includes("未标型"), "");

  const plainRes = await fetch(`${BASE}/admin`, { headers: { cookie: plain.cookie } });
  const plainHtml = await plainRes.text();
  check("㉔ 非管理员打不开 /admin（404，不泄露看板）", !plainHtml.includes("数据看板"), `status=${plainRes.status}`);

  // 手机 390：新一组卡不把看板撑横
  await withPage({
    cookie: admin.cookie,
    url: `${BASE}/admin`,
    width: 390,
    height: 844,
    fn: async (ws) => {
      const m = await evalJs(ws, `(() => {
        const cards = [...document.querySelectorAll('[data-metric^="hook-"]')];
        return {
          n: cards.length,
          labels: cards.map((c) => (c.querySelector('.db-label') || {}).textContent || ''),
          vals: cards.map((c) => (c.querySelector('.db-vals b') || {}).textContent || ''),
          scrollW: document.documentElement.scrollWidth,
          innerW: innerWidth,
        };
      })()`);
      check("㉕ 手机 390 上三张卡都在、竖排不横溢", m.n === 3 && m.scrollW <= m.innerW + 1, `${m.n} 张 ${m.scrollW}/${m.innerW}`);
      check(
        "㉖ 手机上三张卡的数值与桌面一致（同一份数据，不另算一套）",
        m.vals[0] === sumText && m.vals[1] === learn.text && m.vals[2] === topic.text,
        `${m.vals.join(" / ")} 应为 ${sumText} / ${learn.text} / ${topic.text}`,
      );
      const shot = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
      writeFileSync(`${DESIGN}\\v93-hook-metrics-mobile.png`, Buffer.from(shot.data, "base64"));
    },
  });

  // 桌面截图（同一页，1280）
  await withPage({
    cookie: admin.cookie,
    url: `${BASE}/admin`,
    width: 1280,
    height: 1200,
    fn: async (ws) => {
      const shot = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
      writeFileSync(`${DESIGN}\\v93-hook-metrics.png`, Buffer.from(shot.data, "base64"));
    },
  });
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false, extra: err.message });
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
