// 验证 F-9.1 术语浮层：知识卡正文里的行话变成可点的浮层，点开出 3 行解释，Esc 能收
// 用法：node check-term-tips.mjs
// 依赖：Edge headless + CDP(9339)
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";

const BASE = "http://127.0.0.1:3000";
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PROFILE = "D:\\WORK\\doubaorj\\tmp\\cdp-profile-term";
const PORT = 9339;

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

const PAGES = "D:\\WORK\\doubaosoft\\aimoviestudy\\design\\";

try {
  await startBrowser(1280, 940);

  // 1) L1-1 知识卡：正文里应该有可点的术语
  await send("Page.navigate", { url: `${BASE}/learn/l1-1` });
  await sleep(2600);
  const n = await evaluate(`(() => document.querySelectorAll(".term").length)()`);
  check(n >= 3, "知识卡正文有术语浮层入口", `实到 ${n}`);
  const words = await evaluate(`(() => [...document.querySelectorAll(".term")].map((b) => b.textContent))()`);
  check(words.includes("景别") || words.includes("特写") || words.includes("机位"), "命中的是词典里的词", JSON.stringify(words.slice(0, 6)));

  // 2) 点开一张卡：三行结构齐（标题+组、解释、看的时候、去词典）
  const opened = await evaluate(`(() => {
    const btn = document.querySelector(".term");
    if (!btn) return "miss";
    btn.scrollIntoView({ block: "center" });
    btn.click();
    return "ok";
  })()`);
  check(opened === "ok", "点开浮层");
  await sleep(400);
  const tip = await evaluate(`(() => {
    const t = document.querySelector(".term-tip");
    if (!t) return null;
    return {
      head: !!t.querySelector(".tt-head"),
      body: (t.querySelector(".tt-body")?.textContent ?? "").length,
      watch: !!t.querySelector(".tt-watch"),
      gloss: !!t.querySelector('a[href="/glossary"]'),
      role: t.getAttribute("role"),
      inView: (() => { const r = t.getBoundingClientRect(); return r.top >= -2 && r.bottom <= window.innerHeight + 2; })(),
    };
  })()`);
  check(!!tip && tip.head && tip.body > 10, "浮层有标题与解释", JSON.stringify(tip));
  check(!!tip?.watch, "浮层带「看的时候」那行");
  check(!!tip?.gloss, "浮层有去词典的入口");
  check(tip?.role === "tooltip", "语义是 tooltip");
  check(tip?.inView === true, "浮层没被视口切掉", `flip=${await evaluate(`(() => document.querySelector(".term-tip")?.dataset.flip)()`)}`);
  await shot(PAGES + "v43-term-tip.png");

  // 3) Esc 收起
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(300);
  check((await evaluate(`(() => document.querySelectorAll(".term-tip").length)()`)) === 0, "Esc 能收起浮层");

  // 4) 再点一次也能收（手机靠这个）
  await evaluate(`(() => { document.querySelector(".term")?.click(); return "ok"; })()`);
  await sleep(250);
  const open1 = await evaluate(`(() => document.querySelectorAll(".term-tip").length)()`);
  await evaluate(`(() => { document.querySelector(".term")?.click(); return "ok"; })()`);
  await sleep(250);
  const open2 = await evaluate(`(() => document.querySelectorAll(".term-tip").length)()`);
  check(open1 === 1 && open2 === 0, "再点一次收起", `开=${open1} 关=${open2}`);

  // 5) 词表覆盖：知识卡 + 学习路径 + 词典页都有术语数据支撑
  const glossary = await (await fetch(`${BASE}/glossary`)).text();
  check(/20 条|20 个词/.test(glossary), "词典页仍是 20 条");
  const learn = await (await fetch(`${BASE}/learn`)).text();
  check(learn.includes("L1") && learn.includes("L2"), "学习路径页正常");

  // 6) 手机：点开出卡、卡宽不超屏、贴底能上翻
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await send("Page.navigate", { url: `${BASE}/learn/l2-1` });
  await sleep(2600);
  const mob = await evaluate(`(() => {
    const btn = [...document.querySelectorAll(".term")].pop();
    if (!btn) return null;
    btn.scrollIntoView({ block: "end" });
    btn.click();
    return "ok";
  })()`);
  check(mob === "ok", "手机端点开浮层");
  await sleep(500);
  const box = await evaluate(`(() => {
    const t = document.querySelector(".term-tip");
    if (!t) return null;
    const r = t.getBoundingClientRect();
    return { w: Math.round(r.width), left: Math.round(r.left), right: Math.round(r.right), flip: t.dataset.flip, vw: window.innerWidth };
  })()`);
  check(!!box && box.left >= 0 && box.right <= box.vw + 1, "手机端浮层不出屏", JSON.stringify(box));
  // 卡整块都在屏内就不用翻；翻不翻都要保证不出屏、不盖住被点的词
  check(box?.flip === "0" || box?.flip === "1", "浮层翻不翻都有明确取向", `flip=${box?.flip}`);
  await shot(PAGES + "m43-term-tip.png");

  console.log(failed === 0 ? "ALL PASS" : `${failed} FAILED`);
} catch (e) {
  console.error("FAILED: " + e.message);
  failed++;
} finally {
  try { ws?.close(); } catch {}
  try { child?.kill(); } catch {}
  process.exitCode = failed ? 1 : 0;
}
