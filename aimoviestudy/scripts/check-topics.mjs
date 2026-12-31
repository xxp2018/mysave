// 验证专题配置 F-7.2：命题 / 三段约束 / 生效日期 / 截止 / 推荐位 / 上下线
// 用法：node check-topics.mjs
// 依赖：Edge headless + CDP(9341)
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";

const BASE = "http://127.0.0.1:3000";
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PROFILE = "D:\\WORK\\doubaorj\\tmp\\cdp-profile-topics";
const PORT = 9341;
const PASS = "pass12345";
const ADMIN = { email: "e2e72586@test.local" };
const PLAIN = { email: "s960427@test.local" };
const PAGES = "D:\\WORK\\doubaosoft\\aimoviestudy\\design\\";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, name, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
};

let child = null;
let ws = null;
let id = 0;
const pending = new Map();
function send(method, params = {}) {
  const mid = ++id;
  ws.send(JSON.stringify({ id: mid, method, params }));
  return new Promise((resolve, reject) => pending.set(mid, { resolve, reject }));
}
async function evaluate(expression) {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + " " + (r.exceptionDetails.exception?.description ?? ""));
  return r.result.value;
}
async function startBrowser(width, height) {
  mkdirSync(PROFILE, { recursive: true });
  child = spawn(EDGE, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, "--hide-scrollbars", "about:blank",
  ], { stdio: "ignore" });
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(800) });
      if (r.ok) break;
    } catch {}
    await sleep(250);
  }
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const page = list.find((t) => t.type === "page");
  if (!page) throw new Error("no page target");
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
    }
  };
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: width < 600 ? 2 : 1, mobile: width < 600 });
}
async function shot(out) {
  const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  if (!existsSync(dirname(out))) mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, Buffer.from(r.data, "base64"));
}

function makeClient() {
  let cookie = "";
  async function api(path, init = {}) {
    const res = await fetch(BASE + path, {
      ...init,
      headers: { "content-type": "application/json", cookie, ...(init.headers || {}) },
      redirect: "manual",
    });
    const sc = res.headers.getSetCookie?.() ?? [];
    const ses = sc.find((c) => c.startsWith("dy_session="));
    if (ses) cookie = ses.split(";")[0];
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, json, text };
  }
  const login = (email) => api("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password: PASS }) });
  return { api, login };
}

