// 分镜包验证：工具配方切换会改提示词 + 长图能真的下载出来
// 用法：node check-poster.mjs <uploadUrl> <cookie> <downloadDir>
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, statSync } from "node:fs";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PROFILE = "D:\\WORK\\doubaorj\\tmp\\cdp-profile";
const PORT = 9345;

const [, , uploadUrl, cookie, dlDir] = process.argv;
if (!uploadUrl) {
  console.error("usage: node check-poster.mjs <uploadUrl> <cookie> <downloadDir>");
  process.exit(1);
}
const outDir = dlDir || "D:\\WORK\\doubaorj\\tmp\\dl";
mkdirSync(outDir, { recursive: true });
mkdirSync(PROFILE, { recursive: true });

const child = spawn(EDGE, [
  "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, "--hide-scrollbars", "about:blank",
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
  await send("Network.setCookie", { name, value: rest.join("="), domain: new URL(uploadUrl).hostname, path: "/" });
}
await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: outDir, eventsEnabled: true });
await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: uploadUrl });
await sleep(3000);

// 1) 填一镜动作，看提示词预览有没有跟着出
const fill = await send("Runtime.evaluate", {
  expression: `(() => {
    const input = document.querySelector(".sp-row input.input[placeholder]");
    if (!input) return { ok: false, reason: "no action input" };
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, "老人推开门，光从门缝里砸进来");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return { ok: true };
  })()`,
  returnByValue: true,
});
console.log("fill:", JSON.stringify(fill.result.value));
await sleep(600);

async function snapshot(label) {
  const r = await send("Runtime.evaluate", {
    expression: `(() => ({
      tabs: [...document.querySelectorAll(".sp-tool")].map((t) => t.textContent),
      active: document.querySelector(".sp-tool.on")?.textContent ?? null,
      note: document.querySelector(".sp-tool-note")?.textContent ?? null,
      prompt: document.querySelector(".sp-prompt")?.textContent ?? null,
    }))()`,
    returnByValue: true,
  });
  console.log(label + ":", JSON.stringify(r.result.value, null, 2));
  return r.result.value;
}

const zh = await snapshot("kling");

// 2) 切到 Runway，提示词应该变成英文写法
await send("Runtime.evaluate", {
  expression: `(() => {
    const tabs = [...document.querySelectorAll(".sp-tool")];
    const t = tabs.find((x) => x.textContent.includes("Runway"));
    if (t) t.click();
    return !!t;
  })()`,
  returnByValue: true,
});
await sleep(600);
const en = await snapshot("runway");

// 3) 点导出长图，等文件落到 dlDir
await send("Runtime.evaluate", {
  expression: `(() => {
    const b = [...document.querySelectorAll("button")].find((x) => x.textContent.includes("导出长图"));
    if (!b) return "no-btn";
    b.click();
    return "clicked";
  })()`,
  returnByValue: true,
});
await sleep(5000);

const files = readdirSync(outDir).filter((f) => f.endsWith(".png"));
console.log("downloads:", files.map((f) => `${f} ${Math.round(statSync(`${outDir}\\${f}`).size / 1024)}KB`));

const zhLen = zh.prompt?.length ?? 0;
const enLen = en.prompt?.length ?? 0;
const changed = zh.prompt !== en.prompt && en.prompt?.includes("medium shot");
console.log("RESULT:", JSON.stringify({
  tabs: zh.tabs?.length ?? 0,
  promptChangedByTool: changed,
  zhPromptLen: zhLen,
  enPromptLen: enLen,
  posterDownloaded: files.length > 0,
}));

ws.close();
child.kill();
process.exit(0);
