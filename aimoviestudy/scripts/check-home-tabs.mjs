// 验证 F-3.12：主页三 Tab（作品/分镜/收藏）+ 吸顶 + 背景图视差
// 用法：node check-home-tabs.mjs
// 依赖：Edge headless + CDP(9335)、有分镜包与收藏的测试账号
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";

const BASE = "http://127.0.0.1:3000";
const OWNER = { email: "e2e72586@test.local", pass: "pass12345", id: "f3c2da90-a07d-4091-9319-127bbdd31632" };
const OTHER = { email: "s960427@test.local", pass: "pass12345" };
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PROFILE = "D:\\WORK\\doubaorj\\tmp\\cdp-profile-tabs";
const PORT = 9335;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, name, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
};

async function login(email, pass) {
  const res = await fetch(BASE + "/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: pass }),
    redirect: "manual",
  });
  const setCookie = res.headers.getSetCookie?.() ?? [];
  const ses = setCookie.find((c) => c.startsWith("dy_session="));
  if (!ses) throw new Error(`登录失败：${email} status=${res.status}`);
  return ses.split(";")[0];
}
const html = async (path, cookie) => (await fetch(BASE + path, { headers: cookie ? { cookie } : {} })).text();

let child = null;
let ws = null;
let id = 0;
const pending = new Map();
function send(method, params = {}) {
  const mid = ++id;
  ws.send(JSON.stringify({ id: mid, method, params }));
  return new Promise((resolve, reject) => pending.set(mid, { resolve, reject }));
}
const evaluate = async (expr) => {
  const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + " | " + (r.exceptionDetails.exception?.description ?? "no description"));
  return r.result.value;
};

async function open(url, width = 1280, height = 980, cookie = "") {
  if (!child) {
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
  }
  if (cookie) {
    const [name, ...rest] = cookie.split("=");
    await send("Network.setCookie", { name, value: rest.join("="), domain: "127.0.0.1", path: "/" });
  }
  await send("Emulation.setDeviceMetricsOverride", {
    width, height, deviceScaleFactor: width < 600 ? 2 : 1, mobile: width < 600,
  });
  await send("Page.navigate", { url });
  await sleep(2600);
}
async function shot(out) {
  const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  if (!existsSync(dirname(out))) mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, Buffer.from(r.data, "base64"));
}