const d = (offsetDays) => {
  const t = new Date(Date.now() + offsetDays * 24 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}T${pad(t.getHours())}:${pad(t.getMinutes())}`;
};
const day = (offsetDays) => d(offsetDays).slice(0, 10);

const post = (c, body) => c.api("/api/admin/topics", { method: "POST", body: JSON.stringify(body) });

const made = [];

try {
  await startBrowser(1280, 1000);

  const anon = makeClient();
  check((await anon.api("/api/admin/topics")).status === 401, "未登录读配置被拒");
  check((await post(anon, { title: "x" })).status === 401, "未登录建专题被拒");

  const plain = makeClient();
  await plain.login(PLAIN.email);
  check((await plain.api("/api/admin/topics")).status === 403, "普通用户读配置被拒");
  check((await post(plain, { title: "x" })).status === 403, "普通用户建专题被拒");

  const admin = makeClient();
  await admin.login(ADMIN.email);

  // 1) 建一期：带全套字段
  const t1 = await post(admin, {
    title: "为一扇门拍三秒犹豫",
    brief: "门开还是不开，三秒内让观众替你决定。",
    shots: "2～3 个镜头",
    duration: "3～12 秒",
    ratio: "9:16 竖屏",
    activeDate: day(0),
    deadlineAt: d(1),
    featuredRank: 2,
    status: "open",
  });
  check(t1.status === 201, "管理员建一期专题", `${t1.status} ${t1.text.slice(0, 100)}`);
  if (t1.json?.id) made.push(t1.json.id);
  const id1 = t1.json?.id;

  // 2) 校验
  check((await post(admin, { title: "  " })).status === 400, "空命题被拒");
  check((await post(admin, { title: "日期写法不对", activeDate: "2026/12/31" })).status === 400, "坏生效日期被拒");
  check((await post(admin, { title: "推荐位越界", featuredRank: 10 })).status === 400, "推荐位越界被拒");
  check((await post(admin, { title: "状态乱写", status: "paused" })).status === 400, "状态只能 open/closed");
  check((await post(admin, { title: "同日第二条", activeDate: day(0) })).status === 409, "同一天两条当日命题被拒");
  check((await post(admin, { title: "抢推荐位", featuredRank: 2 })).status === 409, "推荐位撞车被拒");

  // 3) 再建一期：推荐位 1、常驻（不填日期）、不设截止
  const t2 = await post(admin, { title: "常驻命题：一个人等电梯", brief: "无台词，靠站位说话。", featuredRank: 1 });
  check(t2.status === 201, "建一期常驻命题");
  if (t2.json?.id) made.push(t2.json.id);
  const id2 = t2.json?.id;

  // 4) 列表：推荐位优先
  const list = (await admin.api("/api/admin/topics")).json?.topics ?? [];
  const idx1 = list.findIndex((x) => x.id === id1);
  const idx2 = list.findIndex((x) => x.id === id2);
  check(idx2 >= 0 && idx1 >= 0 && idx2 < idx1, "推荐位 1 排第 2 位之前", `${idx2} / ${idx1}`);
  const row1 = list.find((x) => x.id === id1);
  check(row1?.isFallback === false && row1?.activeDate === day(0), "生效日期存住了", JSON.stringify({ d: row1?.activeDate }));
  check(!!row1?.deadlineAt, "截止存住了");
  check(JSON.stringify(row1?.rules ?? {}).includes("2～3 个镜头"), "三段约束存进 rules", JSON.stringify(row1?.rules));

  // 5) 浏览器里配置页能用
  await send("Page.navigate", { url: `${BASE}/` });
  await sleep(1200);
  await evaluate(`(async () => {
    await fetch("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(${JSON.stringify({ email: ADMIN.email, password: PASS })}) });
    return 1;
  })()`);
  await send("Page.navigate", { url: `${BASE}/admin/topics` });
  await sleep(2800);
  const dom = await evaluate(`(() => ({
    head: document.querySelector(".adm-head h1")?.textContent ?? "",
    rows: document.querySelectorAll(".tp-row").length,
    ranks: [...document.querySelectorAll(".tp-rank")].map((i) => i.textContent),
    formFields: document.querySelectorAll(".tp-form .tp-f").length,
    hasDate: !!document.querySelector('.tp-form input[type="date"]'),
    hasDeadline: !!document.querySelector('.tp-form input[type="datetime-local"]'),
    opts: [...document.querySelectorAll('.tp-form select')][0]?.options.length ?? 0,
    wideOk: document.documentElement.scrollWidth <= window.innerWidth + 1,
  }))()`);
  check(dom.head === "专题配置", "配置页标题对", dom.head);
  check(dom.rows >= 3, "列表里有这几期", `${dom.rows}`);
  check(dom.ranks.includes("1") && dom.ranks.includes("2"), "推荐位角标显示", JSON.stringify(dom.ranks));
  check(dom.formFields >= 6 && dom.hasDate && dom.hasDeadline, "表单齐（含日期与截止）", `${dom.formFields}`);
  check(dom.opts === 10, "推荐位下拉 9 档 + 不占位", `${dom.opts}`);
  check(dom.wideOk === true, "配置页不横向溢出");
  await shot(PAGES + "v45-topic-admin.png");

  // 6) 表单真能改：把第一期改成已截止 + 约束换掉
  const patch = await admin.api("/api/admin/topics", {
    method: "PATCH",
    body: JSON.stringify({
      id: id1,
      title: "为一扇门拍三秒犹豫",
      brief: "门开还是不开，三秒内让观众替你决定。",
      shots: "1～2 个镜头",
      duration: "3～8 秒",
      ratio: "4:5 竖屏",
      activeDate: day(0),
      deadlineAt: d(-1),
      featuredRank: 2,
      status: "open",
    }),
  });
  check(patch.status === 200, "改一期（截止挪到昨天）", `${patch.status}`);

  // 7) 专题页：显示约束、截止、目录
  const page1 = await (await fetch(`${BASE}/topic?t=${id1}`)).text();
  check(page1.includes("为一扇门拍三秒犹豫"), "专题页显示这一期命题");
  check(page1.includes("1～2 个镜头") && page1.includes("4:5 竖屏"), "专题页用的是配置里的约束");
  check(page1.includes("本期已截止"), "过期的显示已截止");
  check(!page1.includes(">我也要交<"), "截止后收片按钮换成文案");
  check(page1.includes(`/topic?t=${id2}`), "目录里有另一期");
  check(page1.includes("topic-dir-item on"), "当前这期在目录里高亮");

  await send("Page.navigate", { url: `${BASE}/topic?t=${id1}` });
  await sleep(2600);
  await evaluate(`(() => { window.scrollTo(0, 0); return 1; })()`);
  await sleep(400);
  await shot(PAGES + "v45-topic-page.png");

  // 8) 下线：目录不再列它，页面仍能打开但仍是收片关闭
  const closeIt = await admin.api("/api/admin/topics", {
    method: "PATCH",
    body: JSON.stringify({
      id: id2,
      title: "常驻命题：一个人等电梯",
      brief: "无台词，靠站位说话。",
      shots: null,
      duration: null,
      ratio: null,
      activeDate: null,
      deadlineAt: null,
      featuredRank: 1,
      status: "closed",
    }),
  });
  check(closeIt.status === 200, "下线一期", `${closeIt.status}`);
  const listAfter = (await admin.api("/api/admin/topics")).json?.topics ?? [];
  check(listAfter.find((x) => x.id === id2)?.status === "closed", "列表里状态变下线");
  // 目录与右栏「热门专题」都不该再出现下线的那期 —— 用浏览器查，免得把别处的链接算进来
  await send("Page.navigate", { url: `${BASE}/topic?t=${id1}` });
  await sleep(2600);
  const gone = await evaluate(`(() => ({
    inDir: document.querySelectorAll('.topic-dir a[href="/topic?t=${id2}"]').length,
    inRail: [...document.querySelectorAll('.rrow')].filter((a) => (a.getAttribute("href") || "").includes("${id2}")).length,
  }))()`);
  check(gone.inDir === 0, "专题目录里不再出现下线的那期", JSON.stringify(gone));
  check(gone.inRail === 0, "右栏热门专题也不列下线的那期");

  // 9) 手机端：配置页单列
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await send("Page.navigate", { url: `${BASE}/admin/topics` });
  await sleep(2600);
  const mob = await evaluate(`(() => {
    const wrap = document.querySelector(".tp-wrap");
    if (!wrap) return null;
    return {
      cols: getComputedStyle(wrap).gridTemplateColumns.split(" ").length,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  })()`);
  check(!!mob && mob.cols === 1, "手机端列表与表单上下排", JSON.stringify(mob));
  check(!!mob && mob.overflow <= 1, "手机端不出屏", `overflow=${mob?.overflow}`);
  await shot(PAGES + "m45-topic-admin.png");

  // 10) 删除：空专题能删，不认识给 404
  for (const tid of made) {
    const del = await admin.api(`/api/admin/topics?id=${tid}`, { method: "DELETE" });
    if (del.status !== 200) check(false, "删一期", `${tid} ${del.status} ${del.text.slice(0, 80)}`);
  }
  check((await admin.api("/api/admin/topics?id=00000000-0000-4000-8000-000000000000", { method: "DELETE" })).status === 404, "删不存在的给 404");
  const left = (await admin.api("/api/admin/topics")).json?.topics ?? [];
  check(left.every((x) => !made.includes(x.id)), "测试建的那几期都清掉了");
  const fallbackPage = await (await fetch(`${BASE}/topic`)).text();
  check(fallbackPage.includes("专题") && fallbackPage.length > 2000, "删完 /topic 还能正常打开");

  console.log(failed === 0 ? "ALL PASS" : `${failed} FAILED`);
} catch (e) {
  console.error("FAILED: " + e.message);
  failed++;
} finally {
  try { ws?.close(); } catch {}
  try { child?.kill(); } catch {}
  process.exitCode = failed ? 1 : 0;
}
