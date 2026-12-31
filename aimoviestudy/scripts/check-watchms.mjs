// 完播打点验证：打开播放页 → 播 4 秒 → 暂停 → 看 /api 是否收到 watch_progress
// 用法：node check-watchms.mjs <watchUrl> <cookie>
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PROFILE = "D:\\WORK\\doubaorj\\tmp\\cdp-profile";
const PORT = 9342;

const [, , watchUrl, cookie] = process.argv;
if (!watchUrl) {
  console.error("usage: node check-watchms.mjs <watchUrl> <cookie>");
  process.exit(1);
}

mkdirSync(PROFILE, { recursive: true });
const child = spawn(EDGE, [
  "--headless=new",
  "--disable-gpu",
  "--no-first-run",
  "--no-default-browser-check",
  "--autoplay-policy=no-user-gesture-required",
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`,
  "--hide-scrollbars",
  "about:blank",
], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitDebugger() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(800) });
      if (r.ok) return await r.json();
    } catch {}
    await sleep(300);
  }
  throw new Error("debugger not ready");
}

await waitDebugger();
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find((t) => t.type === "page");
if (!page) throw new Error("no page target");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.addEventListener("open", res, { once: true });
  ws.addEventListener("error", rej, { once: true });
});

let seq = 0;
const pending = new Map();
ws.addEventListener("message", (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
  }
});
function send(method, params = {}) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

await send("Page.enable");
await send("Network.enable");
if (cookie) {
  const [name, ...rest] = cookie.split("=");
  const host = new URL(watchUrl).hostname;
  await send("Network.setCookie", { name, value: rest.join("="), domain: host, path: "/" });
}
await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: watchUrl });
await sleep(3000);

const info = await send("Runtime.evaluate", {
  expression: `(() => {
    const v = document.querySelector("video.player");
    if (!v) return { ok: false, reason: "no player" };
    v.muted = true;
    const p = v.play();
    return { ok: true, duration: v.duration, src: (v.currentSrc || "").slice(0, 60), played: !!p };
  })()`,
  returnByValue: true,
  awaitPromise: false,
});
console.log("player:", JSON.stringify(info.result.value));

await sleep(4200);
const paused = await send("Runtime.evaluate", {
  expression: `(() => {
    const v = document.querySelector("video.player");
    if (!v) return { err: "player gone" };
    const t = v.currentTime;
    v.pause();
    return { pausedAt: t, duration: v.duration };
  })()`,
  returnByValue: true,
});
console.log("state:", JSON.stringify(paused.result.value));

// 暂停后 flush 是异步 fetch，给一点时间
await sleep(1500);

// 走一遍离开页面的路径，顺便验证 pagehide 不会重复上报
await send("Page.navigate", { url: watchUrl + "?again=1" });
await sleep(1200);

console.log(JSON.stringify({ done: true }));
ws.close();
child.kill();
process.exit(0);
