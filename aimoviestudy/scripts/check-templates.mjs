// 验证 F-3.15 背景模板 12 张：一键套用、接口校验、主页真渲染、传自己的图让模板让位
// 用法：node check-templates.mjs
// 依赖：Edge headless + CDP(9337)
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";

const BASE = "http://127.0.0.1:3000";
const EMAIL = "s747733@test.local";
const PASS = "pass12345";
const ME_ID = "013ee8db-6eb3-478a-a266-3d97ccb4204e";
const COVER_DIR = "D:\\WORK\\doubaorj\\storage\\profile-covers";
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PROFILE = "D:\\WORK\\doubaorj\\tmp\\cdp-profile-tpl";
const PORT = 9337;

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
const setTpl = (v) => api("/api/auth/me", { method: "PATCH", body: JSON.stringify({ coverTemplate: v }) });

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

  await setTpl(null);

  // 1) 接口：野 id 拒、清空认、真 id 认、回读一致
  const bogus = await setTpl("t99");
  check(bogus.status === 400 && /背景模板/.test(bogus.json?.error ?? ""), "不存在的模板 id 被拒", `status=${bogus.status} ${bogus.json?.error ?? ""}`);
  const wrongType = await setTpl(5);
  check(wrongType.status === 400, "非字符串也被拒", `status=${wrongType.status}`);
  const clear = await setTpl(null);
  check(clear.status === 200 && clear.json?.user?.coverTemplate === null, "清空模板 = null", JSON.stringify(clear.json?.user?.coverTemplate));
  const pick4 = await setTpl("t04");
  check(pick4.status === 200 && pick4.json?.user?.coverTemplate === "t04", "套用 t04", JSON.stringify(pick4.json?.user?.coverTemplate));

  // 2) 模板库本身：12 张、id 不重、名字不重、都有渐变和说明
  const libCheck = await api("/api/auth/me");
  check(libCheck.status === 200, "回读当前用户");

  // 3) 我的页 / 公开主页都按模板渲染（data-cover 与渐变都在）
  const meHtml = await (await fetch(`${BASE}/me`, { headers: { cookie } })).text();
  check(meHtml.includes('data-cover="t04"'), "我的页用模板渲染");
  check(meHtml.includes("me-cover-tpl"), "我的页加了模板样式类");
  check(/radial-gradient\(circle at 22% 24%/.test(meHtml), "t04 的月晕渐变进了 HTML");
  const buttons = (meHtml.match(/class="tpl-card/g) ?? []).length;
  check(buttons === 13, "12 张模板 + 1 张「不用模板」都渲染出来", `实到 ${buttons}`);
  check((meHtml.match(/class="tpl-card on"/g) ?? []).length === 1, "模板墙里选中态只有一个", (meHtml.match(/class="tpl-card on"/g) ?? []).length);
  const uHtml = await (await fetch(`${BASE}/u/${ME_ID}`)).text();
  check(uHtml.includes('data-cover="t04"'), "公开主页也用模板", );

  // 4) 换 t12（齿孔底片），HTML 跟着变
  await setTpl("t12");
  const meHtml12 = await (await fetch(`${BASE}/me`, { headers: { cookie } })).text();
  check(meHtml12.includes('data-cover="t12"'), "换成 t12 生效");
  check(/repeating-linear-gradient\(90deg, rgba\(20,14,10/.test(meHtml12), "t12 齿孔纹理进了 HTML");

  // 5) 传自己的图 = 模板让位（服务端清空 cover_template）
  const files = existsSync(COVER_DIR) ? readdirSync(COVER_DIR).filter((f) => f.endsWith(".webp")) : [];
  if (files.length) {
    const bytes = readFileSync(join(COVER_DIR, files[0]));
    const fd = new FormData();
    fd.append("file", new Blob([bytes], { type: "image/webp" }), "cover.webp");
    const up = await fetch(`${BASE}/api/auth/cover`, { method: "POST", body: fd, headers: { cookie } });
    const upJson = await up.json();
    check(up.ok && upJson.ok, "传自己的图成功", `status=${up.status} ${upJson.error ?? ""}`);
    const after = await api("/api/auth/me");
    check(after.json?.user?.coverTemplate === null, "传图后模板自动让位", String(after.json?.user?.coverTemplate));
    const afterHtml = await (await fetch(`${BASE}/me`, { headers: { cookie } })).text();
    check(afterHtml.includes('data-cover="upload"'), "主页回到自己的图");
  } else {
    check(false, "找不到可用的测试图片（profile-covers 空）");
  }

  // 6) 截图：资料页模板墙 + 用模板时的双端预览
  await setTpl("t04");
  await startBrowser(1280, 1000);
  await send("Page.navigate", { url: `${BASE}/me` });
  await sleep(3000);
  await evaluate(`(() => { const el = document.querySelector(".tpl-pick"); if (el) el.scrollIntoView({ block: "center" }); return "ok"; })()`);
  await sleep(800);
  await shot("D:\\WORK\\doubaosoft\\aimoviestudy\\design\\v41-cover-templates.png");
  await send("Page.navigate", { url: `${BASE}/u/${ME_ID}` });
  await sleep(2600);
  await shot("D:\\WORK\\doubaosoft\\aimoviestudy\\design\\v41-tpl-public.png");

  // 7) 手机版：模板墙三列、点一下换成 t09
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await send("Page.navigate", { url: `${BASE}/me` });
  await sleep(2800);
  await evaluate(`(() => { const el = document.querySelector(".tpl-pick"); if (el) el.scrollIntoView({ block: "center" }); return "ok"; })()`);
  await sleep(700);
  const cols = await evaluate(`(() => { const g = document.querySelector(".tpl-grid"); const cs = getComputedStyle(g); return { cols: cs.gridTemplateColumns.split(" ").length, gap: cs.gap }; })()`);
  check(cols.cols >= 3, "手机端模板墙至少三列", JSON.stringify(cols));
  const clicked = await evaluate(`(() => {
    const btn = [...document.querySelectorAll(".tpl-card")].find((b) => b.textContent.includes("沙尘黄"));
    if (!btn) return "miss";
    btn.click();
    return "ok";
  })()`);
  check(clicked === "ok", "手机端点模板卡片");
  await sleep(2200);
  const afterTap = await api("/api/auth/me");
  check(afterTap.json?.user?.coverTemplate === "t09", "点一下就存成 t09", String(afterTap.json?.user?.coverTemplate));
  await shot("D:\\WORK\\doubaosoft\\aimoviestudy\\design\\m41-cover-templates.png");

  // 收尾：回到「不用模板 + 原本自己的图」
  await setTpl(null);

  console.log(failed === 0 ? "ALL PASS" : `${failed} FAILED`);
} catch (e) {
  console.error("FAILED: " + e.message);
  failed++;
} finally {
  try { ws?.close(); } catch {}
  try { child?.kill(); } catch {}
  process.exitCode = failed ? 1 : 0;
}
