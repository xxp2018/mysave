// 验证成本看板（需求 12 章「成本看板（ai_cost_log + 存储与 CDN 用量）」、11.8 每次调用记 token 与金额）
// 用法：node check-cost-board.mjs
// 依赖：Edge headless + CDP(9340)
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";

const BASE = "http://127.0.0.1:3000";
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PROFILE = "D:\\WORK\\doubaorj\\tmp\\cdp-profile-cost";
const PORT = 9340;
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

/** 纯 fetch 会话：记账 API 的权限走 cookie，不需要浏览器 */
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

const post = (c, body) => c.api("/api/ai/cost", { method: "POST", body: JSON.stringify(body) });

const created = [];

try {
  await startBrowser(1280, 980);

  // 0) 没登录：读被挡、写被挡
  const anon = makeClient();
  check((await anon.api("/api/ai/cost")).status === 403, "未登录读看板被拒");
  check((await post(anon, { scene: "diagnosis", model: "x", inputTokens: 1, outputTokens: 1 })).status === 401, "未登录记账被拒");

  // 1) 普通用户也不行
  const plain = makeClient();
  await plain.login(PLAIN.email);
  check((await plain.api("/api/ai/cost")).status === 403, "普通用户读看板被拒");
  check((await post(plain, { scene: "diagnosis", model: "x", inputTokens: 1, outputTokens: 1 })).status === 403, "普通用户记账被拒");

  // 2) 管理员：按价格表估一笔
  const admin = makeClient();
  await admin.login(ADMIN.email);
  const r1 = await post(admin, { scene: "diagnosis", model: "doubao-seed-1.6-flash", inputTokens: 18000, outputTokens: 1200 });
  check(r1.status === 201, "管理员记一笔深度诊断", `${r1.status} ${r1.text.slice(0, 120)}`);
  if (r1.json?.id) created.push(r1.json.id);
  check(r1.json?.costCny === 0.0045, "按吨价估出金额", `cost=${r1.json?.costCny}`);
  check(r1.json?.estimated === true, "没传金额就标成估算");

  // 3) 校验：野场景、负 token、非法金额
  check((await post(admin, { scene: "vibe", model: "x", inputTokens: 1 })).status === 400, "野场景被拒");
  check((await post(admin, { scene: "analysis", model: "" })).status === 400, "缺模型被拒");
  check((await post(admin, { scene: "analysis", model: "x", inputTokens: -3 })).status === 400, "负 token 被拒");
  check((await post(admin, { scene: "analysis", model: "x", costCny: -1 })).status === 400, "负金额被拒");

  // 4) 再记几笔，凑出分组与近 7 天
  const r2 = await post(admin, { scene: "analysis", model: "doubao-seed-1.6-flash", inputTokens: 6000, outputTokens: 400 });
  const r3 = await post(admin, { scene: "asr", model: "deepseek-v3", inputTokens: 0, outputTokens: 900 });
  const r4 = await post(admin, { scene: "diagnosis", model: "deepseek-v3", costCny: 0.12 });
  for (const r of [r2, r3, r4]) if (r.json?.id) created.push(r.json.id);
  check([r2, r3, r4].every((r) => r.status === 201), "再记 3 笔（跨场景跨模型）");
  check(r4.json?.estimated === false, "手动金额不标估算");

  // 5) 看板 JSON：合计、分组、7 天
  const board = (await admin.api("/api/ai/cost")).json?.board;
  check(!!board, "管理员能读看板 JSON");
  const expect = Math.round((0.0045 + 0.0015 + 0.0072 + 0.12) * 1e6) / 1e6;
  check(Math.abs((board?.monthCostCny ?? -1) - expect) < 1e-6, "本月合计 = 各笔之和", `到 ${board?.monthCostCny}，应 ${expect}`);
  check(board?.scenes?.length === 3, "按场景分 3 组", JSON.stringify(board?.scenes?.map((s) => s.scene)));
  check(board?.scenes?.[0]?.scene === "diagnosis", "花钱最多的场景排第一", board?.scenes?.[0]?.label);
  check(board?.models?.length === 2, "按模型分 2 组");
  check(board?.days?.length === 7, "近 7 天有 7 格");
  check(board?.details?.length >= 4, "台账明细有行", `${board?.details?.length}`);
  check((board?.storage?.totalBytes ?? 0) > 0, "量到了存储占用", `${board?.storage?.totalBytes} B`);
  check(Array.isArray(board?.kpis) && board.kpis.length === 4, "4 个 KPI");

  // 6) /admin 页面：人在浏览器里看得到
  await send("Page.navigate", { url: `${BASE}/` });
  await sleep(1200);
  const logged = await evaluate(`(async () => {
    const r = await fetch("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(${JSON.stringify({ email: ADMIN.email, password: PASS })}) });
    return r.status;
  })()`);
  check(logged === 200, "浏览器里登录管理员", `status=${logged}`);
  await send("Page.navigate", { url: `${BASE}/admin` });
  await sleep(3000);
  const dom = await evaluate(`(() => {
    const t = (s) => document.querySelector(s);
    const txt = document.body.innerText;
    return {
      has: txt.includes("成本看板"),
      month: t(".cb-month b")?.textContent ?? "",
      kpis: document.querySelectorAll(".cb-kpis .db-card").length,
      scenes: [...document.querySelectorAll(".cb-panel")][0]?.querySelectorAll(".cb-bars li").length ?? 0,
      sceneNames: [...document.querySelectorAll(".cb-panel")][0] ? [...[...document.querySelectorAll(".cb-panel")][0].querySelectorAll(".cb-bl")].map((b) => b.textContent) : [],
      days: document.querySelectorAll(".cb-day").length,
      storageRows: document.querySelectorAll(".cb-store li").length,
      rows: document.querySelectorAll(".cb-table tbody tr").length,
      budget: t(".cb-month span")?.textContent ?? "",
      storeText: [...document.querySelectorAll(".cb-store li")].map((li) => li.textContent).join(" "),
      wideOk: document.documentElement.scrollWidth <= window.innerWidth + 1,
    };
  })()`);
  check(dom.has === true, "页面有成本看板");
  check(dom.kpis === 4, "4 张 KPI 卡", `${dom.kpis}`);
  check(dom.days === 7, "近 7 天 7 格柱", `${dom.days}`);
  check(dom.rows >= 4, "台账明细表有行", `${dom.rows}`);
  check(dom.sceneNames.includes("深度诊断") && dom.sceneNames.includes("语音转字幕"), "场景用的是中文名", JSON.stringify(dom.sceneNames));
  check(/预算/.test(dom.budget), "预算文案在", dom.budget);
  check(dom.storageRows >= 2, "存储构成按目录列出", `${dom.storageRows}`);
  check(/输出|GB|MB/.test(dom.storeText) || dom.storeText.length > 0, "存储有体积文案", dom.storeText.slice(0, 80));
  check(dom.wideOk === true, "桌面端不横向溢出");
  check(dom.month.startsWith("¥"), "本月支出显示成钱", dom.month);
  await evaluate(`(() => {
    document.querySelector(".cb-sec")?.scrollIntoView({ block: "start" });
    return "ok";
  })()`);
  await sleep(500);
  await shot(PAGES + "v44-cost-board.png");

  // 7) 手机端：面板改单列、不出屏
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await send("Page.navigate", { url: `${BASE}/admin#cost` });
  await sleep(2600);
  const mob = await evaluate(`(() => {
    const sec = document.querySelector(".cb-sec");
    if (!sec) return null;
    const cols = getComputedStyle(document.querySelector(".cb-panels")).gridTemplateColumns.split(" ").length;
    return {
      cols,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      kpis: document.querySelectorAll(".cb-kpis .db-card").length,
      secTop: Math.round(sec.getBoundingClientRect().top),
    };
  })()`);
  check(!!mob && mob.cols === 1, "手机端面板单列", JSON.stringify(mob));
  check(!!mob && mob.overflow <= 1, "手机端不出屏", `overflow=${mob?.overflow}`);
  await evaluate(`(() => {
    document.querySelector(".cb-sec")?.scrollIntoView({ block: "start" });
    return "ok";
  })()`);
  await sleep(400);
  await shot(PAGES + "m44-cost-board.png");

  // 8) 记错了能删：删掉本轮全部，看板回到干净
  for (const cid of created) {
    const d = await admin.api(`/api/ai/cost?id=${cid}`, { method: "DELETE" });
    if (d.status !== 200) check(false, "删一笔台账", `${cid} ${d.status} ${d.text.slice(0, 80)}`);
  }
  const delN = (await admin.api("/api/ai/cost?id=not-a-real-id", { method: "DELETE" })).status;
  check(delN === 404, "删不存在的给 404", `${delN}`);
  const after = (await admin.api("/api/ai/cost")).json?.board;
  check(after?.callsMonth === 0, "清完后台账归零", `calls=${after?.callsMonth} money=${after?.monthCostCny}`);

  console.log(failed === 0 ? "ALL PASS" : `${failed} FAILED`);
} catch (e) {
  console.error("FAILED: " + e.message);
  failed++;
} finally {
  try { ws?.close(); } catch {}
  try { child?.kill(); } catch {}
  process.exitCode = failed ? 1 : 0;
}
