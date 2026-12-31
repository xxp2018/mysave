// ABR/HLS 验证：取 master.m3u8 → 各档清单能取到 → 播放器真的用 HLS 播起来
// 用法：node check-hls.mjs <watchUrl> <cookie> <out.png>
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PROFILE = "D:\\WORK\\doubaorj\\tmp\\cdp-profile";
const PORT = 9343;

const [, , watchUrl, cookie, outPng] = process.argv;
if (!watchUrl) {
  console.error("usage: node check-hls.mjs <watchUrl> <cookie> <out.png>");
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
      if (r.ok) return;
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
const requests = [];
ws.addEventListener("message", (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.method === "Network.responseReceived") {
    const { url, status } = msg.params.response;
    if (url.includes("/api/hls/")) requests.push({ url: url.split("/api/hls/")[1], status });
  }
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
await sleep(3500);

// 让它播 3 秒，确认走的是 HLS（hls.js 生效时 video.src 为空、用的是 MSE）
const play = await send("Runtime.evaluate", {
  expression: `(async () => {
    const v = document.querySelector("video.player");
    if (!v) return { ok: false, reason: "no player" };
    v.muted = true;
    // 等 hls.js attach 完（duration 有值）再播，否则会报 no supported sources
    for (let i = 0; i < 40; i++) {
      if (v.duration > 0) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    const readyDur = v.duration;
    try { await v.play(); } catch (e) { return { ok: false, reason: "play blocked: " + e.message, duration: readyDur }; }
    await new Promise((r) => setTimeout(r, 3200));
    return {
      ok: true,
      currentTime: Math.round(v.currentTime * 10) / 10,
      duration: Math.round(v.duration * 10) / 10,
      srcAttr: v.getAttribute("src") || null,
      currentSrc: (v.currentSrc || "").slice(0, 80),
      buffered: v.buffered.length ? Math.round(v.buffered.end(0) * 10) / 10 : 0,
      hint: document.querySelector(".abr-hint")?.textContent ?? null,
    };
  })()`,
  returnByValue: true,
  awaitPromise: true,
});
console.log("player:", JSON.stringify(play.result.value, null, 2));

const uniq = [...new Map(requests.map((r) => [r.url, r])).values()];
console.log("hls requests:", JSON.stringify(uniq, null, 2));

if (outPng) {
  mkdirSync(dirname(outPng), { recursive: true });
  const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync(outPng, Buffer.from(shot.data, "base64"));
  console.log("shot:", outPng);
}

ws.close();
child.kill();
process.exit(0);
