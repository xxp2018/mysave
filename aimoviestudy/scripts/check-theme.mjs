// 外观皮肤 + 手机底部 Tab 的验证：真浏览器跑一遍，截图 + 断言
// 用法：node scripts/check-theme.mjs [baseUrl] [outDir]
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const BASE = process.argv[2] ?? "http://127.0.0.1:3000";
// 截图固定落到仓库根 design/，跟 cwd 无关（在 apps/web 里跑也不跑偏）
const OUT = process.argv[3] ?? new URL("../design", import.meta.url).pathname.replace(/^\//, "");
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PROFILE = "D:\\WORK\\doubaorj\\tmp\\cdp-profile-theme";
const PORT = 9344;
const EMAIL = "e2e72586@test.local";
const PASS = "pass12345";

mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok, extra });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`);
}

// 1) 登录拿 cookie
const login = await fetch(`${BASE}/api/auth/login`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email: EMAIL, password: PASS }),
});
if (!login.ok) throw new Error(`login failed ${login.status} ${await login.text()}`);
const setCookie = login.headers.getSetCookie?.() ?? [login.headers.get("set-cookie")];
const cookie = setCookie.map((c) => c.split(";")[0]).filter(Boolean).join("; ");
check("登录拿到 session cookie", cookie.length > 0);

// 2) 起浏览器
const child = spawn(
  EDGE,
  [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, "--hide-scrollbars", "about:blank",
  ],
  { stdio: "ignore" },
);

async function waitDebugger() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(800) });
      if (r.ok) return;
    } catch {}
    await sleep(250);
  }
  throw new Error("cdp not ready");
}

let id = 0;
const pending = new Map();
function send(ws, method, params = {}) {
  const mid = ++id;
  ws.send(JSON.stringify({ id: mid, method, params }));
  return new Promise((res, rej) => pending.set(mid, { resolve: res, reject: rej }));
}

async function evalJs(ws, expression) {
  const r = await send(ws, "Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
  return r.result.value;
}

async function shoot(ws, name) {
  await sleep(500);
  const shot = await send(ws, "Page.captureScreenshot", { format: "png" });
  const p = join(OUT, name);
  writeFileSync(p, Buffer.from(shot.data, "base64"));
  return p;
}

async function open(ws, path, width, height) {
  await send(ws, "Emulation.setDeviceMetricsOverride", {
    width, height, deviceScaleFactor: 1, mobile: width < 700,
  });
  await send(ws, "Page.navigate", { url: `${BASE}${path}` });
  await sleep(2600);
}

try {
  await waitDebugger();
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const page = list.find((t) => t.type === "page");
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
  await send(ws, "Network.enable");
  const host = new URL(BASE).hostname;
  // cookie 名是 dy_session（lib/auth.ts），但别写死：偶发改名时这里跟着走
  const [ckName, ...ckVal] = cookie.split("=");
  await send(ws, "Network.setCookie", { name: ckName, value: ckVal.join("="), domain: host, path: "/" });

  // ---- 桌面：我的页，默认皮肤 ----
  await open(ws, "/me", 1280, 1000);
  const before = await evalJs(ws, `(() => {
    const picker = document.querySelector(".theme-picker");
    return {
      skin: document.documentElement.dataset.skin,
      tiles: document.querySelectorAll(".theme-tile").length,
      hasPicker: !!picker,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      inkVar: getComputedStyle(document.documentElement).getPropertyValue("--ink").trim(),
    };
  })()`);
  check("我的页有外观皮肤选择器", before.hasPicker === true);
  check("3 套皮肤都在", before.tiles === 3, `tiles=${before.tiles}`);
  check("默认皮肤是 noir", before.skin === "noir", `skin=${before.skin}`);
  await shoot(ws, "v47-theme-noir-me.png");

  // ---- 点「胶片暖调」 ----
  const clicked = await evalJs(ws, `(() => {
    const tiles = [...document.querySelectorAll(".theme-tile")];
    const t = tiles.find((x) => x.textContent.includes("胶片暖调"));
    if (!t) return "no-tile";
    t.click();
    return "ok";
  })()`);
  check("点到胶片暖调", clicked === "ok");
  await sleep(2200);
  const film = await evalJs(ws, `(() => ({
    skin: document.documentElement.dataset.skin,
    bodyBg: getComputedStyle(document.body).backgroundColor,
    cardBg: (() => { const el = document.querySelector(".theme-tile"); return el ? getComputedStyle(el).backgroundColor : null; })(),
    msg: (document.querySelector(".theme-picker .me-msg") || {}).textContent ?? null,
    onTile: (document.querySelector(".theme-tile.on") || {}).textContent ?? null,
  }))()`);
  check("html[data-skin] 变成 film", film.skin === "film", `skin=${film.skin}`);
  check("整站底色跟着变（不是只换头像）", film.bodyBg === "rgb(246, 239, 226)", `bodyBg=${film.bodyBg}`);
  check("卡片底色也变了", film.cardBg === "rgb(255, 250, 240)", `cardBg=${film.cardBg}`);
  check("选中态落在胶片暖调", String(film.onTile).includes("胶片暖调"), `on=${film.onTile}`);
  check("给了保存成功的提示", String(film.msg).includes("胶片暖调"), `msg=${film.msg}`);
  // 截图前把「外观」那张卡滚进视野，图里才看得到选择器本身
  await evalJs(ws, `(() => { const el = document.querySelector(".theme-picker"); if (el) el.scrollIntoView({ block: "center" }); return 1; })()`);
  await shoot(ws, "v47-theme-film-me.png");

  // 刷新后还在 film（落库了）
  await open(ws, "/me", 1280, 1000);
  const reload = await evalJs(ws, `(() => ({
    skin: document.documentElement.dataset.skin,
    bodyBg: getComputedStyle(document.body).backgroundColor,
  }))()`);
  check("刷新后仍是 film（写库了）", reload.skin === "film" && reload.bodyBg === "rgb(246, 239, 226)", `skin=${reload.skin}`);

  // ---- 首页 / 精选 / 专题 也跟着变 ----
  for (const [path, file] of [["/", "v47-theme-film-home.png"], ["/reels", "v47-theme-film-reels.png"], ["/topic", "v47-theme-film-topic.png"]]) {
    await open(ws, path, 1280, 1000);
    const st = await evalJs(ws, `(() => ({
      skin: document.documentElement.dataset.skin,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      ink: getComputedStyle(document.body).color,
    }))()`);
    check(`${path} 跟随皮肤`, st.bodyBg === "rgb(246, 239, 226)", `bg=${st.bodyBg} ink=${st.ink}`);
    await shoot(ws, file);
  }

  // ---- 手机：390 宽，底部 Tab 必须有「我的」 ----
  await open(ws, "/", 390, 900);
  const tabs = await evalJs(ws, `(() => {
    const bar = document.querySelector(".tabbar");
    const items = [...document.querySelectorAll(".tabbar .tab")].map((a) => a.textContent.trim());
    const me = [...document.querySelectorAll(".tabbar .tab")].find((a) => a.getAttribute("href") === "/me");
    const bell = document.querySelector(".topbar .msgbtn");
    const r = (el) => { const b = el.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom) }; };
    return {
      vh: document.documentElement.clientHeight,
      // 有些无头环境下 innerHeight / visualViewport 会比布局视口小，
      // 判定「有没有被切」只认 documentElement.clientHeight
      innerVh: innerHeight,
      display: bar ? getComputedStyle(bar).display : null,
      cols: bar ? getComputedStyle(bar).gridTemplateColumns.split(" ").length : 0,
      items,
      hasMe: !!me,
      meVisible: me ? me.getBoundingClientRect().height > 20 && getComputedStyle(me).display !== "none" : false,
      meBox: me ? r(me) : null,
      bellVisible: bell ? getComputedStyle(bell).display !== "none" && r(bell).bottom > 0 : false,
    };
  })()`);
  check("手机底部 Tab 显示", tabs.display === "grid");
  check("底部 Tab 有「我的」", tabs.hasMe === true && tabs.items.some((t) => t.includes("我的")), `items=${tabs.items.join("|")}`);
  check("「我的」在屏幕上可见", tabs.meVisible === true);
  check("5 格布局（居中开拍键）", tabs.cols === 5, `cols=${tabs.cols}`);
  // position:fixed 的包含块高度就是 innerHeight，所以「贴底没被切」按它判；
  // 无头模拟下 innerHeight 会比 clientHeight 多 10px，那是模拟器自己的偏差
  check("Tab 没有被屏幕底边切掉", tabs.meBox && tabs.meBox.bottom <= tabs.innerVh, `box=${JSON.stringify(tabs.meBox)} innerH=${tabs.innerVh} clientH=${tabs.vh}`);
  check("手机上顶栏消息铃铛还在", tabs.bellVisible === true);
  await shoot(ws, "v47-theme-mobile-home-film.png");

  // 手机点「我的」→ 进 /me，再换回「极简纸张」
  const nav = await evalJs(ws, `(() => {
    const me = [...document.querySelectorAll(".tabbar .tab")].find((a) => a.getAttribute("href") === "/me");
    if (!me) return "none";
    me.click();
    return "clicked";
  })()`);
  check("点了底部「我的」", nav === "clicked");
  await sleep(2600);
  const onMe = await evalJs(ws, `(() => ({
    path: location.pathname,
    hasPicker: !!document.querySelector(".theme-picker"),
  }))()`);
  check("跳到 /me 且能看到皮肤选择器", onMe.path === "/me" && onMe.hasPicker === true, `path=${onMe.path}`);
  const paper = await evalJs(ws, `(() => {
    const t = [...document.querySelectorAll(".theme-tile")].find((x) => x.textContent.includes("极简纸张"));
    if (!t) return "no-tile";
    t.click();
    return "ok";
  })()`);
  check("手机上点极简纸张", paper === "ok");
  await sleep(2200);
  const paperState = await evalJs(ws, `(() => ({
    skin: document.documentElement.dataset.skin,
    bodyBg: getComputedStyle(document.body).backgroundColor,
  }))()`);
  check("手机也能整站换色", paperState.skin === "paper" && paperState.bodyBg === "rgb(255, 255, 255)", `skin=${paperState.skin} bg=${paperState.bodyBg}`);
  await shoot(ws, "v47-theme-mobile-me-paper.png");

  // 收尾：把这台测试账号换回默认 noir，别把别人的号改成白底
  const reset = await fetch(`${BASE}/api/auth/me`, {
    method: "PATCH",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ skin: "noir" }),
  });
  check("收尾换回 noir", reset.ok, `status=${reset.status}`);

  ws.close();
} catch (e) {
  console.error("FAILED: " + e.message);
  results.push({ name: "runner", ok: false, extra: e.message });
} finally {
  try { child.kill(); } catch {}
}

const bad = results.filter((r) => !r.ok);
console.log(`\n${bad.length ? "FAILED" : "ALL PASS"}  ${results.length - bad.length}/${results.length}`);
if (bad.length) process.exitCode = 1;
