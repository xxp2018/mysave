// 交互验证：精选曝光 → 点卡 → 播放页打开，三笔埋点是否都落库（截图两张）
// 用法：node check-events.mjs <reelsUrl> <outReels.png> <outWatch.png>
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PROFILE = "D:\\WORK\\doubaorj\\tmp\\cdp-profile";
const PORT = 9337;

const [, , url = "", outA = "", outB = ""] = process.argv;
if (!url || !outA || !outB) {
  console.error("usage: node check-events.mjs <reelsUrl> <outReels.png> <outWatch.png>");
  process.exit(1);
}
for (const p of [outA, outB]) if (!existsSync(dirname(p))) mkdirSync(dirname(p), { recursive: true });

const child = spawn(EDGE, [
  "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, "--hide-scrollbars", "about:blank",
], { stdio: "ignore", detached: false });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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

async function shoot(ws, out, width, height, mobile) {
  await send(ws, "Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
  await sleep(600);
  const shot = await send(ws, "Page.captureScreenshot", { format: "png" });
  writeFileSync(out, Buffer.from(shot.data, "base64"));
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
  const cookie = process.env.SHOT_COOKIE;
  if (cookie) {
    const [name, ...rest] = cookie.split("=");
    await send(ws, "Network.enable");
    await send(ws, "Network.setCookie", { name, value: rest.join("="), domain: new URL(url).hostname, path: "/" });
  }
  await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1440, height: 980, deviceScaleFactor: 1, mobile: false });
  await send(ws, "Page.navigate", { url });
  await sleep(3500); // 等曝光 IO 触发 + keepalive 请求回来

  const cards = await send(ws, "Runtime.evaluate", {
    expression: `document.querySelectorAll(".c-card").length`,
    returnByValue: true,
  });
  await shoot(ws, outA, 1440, 980, false);

  const clicked = await send(ws, "Runtime.evaluate", {
    expression: `(() => {
      const c = document.querySelector(".c-card");
      if (!c) return "no-card";
      c.click();
      return c.getAttribute("href") || "clicked";
    })()`,
    returnByValue: true,
  });
  await sleep(3500); // 播放页打开埋点

  const href = await send(ws, "Runtime.evaluate", {
    expression: `location.pathname`,
    returnByValue: true,
  });
  await shoot(ws, outB, 1440, 980, false);

  console.log(JSON.stringify({ cards: cards.result.value, clicked: clicked.result.value, path: href.result.value }, null, 2));
  ws.close();
} catch (e) {
  console.error("FAILED: " + e.message);
  process.exitCode = 1;
} finally {
  try { child.kill(); } catch {}
}
