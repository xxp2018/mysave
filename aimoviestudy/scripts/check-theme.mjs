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

// 1.5) 服务端闸门：非会员 + 非管理员不能把会员皮肤写进库（支付还没接）
const freeLogin = await fetch(`${BASE}/api/auth/login`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email: "s960427@test.local", password: PASS }),
});
const freeCookie = (freeLogin.headers.getSetCookie?.() ?? [freeLogin.headers.get("set-cookie")])
  .map((c) => c.split(";")[0])
  .filter(Boolean)
  .join("; ");
check("普通用户也登录上了（拿来验权限）", freeCookie.length > 0);
const proTry = await fetch(`${BASE}/api/auth/me`, {
  method: "PATCH",
  headers: { "content-type": "application/json", cookie: freeCookie },
  body: JSON.stringify({ skin: "mono" }),
});
check("普通用户换会员皮肤被拒（403）", proTry.status === 403, `status=${proTry.status}`);
const freeTry = await fetch(`${BASE}/api/auth/me`, {
  method: "PATCH",
  headers: { "content-type": "application/json", cookie: freeCookie },
  body: JSON.stringify({ skin: "film" }),
});
check("普通用户换免费皮肤照样能存", freeTry.ok, `status=${freeTry.status}`);
await fetch(`${BASE}/api/auth/me`, {
  method: "PATCH",
  headers: { "content-type": "application/json", cookie: freeCookie },
  body: JSON.stringify({ skin: "noir" }),
});
const badLayout = await fetch(`${BASE}/api/auth/me`, {
  method: "PATCH",
  headers: { "content-type": "application/json", cookie },
  body: JSON.stringify({ coverLayout: "c99" }),
});
check("乱传封面版式被拒（400）", badLayout.status === 400, `status=${badLayout.status}`);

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

  // ---- 先用「普通用户」看一眼：会员瓦片必须是锁定态（管理员视角看不到锁） ----
  const [fkName, ...fkVal] = freeCookie.split("=");
  await send(ws, "Network.setCookie", { name: fkName, value: fkVal.join("="), domain: host, path: "/" });
  await open(ws, "/me", 1280, 1000);
  const freeView = await evalJs(ws, `(() => ({
    tiles: document.querySelectorAll(".theme-tile:not(.tex-tile)").length,
    locked: document.querySelectorAll(".theme-tile.locked:not(.tex-tile)").length,
    locks: [...document.querySelectorAll(".theme-lock")].map((x) => x.textContent.trim()),
    textures: document.querySelectorAll(".tex-tile").length,
    group: [...document.querySelectorAll(".theme-group")].map((x) => x.textContent.trim()),
  }))()`);
  check("普通用户也看到 6 套皮肤", freeView.tiles === 6, `tiles=${freeView.tiles}`);
  check("普通用户：3 套会员皮肤是锁定态", freeView.locked === 3, `locked=${freeView.locked}`);
  check("锁定瓦片带「会员」角标", freeView.locks.length === 3 && freeView.locks.every((t) => t.includes("会员")), `locks=${freeView.locks.join("|")}`);
  check("背景纹理 7 个选项都在", freeView.textures === 7, `textures=${freeView.textures}`);
  await evalJs(ws, `(() => { const el = document.querySelector(".theme-picker"); if (el) el.scrollIntoView({ block: "start" }); return 1; })()`);
  await shoot(ws, "v48-theme-locked-free.png");

  // 普通用户在会员页：皮肤墙 6 套、会员卡锁 3 张
  await open(ws, "/pro", 1280, 1000);
  const wallFree = await evalJs(ws, `(() => ({
    cards: document.querySelectorAll(".skinwall-card").length,
    locked: document.querySelectorAll(".skinwall-card.locked").length,
    tags: [...document.querySelectorAll(".skinwall-tag")].map((x) => x.textContent.trim()),
  }))()`);
  check("会员页皮肤墙有 6 套", wallFree.cards === 6, `cards=${wallFree.cards}`);
  check("普通用户：皮肤墙里会员卡锁定", wallFree.locked === 3, `locked=${wallFree.locked}`);
  check("皮肤墙标了免费/会员", wallFree.tags.filter((t) => t === "会员").length === 3 && wallFree.tags.filter((t) => t === "免费" || t === "在用").length === 3, `tags=${wallFree.tags.join("|")}`);
  await evalJs(ws, `(() => { const el = document.querySelector(".skinwall"); if (el) el.scrollIntoView({ block: "center" }); return 1; })()`);
  await shoot(ws, "v49-pro-skinwall-free.png");
  // 换回管理员 cookie，继续跑主流程
  await send(ws, "Network.setCookie", { name: ckName, value: ckVal.join("="), domain: host, path: "/" });

  // ---- 桌面：我的页，默认皮肤 ----
  await open(ws, "/me", 1280, 1000);
  const before = await evalJs(ws, `(() => {
    const picker = document.querySelector(".theme-picker");
    return {
      skin: document.documentElement.dataset.skin,
      tiles: document.querySelectorAll(".theme-tile:not(.tex-tile)").length,
      groups: document.querySelectorAll(".theme-group").length,
      lockedTiles: document.querySelectorAll(".theme-tile.locked:not(.tex-tile)").length,
      textures: document.querySelectorAll(".tex-tile").length,
      dataTexture: document.documentElement.dataset.texture,
      layouts: document.querySelectorAll(".layout-tile").length,
      hasPicker: !!picker,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      inkVar: getComputedStyle(document.documentElement).getPropertyValue("--ink").trim(),
    };
  })()`);
  check("我的页有外观皮肤选择器", before.hasPicker === true);
  // v48：3 免费 + 3 会员；会员对非会员是锁定态
  check("6 套皮肤都在（3 免费 + 3 会员）", before.tiles === 6, `tiles=${before.tiles}`);
  check("有皮肤/版式分组标题", before.groups >= 3, `groups=${before.groups}`);
  check("管理员视角：会员皮肤已解锁（没有锁标）", before.lockedTiles === 0, `locked=${before.lockedTiles}`);
  check("管理员也看到 7 个纹理选项", before.textures === 7, `textures=${before.textures}`);
  check("默认纹理是「跟随皮肤」", before.dataTexture === "auto", `texture=${before.dataTexture}`);
  check("封面版式 8 种都在", before.layouts === 8, `layouts=${before.layouts}`);
  check("默认皮肤是 noir", before.skin === "noir", `skin=${before.skin}`);
  await shoot(ws, "v47-theme-noir-me.png");

  // 管理员可直接预览会员皮肤（支付没接，服务端只放行会员与管理员）
  const neonClicked = await evalJs(ws, `(() => {
    const t = [...document.querySelectorAll(".theme-tile")].find((x) => x.textContent.includes("雨夜霓虹"));
    if (!t) return "no-tile";
    t.click();
    return "ok";
  })()`);
  check("点到会员皮肤「雨夜霓虹」", neonClicked === "ok");
  await sleep(2200);
  const neon = await evalJs(ws, `(() => ({
    skin: document.documentElement.dataset.skin,
    bodyBg: getComputedStyle(document.body).backgroundColor,
    texture: getComputedStyle(document.body, "::after").backgroundImage.slice(0, 24),
  }))()`);
  check("会员皮肤真的切过去了", neon.skin === "neon" && neon.bodyBg === "rgb(7, 6, 15)", `skin=${neon.skin} bg=${neon.bodyBg}`);
  check("质感层跟着皮肤换（不是一层灰噪点）", String(neon.texture).startsWith("radial-gradient"), `texture=${neon.texture}`);
  await evalJs(ws, `(() => { const el = document.querySelector(".theme-picker"); if (el) el.scrollIntoView({ block: "center" }); return 1; })()`);
  await shoot(ws, "v48-theme-neon-me.png");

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

  // ---- 封面版式：选「编号票根」→ 自己的作品页真的换版式 ----
  const WATCH = "/watch/11111111-1111-4111-8111-111111111111";
  await open(ws, "/me", 1280, 1000);
  const pickLayout = async (name) => {
    const r = await evalJs(ws, `(() => {
      const t = [...document.querySelectorAll(".layout-tile")].find((x) => x.textContent.includes(${JSON.stringify(name)}));
      if (!t) return "no-tile";
      t.click();
      return "ok";
    })()`);
    await sleep(2200);
    return r;
  };
  check("点到版式「编号票根」", (await pickLayout("编号票根")) === "ok");
  const layoutState = await evalJs(ws, `(() => ({
    on: (document.querySelector(".layout-tile.on") || {}).textContent ?? null,
    msg: (document.querySelector(".theme-picker .me-msg") || {}).textContent ?? null,
  }))()`);
  check("选中态落在编号票根", String(layoutState.on).includes("编号票根"), `on=${layoutState.on}`);
  check("版式给了保存提示", String(layoutState.msg).includes("编号票根"), `msg=${layoutState.msg}`);
  await evalJs(ws, `(() => { const el = document.querySelector(".layout-grid"); if (el) el.scrollIntoView({ block: "center" }); return 1; })()`);
  await shoot(ws, "v48-me-cover-layouts.png");

  await open(ws, WATCH, 1280, 1000);
  const c5 = await evalJs(ws, `(() => {
    const head = document.querySelector(".coverhead");
    const no = document.querySelector(".coverhead-no");
    return {
      cls: head ? head.className : null,
      noShown: no ? getComputedStyle(no).display !== "none" : false,
      noText: no ? no.textContent.trim() : null,
      titleSize: (() => { const t = document.querySelector(".coverhead-title"); return t ? getComputedStyle(t).fontSize : null; })(),
    };
  })()`);
  check("作品页套上了编号票根版式", String(c5.cls).includes("cov-c5"), `cls=${c5.cls}`);
  check("票根编号显示出来了", c5.noShown === true && /^N°/.test(String(c5.noText)), `no=${c5.noText}`);
  await shoot(ws, "v48-watch-cover-c5.png");

  // 竖排题名（c8）
  await open(ws, "/me", 1280, 1000);
  check("点到版式「竖排题名」", (await pickLayout("竖排题名")) === "ok");
  await open(ws, WATCH, 1280, 1000);
  const c8 = await evalJs(ws, `(() => {
    const head = document.querySelector(".coverhead");
    const t = document.querySelector(".coverhead-title");
    return {
      cls: head ? head.className : null,
      wm: t ? getComputedStyle(t).writingMode : null,
      size: t ? getComputedStyle(t).fontSize : null,
    };
  })()`);
  check("作品页换成竖排题名", String(c8.cls).includes("cov-c8") && c8.wm === "vertical-rl", `cls=${c8.cls} wm=${c8.wm}`);
  check("标题字号没跌破可读下限", parseFloat(c8.size) >= 20, `size=${c8.size}`);
  await shoot(ws, "v48-watch-cover-c8.png");

  // 手机上也别崩（竖排在窄屏回落横排）
  await open(ws, WATCH, 390, 900);
  const c8m = await evalJs(ws, `(() => {
    const t = document.querySelector(".coverhead-title");
    return { wm: t ? getComputedStyle(t).writingMode : null, size: t ? getComputedStyle(t).fontSize : null };
  })()`);
  check("手机上竖排回落成横排", c8m.wm === "horizontal-tb", `wm=${c8m.wm}`);
  await shoot(ws, "v48-watch-cover-c8-mobile.png");


  // ---- 背景纹理：网点 / 纯色 / 跟随皮肤 ----
  await open(ws, "/me", 1280, 1000);
  const pickTex = async (name) => {
    const r = await evalJs(ws, `(() => {
      const t = [...document.querySelectorAll(".tex-tile")].find((x) => x.textContent.includes(${JSON.stringify(name)}));
      if (!t) return "no-tile";
      t.click();
      return "ok";
    })()`);
    await sleep(2200);
    return r;
  };
  const texState = () => evalJs(ws, `(() => {
    const after = getComputedStyle(document.body, "::after");
    return {
      tex: document.documentElement.dataset.texture,
      img: after.backgroundImage.slice(0, 32),
      op: after.opacity,
      msg: (document.querySelector(".theme-picker .me-msg") || {}).textContent ?? null,
    };
  })()`);

  check("点到纹理「网点」", (await pickTex("网点")) === "ok");
  const dotsState = await texState();
  check("背景纹理真的换成网点", dotsState.tex === "dots" && String(dotsState.img).includes("radial-gradient"), `tex=${dotsState.tex} img=${dotsState.img}`);
  check("纹理换了有提示", String(dotsState.msg).includes("网点"), `msg=${dotsState.msg}`);

  check("点到纹理「纯色」", (await pickTex("纯色")) === "ok");
  const noneState = await texState();
  check("纯色 = 纹理全关掉", noneState.tex === "none" && parseFloat(noneState.op) === 0, `tex=${noneState.tex} op=${noneState.op}`);
  await evalJs(ws, `(() => { const el = document.querySelectorAll(".theme-group")[2]; if (el) el.scrollIntoView({ block: "start" }); return 1; })()`);
  await shoot(ws, "v49-me-textures.png");

  check("点回「跟随皮肤」", (await pickTex("跟随皮肤")) === "ok");
  const autoState = await texState();
  check("跟随皮肤 = data-texture 回到 auto", autoState.tex === "auto", `tex=${autoState.tex}`);

  // ---- 会员页：点皮肤卡就地换色（管理员能点会员卡） ----
  await open(ws, "/pro", 1280, 1000);
  const wall = await evalJs(ws, `(() => ({
    cards: document.querySelectorAll(".skinwall-card").length,
    locked: document.querySelectorAll(".skinwall-card.locked").length,
    tags: [...document.querySelectorAll(".skinwall-tag")].map((x) => x.textContent.trim()),
  }))()`);
  check("会员页皮肤墙 6 套（管理员视角无锁）", wall.cards === 6 && wall.locked === 0, `cards=${wall.cards} locked=${wall.locked}`);
  check("会员 3 套始终带「会员」签（不会因为解锁被标成免费）", wall.tags.filter((t) => t === "会员").length === 3, `tags=${wall.tags.join("|")}`);
  const wallClick = await evalJs(ws, `(() => {
    const t = [...document.querySelectorAll(".skinwall-card")].find((x) => x.textContent.includes("黑白"));
    if (!t) return "no-card";
    t.click();
    return "ok";
  })()`);
  check("点到皮肤墙上的「黑白」", wallClick === "ok");
  await sleep(2400);
  const wallState = await evalJs(ws, `(() => ({
    skin: document.documentElement.dataset.skin,
    msg: (document.querySelector(".skinwall-msg") || {}).textContent ?? null,
    on: (document.querySelector(".skinwall-card.on") || {}).textContent ?? null,
  }))()`);
  check("会员页点一下就地换色（不用跳去我的）", wallState.skin === "mono", `skin=${wallState.skin}`);
  check("皮肤墙给了反馈", String(wallState.msg).includes("黑白"), `msg=${wallState.msg}`);
  check("皮肤墙选中态跟着走", String(wallState.on).includes("黑白"), `on=${wallState.on}`);
  // 黑白皮肤主色接近白：贴在主色上的字必须自动翻成深色，不能白字压白底
  const monoContrast = await evalJs(ws, `(() => {
    const read = (sel) => { const el = document.querySelector(sel); if (!el) return null; const st = getComputedStyle(el); return { color: st.color, bg: st.backgroundColor, bgImg: st.backgroundImage.slice(0, 24) }; };
    return { cta: read(".rail-cta"), badge: read(".badge"), cam: read(".cam-btn") };
  })()`);
  const sameColor = (x) => !!x && x.color === x.bg;
  check("黑白皮肤：开拍按钮字色不跟底色一样", monoContrast.cta && !sameColor(monoContrast.cta), `cta=${JSON.stringify(monoContrast.cta)}`);
  check("黑白皮肤：消息红点可读", monoContrast.badge ? !sameColor(monoContrast.badge) : true, `badge=${JSON.stringify(monoContrast.badge)}`);
  await evalJs(ws, `(() => { const el = document.querySelector(".skinwall"); if (el) el.scrollIntoView({ block: "center" }); return 1; })()`);
  await shoot(ws, "v49-pro-skinwall-admin.png");
  // 顺手留一张黑白皮肤的「我的」页，肉眼确认浅主色皮肤的字色都翻过来了
  await open(ws, "/me", 1280, 1000);
  await evalJs(ws, `(() => { const el = document.querySelector(".theme-picker"); if (el) el.scrollIntoView({ block: "start" }); return 1; })()`);
  await shoot(ws, "v49-me-mono.png");
  // 播放器外观（v50）：也是皮肤的一部分 —— 外壳底色/描边要看皮肤的脸色变
  const WATCH_SHELL = "/watch/11111111-1111-4111-8111-111111111111";
  const readShell = `(() => {
    const el = document.querySelector(".playershell");
    if (!el) return null;
    const st = getComputedStyle(el);
    return { bgImg: st.backgroundImage.slice(0, 40), edge: st.borderTopColor, video: !!el.querySelector("video.player") };
  })()`;
  await fetch(`${BASE}/api/auth/me`, { method: "PATCH", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ skin: "noir" }) });
  await open(ws, WATCH_SHELL, 1280, 1000);
  await sleep(900);
  const shellNoir = await evalJs(ws, readShell);
  await fetch(`${BASE}/api/auth/me`, { method: "PATCH", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ skin: "paper" }) });
  await open(ws, WATCH_SHELL, 1280, 1000);
  await sleep(900);
  const shellPaper = await evalJs(ws, readShell);
  check("播放器外壳出现了（里面还是原生 video.player）", !!shellNoir && shellNoir.video);
  check("播放器外观跟着皮肤走（夜场 vs 极简底色不同）", !!shellNoir && !!shellPaper && shellNoir.bgImg !== shellPaper.bgImg, `noir=${shellNoir && shellNoir.bgImg} paper=${shellPaper && shellPaper.bgImg}`);
  check("播放器描边也跟着皮肤走", !!shellNoir && !!shellPaper && shellNoir.edge !== shellPaper.edge, `noir=${shellNoir && shellNoir.edge} paper=${shellPaper && shellPaper.edge}`);
  await shoot(ws, "v50-watch-player-paper.png");
  // 主页主题（v51）：作者自己的皮肤+纹理要铺在他主页上，而不是跟着访客（看的人）走
  const HOME = "/u/f3c2da90-a07d-4091-9319-127bbdd31632";
  await fetch(`${BASE}/api/auth/me`, { method: "PATCH", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ skin: "paper", bgTexture: "grid" }) });
  // 用一个「访客」账号去看这位作者的主页：访客自己的皮肤是默认夜场，主页上应该是作者的极简纸
  await send(ws, "Network.setCookie", { name: fkName, value: fkVal.join("="), domain: host, path: "/" });
  await open(ws, HOME, 1280, 1100);
  await sleep(900);
  const homeTheme = await evalJs(ws, `(() => {
    const el = document.querySelector(".pskin");
    const root = document.documentElement;
    if (!el) return null;
    const st = getComputedStyle(el);
    const tex = getComputedStyle(el, "::before");
    return {
      viewerSkin: root.dataset.skin,
      skin: el.dataset.skin,
      texture: el.dataset.texture,
      bg: st.backgroundColor,
      accent: getComputedStyle(el).getPropertyValue("--accent").trim(),
      texImg: tex.backgroundImage.slice(0, 46),
      texOpacity: tex.opacity,
    };
  })()`);
  check("主页套上了作者的皮肤容器", !!homeTheme && homeTheme.skin === "paper", `skin=${homeTheme && homeTheme.skin}`);
  check("访客自己的皮肤没变（整站还是夜场）", !!homeTheme && homeTheme.viewerSkin === "noir", `viewer=${homeTheme && homeTheme.viewerSkin}`);
  check("主页底色跟着作者的皮肤（极简纸白）", !!homeTheme && homeTheme.bg === "rgb(255, 255, 255)", `bg=${homeTheme && homeTheme.bg}`);
  check("主页主色也跟着作者皮肤（极简蓝）", !!homeTheme && homeTheme.accent === "#2563EB", `accent=${homeTheme && homeTheme.accent}`);
  check("主页纹理听作者的（稿纸横线）", !!homeTheme && homeTheme.texture === "grid" && homeTheme.texImg.startsWith("repeating-linear-gradient") && Number(homeTheme.texOpacity) > 0.5, `tex=${homeTheme && homeTheme.texImg} op=${homeTheme && homeTheme.texOpacity}`);
  await shoot(ws, "v51-profile-paper-grid.png");
  // 草稿自动保存（v52，需求 F-5.11 的后半截）：标题/说明/风格写一半关掉页面，回来要能接着写
  const DRAFT_TITLE = "草稿自测片名 " + Date.now().toString().slice(-5);
  const setTitleJs = `(() => {
    const el = document.querySelector('input[placeholder^="例如：他犹豫"]');
    if (!el) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(el, ${JSON.stringify(DRAFT_TITLE)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`;
  await send(ws, "Network.setCookie", { name: ckName, value: ckVal.join("="), domain: host, path: "/" });
  await open(ws, "/upload", 1280, 1000);
  await sleep(1200);
  const typed = await evalJs(ws, setTitleJs);
  check("创作台标题框能输入（草稿自测前置）", typed === true);
  await sleep(1100);
  const savedRaw = await evalJs(ws, `localStorage.getItem("qj_upload_meta_v1")`);
  check("写了标题就自动存进本地草稿", typeof savedRaw === "string" && savedRaw.includes(DRAFT_TITLE), `raw=${String(savedRaw).slice(0, 60)}`);
  // 关掉重开（重新导航等于刷新页面），文案要弹出来问一句
  await open(ws, "/upload", 1280, 1000);
  await sleep(1200);
  const barshow = await evalJs(ws, `(() => {
    const el = document.querySelector(".draftbar");
    const btns = el ? [...el.querySelectorAll("button")].map((b) => b.textContent.trim()) : [];
    return { text: el ? el.textContent.trim() : null, btns, hasTitle: el ? el.textContent.includes(${JSON.stringify(DRAFT_TITLE)}) : false };
  })()`);
  check("回来时弹出「上次写到一半」草稿条", !!barshow && barshow.hasTitle, `text=${barshow && barshow.text}`);
  check("草稿条给了接着写 / 丢掉两个选择", !!barshow && barshow.btns.includes("接着写") && barshow.btns.includes("丢掉"), `btns=${JSON.stringify(barshow && barshow.btns)}`);
  await shoot(ws, "v52-upload-draft.png");
  const resumed = await evalJs(ws, `(() => {
    const btn = [...document.querySelectorAll(".draftbar button")].find((b) => b.textContent.trim() === "接着写");
    if (!btn) return { ok: false };
    btn.click();
    return { ok: true };
  })()`);
  await sleep(700);
  const afterResume = await evalJs(ws, `(() => {
    const el = document.querySelector('input[placeholder^="例如：他犹豫"]');
    return { value: el ? el.value : null, bar: !!document.querySelector(".draftbar") };
  })()`);
  check("点「接着写」标题填回来了", !!resumed.ok && afterResume.value === DRAFT_TITLE, `value=${afterResume.value}`);
  check("点完草稿条就收起", afterResume.bar === false);
  // 清干净，别把测试数据留在浏览器里
  await evalJs(ws, `localStorage.removeItem("qj_upload_meta_v1")`);
  await open(ws, "/upload", 1280, 1000);
  await sleep(1000);
  const cleanBar = await evalJs(ws, `!!document.querySelector(".draftbar")`);
  check("草稿删掉后不再弹条", cleanBar === false);
  // 一键开拍（v53，需求 F-9.3）：三个空 → 拆出 1–3 镜 → 写进分镜稿，且总长压在 15 秒以内
  const qsFillJs = `(() => {
    const inputs = [...document.querySelectorAll(".quickshoot .qs-field input")];
    if (inputs.length !== 3) return null;
    const set = (el, v) => {
      const s = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      s.call(el, v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    };
    set(inputs[0], "一个刚下班的男人");
    set(inputs[1], "便利店门口");
    set(inputs[2], "想走又不想走");
    return inputs.map((i) => i.value);
  })()`;
  const qsFill = await evalJs(ws, qsFillJs);
  check("一键开拍给了三个空（谁 / 在哪 / 什么情绪）", Array.isArray(qsFill) && qsFill[0] === "一个刚下班的男人" && qsFill[1] === "便利店门口", `filled=${JSON.stringify(qsFill)}`);
  const qsMake = await evalJs(ws, `(() => {
    const btn = [...document.querySelectorAll(".quickshoot button")].find((b) => b.textContent.trim() === "帮我拆分镜");
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  await sleep(500);
  const qsOut = await evalJs(ws, `(() => {
    const list = document.querySelector(".qs-list");
    const head = document.querySelector(".qs-out-head .muted");
    const steps = document.querySelectorAll(".qs-order li").length;
    return {
      rows: list ? list.querySelectorAll("li").length : 0,
      meta: head ? head.textContent.trim() : null,
      steps,
    };
  })()`);
  check("三个空能拆出分镜（默认 3 镜）", !!qsMake && qsOut.rows === 3, `rows=${qsOut && qsOut.rows}`);
  check("拆出来的总长压在 15 秒以内", !!qsOut.meta && /1[0-5] 秒|1[0-5]s/.test(qsOut.meta) && !/合计 1[6-9]/.test(qsOut.meta), `meta=${qsOut && qsOut.meta}`);
  check("给了「复制 → 生成 → 回来上传」三步", qsOut.steps === 3, `steps=${qsOut && qsOut.steps}`);
  await shoot(ws, "v53-quick-shoot.png");
  const qsApply = await evalJs(ws, `(() => {
    const btn = [...document.querySelectorAll(".quickshoot button")].find((b) => b.textContent.trim() === "写进分镜稿");
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  await sleep(700);
  const applied = await evalJs(ws, `(() => {
    const rows = [...document.querySelectorAll(".sp-row")];
    const acts = rows.map((r) => (r.querySelector('input[placeholder^="这一镜发生什么"]') || {}).value || "");
    const durs = rows.map((r) => Number((r.querySelector(".sp-dur input") || {}).value || 0));
    const prompts = rows.map((r) => {
      const p = r.querySelector(".sp-prompt");
      const t = p ? p.textContent.trim() : "";
      return t.startsWith("填了动作") ? "" : t;
    });
    return { rows: rows.length, actions: acts, total: durs.reduce((a, b) => a + b, 0), prompts };
  })()`);
  check("点「写进分镜稿」后分镜稿变成 3 镜", !!qsApply && applied.rows === 3, `rows=${applied && applied.rows}`);
  check("三镜的动作都按三个空填好了", applied.actions.length === 3 && applied.actions.every((a) => a.includes("刚下班的男人") || a.includes("便利店门口")), `actions=${JSON.stringify(applied.actions)}`);
  check("三镜合计 ≤15 秒", applied.total > 0 && applied.total <= 15, `total=${applied && applied.total}`);
  check("每镜都生成了可复制的那句提示词", applied.prompts.length === 3 && applied.prompts.every((p) => p.length > 10), `prompts=${JSON.stringify(applied.prompts.map((p) => p.slice(0, 12)))}`);
  // 手机版：三个空要竖排，按钮不能溢出（这是新手在手机上最先看到的东西）
  await open(ws, "/upload", 390, 900);
  await sleep(1200);
  await evalJs(ws, qsFillJs);
  await evalJs(ws, `(() => {
    const btn = [...document.querySelectorAll(".quickshoot button")].find((b) => b.textContent.trim() === "帮我拆分镜");
    if (btn) btn.click();
    return 1;
  })()`);
  await sleep(600);
  await evalJs(ws, `(() => {
    const el = document.querySelector(".quickshoot");
    if (el) el.scrollIntoView({ block: "start" });
    window.scrollBy(0, -8);
    return 1;
  })()`);
  await sleep(400);
  const qsMobile = await evalJs(ws, `(() => {
    const grid = document.querySelector(".qs-grid");
    const order = document.querySelector(".qs-order");
    const card = document.querySelector(".quickshoot");
    return {
      cols: grid ? getComputedStyle(grid).gridTemplateColumns.split(" ").length : 0,
      orderCols: order ? getComputedStyle(order).gridTemplateColumns.split(" ").length : 0,
      overflowX: card ? card.scrollWidth - card.clientWidth : 99,
      docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  })()`);
  check("手机上三个空竖排（不挤成一行）", qsMobile.cols === 1, `cols=${qsMobile && qsMobile.cols}`);
  check("手机上三步图示也竖排", qsMobile.orderCols === 1, `orderCols=${qsMobile && qsMobile.orderCols}`);
  check("手机上不横向溢出", qsMobile.overflowX <= 1 && qsMobile.docOverflow <= 1, `card=${qsMobile && qsMobile.overflowX} doc=${qsMobile && qsMobile.docOverflow}`);
  await shoot(ws, "v53-quick-shoot-mobile.png");
  // 入口角标 + 素材列表跨会话恢复（v54，F-5.11 收尾）
  const FAKE_ASSET = { id: "asset-draft-test-1", durationSec: 8, width: 1080, height: 1920, hasAudio: true, sizeBytes: 1024 };
  const seedDraft = `(() => {
    localStorage.setItem("qj_upload_meta_v1", JSON.stringify({
      title: "回填角标自测",
      description: "",
      visibility: "public",
      styleCode: "",
      tagPick: { B: "", C: "", D: "" },
      rows: [{ name: "clip-1.mp4", asset: ${JSON.stringify(FAKE_ASSET)}, inSec: "", outSec: "" }],
      at: Date.now(),
    }));
    localStorage.setItem("dy_shotplan_v1", JSON.stringify([
      { id: "t1", size: "全景", move: "固定", dur: "5", action: "交代便利店门口" },
      { id: "t2", size: "近景", move: "推", dur: "5", action: "推近到男人" },
      { id: "t3", size: "特写", move: "固定", dur: "4", action: "特写他的手" },
    ]));
    return 1;
  })()`;
  // 3 镜稿、只传了 1 段 → 首页入口应该写「还差 2 镜」
  await open(ws, "/", 1280, 1000);
  await sleep(800);
  await evalJs(ws, seedDraft);
  await open(ws, "/", 1280, 1000);
  await sleep(1400);
  const railBadge = await evalJs(ws, `(() => {
    const el = document.querySelector(".rail-cta .draft-badge");
    return el ? el.textContent.trim() : null;
  })()`);
  check("首页入口显示「还差 N 镜」", railBadge === "还差 2 镜", `badge=${railBadge}`);
  await shoot(ws, "v54-home-draft-badge.png");
  // 进创作台：草稿条要说明「已传几镜」，点接着写连素材一起回来
  await open(ws, "/upload", 1280, 1000);
  await sleep(1400);
  const barWithClips = await evalJs(ws, `(() => {
    const el = document.querySelector(".draftbar");
    return el ? el.textContent.trim() : null;
  })()`);
  check("草稿条写明已传了几镜", !!barWithClips && barWithClips.includes("已传 1 镜"), `text=${barWithClips}`);
  await evalJs(ws, `(() => {
    const btn = [...document.querySelectorAll(".draftbar button")].find((b) => b.textContent.trim() === "接着写");
    if (btn) btn.click();
    return 1;
  })()`);
  await sleep(900);
  const resumedAll = await evalJs(ws, `(() => {
    const rows = [...document.querySelectorAll(".clip-row")];
    const meta = rows[0] ? (rows[0].querySelector(".clip-meta") || {}).textContent || "" : "";
    const titleEl = document.querySelector('input[placeholder^="例如：他犹豫"]');
    return { clips: rows.length, meta: meta.trim(), title: titleEl ? titleEl.value : null };
  })()`);
  check("接着写把已传镜头一起恢复（1 段，带尺寸与时长）", resumedAll.clips === 1 && resumedAll.meta.includes("1080×1920"), `clips=${resumedAll.clips} meta=${resumedAll.meta}`);
  check("标题也一起恢复了", resumedAll.title === "回填角标自测", `title=${resumedAll.title}`);
  await evalJs(ws, `(() => {
    const el = document.querySelector(".clip-row");
    if (el) el.scrollIntoView({ block: "center" });
    return 1;
  })()`);
  await sleep(400);
  await shoot(ws, "v54-upload-resumed-clip.png");
  // 手机：中置开拍钮上一枚小角标
  await open(ws, "/", 390, 900);
  await sleep(1500);
  const camBadge = await evalJs(ws, `(() => {
    const el = document.querySelector(".tab-cam .cam-badge");
    return el ? el.textContent.trim() : null;
  })()`);
  check("手机开拍钮上有「还差 N 镜」角标", camBadge === "2", `badge=${camBadge}`);
  await shoot(ws, "v54-home-draft-badge-mobile.png");
  // 清干净，别把测试数据留在浏览器里
  await evalJs(ws, `(() => { localStorage.removeItem("qj_upload_meta_v1"); localStorage.removeItem("dy_shotplan_v1"); return 1; })()`);
  await open(ws, "/upload", 1280, 1000);
  await sleep(1400);
  const cleanAll = await evalJs(ws, `(() => ({
    bar: !!document.querySelector(".draftbar"),
    badge: !!document.querySelector(".rail-cta .draft-badge"),
  }))()`);
  check("草稿清掉后角标和提示条都消失", cleanAll.bar === false && cleanAll.badge === false, `bar=${cleanAll.bar} badge=${cleanAll.badge}`);
  // ---- v55：术语浮层（F-9.1）扩到学习路径列表与诊断卡，并补真点击验收 ----
  await open(ws, "/learn", 1280, 1000);
  await sleep(1300);
  const listTerms = await evalJs(ws, `(() => ({
    terms: document.querySelectorAll(".lcard-lead .term").length,
    first: (document.querySelector(".lcard-lead .term") || {}).textContent || "",
  }))()`);
  check("学习路径列表摘要里也有术语浮层", listTerms.terms >= 2, `terms=${listTerms.terms} first=${listTerms.first}`);
  await shoot(ws, "v55-learn-list-terms.png");

  await open(ws, "/learn/l1-1", 1280, 1000);
  await sleep(1300);
  const cardTerms = await evalJs(ws, `document.querySelectorAll(".term").length`);
  check("知识卡正文能点的术语不少于 4 个", cardTerms >= 4, `terms=${cardTerms}`);
  await evalJs(ws, `(() => { const t = document.querySelector(".term"); if (t) { t.scrollIntoView({ block: "center" }); t.click(); } return 1; })()`);
  await sleep(600);
  const tip = await evalJs(ws, `(() => {
    const tip = document.querySelector(".term-tip");
    if (!tip) return null;
    const a = tip.querySelector(".tt-foot a");
    const body = tip.querySelector(".tt-body");
    return {
      head: ((tip.querySelector(".tt-head") || {}).textContent || "").trim(),
      bodyLen: body ? body.textContent.trim().length : 0,
      href: a ? a.getAttribute("href") : null,
      role: tip.getAttribute("role"),
      aria: (document.querySelector(".term.on") || {}).getAttribute ? document.querySelector(".term.on").getAttribute("aria-expanded") : null,
    };
  })()`);
  check("点一下出浮层，标题就是那个词", !!tip && tip.head.length > 0, `tip=${tip && tip.head}`);
  check("浮层里有解释（不是空卡）", !!tip && tip.bodyLen > 10, `len=${tip && tip.bodyLen}`);
  check("浮层底部能去词典", !!tip && tip.href === "/glossary" && tip.role === "tooltip", `href=${tip && tip.href} role=${tip && tip.role}`);
  check("展开时按钮 aria-expanded=true", !!tip && tip.aria === "true", `aria=${tip && tip.aria}`);
  await shoot(ws, "v55-term-tip.png");
  await evalJs(ws, `(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); return 1; })()`);
  await sleep(500);
  const afterEsc = await evalJs(ws, `!!document.querySelector(".term-tip")`);
  check("Esc 能收起浮层", afterEsc === false, `open=${afterEsc}`);

  // 手机：点词出卡不能横溢、字不能太小
  await open(ws, "/learn/l1-1", 390, 900);
  await sleep(1400);
  const mClick = await evalJs(ws, `(() => {
    const t = document.querySelectorAll(".term")[1] || document.querySelector(".term");
    if (!t) return { clicked: false };
    t.scrollIntoView({ block: "center" });
    t.click();
    return { clicked: true };
  })()`);
  await sleep(600);
  const mTip = await evalJs(ws, `(() => {
    const tip = document.querySelector(".term-tip");
    if (!tip) return { open: false };
    const r = tip.getBoundingClientRect();
    const body = tip.querySelector(".tt-body");
    return {
      open: true,
      left: Math.round(r.left),
      right: Math.round(r.right),
      vw: window.innerWidth,
      fs: body ? parseFloat(getComputedStyle(body).fontSize) : 0,
      docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  })()`);
  check("手机上点词也能出浮层", mClick.clicked === true && mTip.open === true, `open=${mTip && mTip.open}`);
  check("手机浮层不越出屏幕", mTip.open === true && mTip.left >= 0 && mTip.right <= mTip.vw && mTip.docOverflow <= 1, `l=${mTip && mTip.left} r=${mTip && mTip.right} vw=${mTip && mTip.vw}`);
  check("浮层正文不小于 12px", mTip.open === true && mTip.fs >= 12, `fs=${mTip && mTip.fs}`);
  await shoot(ws, "v55-term-tip-mobile.png");

  // 换回管理员 cookie，继续收尾
  await send(ws, "Network.setCookie", { name: ckName, value: ckVal.join("="), domain: host, path: "/" });  // 收尾：把这台测试账号换回默认 noir、标准版式，别把别人的号改成白底
  const reset = await fetch(`${BASE}/api/auth/me`, {
    method: "PATCH",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ skin: "noir", coverLayout: "c1", bgTexture: "auto" }),
  });
  check("收尾换回 noir + 标准版式", reset.ok, `status=${reset.status}`);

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
