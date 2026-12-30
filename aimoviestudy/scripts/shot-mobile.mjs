// 手机尺寸截图：走 CDP 的 Emulation.setDeviceMetricsOverride，才能真的把视口压到 390 宽
// 用法：node shot-mobile.mjs <url> <输出png> [宽=390] [高=844]
// 需要先用 --remote-debugging-port=9333 启动 Edge/Chrome（脚本里会自动拉起）
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PROFILE = "D:\\WORK\\doubaorj\\tmp\\cdp-profile";
const PORT = 9333;

const [, , url, out, wArg, hArg, selArg, offArg] = process.argv;
if (!url || !out) {
  console.error("usage: node shot-mobile.mjs <url> <out.png> [width] [height] [scrollSelector]");
  process.exit(1);
}
const W = Number(wArg || 390);
const H = Number(hArg || 844);

mkdirSync(PROFILE, { recursive: true });
if (!existsSync(dirname(out))) mkdirSync(dirname(out), { recursive: true });

const child = spawn(EDGE, [
  "--headless=new",
  "--disable-gpu",
  "--no-first-run",
  "--no-default-browser-check",
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`,
  "--hide-scrollbars",
  "about:blank",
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
  return new Promise((resolve, reject) => pending.set(mid, { resolve, reject }));
}

try {
  await waitDebugger();
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const page = list.find((t) => t.type === "page");
  if (!page) throw new Error("no page target");

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
    }
  };

  await send(ws, "Page.enable");
  // 可选登录态：SHOT_COOKIE="dy_session=xxx" 环境变量，截图前把 cookie 塞进去
  const cookie = process.env.SHOT_COOKIE;
  if (cookie) {
    const [name, ...rest] = cookie.split("=");
    const value = rest.join("=");
    const host = new URL(url).hostname;
    await send(ws, "Network.enable");
    await send(ws, "Network.setCookie", { name, value, domain: host, path: "/" });
  }
  await send(ws, "Emulation.setDeviceMetricsOverride", {
    width: W, height: H, deviceScaleFactor: W < 600 ? 2 : 1, mobile: W < 600,
  });
  if (W < 600) await send(ws, "Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await send(ws, "Page.navigate", { url });
  await sleep(2600);
  if (selArg) {
    const off = Number(offArg || 0);
    await send(ws, "Runtime.evaluate", {
      expression: `(() => { const el = document.querySelector(${JSON.stringify(selArg)}); if (!el) return "not-found"; el.scrollIntoView({ block: "start" }); window.scrollBy(0, ${off}); return "ok"; })()`,
      returnByValue: true,
    });
    await sleep(900);
  }
  const shot = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync(out, Buffer.from(shot.data, "base64"));
  console.log(JSON.stringify({ ok: true, out, width: W, height: H }));
  ws.close();
} catch (e) {
  console.error("FAILED: " + e.message);
  process.exitCode = 1;
} finally {
  try { child.kill(); } catch {}
}
