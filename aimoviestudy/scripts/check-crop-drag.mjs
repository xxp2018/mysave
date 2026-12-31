// 验证 F-3.11 拖拽裁切 + F-3.14 双端预览：真浏览器按下-上拖-松开，看存进去的值是否变了
// 用法：node check-crop-drag.mjs
// 依赖：Edge headless + CDP(9334)，库里有背景图的测试账号
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";

const BASE = "http://127.0.0.1:3000";
const EMAIL = "s747733@test.local";
const PASS = "pass12345";
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PROFILE = "D:\\WORK\\doubaorj\\tmp\\cdp-profile-crop";
const PORT = 9334;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (ok, name, detail = "") => console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
let failed = 0;
const check = (ok, name, detail) => { if (!ok) failed++; log(ok, name, detail); };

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
  await send("Emulation.setDeviceMetricsOverride", {
    width, height, deviceScaleFactor: width < 600 ? 2 : 1, mobile: width < 600,
  });
}

async function shot(out) {
  const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  if (!existsSync(dirname(out))) mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, Buffer.from(r.data, "base64"));
}

try {
  // 0) 登录
  const login = await api("/api/auth/login", { method: "POST", body: JSON.stringify({ email: EMAIL, password: PASS }) });
  check(login.status === 200 && !!cookie, "登录测试账号", cookie ? "" : login.text.slice(0, 120));
  if (!cookie) throw new Error("没有会话 cookie，后面没法测");

  // 1) 接口校验：越界 y 拒、正常 y 收、老预设仍认
  const bad = await api("/api/auth/me", { method: "PATCH", body: JSON.stringify({ coverCrop: "y120" }) });
  check(bad.status === 400 && /y0/.test(bad.json?.error ?? ""), "y120 越界被拒", `status=${bad.status} ${bad.json?.error ?? ""}`);
  const garbage = await api("/api/auth/me", { method: "PATCH", body: JSON.stringify({ coverCrop: "middle" }) });
  check(garbage.status === 400, "乱七八糟的值被拒", `status=${garbage.status}`);
  const okPreset = await api("/api/auth/me", { method: "PATCH", body: JSON.stringify({ coverCrop: "top" }) });
  check(okPreset.status === 200, "老数据 top 仍可写", `status=${okPreset.status}`);
  const okY = await api("/api/auth/me", { method: "PATCH", body: JSON.stringify({ coverCrop: "y30" }) });
  check(okY.status === 200, "y30 可写", `status=${okY.status}`);
  const readBack = await api("/api/auth/me");
  check(readBack.json?.user?.coverCrop === "y30", "回读取景值", readBack.json?.user?.coverCrop);

  // 2) 真浏览器拖拽
  await startBrowser(1280, 1000);
  await send("Page.navigate", { url: `${BASE}/me` });
  await sleep(2800);
  const box = await evaluate(`(() => {
    const el = document.querySelector(".me-form .cover-prev.draggable");
    if (!el) return null;
    el.scrollIntoView({ block: "center" });
    return "found";
  })()`);
  check(box === "found", "资料页找到可拖拽的取景框");
  await sleep(600);
  const rect = await evaluate(`(() => {
    const el = document.querySelector(".me-form .cover-prev.draggable");
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, h: r.height, pre: el.getAttribute("aria-valuenow") };
  })()`);
  const before = Number(rect.pre);
  // 直接操纵：往上推画面 = 露出下段，百分比应变大
  const startY = rect.y;
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: rect.x, y: startY, button: "left", buttons: 1, clickCount: 1, pointerType: "mouse" });
  await sleep(120);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: rect.x, y: startY - rect.h * 0.18, button: "left", buttons: 1, pointerType: "mouse" });
  await sleep(200);
  const midLive = await evaluate(`(() => Number(document.querySelector(".me-form .cover-prev.draggable").getAttribute("aria-valuenow")))()`);
  check(midLive > before + 5, "拖动过程中预览实时变", `before=${before}拖动中=${midLive}`);
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: rect.x, y: startY - rect.h * 0.18, button: "left", buttons: 0, clickCount: 1, pointerType: "mouse" });
  await sleep(1600);
  const saved = await api("/api/auth/me");
  const savedCrop = saved.json?.user?.coverCrop ?? "";
  const savedY = Number(/^y(\d+)$/.exec(savedCrop)?.[1] ?? NaN);
  check(/^y\d+$/.test(savedCrop) && savedY > before + 5, "松手自动存成 y 百分比", `存了 ${savedCrop}`);

  // 3) 双端预览跟着同一个值走
  const prev = await evaluate(`(() => {
    const boxes = [...document.querySelectorAll(".cover-look-box i")];
    return boxes.map((b) => getComputedStyle(b).backgroundPosition);
  })()`);
  check(Array.isArray(prev) && prev.length === 2 && prev[0] === prev[1] && prev[0].includes(String(savedY)),
    "桌面/手机两块预览取景一致", JSON.stringify(prev));
  const labels = await evaluate(`(() => [...document.querySelectorAll(".cover-look-item > span")].map((s) => s.textContent))()`);
  check(JSON.stringify(labels) === JSON.stringify(["桌面 · 16:9", "手机 · 4:3"]), "预览标注", JSON.stringify(labels));

  // 4) 键盘也能调（无障碍：滑块角色 + 上下键）
  await evaluate(`(() => { const el = document.querySelector(".me-form .cover-prev.draggable"); el.focus(); return "ok"; })()`);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
  await sleep(1400);
  const afterKey = await api("/api/auth/me");
  const keyCrop = afterKey.json?.user?.coverCrop ?? "";
  check(/^y\d+$/.test(keyCrop) && Number(keyCrop.slice(1)) === Math.min(100, savedY + 5), "下键一次 +5% 并存下来", `${savedCrop} → ${keyCrop}`);

  await shot("D:\\WORK\\doubaosoft\\aimoviestudy\\design\\v37-cover-crop.png");

  // 5) 主页读到的 position 和资料页一致
  const meHtml = await (await fetch(`${BASE}/me`, { headers: { cookie } })).text();
  check(meHtml.includes(`center ${keyCrop.slice(1)}%`), "我的页按存的百分比取景", `找 center ${keyCrop.slice(1)}%`);

  // 6) 手机版截图
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await send("Page.navigate", { url: `${BASE}/me` });
  await sleep(2600);
  await evaluate(`(() => { const el = document.querySelector(".me-form .cover-prev.draggable"); if (el) { el.scrollIntoView({ block: "center" }); window.scrollBy(0, 40); } return "ok"; })()`);
  await sleep(900);
  await shot("D:\\WORK\\doubaosoft\\aimoviestudy\\design\\m37-cover-crop.png");

  console.log(failed === 0 ? "ALL PASS" : `${failed} FAILED`);
} catch (e) {
  console.error("FAILED: " + e.message);
  failed++;
} finally {
  try { ws?.close(); } catch {}
  try { child?.kill(); } catch {}
  process.exitCode = failed ? 1 : 0;
}
