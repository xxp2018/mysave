/**
 * 会员订单链路验收（v82）。
 *
 * 断六层：
 * ① 权限：没登录不能下单；别人不能替我提交凭证；非 admin 不能确认到账；
 * ② 下单：月付 ¥29 / 年付 ¥268，金额按分存；同一档还有没付的单不重复开（幂等）；
 * ③ 状态机：pending → submitted → paid，取消 / 超时 / 驳回各自有出口，走错一步都拒；
 * ④ 到账：只有 admin 确认才抬 tier；续费从原到期时间往后接（不吞掉剩下的天数）；
 * ⑤ 页面：/pro 能下单、/me/orders 能看单、/admin/orders 能审；到期在页面上就回落成免费版；
 * ⑥ 外观：桌面 1280 与手机 390 都不横溢，按钮整枚在屏内。
 *
 * 用法：node scripts\check-orders.mjs
 * 前置：web 在 3000、PG 已启动、迁移已跑到 0026（orders 表）。
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";

const BASE = "http://127.0.0.1:3000";
const PASS = "pass12345";
const PSQL = "D:\\WORK\\doubaorj\\pgsql\\bin\\psql.exe";
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const CHROMIUM = "C:\\Users\\Administrator\\AppData\\Local\\ms-playwright\\chromium-1148\\chrome-win\\chrome.exe";
const BROWSER = existsSync(CHROMIUM) ? CHROMIUM : EDGE;
const DB = "daoyan_dev";
const TMP = "D:\\WORK\\doubaorj\\tmp";
const PROFILE = `${TMP}\\cdp-profile-orders`;
const PORT = 9371;
const DESIGN = "D:\\WORK\\doubaosoft\\aimoviestudy\\design";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok, extra });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`);
}

const sqlFile = `${TMP}\\od82-sql.sql`;
function sql(q) {
  writeFileSync(sqlFile, q + "\n", "utf8");
  const r = spawnSync(PSQL, ["-h", "127.0.0.1", "-U", "postgres", "-d", DB, "-t", "-A", "-v", "ON_ERROR_STOP=1", "-f", sqlFile], {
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
  const email = `od${tag}@test.local`;
  const res = await fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASS, nickname }),
  });
  if (!res.ok) throw new Error(`注册失败 ${res.status} ${await res.text()}`);
  return { email, cookie: cookieOf(res), userId: sql(`select id from users where email='${email}'`) };
}

async function api(cookie, method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {}
  return { status: res.status, json: json ?? {} };
}

async function page(cookie, url) {
  const res = await fetch(url, { headers: cookie ? { cookie } : {}, redirect: "manual" });
  const html = res.status === 200 ? (await res.text()).replaceAll("<!-- -->", "") : "";
  return { status: res.status, location: res.headers.get("location"), html };
}

const daysFrom = (iso) => Math.round((new Date(iso).getTime() - Date.now()) / 86400000);

/* ---------------- CDP ---------------- */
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
    BROWSER,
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
    const target = list.find((t) => t.type === "page");
    if (!target) throw new Error("没有 page target");
    const ws = new WebSocket(target.webSocketDebuggerUrl);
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

async function goto(ws, url, wait = 1800) {
  await send(ws, "Page.navigate", { url });
  await sleep(wait);
  for (let attempt = 0; attempt < 2; attempt++) {
    for (let i = 0; i < 20; i++) {
      const st = await evalJs(ws, `JSON.stringify({r: document.readyState, n: document.body ? document.body.innerText.length : 0, h: location.href})`).catch(() => null);
      if (st) {
        const { r, n, h } = JSON.parse(st);
        if (r === "complete" && n > 0 && h.startsWith("http")) return;
      }
      await sleep(300);
    }
    await send(ws, "Page.navigate", { url });
    await sleep(1500);
  }
}

const tag = String(Date.now()).slice(-6);
let buyer = null;
let other = null;
let admin = null;
let monthlyId = null;
let yearlyId = null;

