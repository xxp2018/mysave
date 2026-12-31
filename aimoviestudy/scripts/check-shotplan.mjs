// 交互验证：/upload 分镜稿 —— 填动作、导出分镜包、读回下载内容，并截图
// 用法：node check-shotplan.mjs <url> <out.png> <downloadDir>
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync, existsSync, readdirSync, readFileSync, rmSync } from "node:fs";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PROFILE = "D:\\WORK\\doubaorj\\tmp\\cdp-profile";
const PORT = 9335;

const [, , url = "http://127.0.0.1:3000/upload", out = "D:\\WORK\\doubaosoft\\aimoviestudy\\design\\v17-upload-shotplan.png", dl = "D:\\WORK\\doubaorj\\tmp\\dl"] = process.argv;
if (!existsSync(dl)) mkdirSync(dl, { recursive: true });
for (const f of existsSync(dl) ? readdirSync(dl) : []) rmSync(`${dl}\\${f}`, { force: true });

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
  await send(ws, "Browser.setDownloadBehavior", { behavior: "allow", downloadPath: dl });
  await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1200, deviceScaleFactor: 1, mobile: false });
  await send(ws, "Page.navigate", { url });
  await sleep(2800);

  // 填两镜的动作 + 改第二镜时长，验证结构联动
  const filled = await send(ws, "Runtime.evaluate", {
    expression: `(() => {
      const rows = [...document.querySelectorAll(".sp-row")];
      const setVal = (el, v) => {
        const setter = Object.getOwnPropertyDescriptor(el.constructor.prototype, "value").set;
        setter.call(el, v);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      };
      if (rows[0]) setVal(rows[0].querySelector('input[placeholder^="这一镜"]'), "他停在门口，手悬在门把上");
      if (rows[1]) setVal(rows[1].querySelector('input[placeholder^="这一镜"]'), "特写手指微微发抖");
      return rows.length;
    })()`, returnByValue: true,
  });
  await sleep(600);

  const meta = await send(ws, "Runtime.evaluate", {
    expression: `(() => (document.querySelector(".sp-meta") || {}).textContent || "")()`, returnByValue: true,
  });

  // 导出
  const clicked = await send(ws, "Runtime.evaluate", {
    expression: `(() => {
      const b = [...document.querySelectorAll("button")].find((x) => x.textContent.includes("导出分镜包"));
      if (!b) return "no-btn";
      b.click();
      return "clicked";
    })()`, returnByValue: true,
  });
  await sleep(1500);

  const files = readdirSync(dl);
  const txt = files.find((f) => f.endsWith(".txt"));
  const content = txt ? readFileSync(`${dl}\\${txt}`, "utf8") : "";

  console.log(JSON.stringify({ rows: filled.result.value, meta: meta.result.value.trim(), export: clicked.result.value, files }));

  // 截图（滚到分镜稿）
  await send(ws, "Runtime.evaluate", {
    expression: `(() => { const el = document.querySelector(".shotplan"); if (el) el.scrollIntoView({ block: "center" }); return "ok"; })()`,
    returnByValue: true,
  });
  await sleep(700);
  const shot = await send(ws, "Page.captureScreenshot", { format: "png" });
  writeFileSync(out, Buffer.from(shot.data, "base64"));

  console.log("---- 分镜包内容 ----");
  console.log(content);
  ws.close();
} catch (e) {
  console.error("FAILED: " + e.message);
  process.exitCode = 1;
} finally {
  try { child.kill(); } catch {}
}
