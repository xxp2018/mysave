// 验证 F-3.16 主页可见性与拉黑：公开/仅好友可见、互关才放行、拉黑双向生效
// 用法：node check-privacy.mjs
// 依赖：Edge headless + CDP(9338)；测试账号见下方常量
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";

const BASE = "http://127.0.0.1:3000";
const PASS = "pass12345";
const A = { email: "s747733@test.local", id: "013ee8db-6eb3-478a-a266-3d97ccb4204e", name: "互评乙" };
const B = { email: "s960427@test.local", id: "efc8c0c1-021a-415a-8297-06e451b92fef", name: "互评甲" };
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PROFILE = "D:\\WORK\\doubaorj\\tmp\\cdp-profile-priv";
const PORT = 9338;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, name, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
};

/** 每个账号一套 cookie，互不干扰 */
function session() {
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
  async function login(email) {
    return api("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password: PASS }) });
  }
  /** 关注接口是「切换」语义：确保=false 时按当前态补一次 */
  async function ensureFollow(target, want) {
    const r = await api(`/api/users/${target}/follow`, { method: "POST" });
    if (r.json?.following === want) return r;
    return api(`/api/users/${target}/follow`, { method: "POST" });
  }
  async function html(path) {
    const res = await fetch(BASE + path, { headers: { cookie }, redirect: "manual" });
    return res.text();
  }
  return { api, login, html, ensureFollow, get cookie() { return cookie; } };
}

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
async function startBrowser(width, height, cookie) {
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
  await send("Network.enable");
  if (cookie) {
    const [name, ...rest] = cookie.split("=");
    await send("Network.setCookie", { name, value: rest.join("="), domain: "127.0.0.1", path: "/" });
  }
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: width < 600 ? 2 : 1, mobile: width < 600 });
}
async function shot(out) {
  const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  if (!existsSync(dirname(out))) mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, Buffer.from(r.data, "base64"));
}

const PAGES = "D:\\WORK\\doubaosoft\\aimoviestudy\\design\\";
const a = session();
const b = session();

