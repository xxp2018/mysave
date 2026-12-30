// 交互验证：进精选页，点「A9」风格 chip，读回过滤后的卡片数与卡片上的风格签
// 用法：node check-style-filter.mjs <url> <out.png>
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync, existsSync } from "node:fs";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PROFILE = "D:\\WORK\\doubaorj\\tmp\\cdp-profile";
const PORT = 9334;

const [, , url = "http://127.0.0.1:3000/reels", out = "D:\\WORK\\doubaosoft\\aimoviestudy\\design\\v16-reels-filter-a9.png"] = process.argv;
if (!existsSync("D:\\WORK\\doubaorj\\tmp")) mkdirSync("D:\\WORK\\doubaorj\\tmp", { recursive: true });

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
    const host = new URL(url).hostname;
    await send(ws, "Network.enable");
    await send(ws, "Network.setCookie", { name, value: rest.join("="), domain: host, path: "/" });
  }
  await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await send(ws, "Page.navigate", { url });
  await sleep(2800);

  const before = await send(ws, "Runtime.evaluate", {
    expression: `(() => document.querySelectorAll(".c-card").length)()`, returnByValue: true,
  });

  const clicked = await send(ws, "Runtime.evaluate", {
    expression: `(() => {
      const chips = [...document.querySelectorAll(".cstyle")];
      const t = chips.find((c) => c.textContent.trim().startsWith("A9"));
      if (!t) return "no-chip:" + chips.map((c) => c.textContent.trim()).join("|");
      t.click();
      return "clicked:" + t.textContent.trim();
    })()`, returnByValue: true,
  });
  await sleep(1200);

  const after = await send(ws, "Runtime.evaluate", {
    expression: `(() => {
      const cards = [...document.querySelectorAll(".c-card")];
      const badges = cards.map((c) => [...c.querySelectorAll(".c-chip")].map((b) => b.textContent.trim()).join(","));
      return JSON.stringify({
        cards: cards.length,
        active: (document.querySelector(".cstyle.on") || {}).textContent,
        badges,
      });
    })()`, returnByValue: true,
  });

  console.log(JSON.stringify({ before: before.result.value, click: clicked.result.value, after: JSON.parse(after.result.value) }));

  const shot = await send(ws, "Page.captureScreenshot", { format: "png" });
  writeFileSync(out, Buffer.from(shot.data, "base64"));
  console.log("shot=" + out);
  ws.close();
} catch (e) {
  console.error("FAILED: " + e.message);
  process.exitCode = 1;
} finally {
  try { child.kill(); } catch {}
}
