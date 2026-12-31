// 交互验证：播放页举报 —— 展开面板、选原因、提交，并截图（桌面 + 手机两张）
// 用法：node check-report.mjs <watchUrl> <outDesktop.png> <outMobile.png>
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PROFILE = "D:\\WORK\\doubaorj\\tmp\\cdp-profile";
const PORT = 9336;

const [, , url = "", outD = "", outM = ""] = process.argv;
if (!url || !outD || !outM) {
  console.error("usage: node check-report.mjs <watchUrl> <outDesktop.png> <outMobile.png>");
  process.exit(1);
}
for (const p of [outD, outM]) if (!existsSync(dirname(p))) mkdirSync(dirname(p), { recursive: true });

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
  await sleep(500);
  await send(ws, "Runtime.evaluate", {
    expression: `(() => { const el = document.querySelector(".reportbox"); if (el) el.scrollIntoView({ block: "center" }); return 1; })()`,
    returnByValue: true,
  });
  await sleep(500);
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
  await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send(ws, "Page.navigate", { url });
  await sleep(3000);

  // 展开面板 + 选一个原因 + 填一句说明（不提交，先留一张可读的截图）
  const opened = await send(ws, "Runtime.evaluate", {
    expression: `(() => {
      const t = document.querySelector(".report-toggle");
      if (!t) return "no-toggle";
      t.click();
      return "ok";
    })()`,
    returnByValue: true,
  });
  await sleep(500);

  await send(ws, "Runtime.evaluate", {
    expression: `(() => {
      const chips = [...document.querySelectorAll(".reportreasons .chip")];
      const target = chips.find((c) => c.textContent.includes("AI")) || chips[0];
      if (target) target.click();
      const ta = document.querySelector(".reportdetail");
      if (ta) {
        const setter = Object.getOwnPropertyDescriptor(ta.constructor.prototype, "value").set;
        setter.call(ta, "第 3 秒画面明显是 AI 生成，但没有标识");
        ta.dispatchEvent(new Event("input", { bubbles: true }));
      }
      return document.querySelectorAll(".reportpanel").length;
    })()`,
    returnByValue: true,
  });
  await sleep(400);

  await shoot(ws, outD, 1280, 1000, false);
  await shoot(ws, outM, 390, 860, true);

  console.log(JSON.stringify({ opened: opened.result.value }));
  ws.close();
} catch (e) {
  console.error("FAILED: " + e.message);
  process.exitCode = 1;
} finally {
  try { child.kill(); } catch {}
}