try {
  check((await a.login(A.email)).status === 200, "登录 A（互评乙）");
  check((await b.login(B.email)).status === 200, "登录 B（互评甲）");

  // 基线：两人都先公开，互不关注、互不拉黑
  await a.api(`/api/users/${B.id}/block`, { method: "DELETE" });
  await b.api(`/api/users/${A.id}/block`, { method: "DELETE" });
  await a.ensureFollow(B.id, false);
  await b.ensureFollow(A.id, false);
  await a.api("/api/auth/me", { method: "PATCH", body: JSON.stringify({ profileVisibility: "public" }) });
  await b.api("/api/auth/me", { method: "PATCH", body: JSON.stringify({ profileVisibility: "public" }) });

  // 1) 接口校验
  const bad = await b.api("/api/auth/me", { method: "PATCH", body: JSON.stringify({ profileVisibility: "secret" }) });
  check(bad.status === 400 && /公开|好友/.test(bad.json?.error ?? ""), "野值被拒", `status=${bad.status} ${bad.json?.error ?? ""}`);
  const toFriends = await b.api("/api/auth/me", { method: "PATCH", body: JSON.stringify({ profileVisibility: "friends" }) });
  check(toFriends.status === 200 && toFriends.json?.user?.profileVisibility === "friends", "B 切成仅好友可见", String(toFriends.json?.user?.profileVisibility));

  // 2) 未登录看：挡
  const anon = await (await fetch(`${BASE}/u/${B.id}`)).text();
  check(anon.includes("仅好友可见"), "未登录看到「仅好友可见」");
  check(!anon.includes("me-tabs"), "未登录看不到作品列表");

  // 3) 登录但没关注：仍挡
  const aView1 = await a.html(`/u/${B.id}`);
  check(aView1.includes("仅好友可见") && !aView1.includes("me-tabs"), "非好友登录后仍被挡");

  // 4) 单向关注：还挡（必须互关）
  const f1 = await a.ensureFollow(B.id, true);
  check(f1.status === 200, "A 关注 B", `status=${f1.status}`);
  const aView2 = await a.html(`/u/${B.id}`);
  check(aView2.includes("仅好友可见") && !aView2.includes("me-tabs"), "单向关注还不够，还是挡");

  // 5) 互关：放行
  const f2 = await b.ensureFollow(A.id, true);
  check(f2.status === 200, "B 回关 A", `status=${f2.status}`);
  const aView3 = await a.html(`/u/${B.id}`);
  check(!aView3.includes("仅好友可见") && aView3.includes("me-tabs"), "互关后能看到主页内容");

  // 6) 自己看自己：永远放行
  const bSelf = await b.html(`/u/${B.id}`);
  check(bSelf.includes("我的主页") && bSelf.includes("me-tabs"), "自己看自己不受限");

  // 7) 拉黑：双向都看不到
  const blk = await a.api(`/api/users/${B.id}/block`, { method: "POST" });
  check(blk.status === 200 && blk.json?.blocked === true, "A 拉黑 B", `status=${blk.status}`);
  const aSeeB = await a.html(`/u/${B.id}`);
  check(aSeeB.includes("这位同学的主页现在看不到"), "拉黑方也看不到对方（双向）");
  const bSeeA = await b.html(`/u/${A.id}`);
  check(bSeeA.includes("这位同学的主页现在看不到"), "被拉黑方同样看不到");
  const selfBlk = await a.api(`/api/users/${A.id}/block`, { method: "POST" });
  check(selfBlk.status === 400, "不能拉黑自己", `status=${selfBlk.status}`);

  // 8) 解除拉黑：恢复（B 仍是仅好友可见，所以 A 看到的是好友闸口）
  await a.api(`/api/users/${B.id}/block`, { method: "DELETE" });
  const aSeeB2 = await a.html(`/u/${B.id}`);
  check(!aSeeB2.includes("这位同学的主页现在看不到"), "解除拉黑后不再显示「看不到」");
  check(aSeeB2.includes("me-tabs"), "解除后互关好友照常看到主页");

  // 9) B 切回公开：谁都看得到
  await b.api("/api/auth/me", { method: "PATCH", body: JSON.stringify({ profileVisibility: "public" }) });
  const anon2 = await (await fetch(`${BASE}/u/${B.id}`)).text();
  check(anon2.includes("me-tabs"), "切回公开后未登录也能看");

  // 10) 页面截图：被挡住的样子 + 资料页可见性设置
  await b.api("/api/auth/me", { method: "PATCH", body: JSON.stringify({ profileVisibility: "friends" }) });
  await b.ensureFollow(A.id, false); // 让 A 落在「非好友」态
  await startBrowser(1280, 860, a.cookie);
  await send("Page.navigate", { url: `${BASE}/u/${B.id}` });
  await sleep(2600);
  await shot(PAGES + "v42-privacy-gate.png");
  await send("Page.navigate", { url: `${BASE}/me` });
  await sleep(2600);
  await evaluate(`(() => { const el = document.querySelector(".vis-pick"); if (el) el.scrollIntoView({ block: "center" }); return "ok"; })()`);
  await sleep(700);
  await shot(PAGES + "v42-privacy-setting.png");
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await send("Page.navigate", { url: `${BASE}/u/${B.id}` });
  await sleep(2400);
  await shot(PAGES + "m42-privacy-gate.png");

  // 收尾：都回到公开、解除所有关注与拉黑
  await b.api("/api/auth/me", { method: "PATCH", body: JSON.stringify({ profileVisibility: "public" }) });
  await a.ensureFollow(B.id, false);
  await b.ensureFollow(A.id, false);
  await a.api(`/api/users/${B.id}/block`, { method: "DELETE" });

  console.log(failed === 0 ? "ALL PASS" : `${failed} FAILED`);
} catch (e) {
  console.error("FAILED: " + e.message);
  failed++;
} finally {
  try { ws?.close(); } catch {}
  try { child?.kill(); } catch {}
  process.exitCode = failed ? 1 : 0;
}
