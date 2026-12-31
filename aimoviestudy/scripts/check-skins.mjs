// 手机版验证：/me 头像皮肤切换 —— 390 宽点一颗皮肤，看预览 + 顶栏是否跟着变
// 用法：node check-skins.mjs <meUrl> <outBefore.png> <outAfter.png>
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PROFILE = "D:\\WORK\\doubaorj\\tmp\\cdp-profile";
const PORT = 9338;

const [, , url = "", outA = "", outB = ""] = process.argv;
if (!url || !outA || !outB) {
  console.error("usage: node check-skins.mjs <meUrl> <outBefore.png> <outAfter.png>");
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

async function shoot(ws, out) {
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
  // 手机版：iPhone 12 宽度
  await send(ws, "Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await send(ws, "Page.navigate", { url });
  await sleep(3500);

  const before = await send(ws, "Runtime.evaluate", {
    expression: `(() => {
      const el = document.querySelector(".ava-picker");
      if (el) el.scrollIntoView({ block: "center" });
      const dot = document.querySelector(".ava-preview .ava");
      const cs = dot ? getComputedStyle(dot).backgroundColor : null;
      const on = document.querySelector(".ava-skin.on .ava-skin-name");
      return { previewBg: cs, active: on ? on.textContent : null, skins: document.querySelectorAll(".ava-skin").length };
    })()`,
    returnByValue: true,
  });
  await sleep(400);
  await shoot(ws, outA);

  // 点一颗"不是当前选中"的免费皮肤
  const picked = await send(ws, "Runtime.evaluate", {
    expression: `(() => {
      const btns = [...document.querySelectorAll(".ava-skin")].filter((b) => !b.classList.contains("on") && !b.classList.contains("locked"));
      const b = btns[0];
      if (!b) return "no-candidate";
      const name = b.querySelector(".ava-skin-name");
      b.click();
      return name ? name.textContent : "clicked";
    })()`,
    returnByValue: true,
  });
  await sleep(3500);

  const after = await send(ws, "Runtime.evaluate", {
    expression: `(() => {
      const dot = document.querySelector(".ava-preview .ava");
      const on = document.querySelector(".ava-skin.on .ava-skin-name");
      const msg = document.querySelector(".me-msg");
      const top = document.querySelector(".topbar-me .ava");
      return {
        previewBg: dot ? getComputedStyle(dot).backgroundColor : null,
        active: on ? on.textContent : null,
        msg: msg ? msg.textContent : null,
        topbarBg: top ? getComputedStyle(top).backgroundColor : null,
      };
    })()`,
    returnByValue: true,
  });
  await shoot(ws, outB);

  console.log(JSON.stringify({ before: before.result.value, picked: picked.result.value, after: after.result.value }, null, 2));
  ws.close();
} catch (e) {
  console.error("FAILED: " + e.message);
  process.exitCode = 1;
} finally {
  try { child.kill(); } catch {}
}