try {
  buyer = await register(`${tag}a`, `买主${tag.slice(-3)}`);
  other = await register(`${tag}b`, `路人${tag.slice(-3)}`);
  admin = await register(`${tag}c`, `管理${tag.slice(-3)}`);
  const rejectUser = await register(`${tag}d`, `退单${tag.slice(-3)}`);
  sql(`update users set role='admin' where id='${admin.userId}'`);

  /* ---------- ① 权限 ---------- */
  const anon = await api(null, "POST", "/api/orders", { plan: "monthly" });
  check("① 没登录不能下单：401（不是先建一张单再说）", anon.status === 401, `status=${anon.status}`);

  const badPlan = await api(buyer.cookie, "POST", "/api/orders", { plan: "weekly" });
  check("② 不存在的套餐被拒：400，且库里没多出单", badPlan.status === 400 && Number(sql(`select count(*) from orders where user_id='${buyer.userId}'`)) === 0, `status=${badPlan.status}`);

  /* ---------- ② 下单 ---------- */
  const m1 = await api(buyer.cookie, "POST", "/api/orders", { plan: "monthly" });
  monthlyId = m1.json?.order?.id;
  check(
    "③ 月付下单：¥29（2900 分）、单号 QJ+日期+6 位、30 分钟有效、初始状态待支付",
    m1.status === 200 && m1.json?.order?.amountFen === 2900 && /^QJ\d{14}$/.test(m1.json?.order?.orderNo ?? "") &&
      m1.json?.order?.status === "pending" && m1.json?.reused === false,
    `${m1.json?.order?.orderNo} ${m1.json?.order?.amountFen}分`,
  );
  check(
    "④ 有效期算得出：到期时间在 25～35 分钟之后（不是忘了写 expires_at）",
    m1.json?.order?.expiresAt && (() => {
      const mins = (new Date(m1.json.order.expiresAt).getTime() - new Date(m1.json.order.createdAt).getTime()) / 60000;
      return mins >= 25 && mins <= 35;
    })(),
  );

  const m2 = await api(buyer.cookie, "POST", "/api/orders", { plan: "monthly" });
  check(
    "⑤ 同一档再点一次：还回原来那张单（reused=true），库里仍然只有 1 张——连点不会多造单",
    m2.status === 200 && m2.json?.reused === true && m2.json?.order?.id === monthlyId &&
      Number(sql(`select count(*) from orders where user_id='${buyer.userId}' and plan='monthly'`)) === 1,
  );

  const y1 = await api(buyer.cookie, "POST", "/api/orders", { plan: "yearly" });
  yearlyId = y1.json?.order?.id;
  check(
    "⑥ 另一档是另一张单：年付 ¥268，两张单并存（不覆盖月付那张）",
    y1.status === 200 && y1.json?.order?.amountFen === 26800 && yearlyId !== monthlyId &&
      Number(sql(`select count(*) from orders where user_id='${buyer.userId}'`)) === 2,
    `${y1.json?.order?.amountFen}分`,
  );

  const mine = await api(buyer.cookie, "GET", "/api/orders");
  const otherList = await api(other.cookie, "GET", "/api/orders");
  check(
    "⑦ 我的订单只列我自己的：我有 2 张，别人是 0 张",
    mine.json?.orders?.length === 2 && otherList.json?.orders?.length === 0,
    `${mine.json?.orders?.length}/${otherList.json?.orders?.length}`,
  );

  /* ---------- ③ 状态机 ---------- */
  const outsider = await api(other.cookie, "PATCH", "/api/orders", { id: monthlyId, action: "submit" });
  check("⑧ 别人替我提交凭证：403（订单不是他的）", outsider.status === 403, `status=${outsider.status}`);

  const sub = await api(buyer.cookie, "PATCH", "/api/orders", { id: monthlyId, action: "submit" });
  check(
    "⑨ 提交凭证：pending → submitted，库里记了提交时刻，但**没有**抬会员",
    sub.status === 200 && sub.json?.order?.status === "submitted" &&
      !!sql(`select submitted_at from orders where id='${monthlyId}'`) &&
      sql(`select tier from users where id='${buyer.userId}'`) === "free",
    `tier=${sql(`select tier from users where id='${buyer.userId}'`)}`,
  );

  // 过期：另一个人下月付单，把有效期拨到过去，应该既显示 expired 又拒绝提交
  const expOrder = await api(rejectUser.cookie, "POST", "/api/orders", { plan: "monthly" });
  const expId = expOrder.json?.order?.id;
  sql(`update orders set expires_at = now() - interval '5 minute' where id='${expId}'`);
  const expSubmit = await api(rejectUser.cookie, "PATCH", "/api/orders", { id: expId, action: "submit" });
  const expList = await api(rejectUser.cookie, "GET", "/api/orders");
  check(
    "⑩ 过了 30 分钟的单：列表显示「超时未付」，再提交凭证被拒（不跑定时任务也算得出来）",
    expList.json?.orders?.[0]?.status === "expired" && expSubmit.status === 400 && (expSubmit.json?.error ?? "").includes("超时未付"),
    `${expList.json?.orders?.[0]?.status} / ${expSubmit.status}`,
  );

  const canOrder = await api(rejectUser.cookie, "POST", "/api/orders", { plan: "monthly" });
  check(
    "⑪ 过期后能重新下单（旧的过期单不挡新单）",
    canOrder.status === 200 && canOrder.json?.reused === false && canOrder.json?.order?.id !== expId,
  );
  const cancelled = await api(rejectUser.cookie, "PATCH", "/api/orders", { id: canOrder.json?.order?.id, action: "cancel" });
  const afterCancel = await api(rejectUser.cookie, "PATCH", "/api/orders", { id: canOrder.json?.order?.id, action: "submit" });
  check(
    "⑫ 取消后这一单就废了：状态 cancelled，再提交凭证被拒",
    cancelled.json?.order?.status === "cancelled" && afterCancel.status === 400,
    `${cancelled.json?.order?.status} / ${afterCancel.status}`,
  );

  /* ---------- ④ 到账 ---------- */
  const nonAdmin = await api(buyer.cookie, "PATCH", "/api/admin/orders", { id: monthlyId, action: "confirm" });
  check(
    "⑬ 用户自己不能确认到账：403，会员没被白送",
    nonAdmin.status === 403 && sql(`select tier from users where id='${buyer.userId}'`) === "free",
    `status=${nonAdmin.status}`,
  );

  const queue = await api(admin.cookie, "GET", "/api/admin/orders");
  check(
    "⑭ 管理员看到待确认队列：这一单在里面，统计里也数着",
    queue.status === 200 && (queue.json?.pending ?? []).some((o) => o.id === monthlyId) && (queue.json?.stats?.waiting ?? 0) >= 1,
    `waiting=${queue.json?.stats?.waiting}`,
  );

  const paid = await api(admin.cookie, "PATCH", "/api/admin/orders", { id: monthlyId, action: "confirm" });
  const tierRow = sql(`select tier || '|' || coalesce(tier_expires_at::text,'') from users where id='${buyer.userId}'`);
  check(
    "⑮ 确认到账：订单 paid、用户变 pro、到期时间 ≈ 30 天后",
    paid.status === 200 && paid.json?.order?.status === "paid" &&
      tierRow.startsWith("pro|") && daysFrom(paid.json?.order?.periodEnd) >= 29 && daysFrom(paid.json?.order?.periodEnd) <= 31,
    `${tierRow} → ${paid.json?.order?.periodEnd}`,
  );
  check(
    "⑯ 这次操作留了痕：audit_logs 里有一行 order_paid（谁批的、多少钱、开到哪天）",
    Number(sql(`select count(*) from audit_logs where action='order_paid' and target_id='${monthlyId}'`)) === 1,
  );

  // 续费不吞天数：先把到期时间拨到 10 天后，再确认年付
  sql(`update users set tier_expires_at = now() + interval '10 day' where id='${buyer.userId}'`);
  await api(buyer.cookie, "PATCH", "/api/orders", { id: yearlyId, action: "submit" });
  const renew = await api(admin.cookie, "PATCH", "/api/admin/orders", { id: yearlyId, action: "confirm" });
  check(
    "⑰ 提前续年付：从原到期时间（+10 天）往后接 365 天，不是从今天重算（≈375 天）",
    renew.status === 200 && daysFrom(renew.json?.order?.periodEnd) >= 374 && daysFrom(renew.json?.order?.periodEnd) <= 376,
    `${daysFrom(renew.json?.order?.periodEnd)} 天`,
  );

  const reSubmitPaid = await api(buyer.cookie, "PATCH", "/api/orders", { id: monthlyId, action: "submit" });
  check("⑱ 已经生效的单不能再提交凭证：400", reSubmitPaid.status === 400, `status=${reSubmitPaid.status}`);

  // 驳回：另一个人的单，驳回后 tier 不动
  const rjOrder = await api(rejectUser.cookie, "POST", "/api/orders", { plan: "yearly" });
  await api(rejectUser.cookie, "PATCH", "/api/orders", { id: rjOrder.json?.order?.id, action: "submit" });
  const rejected = await api(admin.cookie, "PATCH", "/api/admin/orders", { id: rjOrder.json?.order?.id, action: "reject" });
  check(
    "⑲ 驳回：订单变 rejected、用户还是免费版，也写了 audit_logs",
    rejected.json?.order?.status === "rejected" && sql(`select tier from users where id='${rejectUser.userId}'`) === "free" &&
      Number(sql(`select count(*) from audit_logs where action='order_rejected' and target_id='${rjOrder.json?.order?.id}'`)) === 1,
    `${rejected.json?.order?.status}`,
  );

  /* ---------- ⑤ 页面 ---------- */
  const proHtml = await page(buyer.cookie, `${BASE}/pro`);
  check(
    "⑳ /pro 真能下单：两档按钮 + 会员状态写着「你现在是会员」+ 到期时间",
    proHtml.status === 200 && proHtml.html.includes('data-plan="monthly"') && proHtml.html.includes('data-plan="yearly"') &&
      proHtml.html.includes('data-member-state="pro"') && proHtml.html.includes('data-membership'),
  );
  const guestPro = await page(null, `${BASE}/pro`);
  check(
    "㉑ 没登录打开 /pro：还能看权益，但会提示先登录（按钮不是假装能用）",
    guestPro.status === 200 && guestPro.html.includes("data-plan-guest") && guestPro.html.includes('data-member-state="free"'),
  );

  const ordersHtml = await page(buyer.cookie, `${BASE}/me/orders`);
  check(
    "㉒ /me/orders 列出两张单：状态、单号、生效区间都在，摘要写「会员」",
    ordersHtml.status === 200 && (ordersHtml.html.match(/data-order="/g) ?? []).length === 2 &&
      ordersHtml.html.includes('data-order-status="paid"') && ordersHtml.html.includes(`data-order-no="${paid.json?.order?.orderNo}"`) &&
      ordersHtml.html.includes("data-order-period") && ordersHtml.html.includes('data-od-member="pro"'),
    `单数=${(ordersHtml.html.match(/data-order="/g) ?? []).length}`,
  );
  const otherOrders = await page(other.cookie, `${BASE}/me/orders`);
  check(
    "㉓ 别人打开 /me/orders 是空态（各看各的账）",
    otherOrders.status === 200 && otherOrders.html.includes("data-orders-empty") && !otherOrders.html.includes(`data-order-no="${paid.json?.order?.orderNo}"`),
  );

  // 到期回落：把到期时间拨到过去，页面上就该是免费版（口径在 effectiveTier，不靠写库）
  sql(`update users set tier_expires_at = now() - interval '1 day' where id='${buyer.userId}'`);
  const expiredPro = await page(buyer.cookie, `${BASE}/pro`);
  const expiredOrders = await page(buyer.cookie, `${BASE}/me/orders`);
  check(
    "㉔ 会员到期那天在页面上就回落成免费版（不靠定时任务改库）",
    expiredPro.html.includes('data-member-state="free"') && expiredOrders.html.includes('data-od-member="free"'),
  );
  sql(`update users set tier_expires_at = now() + interval '30 day' where id='${buyer.userId}'`);

  // 审核台：造一张待确认的单，页面要能看见它和两个按钮
  const showOrder = await api(rejectUser.cookie, "POST", "/api/orders", { plan: "monthly" });
  await api(rejectUser.cookie, "PATCH", "/api/orders", { id: showOrder.json?.order?.id, action: "submit" });
  const adminHtml = await page(admin.cookie, `${BASE}/admin/orders`);
  check(
    "㉕ /admin/orders 有队列、有下单人和两个按钮（确认到账 / 没收到）",
    adminHtml.status === 200 && adminHtml.html.includes("data-review-list") &&
      adminHtml.html.includes(`data-review="${showOrder.json?.order?.orderNo}"`) &&
      adminHtml.html.includes(`data-review-confirm="${showOrder.json?.order?.orderNo}"`) &&
      adminHtml.html.includes(`data-review-reject="${showOrder.json?.order?.orderNo}"`) &&
      adminHtml.html.includes("data-ao-stats"),
  );
  const userAdmin = await page(buyer.cookie, `${BASE}/admin/orders`);
  check("㉖ 普通用户打不开审核台：404（不是 403 说明页面存在但无权）", userAdmin.status === 404, `status=${userAdmin.status}`);

  /* ---------- ⑥ 外观 ---------- */
  await withPage(admin.cookie, async (ws) => {
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1100, deviceScaleFactor: 1, mobile: false });
    await goto(ws, `${BASE}/admin/orders`, 2400);
    const desk = await evalJs(
      ws,
      `(() => {
        const cards = [...document.querySelectorAll("[data-review]")];
        const btns = [...document.querySelectorAll("[data-review-confirm],[data-review-reject]")];
        const inside = btns.map(b => { const r = b.getBoundingClientRect(); return r.right <= innerWidth + 1 && r.left >= -1; });
        return {
          cards: cards.length, btns: btns.length, allInside: inside.every(Boolean),
          scrollW: document.documentElement.scrollWidth, innerW: innerWidth,
        };
      })()`,
    );
    check(
      "㉗ 桌面 1280 审核台：队列卡片与两个按钮都在屏内，页面不被撑宽",
      desk.cards >= 1 && desk.btns >= 2 && desk.allInside && desk.scrollW <= desk.innerW + 1,
      JSON.stringify(desk),
    );
    const shotAdmin = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    writeFileSync(`${DESIGN}\\v82-admin-orders-desk.png`, Buffer.from(shotAdmin.data, "base64"));
  });

  await withPage(buyer.cookie, async (ws) => {
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1100, deviceScaleFactor: 1, mobile: false });
    await goto(ws, `${BASE}/pro`, 2400);
    const pro = await evalJs(
      ws,
      `(() => {
        const plans = [...document.querySelectorAll("[data-plan]")];
        const inside = plans.map(b => { const r = b.getBoundingClientRect(); return r.right <= innerWidth + 1 && r.left >= -1; });
        return { plans: plans.length, allInside: inside.every(Boolean), scrollW: document.documentElement.scrollWidth, innerW: innerWidth };
      })()`,
    );
    check(
      "㉘ 桌面 1280 /pro：两档下单按钮都在屏内，不被撑宽",
      pro.plans === 2 && pro.allInside && pro.scrollW <= pro.innerW + 1,
      JSON.stringify(pro),
    );
    const shotPro = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    writeFileSync(`${DESIGN}\\v82-pro-desk.png`, Buffer.from(shotPro.data, "base64"));

    await goto(ws, `${BASE}/me/orders`, 2400);
    const od = await evalJs(
      ws,
      `(() => ({ cards: document.querySelectorAll("[data-order]").length, scrollW: document.documentElement.scrollWidth, innerW: innerWidth }))()`,
    );
    check(
      "㉙ 桌面 1280 /me/orders：两张单都摆着，页面不被撑宽",
      od.cards === 2 && od.scrollW <= od.innerW + 1,
      JSON.stringify(od),
    );
    const shotOd = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    writeFileSync(`${DESIGN}\\v82-orders-desk.png`, Buffer.from(shotOd.data, "base64"));

    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
    await goto(ws, `${BASE}/me/orders`, 2400);
    const mob = await evalJs(
      ws,
      `(() => {
        const cards = [...document.querySelectorAll("[data-order]")];
        const inside = cards.map(c => { const r = c.getBoundingClientRect(); return r.right <= innerWidth + 1 && r.left >= -1; });
        return { cards: cards.length, allInside: inside.every(Boolean), scrollW: document.documentElement.scrollWidth, innerW: innerWidth };
      })()`,
    );
    check(
      "㉚ 手机 390 /me/orders：订单卡整张在屏内，不横溢",
      mob.cards === 2 && mob.allInside && mob.scrollW <= mob.innerW + 1,
      JSON.stringify(mob),
    );
    const shotM = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    writeFileSync(`${DESIGN}\\v82-orders-mobile.png`, Buffer.from(shotM.data, "base64"));
  });
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false, extra: err.message });
} finally {
  if (process.env.KEEP) {
    console.log(`\n[保留现场] buyer=${buyer?.email ?? "-"} admin=${admin?.email ?? "-"}`);
  } else {
    try {
      const n = sql(`with d as (delete from users where email ~ '^od[0-9]{6}[a-d]?@test\\.local$' returning 1) select count(*) from d`);
      sql(`delete from audit_logs where action in ('order_paid','order_rejected') and target_id not in (select id from orders)`);
      console.log(`\n[清理] 删除 ${n} 个测试账号（orders 随 users 级联删掉）`);
    } catch (e) {
      console.log(`\n[清理失败] ${e.message}`);
    }
  }
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
