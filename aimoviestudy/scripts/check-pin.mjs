// 验证 F-3.13 作品置顶：最多 3 条、同权、排序、越权/私密拦截、主页角标
// 用法：node check-pin.mjs
// 依赖：Edge headless + CDP(9336)；库里提前备好 4 条该账号的公开片（见 run-pin-setup.sql）
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";

const BASE = "http://127.0.0.1:3000";
const EMAIL = "e2e72586@test.local";
const PASS = "pass12345";
const ME_ID = "f3c2da90-a07d-4091-9319-127bbdd31632";
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PROFILE = "D:\\WORK\\doubaorj\\tmp\\cdp-profile-pin";
const PORT = 9336;

// 置顶测试专用数据（setup 脚本里造的）
const A = "11111111-1111-4111-8111-111111111111"; // 置顶测试片 甲
const B = "22222222-2222-4222-8222-222222222222"; // 置顶测试片 乙
const C = "33333333-3333-4333-8333-333333333333"; // 置顶测试片 丙
const D = "44444444-4444-4444-8444-444444444444"; // 置顶测试片 丁（用来撞上限）
const PRIVATE = "a947e1e5-345a-48f6-8a5c-718218c8dc25"; // 本人私密片
const OTHERS = "1c6cc599-9714-46a5-90cc-a89854ac27f1"; // 别人的公开片

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, name, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
};

let cookie = "";
async function api(path, init = {}) {
  const res = await fetch(BASE + path, {
    ...init,
    headers: { "content-type": "application/json", cookie, ...(init.headers || {}) },
    redirect: "manual",
  });
  const setCookie = res.headers.getSetCookie?.() ?? [];
  const ses = setCookie.find((c) => c.startsWith("dy_session="));
  if (ses) cookie = ses.split(";")[0];
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}
const pin = (id) => api(`/api/videos/${id}/pin`, { method: "POST", body: "{}" });
const pinAt = (id, position) => api(`/api/videos/${id}/pin`, { method: "POST", body: JSON.stringify({ position }) });
const unpin = (id) => api(`/api/videos/${id}/pin`, { method: "DELETE" });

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
  await send("Network.enable");
  const [name, ...rest] = cookie.split("=");
  await send("Network.setCookie", { name, value: rest.join("="), domain: "127.0.0.1", path: "/" });
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: width < 600 ? 2 : 1, mobile: width < 600 });
}
async function shot(out) {
  const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  if (!existsSync(dirname(out))) mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, Buffer.from(r.data, "base64"));
}

