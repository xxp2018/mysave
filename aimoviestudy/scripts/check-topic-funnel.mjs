/**
 * 「专题转化按专题拆开」验收（v65）+ 单期下钻（v66）+ 下钻里的处置（v67）+ 两步确认与移出本期（v68）
 * + 改挂到别的期（v69）+ 已下线的期也能改挂（v70）+ 一期里一次收拾几条（v71）+ 上线首日单独看（v72）+ 首日之后按天摊开（v73）：
 * **看板能回答「哪一期带得动人、是被哪条作品带进来的、这条不行就地下架、挂错了就换一期」。**
 *
 * 断三层：
 * ① 建数据 —— 后台配两期专题、甲期挂两条作品（一条被 2 人点开、一条被 1 人点开）；
 * ② 口径 —— 每期的打开 / 点开 / 互评都按人数去重，比例可复算（不是事件条数）；
 * ③ 呈现 —— 表格按期并排、按打开人数排序、未挂专题的数据不丢、桌面与手机都不溢出；
 *    v66 再加：在架作品数、点行展开这一期的作品贡献、再点收起、「未挂专题」不给展开；
 *    v67 再加：作品名指向 /watch/<id>（新标签）、下架 → 库里 private + 明细挂「已下架」+ 在架数减一、
 *    下架进 audit_logs、点「恢复」回到 public；
 *    v68 再加：下架与移出都要两步（第一下只换文案、库里不动，第二下才生效）、
 *    移出 → topic_id 置空 + 从明细消失 + 在架数减一 + 作品仍 public + audit_logs 记 topic_detach；
 *    v69 再加：attach 能把移出的作品挂回来、明细里的「改挂」下拉可换到另一期（不列自己这期），
 *    换边后甲期在架减一、乙期加一，审计记 topic_attach 且留 fromTopicId；
 *    v70 再加：候选放开到已下线的期（下拉里标「（已下线）」），改挂老期也能成，复盘不卡；
 *    v71 再加：明细上方的批量条能全选这一期的每条，一次改挂（一条请求、逐条审计）、
 *    一次移出（照样两步确认，三条一起解绑、作品仍 public），批量下架走串行 moderate；
 *    v72 再加：首日（生效日当天）与「首日之后」按人分开算，窗口盖不到首日时显示 —；
 *
 *    v73 再加：近 7 天一天一根柱子（补零、峰值上色），柱高按当天人数成比例。
 *    v74 再加：一天三根（打开 / 点开作品 / 互评），看人进来有没有往下走；手机上图例与柱子不撑破明细。
 *    v75 再加：「提到第 1」把带得动人的作品顶到专题页最前（同期其余手排位让位，不撞车），专题页跟着换位，
 *    可一键取消回到按数据排，动作写 audit_logs。
 *
 * 用法：node scripts\check-topic-funnel.mjs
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
const PROFILE = `${TMP}\\cdp-profile-topicfunnel`;
const PORT = 9360;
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
  const email = `tf${tag}@test.local`;
  const res = await fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASS, nickname }),
  });
  if (!res.ok) throw new Error(`注册失败 ${res.status} ${await res.text()}`);
  return { email, cookie: cookieOf(res), userId: sql(`select id from users where email='${email}'`) };
}

async function makeTopic(admin, title, brief, status, activeDate) {
  const res = await fetch(`${BASE}/api/admin/topics`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: admin.cookie },
    // v72：不传 activeDate 就是「常驻命题」（active_date 为空），那样没有「上线首日」可言，
    // 要验首日必须给一个生效日
    body: JSON.stringify({ title, brief, ...(status ? { status } : {}), ...(activeDate ? { activeDate } : {}) }),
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
      bodyText: `给单专题转化当靶子的正文，${title}。\n\n凑够四十个字下限，剩下的随便写，别当正经作品看。`,
      visibility: "public",
    }),
  });
  const json = await res.json();
  if (!res.ok || !json.videoId) throw new Error(`造作品失败 ${res.status} ${JSON.stringify(json)}`);
  sql(`update videos set topic_id='${topicId}' where id='${json.videoId}'`);
  return json.videoId;
}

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

async function comment(user, videoId, content) {
  const res = await fetch(`${BASE}/api/videos/${videoId}/comments`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: user.cookie },
    body: JSON.stringify({ content }),
  });
  if (!res.ok) throw new Error(`评论失败 ${res.status} ${await res.text()}`);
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

const ROWS_JS = `[...document.querySelectorAll(".db-tp tbody tr")].map((tr) => ({
  cells: [...tr.children].map((td) => td.textContent.trim()),
  topic: tr.getAttribute("data-topic") || "",
}))`;

const tag = String(Date.now()).slice(-6);
let anonX = null;
let anonY = null;
let topicIds = [];

try {
  const uA = await register(tag, `甲${tag.slice(-4)}`);
  const uB = await register(`${tag}b`, `乙${tag.slice(-4)}`);
  const uC = await register(`${tag}c`, `丙${tag.slice(-4)}`);
  const admin = await register(`${tag}d`, `管${tag.slice(-4)}`);
  sql(`update users set role='admin' where id='${admin.userId}'`);

  /* ---------- ① 数据 ---------- */
  const titleA = `甲期${tag}`;
  const titleB = `乙期${tag}`;
  const titleC = `丙期${tag}`;
  // v72：甲期给一个真实生效日（今天），才有「上线首日」可与「首日之后」分开算
  const today = sql("select current_date");
  const topicA = await makeTopic(admin, titleA, "这一期拿来验单专题转化", null, today);
  const topicB = await makeTopic(admin, titleB, "这一期只有人看，没人点开");
  // v70：一条已下线的期，用来验「改挂到老期」还能用，且下拉里要标出来
  const topicC = await makeTopic(admin, titleC, "已经下线的一期", "closed", sql("select current_date - 10"));
  topicIds = [topicA, topicB, topicC];
  check("① 后台配了两期专题（甲期 / 乙期）", !!topicA && !!topicB, `${topicA.slice(0, 6)} ${topicB.slice(0, 6)}`);

  const postA = await makePost(uA, `甲期作品${tag}`, topicA);
  const postA2 = await makePost(uB, `甲期次作${tag}`, topicA);
  const postB = await makePost(uC, `乙期作品${tag}`, topicB);
  check(
    "② 两期各挂作品（甲期两条、乙期一条，videos.topic_id 都对得上）",
    sql(`select topic_id from videos where id in ('${postA}','${postA2}') and topic_id='${topicA}' group by topic_id`) === topicA &&
      sql(`select count(*) from videos where id in ('${postA}','${postA2}')`) === "2" &&
      sql(`select topic_id from videos where id='${postB}'`) === topicB,
    "",
  );

  /* ---------- ② 口径 ---------- */
  anonX = randomUUID();
  anonY = randomUUID();
  // 甲期：3 个人打开（甲、乙、匿名 X），2 个人点开（甲、乙）——评的人必须先点开过，才能进第三步
  await fire(uA, "topic_view", { topic: topicA });
  await fire(uB, "topic_view", { topic: topicA });
  await fire(null, "topic_view", { vid: anonX, topic: topicA });
  await fire(uA, "topic_open_video", { topic: topicA, videoId: postA });
  await fire(uB, "topic_open_video", { topic: topicA, videoId: postA });
  // v66 下钻要有可比的第二条：甲期次作只有 1 个人点开，排序时该排在后面
  await fire(uA, "topic_open_video", { topic: topicA, videoId: postA2 });
  // 乙期：1 个人打开，没人点开
  await fire(uC, "topic_view", { topic: topicB });
  // 未挂专题的打开：表格不能把这些数据吞掉
  await fire(null, "topic_view", { vid: anonY });

  // 乙（打开过甲期的人）在甲期作品下评两条：人数口径只算 1 个人
  await comment(uB, postA, "第一镜的呼吸声留得好，第二个镜头切得有点早");
  await comment(uB, postA, "补一句：结尾别再加字幕，干净收更好");

  const html = (await (await fetch(`${BASE}/admin`, { headers: { cookie: admin.cookie } })).text()).replace(
    /<!--.*?-->/g,
    "",
  );
  // 行上多了 class / data-works（v66），属性顺序会变，所以不能只认 <tr data-topic="…">
  const rows = [...html.matchAll(/<tr[^>]*?\sdata-topic="([^"]*)"[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => {
    const all = [...m[2].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => c[1].replace(/<[^>]*>/g, "").trim());
    // v72：表头在「专题」后面插了一列「首日」。为了下面几十条老断言不用整体挪位，
    // 这里把它单独摘成 first，cells 仍按 v71 的 7 列口径排
    return { topic: m[1], first: all[1] ?? "", cells: [all[0], ...all.slice(2)] };
  });
  // v66 专题名前面多了个展开箭头「▸」，比较标题时要先剥掉
  for (const r of rows) if (r.cells[0]) r.cells[0] = r.cells[0].replace(/^▸\s*/, "");
  const rowA = rows.find((r) => r.topic === topicA);
  const rowB = rows.find((r) => r.topic === topicB);
  const rowUntagged = rows.find((r) => r.topic === "");
  console.log("[表格]", JSON.stringify(rows));

  check("③ 甲期行出现且标题对得上", !!rowA && rowA.cells[0] === titleA, rowA?.cells[0] ?? "缺失");
  check(
    "④ 甲期：打开 3 人 / 点开 2 人 / 互评 1 人",
    rowA?.cells[2] === "3" && rowA?.cells[3] === "2" && rowA?.cells[4] === "1",
    JSON.stringify(rowA?.cells),
  );
  check("⑤ 甲期：打开→点开 66.7%、点开→互评 50%（人数相除）", rowA?.cells[5] === "66.7%" && rowA?.cells[6] === "50%", `${rowA?.cells[5]} / ${rowA?.cells[6]}`);
  check("⑥ 乙期：打开 1 人、没人点开，比例是 0% 而不是空", rowB?.cells[2] === "1" && rowB?.cells[3] === "0" && rowB?.cells[5] === "0%", JSON.stringify(rowB?.cells));
  check("⑦ 乙期没有点开的人，「点开→互评」显示 --（无分母）", rowB?.cells[6] === "--", rowB?.cells[6] ?? "缺失");
  check(
    "⑧ 同一个人评两条也只算 1 个人（互评按人去重，不是条数）",
    sql(`select count(*) from comments where video_id='${postA}' and status='pass'`) === "2" && rowA?.cells[4] === "1",
    `评论条数=${sql(`select count(*) from comments where video_id='${postA}'`)}`,
  );
  check("⑨ 没挂专题的打开数据落在「未挂专题」行，没被吞掉", !!rowUntagged && rowUntagged.cells[0] === "未挂专题" && rowUntagged.cells[2] === "1", rowUntagged?.cells[0] ?? "缺失");
  check("⑩ 按打开人数排序：甲期（3 人）排第一", rows[0]?.topic === topicA, rows.map((r) => `${r.cells[0]}:${r.cells[2]}`).join(" / "));

  const head = [...(html.match(/<thead>[\s\S]*?<\/thead>/) ?? [""])[0].matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map((m) =>
    m[1].replace(/<[^>]*>/g, "").trim(),
  );
  check(
    "⑪ 表头 8 列：专题 / 首日 / 在架作品 / 打开 / 点开作品 / 点开后互评 / 打开 → 点开 / 点开 → 互评",
    head.join("|") === "专题|首日|在架作品|打开|点开作品|点开后互评|打开 → 点开|点开 → 互评",
    head.join("|"),
  );
  check(
    "⑭ 在架作品数：甲期 2 条、乙期 1 条、「未挂专题」不适用（--）",
    rowA?.cells[1] === "2" && rowB?.cells[1] === "1" && rowUntagged?.cells[1] === "--",
    `甲=${rowA?.cells[1]} 乙=${rowB?.cells[1]} 未挂=${rowUntagged?.cells[1]}`,
  );

  /* ---------- ③ 呈现 ---------- */
  await withPage(async (ws) => {
    await loginInPage(ws, admin);
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1200, deviceScaleFactor: 1, mobile: false });
    await send(ws, "Page.navigate", { url: `${BASE}/admin` });
    await sleep(2600);
    const d = await evalJs(ws, `(() => {
      const wrap = document.querySelector(".db-tp-wrap");
      return {
        rows: document.querySelectorAll(".db-tp tbody tr").length,
        wrapW: Math.round((wrap || {}).getBoundingClientRect?.().width ?? 0),
        scrollW: document.documentElement.scrollWidth, innerW: innerWidth,
      };
    })()`);
    console.log("[桌面 · /admin]", JSON.stringify(d));
    check("⑫ 桌面表格画出来了（≥2 行）且不横向溢出", d.rows >= 2 && d.scrollW <= d.innerW + 1, `rows=${d.rows} scrollW=${d.scrollW}`);

    /* ---------- ④ v66 下钻：点行展开这一期的作品 ---------- */
    const untaggedHasTog = await evalJs(
      ws,
      `!!document.querySelector('.db-tp tbody tr[data-topic=""] .db-tp-tog')`,
    );
    check("⑮「未挂专题」行不给展开箭头（没有专题页，展开无意义）", untaggedHasTog === false, `存在箭头=${untaggedHasTog}`);

    const clicked = await evalJs(
      ws,
      `(() => {
        const row = document.querySelector('.db-tp tbody tr[data-topic="${topicA}"]');
        const tog = row && row.querySelector('.db-tp-tog');
        if (!tog) return false;
        tog.click();
        return true;
      })()`,
    );
    await sleep(400);
    const detail = await evalJs(
      ws,
      `(() => {
        const rows = [...document.querySelectorAll(".db-tp tbody tr.db-tp-detail")];
        const items = [...document.querySelectorAll(".db-tp-works li")].map((li) => ({
          work: li.getAttribute("data-work") || "",
          text: li.textContent.trim(),
        }));
        return {
          rows: rows.length,
          items,
          expanded: document.querySelector('.db-tp tbody tr[data-topic="${topicA}"] .db-tp-tog')?.getAttribute("aria-expanded"),
        };
      })()`,
    );
    console.log("[下钻]", JSON.stringify(detail));
    check("⑯ 点甲期行展开出一条作品明细（只在那一行下面出，不重复）", clicked === true && detail.rows === 1, `rows=${detail.rows} aria=${detail.expanded}`);
    check("⑰ 明细列这期两条作品，点开人多的排前面", detail.items.length === 2 && detail.items[0].work === postA, detail.items.map((i) => i.text).join(" | "));
    check(
      "⑱ 每条作品都按人去重报「点开 N 人 · 互评 M 人」",
      detail.items[0]?.text.includes("点开 2 人 · 互评 1 人") && detail.items[1]?.text.includes("点开 1 人 · 互评 0 人"),
      detail.items.map((i) => i.text.split(" ").slice(-5).join(" ")).join(" | "),
    );

    // 再点一次要收起来：展开是临时视图，不该在页面上留一堆明细
    await evalJs(ws, `document.querySelector('.db-tp tbody tr[data-topic="${topicA}"] .db-tp-tog').click(); true`);
    await sleep(300);
    const collapsed = await evalJs(ws, `document.querySelectorAll(".db-tp tbody tr.db-tp-detail").length`);
    check("⑲ 再点一次收起，明细行消失（aria-expanded 回到 false）", collapsed === 0, `明细行=${collapsed}`);

    /* ---------- ⑤ v67 处置：作品名可点去看片，旁边能下架 / 恢复 ---------- */
    await evalJs(ws, `document.querySelector('.db-tp tbody tr[data-topic="${topicA}"] .db-tp-tog').click(); true`);
    await sleep(400);
    const link = await evalJs(
      ws,
      `(() => {
        const a = document.querySelector('li[data-work="${postA}"] .db-tp-wt');
        if (!a) return null;
        return { href: a.getAttribute("href"), target: a.getAttribute("target"), rel: a.getAttribute("rel") };
      })()`,
    );
    check(
      "㉑ 作品名是去作品页的链接，新标签打开（后台不跳走）",
      link?.href === `/watch/${postA}` && link?.target === "_blank",
      JSON.stringify(link),
    );

    // v68 两步确认：第一下只把按钮换成「确认下架」，库里一点不动
    await evalJs(ws, `document.querySelector('li[data-work="${postA}"] .db-tp-act').click(); true`);
    await sleep(350);
    const step1 = await evalJs(
      ws,
      `(() => {
        const li = document.querySelector('li[data-work="${postA}"]');
        const btn = li ? [...li.querySelectorAll(".db-tp-act")][0] : null;
        return { text: btn?.textContent.trim(), ask: btn?.classList.contains("ask") };
      })()`,
    );
    console.log("[确认一步]", JSON.stringify(step1));
    const visAfterStep1 = sql(`select visibility from videos where id='${postA}'`);
    check(
      "㉕ 第一次点「下架」只换成确认文案，库里还是 public（防误点）",
      step1.text === "确认下架" && step1.ask === true && visAfterStep1 === "public",
      `按钮=${step1.text} vis=${visAfterStep1}`,
    );

    // 第二下才真下架：写库 + 审计 + 页面当场刷新（在架作品数掉一个、明细挂「已下架」）
    await evalJs(ws, `document.querySelector('li[data-work="${postA}"] .db-tp-act').click(); true`);
    await sleep(1400);
    const afterRemove = await evalJs(
      ws,
      `(() => {
        const li = document.querySelector('li[data-work="${postA}"]');
        const row = document.querySelector('.db-tp tbody tr[data-topic="${topicA}"]');
        return {
          off: !!li?.querySelector(".db-tp-off"),
          act: li?.querySelector(".db-tp-act")?.textContent.trim(),
          works: row?.getAttribute("data-works"),
          vis: li?.getAttribute("data-visibility"),
        };
      })()`,
    );
    console.log("[下架后]", JSON.stringify(afterRemove));
    check(
      "㉒ 下架这条作品：库里转 private、明细挂「已下架」、在架作品数 2 → 1、按钮变「恢复」",
      sql(`select visibility from videos where id='${postA}'`) === "private" &&
        afterRemove.off === true &&
        afterRemove.act === "恢复" &&
        afterRemove.works === "1",
      `vis=${sql(`select visibility from videos where id='${postA}'`)} 在架=${afterRemove.works} 按钮=${afterRemove.act}`,
    );
    check(
      "㉓ 下架动作进了审计日志（谁在什么时候下架了哪条）",
      Number(sql(`select count(*) from audit_logs where action='video_remove' and target_id='${postA}'`)) >= 1,
      `审计条数=${sql(`select count(*) from audit_logs where action='video_remove' and target_id='${postA}'`)}`,
    );

    // 恢复：同一行按钮点回去，别让测试数据留在「已下架」挡着后面截图
    await evalJs(ws, `document.querySelector('li[data-work="${postA}"] .db-tp-act').click(); true`);
    await sleep(1400);
    const afterRestore = await evalJs(
      ws,
      `(() => {
        const li = document.querySelector('li[data-work="${postA}"]');
        const row = document.querySelector('.db-tp tbody tr[data-topic="${topicA}"]');
        return {
          off: !!li?.querySelector(".db-tp-off"),
          act: li?.querySelector(".db-tp-act")?.textContent.trim(),
          works: row?.getAttribute("data-works"),
        };
      })()`,
    );
    console.log("[恢复后]", JSON.stringify(afterRestore));
    check(
      "㉔ 点「恢复」回到 public：徽标消失、在架作品数回 2",
      sql(`select visibility from videos where id='${postA}'`) === "public" &&
        afterRestore.off === false &&
        afterRestore.works === "2",
      `vis=${sql(`select visibility from videos where id='${postA}'`)} 在架=${afterRestore.works}`,
    );

    // v68 移出这一期：只解绑 topic_id，作品仍然公开；同样要两步确认
    await evalJs(ws, `[...document.querySelectorAll('li[data-work="${postA2}"] .db-tp-act')][1].click(); true`);
    await sleep(350);
    const detach1 = await evalJs(
      ws,
      `(() => {
        const li = document.querySelector('li[data-work="${postA2}"]');
        const btn = li ? [...li.querySelectorAll(".db-tp-act")][1] : null;
        return { text: btn?.textContent.trim(), topic: document.querySelector('tr[data-topic="${topicA}"]')?.getAttribute("data-topic") };
      })()`,
    );
    const topicAfterStep1 = sql(`select coalesce(topic_id,'NULL') from videos where id='${postA2}'`);
    check(
      "㉖ 第一次点「移出本期」也只换确认文案，topic_id 还在",
      detach1.text === "确认移出" && topicAfterStep1 === topicA,
      `按钮=${detach1.text} topic=${topicAfterStep1.slice(0, 8)}`,
    );

    await evalJs(ws, `[...document.querySelectorAll('li[data-work="${postA2}"] .db-tp-act')][1].click(); true`);
    await sleep(1400);
    const afterDetach = await evalJs(
      ws,
      `(() => {
        const row = document.querySelector('.db-tp tbody tr[data-topic="${topicA}"]');
        return {
          stillThere: !!document.querySelector('li[data-work="${postA2}"]'),
          works: row?.getAttribute("data-works"),
          items: document.querySelectorAll(".db-tp-works li").length,
        };
      })()`,
    );
    console.log("[移出后]", JSON.stringify(afterDetach));
    check(
      "㉗ 移出这一期：topic_id 置空、这条从明细消失、在架作品数 2 → 1，作品本身仍 public",
      sql(`select coalesce(topic_id,'NULL') from videos where id='${postA2}'`) === "NULL" &&
        sql(`select visibility from videos where id='${postA2}'`) === "public" &&
        afterDetach.stillThere === false &&
        afterDetach.works === "1",
      `topic=${sql(`select coalesce(topic_id,'NULL') from videos where id='${postA2}'`)} 在架=${afterDetach.works} 明细=${afterDetach.items}`,
    );
    const detachAudits = sql(
      `select count(*) from audit_logs where action='topic_detach' and target_id='${postA2}' and detail ->> 'topicId' = '${topicA}'`,
    );
    check("㉘ 移出动作进审计，detail 里留着原来的专题（被挪去哪能复盘）", Number(detachAudits) >= 1, `审计条数=${detachAudits}`);

    // 挂回去这一条（从「没挂专题」挂回甲期）：同一个接口的 attach 分支，先证明它能把作品带回来
    const backStatus = await evalJs(
      ws,
      `fetch("/api/admin/topic-work", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ videoId: "${postA2}", action: "attach", topicId: "${topicA}" }),
      }).then((r) => r.status)`,
    );
    check(
      "㉙ 移出之后还能挂回来：attach 把没挂专题的作品挂回甲期，返回 200",
      backStatus === 200 && sql(`select coalesce(topic_id,'NULL') from videos where id='${postA2}'`) === topicA,
      `status=${backStatus} topic=${sql(`select coalesce(topic_id,'NULL') from videos where id='${postA2}'`).slice(0, 8)}`,
    );

    await send(ws, "Page.navigate", { url: `${BASE}/admin` });
    await sleep(2600);
    await evalJs(
      ws,
      `(() => {
        const tog = document.querySelector('.db-tp tbody tr[data-topic="${topicA}"] .db-tp-tog');
        if (tog && tog.getAttribute("aria-expanded") !== "true") tog.click();
        return true;
      })()`,
    );
    await sleep(600);

    // v69 改挂：把甲期的首作直接挂到乙期，看挂靠关系换边（可见性还是 public）
    const moveOpts = await evalJs(
      ws,
      `(() => {
        const sel = document.querySelector('li[data-work="${postA}"] select.db-tp-move');
        if (!sel) return null;
        return { options: [...sel.options].map((o) => o.value), current: sel.value };
      })()`,
    );
    console.log("[改挂候选]", JSON.stringify(moveOpts));
    check(
      "㉚ 改挂下拉不列自己这一期（避免「改挂到自己」），默认停在占位项",
      Array.isArray(moveOpts?.options) &&
        !moveOpts.options.includes(topicA) &&
        moveOpts.options.includes(topicB) &&
        moveOpts.current === "",
      JSON.stringify(moveOpts?.options?.slice(0, 4)),
    );

    await evalJs(
      ws,
      `(() => {
        const sel = document.querySelector('li[data-work="${postA}"] select.db-tp-move');
        const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
        set.call(sel, "${topicB}");
        sel.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      })()`,
    );
    await sleep(1400);
    const attachAudit = sql(
      `select count(*) from audit_logs where action='topic_attach' and target_id='${postA}' and detail ->> 'fromTopicId' = '${topicA}' and detail ->> 'topicId' = '${topicB}'`,
    );
    const topicAfterAttach = sql(`select coalesce(topic_id,'NULL') from videos where id='${postA}'`);
    check(
      "㉛ 改挂到乙期：topic_id 换成乙期、仍 public、审计记 topic_attach 且留着原专题",
      topicAfterAttach === topicB &&
        sql(`select visibility from videos where id='${postA}'`) === "public" &&
        Number(attachAudit) >= 1,
      `topic=${topicAfterAttach.slice(0, 8)} 审计=${attachAudit}`,
    );

    // 换边后再刷新一次，确认页面上的归属也真的跟着换了（不是只改了库）
    await send(ws, "Page.navigate", { url: `${BASE}/admin` });
    await sleep(2600);
    await evalJs(
      ws,
      `(() => {
        const tog = document.querySelector('.db-tp tbody tr[data-topic="${topicB}"] .db-tp-tog');
        if (tog && tog.getAttribute("aria-expanded") !== "true") tog.click();
        return true;
      })()`,
    );
    await sleep(600);
    const moved = await evalJs(
      ws,
      `(() => {
        const a = document.querySelector('tr[data-topic="${topicA}"]').getAttribute("data-works");
        const b = document.querySelector('tr[data-topic="${topicB}"]').getAttribute("data-works");
        const inB = !!document.querySelector('li[data-work="${postA}"]');
        const opts = [...(document.querySelector('li[data-work="${postA}"] select.db-tp-move')?.options ?? [])].map((o) => o.value);
        return { a, b, inB, hasA: opts.includes("${topicA}"), hasB: opts.includes("${topicB}") };
      })()`,
    );
    console.log("[换边后]", JSON.stringify(moved));
    check(
      "㉜ 换边在后台上生效：甲期 2→1、乙期 1→2，这条出现在乙期明细里、下拉里能选回甲期",
      moved.a === "1" && moved.b === "2" && moved.inB === true && moved.hasA === true && moved.hasB === false,
      JSON.stringify(moved),
    );

    // v70 已下线的期也能改挂：下拉里有它、且标了「（已下线）」
    const closedOpt = await evalJs(
      ws,
      `(() => {
        const sel = document.querySelector('li[data-work="${postA}"] select.db-tp-move');
        if (!sel) return null;
        const o = [...sel.options].find((x) => x.value === "${topicC}");
        return o ? { value: o.value, text: o.textContent.trim() } : null;
      })()`,
    );
    console.log("[已下线候选]", JSON.stringify(closedOpt));
    check(
      "㉝ 已下线的期也出现在改挂候选里，并标注「（已下线）」",
      closedOpt?.value === topicC && String(closedOpt.text).includes("已下线"),
      JSON.stringify(closedOpt),
    );

    await evalJs(
      ws,
      `(() => {
        const sel = document.querySelector('li[data-work="${postA}"] select.db-tp-move');
        const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
        set.call(sel, "${topicC}");
        sel.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      })()`,
    );
    await sleep(1400);
    const closedAttachAudit = sql(
      `select count(*) from audit_logs where action='topic_attach' and target_id='${postA}' and detail ->> 'topicId' = '${topicC}' and detail ->> 'fromTopicId' = '${topicB}'`,
    );
    check(
      "㉞ 改挂到已下线的期也能成：topic_id 落到丙期、审计记下从乙期来（复盘老片不卡住）",
      sql(`select coalesce(topic_id,'NULL') from videos where id='${postA}'`) === topicC && Number(closedAttachAudit) >= 1,
      `topic=${sql(`select coalesce(topic_id,'NULL') from videos where id='${postA}'`).slice(0, 8)} 审计=${closedAttachAudit}`,
    );

    // v71 批量：三条先各回本位（甲期两条、乙期一条），再从甲期整期勾走
    sql(`update videos set topic_id='${topicA}' where id in ('${postA}','${postA2}')`);
    await send(ws, "Page.navigate", { url: `${BASE}/admin` });
    await sleep(2600);
    await evalJs(
      ws,
      `(() => {
        const tog = document.querySelector('.db-tp tbody tr[data-topic="${topicA}"] .db-tp-tog');
        if (tog && tog.getAttribute("aria-expanded") !== "true") tog.click();
        return true;
      })()`,
    );
    await sleep(500);

    await evalJs(ws, `document.querySelector('.db-tp-batch input[data-pick="__all"]').click(); true`);
    await sleep(300);
    const pickedState = await evalJs(
      ws,
      `(() => {
        const bar = document.querySelector(".db-tp-batch");
        return { n: bar.getAttribute("data-picked"), boxes: [...document.querySelectorAll('.db-tp-works input[data-pick]')].filter((b) => b.checked).length };
      })()`,
    );
    console.log("[全选]", JSON.stringify(pickedState));
    check(
      "㉟ 明细里的批量条：点全选就勾上这一期的每一条，并报出已选条数",
      pickedState.n === "2" && pickedState.boxes === 2,
      JSON.stringify(pickedState),
    );

    await evalJs(
      ws,
      `(() => {
        const sel = document.querySelector('select[data-move="__batch"]');
        const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
        set.call(sel, "${topicB}");
        sel.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      })()`,
    );
    await sleep(1500);
    const batchMoved = sql(
      `select count(*) from videos where id in ('${postA}','${postA2}') and topic_id='${topicB}'`,
    );
    const batchAttachAudits = sql(
      `select count(*) from audit_logs where action='topic_attach' and target_id in ('${postA}','${postA2}') and detail ->> 'fromTopicId' = '${topicA}' and detail ->> 'topicId' = '${topicB}'`,
    );
    check(
      "㊱ 一次批量改挂把两条都换到乙期（一条请求、两条审计，各留原专题）",
      batchMoved === "2" && Number(batchAttachAudits) >= 2,
      `换边=${batchMoved} 审计=${batchAttachAudits}`,
    );

    // 再到乙期把三条一起批量移出：先验两步确认，再看真的都解绑了
    await send(ws, "Page.navigate", { url: `${BASE}/admin` });
    await sleep(2600);
    await evalJs(
      ws,
      `(() => {
        const tog = document.querySelector('.db-tp tbody tr[data-topic="${topicB}"] .db-tp-tog');
        if (tog && tog.getAttribute("aria-expanded") !== "true") tog.click();
        return true;
      })()`,
    );
    await sleep(500);
    await evalJs(ws, `document.querySelector('.db-tp-batch input[data-pick="__all"]').click(); true`);
    await sleep(300);
    const pickCount = await evalJs(ws, `document.querySelector(".db-tp-batch").getAttribute("data-picked")`);

    await evalJs(
      ws,
      `(() => {
        const btn = [...document.querySelectorAll(".db-tp-batch .db-tp-act")].find((b) => b.textContent.includes("移出"));
        btn.click();
        return true;
      })()`,
    );
    await sleep(350);
    const batchStep1 = await evalJs(
      ws,
      `(() => {
        const btn = [...document.querySelectorAll(".db-tp-batch .db-tp-act")].find((b) => b.textContent.includes("移出"));
        return { text: btn?.textContent.trim(), ask: btn?.classList.contains("ask") };
      })()`,
    );
    const stillThere = sql(`select count(*) from videos where id in ('${postA}','${postA2}','${postB}') and topic_id is not null`);
    check(
      "㊲ 批量移出也要两步：第一次只换「确认移出本期」文案，库里的挂靠一条没动",
      pickCount === "3" && batchStep1.text === "确认移出本期" && batchStep1.ask === true && stillThere === "3",
      `${JSON.stringify(batchStep1)} 仍挂着=${stillThere}`,
    );

    await evalJs(
      ws,
      `(() => {
        const btn = [...document.querySelectorAll(".db-tp-batch .db-tp-act")].find((b) => b.textContent.includes("移出"));
        btn.click();
        return true;
      })()`,
    );
    await sleep(1600);
    const batchDetachAudits = sql(
      `select count(*) from audit_logs where action='topic_detach' and target_id in ('${postA}','${postA2}','${postB}')`,
    );
    check(
      "㊳ 第二次点下去，三条一起移出本期：topic_id 全空、作品仍 public、审计三条",
      sql(`select count(*) from videos where id in ('${postA}','${postA2}','${postB}') and topic_id is null`) === "3" &&
        sql(`select count(*) from videos where id in ('${postA}','${postA2}','${postB}') and visibility='public'`) === "3" &&
        Number(batchDetachAudits) >= 3,
      `审计=${batchDetachAudits}`,
    );

    // 三条各回本位再截图，免得截图里像「这一期被搬空了」
    sql(`update videos set topic_id='${topicA}' where id in ('${postA}','${postA2}')`);
    sql(`update videos set topic_id='${topicB}' where id='${postB}'`);

    /* ---------- v72 首日 vs 之后 ---------- */
    // 甲期上线日就是今天，刚才那三条打开都发生在今天 → 都算首日。
    // 再补一条「昨天」的打开（直接插事件，接口只写 now()）：它属于「首日之后」，不该被算进首日
    const anonZ = randomUUID();
    sql(
      `insert into events (name, target_type, target_id, meta, created_at) values ('topic_view','topic','${topicA}', '{"vid":"${anonZ}","topic":"${topicA}"}'::jsonb, now() - interval '1 day')`,
    );
    // 丙期的上线日是 10 天前（见建期处）：看板窗口只有 7 天，盖不到它的首日，
    // 首日那格必须显示 —，不能显示 0
    await fire(uC, "topic_view", { topic: topicC });

    const html2 = (await (await fetch(`${BASE}/admin`, { headers: { cookie: admin.cookie } })).text()).replace(
      /<!--.*?-->/g,
      "",
    );
    const rows2 = [...html2.matchAll(/<tr[^>]*?\sdata-topic="([^"]*)"[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => {
      const all = [...m[2].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => c[1].replace(/<[^>]*>/g, "").trim());
      return { topic: m[1], first: all[1] ?? "", cells: [all[0], ...all.slice(2)] };
    });
    const rA2 = rows2.find((r) => r.topic === topicA);
    const rC2 = rows2.find((r) => r.topic === topicC);
    console.log("[首日]", JSON.stringify(rows2.map((r) => ({ t: r.cells[0], first: r.first, open: r.cells[1] }))));
    check(
      "㊴ 首日单独数：甲期首日 3 人（今天打开的），昨天的打开算「之后」（打开合计 4）",
      rA2?.first === "3" && rA2?.cells[2] === "4",
      `首日=${rA2?.first} 打开=${rA2?.cells[2]}`,
    );
    check(
      "㊵ 上线日不在看板窗口内的期，首日显示 — 而不是 0（丙期上线日挪到 20 天前，打开仍算「之后」）",
      rC2?.first === "—" && rC2?.cells[2] === "1",
      `首日=${rC2?.first} 打开=${rC2?.cells[2]}`,
    );

    // 丙期明细里写清「首日不在窗口」，别让人以为这一期上线首日一个人都没来
    await send(ws, "Page.navigate", { url: `${BASE}/admin` });
    await sleep(2600);
    await evalJs(
      ws,
      `(() => {
        const tog = document.querySelector('.db-tp tbody tr[data-topic="${topicC}"] .db-tp-tog');
        if (tog && tog.getAttribute("aria-expanded") !== "true") tog.click();
        return true;
      })()`,
    );
    await sleep(450);
    const dayC = await evalJs(
      ws,
      `(() => {
        const p = document.querySelector(".db-tp-day");
        return { text: p ? p.textContent.replace(/\\s+/g, " ").trim() : "", first: p ? p.getAttribute("data-first") : "" };
      })()`,
    );
    check(
      "㊶ 丙期明细写明「上线首日不在看板窗口内」，只报首日之后的三个数",
      dayC.first === "__na" && dayC.text.includes("不在看板窗口内") && dayC.text.includes("首日之后"),
      JSON.stringify(dayC),
    );

    await send(ws, "Page.navigate", { url: `${BASE}/admin` });
    await sleep(2600);
    await evalJs(
      ws,
      `(() => {
        const tog = document.querySelector('.db-tp tbody tr[data-topic="${topicA}"] .db-tp-tog');
        if (tog && tog.getAttribute("aria-expanded") !== "true") tog.click();
        return true;
      })()`,
    );
    await sleep(400);
    const dayA = await evalJs(
      ws,
      `(() => {
        const p = document.querySelector(".db-tp-day");
        return { text: p ? p.textContent.replace(/\\s+/g, " ").trim() : "", first: p ? p.getAttribute("data-first") : "" };
      })()`,
    );
    check(
      "㊷ 甲期明细把「上线首日」与「首日之后」分开报：首日 打开 3 人，之后 打开 1 人",
      dayA.first === "3" &&
        /上线首日 打开 3 人 · 点开 2 人 · 互评 1 人/.test(dayA.text) &&
        /首日之后 打开 1 人/.test(dayA.text),
      JSON.stringify(dayA),
    );

    // v73：首日之后是一个总数，看不出是「首日爆完就凉」还是「持续有人回流」——明细里要按天排开
    // v74：一天画三根（打开 / 点开作品 / 互评），人来了有没有往下走一眼可见
    const spark = await evalJs(
      ws,
      `(() => {
        const bars = [...document.querySelectorAll(".db-tp-spark .db-tp-bar")].map((b) => {
          const cols = [...b.querySelectorAll(".db-tp-track i")];
          const h = (c) => Math.round(c.getBoundingClientRect().height);
          return {
            date: b.getAttribute("data-date"),
            view: Number(b.getAttribute("data-view")),
            open: Number(b.getAttribute("data-open")),
            comment: Number(b.getAttribute("data-comment")),
            hv: h(cols[0]), ho: h(cols[1]), hc: h(cols[2]),
            cols: cols.length,
            peak: cols.filter((c) => c.classList.contains("peak")).length,
            label: b.querySelector("small").textContent.trim(),
          };
        });
        const legend = [...document.querySelectorAll(".db-tp-spark .db-tp-legend em")].map((e) =>
          e.textContent.trim(),
        );
        return {
          bars,
          legend,
          peakCols: bars.reduce((a, b) => a + b.peak, 0),
          peakBars: bars.filter((b) => b.hv + b.ho + b.hc > 12).length,
        };
      })()`,
    );
    console.log("[按天]", JSON.stringify(spark));
    check(
      "㊸ 明细里按天画三条：7 天补零，今天 打开 3 / 点开 2 / 互评 1，昨天只有 打开 1，柱高按人数成比例",
      spark.bars.length === 7 &&
        spark.bars.every((b) => b.cols === 3) &&
        spark.bars[6].view === 3 &&
        spark.bars[6].open === 2 &&
        spark.bars[6].comment === 1 &&
        spark.bars[5].view === 1 &&
        spark.bars[5].open === 0 &&
        spark.bars[5].comment === 0 &&
        spark.bars.slice(0, 5).every((b) => b.view === 0 && b.open === 0 && b.comment === 0) &&
        spark.bars[6].hv > spark.bars[5].hv &&
        spark.bars[6].hv > spark.bars[6].ho &&
        spark.bars[6].ho > spark.bars[5].ho,
      JSON.stringify(spark.bars.map((b) => `${b.label}:${b.view}/${b.open}/${b.comment}=${b.hv}/${b.ho}/${b.hc}`)),
    );
    check(
      "㊹ 最高那根单独高亮（peak 只有今天打开这一根），图例写明三条各是什么，每根底下都标着日期",
      spark.peakCols === 1 &&
        spark.bars[6].peak === 1 &&
        spark.legend.join("/") === "打开/点开/互评" &&
        spark.bars.every((b) => /^\d\d-\d\d$/.test(b.label)),
      `peakCols=${spark.peakCols} 图例=${spark.legend.join("/")}`,
    );
    /* ---------- v75 手排位：把「带得动人」直接提到专题页第一位 ---------- */
    const rank0 = await evalJs(
      ws,
      `(() => {
        const lis = [...document.querySelectorAll(".db-tp-works li[data-work]")];
        return {
          works: lis.map((li) => li.getAttribute("data-work")),
          tops: lis.filter((li) => li.querySelector(".db-tp-top")).length,
          badges: document.querySelectorAll(".db-tp-rank").length,
          topText: lis[0]?.querySelector(".db-tp-top")?.textContent.trim() ?? "",
        };
      })()`,
    );
    check(
      "㊻ 明细里每条在架作品都多一个「提到第 1」，还没手排时没有位次徽标",
      rank0.works.length === 2 && rank0.tops === 2 && rank0.badges === 0 && rank0.topText === "提到第 1",
      JSON.stringify(rank0),
    );

    // 提「点开 1 人」的那条（本来排在第二条）：能把它顶到第一才说明顺序真的被人改了
    await evalJs(ws, `(() => { document.querySelector('.db-tp-works li[data-work="${postA2}"] .db-tp-top').click(); return true; })()`);
    await sleep(2200);
    const rank1 = await evalJs(
      ws,
      `(() => {
        const rows = [...document.querySelectorAll(".db-tp-works li[data-work]")].map((li) => ({
          id: li.getAttribute("data-work"),
          rank: li.querySelector(".db-tp-rank")?.getAttribute("data-rank") ?? null,
          text: li.querySelector(".db-tp-rank")?.textContent.trim() ?? "",
          top: li.querySelector(".db-tp-top")?.textContent.trim() ?? "",
        }));
        return { rows };
      })()`,
    );
    const rankA2 = sql(`select coalesce(topic_rank::text,'null') from videos where id='${postA2}'`);
    const rankAudit = sql(`select count(*) from audit_logs where action='topic_rank' and target_id='${postA2}'`);
    console.log("[手排后]", JSON.stringify(rank1));
    check(
      "㊼ 点「提到第 1」：这条顶到明细第一条、带「第 1 位」徽标、按钮变「已在第 1」，库里 topic_rank=1 且写审计",
      rank1.rows[0]?.id === postA2 &&
        rank1.rows[0]?.rank === "1" &&
        rank1.rows[0]?.text === "第 1 位" &&
        rank1.rows[0]?.top === "已在第 1" &&
        rankA2 === "1" &&
        Number(rankAudit) >= 1,
      `${JSON.stringify(rank1.rows)} topic_rank=${rankA2} 审计=${rankAudit}`,
    );

    // 专题页同题墙也要跟着变：运营在后台提的位，读者那边得看到
    const wall1 = await evalJs(
      ws,
      `(async () => {
        const r = await fetch("${BASE}/topic?t=${topicA}");
        // React 服务端渲染会在文本节点之间插 <!-- -->，不摘掉就匹配不到「运营第 1 位」
        const t = (await r.text()).replace(/<!--.*?-->/g, "");
        const ids = [...t.matchAll(/\\/watch\\/([0-9a-f-]{36})/g)].map((m) => m[1]);
        return { status: r.status, first: [...new Set(ids)][0] ?? "", n: new Set(ids).size, badge: /运营第\\s*1\\s*位/.test(t) };
      })()`,
    );
    check(
      "㊽ 专题页同题墙跟着换位：被提到第 1 的那条排最前，卡片上挂「运营第 1 位」",
      wall1.status === 200 && wall1.first === postA2 && wall1.badge === true,
      JSON.stringify(wall1),
    );

    // 再提原来第一条（点开 2 人）：它拿第 1，前一个让位到第 2，一人一格不撞车
    await evalJs(ws, `(() => { document.querySelector('.db-tp-works li[data-work="${postA}"] .db-tp-top').click(); return true; })()`);
    await sleep(2200);
    const rank2 = await evalJs(
      ws,
      `(() => {
        const rows = [...document.querySelectorAll(".db-tp-works li[data-work]")].map((li) => ({
          id: li.getAttribute("data-work"),
          rank: li.querySelector(".db-tp-rank")?.getAttribute("data-rank") ?? null,
        }));
        return { rows };
      })()`,
    );
    const rankPair = sql(
      `select string_agg(topic_rank::text, ',' order by id) from videos where id in ('${postA}','${postA2}')`,
    );
    check(
      "㊾ 再提另一条：它拿第 1、上一条自动让位到第 2（同期两份手排位不撞车）",
      rank2.rows[0]?.id === postA &&
        rank2.rows[0]?.rank === "1" &&
        rank2.rows[1]?.rank === "2" &&
        [...rankPair.split(",")].sort().join(",") === "1,2",
      `${JSON.stringify(rank2.rows)} 库里=${rankPair}`,
    );
    // 手排位徽标只在「手排过」的时候存在，所以截图趁这时候拍
    await evalJs(ws, `document.querySelector(".db-tp-wrap").scrollIntoView({ block: "center" }); true`);
    await sleep(500);
    const shotD = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync(`${DESIGN}\\v66-topic-drill-desk.png`, Buffer.from(shotD.data, "base64"));

    // 取消手排：回到「按数据排」（点开 2 人的在前），徽标消失
    await evalJs(
      ws,
      `(() => {
        document.querySelectorAll(".db-tp-works .db-tp-act[data-unrank]").forEach((b) => b.click());
        return true;
      })()`,
    );
    await sleep(2600);
    const rank3 = await evalJs(
      ws,
      `(() => ({
        works: [...document.querySelectorAll(".db-tp-works li[data-work]")].map((li) => li.getAttribute("data-work")),
        badges: document.querySelectorAll(".db-tp-rank").length,
        unrankLeft: document.querySelectorAll(".db-tp-works .db-tp-act[data-unrank]").length,
      }))()`,
    );
    const serverOkRank = await evalJs(
      ws,
      `(async () => {
        const r = await fetch("${BASE}/topic?t=${topicA}");
        const t = (await r.text()).replace(/<!--.*?-->/g, "");
        return { status: r.status, badge: /运营第\\s*\\d+\\s*位/.test(t) };
      })()`,
    );
    check(
      "㊿ 取消手排：两条徽标都消失、作品回到按点开人数排，专题页也不再标「运营第 N 位」",
      rank3.badges === 0 &&
        rank3.unrankLeft === 0 &&
        rank3.works[0] === postA &&
        sql(`select count(*) from videos where id in ('${postA}','${postA2}') and topic_rank is null`) === "2" &&
        serverOkRank.status === 200 &&
        serverOkRank.badge === false,
      `${JSON.stringify(rank3)} 专题页徽标=${serverOkRank.badge}`,
    );

    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
    await send(ws, "Page.navigate", { url: `${BASE}/admin` });
    await sleep(2400);
    const m = await evalJs(ws, `(() => {
      const wrap = document.querySelector(".db-tp-wrap");
      const cs = wrap ? getComputedStyle(wrap) : null;
      return {
        rows: document.querySelectorAll(".db-tp tbody tr").length,
        scrollW: document.documentElement.scrollWidth, innerW: innerWidth,
        overflowX: cs ? cs.overflowX : "none",
        wrapW: Math.round((wrap || {}).getBoundingClientRect?.().width ?? 0),
      };
    })()`);
    console.log("[手机 · /admin]", JSON.stringify(m));
    check(
      "⑬ 手机 390 宽：表格自己横向滚，页面不被撑破",
      m.rows >= 2 && m.overflowX === "auto" && m.scrollW <= m.innerW + 1,
      `overflowX=${m.overflowX} scrollW=${m.scrollW}`,
    );
    // 手机上也把明细展开着拍：390 宽才是「作品名 + 两个人数」最容易挤坏的地方
    await evalJs(ws, `document.querySelector('.db-tp tbody tr[data-topic="${topicA}"] .db-tp-tog').click(); true`);
    await sleep(400);
    const mMobile = await evalJs(ws, `(() => {
      const items = document.querySelectorAll(".db-tp-works li").length;
      const w = document.querySelector(".db-tp-wrap");
      return { items, scrollW: document.documentElement.scrollWidth, innerW: innerWidth, wrapScrollW: w ? w.scrollWidth : 0 };
    })()`);
    check(
      "⑳ 手机展开明细后页面仍不被撑破（明细在表格里滚，不顶出去）",
      mMobile.items === 2 && mMobile.scrollW <= mMobile.innerW + 1,
      `items=${mMobile.items} scrollW=${mMobile.scrollW}`,
    );
    // v74：手机上三条柱子 + 图例要收在 390 里，别把明细撑横
    const mSpark = await evalJs(ws, `(() => {
      const s = document.querySelector(".db-tp-spark");
      const lg = s ? s.querySelector(".db-tp-legend") : null;
      const bars = s ? [...s.querySelectorAll(".db-tp-bar")] : [];
      const sb = s ? s.getBoundingClientRect() : { width: 0, left: 0 };
      const lb = lg ? lg.getBoundingClientRect() : { width: 0 };
      return {
        w: Math.round(sb.width),
        left: Math.round(sb.left),
        legendW: Math.round(lb.width),
        groups: bars.length,
        cols: bars[0] ? bars[0].querySelectorAll(".db-tp-track i").length : 0,
        innerW: innerWidth,
      };
    })()`);
    check(
      "㊺ 手机 390 宽：三条柱子和图例都收在屏内（不顶破明细、不把表格再撑宽）",
      mSpark.groups === 7 &&
        mSpark.cols === 3 &&
        mSpark.w > 0 &&
        mSpark.left + mSpark.w <= mSpark.innerW - 16 &&
        mSpark.legendW <= mSpark.w,
      JSON.stringify(mSpark),
    );
    await evalJs(ws, `document.querySelector(".db-tp-wrap").scrollIntoView({ block: "center" }); true`);
    await sleep(500);
    const shotM = await send(ws, "Page.captureScreenshot", { format: "png" });
    writeFileSync(`${DESIGN}\\v66-topic-drill-mobile.png`, Buffer.from(shotM.data, "base64"));
  });
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false, extra: err.message });
} finally {
  try {
    const n = sql(`with d as (delete from users where email like 'tf%${tag}%@test.local' returning 1) select count(*) from d`);
    sql(`delete from events where meta ->> 'vid' in ('${anonX ?? ""}','${anonY ?? ""}')`);
    // 本脚本建的专题连同打点一起清：留着会在看板里变成「（专题已删除）」的空行
    if (topicIds.length) {
      sql(`delete from events where meta ->> 'topic' in ('${topicIds.join("','")}')`);
      sql(`delete from topics where id in ('${topicIds.join("','")}')`);
    }
    // 专题是本脚本建的，跟着删（作品已随账号级联删除，这里只剩壳）
    sql(`delete from topics where title like '%${tag}'`);
    console.log(`\n[清理] 删除 ${n} 个测试账号、${topicIds.length} 期专题、这些期的打点与匿名访客打点`);
  } catch (e) {
    console.log(`\n[清理失败] ${e.message}`);
  }
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