try {
  const owner = await login(OWNER.email, OWNER.pass);
  const other = await login(OTHER.email, OTHER.pass);

  // 1) 三个 Tab 都在，且默认作品页带 aria-current
  const worksPage = await html(`/u/${OWNER.id}`, owner);
  const iw = worksPage.indexOf("作品 "), ic = worksPage.indexOf("分镜 "), ifv = worksPage.indexOf("收藏 ");
  check(iw > -1 && ic > iw && ifv > ic, "三 Tab 按 作品/分镜/收藏 顺序出现", `${iw}/${ic}/${ifv}`);
  check(worksPage.includes('aria-current="page"'), "默认页拿 aria-current");
  check(worksPage.includes("me-tabs"), "吸顶栏 class 在");
  check(worksPage.includes("mc-art"), "背景图走视差图层 mc-art");

  // 2) 分镜页：导出记录出现，且不再渲染作品列表的标题
  const clipsPage = await html(`/u/${OWNER.id}?tab=clips`, owner);
  check(clipsPage.includes("me-shots") && clipsPage.includes("份分镜包"), "分镜页有导出记录与汇总");
  check(clipsPage.includes("镜") && clipsPage.includes("秒/镜"), "分镜行给了镜数与均镜时长");
  check(!clipsPage.includes("按发布时间倒序"), "分镜页不再挂作品列表提示");

  // 3) 收藏页：本人能看列表；别人只看到「私人抽屉」
  const favesPage = await html(`/u/${OWNER.id}?tab=faves`, owner);
  check(favesPage.includes("只有你自己看得到"), "本人收藏页标注只有自己可见");
  const favesOther = await html(`/u/${OWNER.id}?tab=faves`, other);
  check(favesOther.includes("私人抽屉"), "别人看收藏页只有提示，没有列表");
  check(!/收藏于\d{4}-/.test(favesOther), "别人拿不到收藏条目与时间");

  // 4) 真浏览器：吸顶 + 视差位移
  // 视口调矮一点：这个号只有 2 条公开片，980 高根本滚不动
  await open(`${BASE}/u/${OWNER.id}`, 1280, 620, owner);
  await sleep(600);
  await shot("D:\\WORK\\doubaosoft\\aimoviestudy\\design\\v38-u-tabs-top.png");
  const coverH = await evaluate(`(() => document.querySelector(".me-head").clientHeight)()`);
  const at0 = await evaluate('getComputedStyle(document.querySelector(".mc-art")).transform');
  const scrolled = await evaluate(`(() => { window.scrollTo(0, 420); return window.scrollY; })()`);
  await sleep(700);
  const at420 = await evaluate(`(() => ({
    transform: getComputedStyle(document.querySelector(".mc-art")).transform,
    tabsTop: Math.round(document.querySelector(".me-tabs").getBoundingClientRect().top),
  }))()`);
  const shift = (m) => {
    const v = /matrix\(([^)]+)\)/.exec(typeof m === "string" ? m : "");
    if (!v) return NaN;
    const parts = v[1].split(",").map((x) => Number(x.trim()));
    return parts[parts.length - 1];
  };
  const s0 = shift(at0);
  const s1 = shift(at420.transform);
  check(s0 === 0, "滚动到顶时没有位移", `y=${s0}`);
  check(scrolled > 300, "页面真滚动了", `scrollY=${scrolled}`);
  check(s1 > 0.5, "滚动后背景产生位移", `y=${s1}`);
  check(s1 <= coverH * 0.045 + 0.6, "位移不超过背景高度的 4.5%（需求上限 20%）", `位移=${s1}px 背景高=${coverH}px`);
  check(at420.tabsTop === 56, "Tab 栏吸在顶栏下面", `top=${at420.tabsTop}`);
  await shot("D:\\WORK\\doubaosoft\\aimoviestudy\\design\\v38-u-tabs-works.png");

  // 5) 分镜 / 收藏 两页截图
  await open(`${BASE}/u/${OWNER.id}?tab=clips`, 1280, 980, owner);
  await shot("D:\\WORK\\doubaosoft\\aimoviestudy\\design\\v38-u-tabs-clips.png");
  await open(`${BASE}/u/${OWNER.id}?tab=faves`, 1280, 980, owner);
  await shot("D:\\WORK\\doubaosoft\\aimoviestudy\\design\\v38-u-tabs-faves.png");

  // 6) 手机版：Tab 不换行、能横向滚
  await open(`${BASE}/u/${OWNER.id}?tab=clips`, 390, 844, owner);
  const mob = await evaluate(`(() => {
    const bar = document.querySelector(".me-tabs");
    const r = bar.getBoundingClientRect();
    const style = getComputedStyle(bar);
    return { h: Math.round(r.height), overflow: style.overflowX, hint: getComputedStyle(document.querySelector(".me-tabs-hint")).display };
  })()`);
  check(mob.h <= 54, "手机上 Tab 栏单行不撑高", `h=${mob.h}`);
  check(mob.overflow === "auto", "手机上 Tab 可横向滚", mob.overflow);
  check(mob.hint === "none", "手机上右侧提示隐藏");
  await shot("D:\\WORK\\doubaosoft\\aimoviestudy\\design\\m38-u-tabs-clips.png");

  console.log(failed === 0 ? "ALL PASS" : `${failed} FAILED`);
} catch (e) {
  console.error("FAILED: " + e.message);
  failed++;
} finally {
  try { ws?.close(); } catch {}
  try { child?.kill(); } catch {}
  process.exitCode = failed ? 1 : 0;
}