try {
  const login = await api("/api/auth/login", { method: "POST", body: JSON.stringify({ email: EMAIL, password: PASS }) });
  check(login.status === 200 && !!cookie, "登录测试账号", cookie ? "" : login.text.slice(0, 120));
  if (!cookie) throw new Error("没有会话 cookie");

  // 先清空历史置顶，保证从零开始
  for (const v of [A, B, C, D]) await unpin(v);

  // 1) 三种拦截：别人的、私密的、不存在的
  const others = await pin(OTHERS);
  check(others.status === 403 && /自己的片子/.test(others.json?.error ?? ""), "不能置顶别人的片子", `status=${others.status} ${others.json?.error ?? ""}`);
  const priv = await pin(PRIVATE);
  check(priv.status === 400 && /公开/.test(priv.json?.error ?? ""), "私密片不能置顶", `status=${priv.status} ${priv.json?.error ?? ""}`);
  const ghost = await pin("99999999-9999-4999-8999-999999999999");
  check(ghost.status === 400, "不存在的片子被拒", `status=${ghost.status}`);

  // 2) 依次占位：1、2，指定已被占的 1 应 409
  const p1 = await pin(A);
  check(p1.status === 200 && p1.json?.pinPosition === 1, "第一条自动占 1 位", JSON.stringify(p1.json));
  const p2 = await pin(B);
  check(p2.status === 200 && p2.json?.pinPosition === 2, "第二条自动占 2 位", JSON.stringify(p2.json));
  const clash = await pinAt(C, 1);
  check(clash.status === 409 && /第 1 位/.test(clash.json?.error ?? ""), "指定冲突位置被拒", `status=${clash.status} ${clash.json?.error ?? ""}`);

  // 3) 第三条占 3，第四条撞上限
  const p3 = await pin(C);
  check(p3.status === 200 && p3.json?.pinPosition === 3, "第三条自动占 3 位", JSON.stringify(p3.json));
  const full = await pin(D);
  check(full.status === 409 && /最多置顶 3 条/.test(full.json?.error ?? ""), "第 4 条被 3 条上限挡住", `status=${full.status} ${full.json?.error ?? ""}`);

  // 4) 重复置顶同一条不报错（幂等）
  const again = await pin(A);
  check(again.status === 200 && again.json?.pinPosition === 1, "重复置顶幂等", JSON.stringify(again.json));

  // 5) 我的页：置顶的排前面 + 有「已置顶」开关 + 私密片开关不可用
  const meHtml = await (await fetch(`${BASE}/me`, { headers: { cookie } })).text();
  const idxA = meHtml.indexOf("置顶测试片 甲");
  const idxB = meHtml.indexOf("置顶测试片 乙");
  const idxC = meHtml.indexOf("置顶测试片 丙");
  const idxD = meHtml.indexOf("置顶测试片 丁");
  check(idxA > 0 && idxA < idxB && idxB < idxC, "置顶三条按 1→2→3 排在最前", `甲${idxA} 乙${idxB} 丙${idxC}`);
  check(idxD > idxC, "没置顶的排后面", `丁${idxD}`);
  check((meHtml.match(/已置顶/g) ?? []).length >= 3, "置顶中的开关显示已置顶");
  check(/pin-btn[^>]*disabled/.test(meHtml), "私密/未发布片的置顶开关禁用");

  // 6) 公开主页：角标「置顶」+ 顺序一致
  const uHtml = await (await fetch(`${BASE}/u/${ME_ID}`)).text();
  check(uHtml.includes("me-badge pin"), "公开主页有置顶角标");
  const uA = uHtml.indexOf("置顶测试片 甲");
  const uB = uHtml.indexOf("置顶测试片 乙");
  check(uA > 0 && uA < uB, "公开主页置顶也在最前", `甲${uA} 乙${uB}`);

  // 7) 截图（桌面）
  await startBrowser(1280, 980);
  await send("Page.navigate", { url: `${BASE}/me` });
  await sleep(2800);
  await evaluate(`(() => { const el = [...document.querySelectorAll(".me-row-wrap")].find((r) => r.textContent.includes("置顶测试片 甲")); if (el) el.scrollIntoView({ block: "center" }); return "ok"; })()`);
  await sleep(700);
  await shot("D:\\WORK\\doubaosoft\\aimoviestudy\\design\\v40-video-pin-me.png");
  await send("Page.navigate", { url: `${BASE}/u/${ME_ID}` });
  await sleep(2600);
  await shot("D:\\WORK\\doubaosoft\\aimoviestudy\\design\\v40-video-pin-public.png");

  // 8) 手机版
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await send("Page.navigate", { url: `${BASE}/me` });
  await sleep(2600);
  await evaluate(`(() => { const el = [...document.querySelectorAll(".me-row-wrap")].find((r) => r.textContent.includes("置顶测试片 甲")); if (el) el.scrollIntoView({ block: "center" }); return "ok"; })()`);
  await sleep(800);
  await shot("D:\\WORK\\doubaosoft\\aimoviestudy\\design\\m40-video-pin-me.png");

  // 9) 取消置顶：空出 1 位给丁
  const off = await unpin(A);
  check(off.status === 200 && off.json?.pinPosition === null, "取消置顶", JSON.stringify(off.json));
  const d1 = await pinAt(D, 1);
  check(d1.status === 200 && d1.json?.pinPosition === 1, "空出的 1 位可被别的片子接管", JSON.stringify(d1.json));

  // 收尾：全部取消，别把测试态留在库里
  for (const v of [A, B, C, D]) await unpin(v);

  console.log(failed === 0 ? "ALL PASS" : `${failed} FAILED`);
} catch (e) {
  console.error("FAILED: " + e.message);
  failed++;
} finally {
  try { ws?.close(); } catch {}
  try { child?.kill(); } catch {}
  process.exitCode = failed ? 1 : 0;
}
