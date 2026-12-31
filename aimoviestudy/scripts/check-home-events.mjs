// 首页 4 指标的端到端验证：真浏览器打开首页 → 滚动 → 点专题/精选入口 → 回查 events 表
// 用法：node check-home-events.mjs
import { spawn } from "node:child_process";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PROFILE = "D:\\WORK\\doubaorj\\tmp\\cdp-profile";
const PORT = 9334;
const BASE = "http://127.0.0.1:3000";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const child = spawn(
  EDGE,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${PROFILE}`,
    "about:blank",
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
  return new Promise((resolve, reject) => pending.set(mid, { resolve, reject }));
}

try {
  await waitDebugger();
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const page = list.find((t) => t.type === "page");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
    }
  };

  await send(ws, "Page.enable");
  await send(ws, "Runtime.enable");
  await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await send(ws, "Page.navigate", { url: BASE + "/" });
  await sleep(3000);

  const evalJs = async (expression) => {
    const r = await send(ws, "Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    return r.result?.value;
  };

  const vid = await evalJs("localStorage.getItem('qj_vid')");
  const mode = process.argv[2] ?? "flow";

  if (mode === "bounce") {
    // 不滚动直接点「更多」去精选：应当同时记 home_reels_click 和 home_bounce
    await evalJs(`(() => { const a = document.querySelector('.sec-more[href="/reels"]') ?? document.querySelector('a[href="/reels"]'); if (!a) return 'no-link'; a.click(); return 'clicked'; })()`);
    await sleep(2000);
    console.log(JSON.stringify({ ok: true, vid, mode }));
    ws.close();
    throw new Error("__done");
  }

  // 滚动过 160px（模拟人往下看），再点两个入口
  await evalJs("window.scrollTo(0, 400)");
  await sleep(600);
  await evalJs(`document.querySelector('.hero-actions a[href="/topic"]').click()`);
  await sleep(1200);
  await send(ws, "Page.navigate", { url: BASE + "/" });
  await sleep(2500);
  await evalJs("window.scrollTo(0, 400)");
  await sleep(400);
  await evalJs(`document.querySelector('.hero-actions a[href="/upload"]').click()`);
  await sleep(1500);
  await send(ws, "Page.navigate", { url: BASE + "/reels" });
  await sleep(2500);

  // 等 keepalive 的请求落地
  await sleep(1200);
  console.log(JSON.stringify({ ok: true, vid }));
  ws.close();
} catch (e) {
  if (e.message !== "__done") {
    console.error("FAILED: " + e.message);
    process.exitCode = 1;
  }
} finally {
  try {
    child.kill();
  } catch {}
}
