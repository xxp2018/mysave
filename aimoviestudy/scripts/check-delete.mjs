// 注销区交互验证：展开 → 只输密码时按钮仍禁用 → 打「注销」后按钮可用 → 截图
// 用法：node check-delete.mjs <meUrl> <cookie> <outDesktop.png> <outOpen.png>
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PROFILE = "D:\\WORK\\doubaorj\\tmp\\cdp-profile";
const PORT = 9341;

const [, , meUrl, cookie, outDesk, outOpen] = process.argv;
if (!meUrl || !outDesk) {
  console.error("usage: node check-delete.mjs <meUrl> <cookie> <outDesktop.png> <outOpen.png>");
  process.exit(1);
}

mkdirSync(PROFILE, { recursive: true });
const child = spawn(EDGE, [
  "--headless=new",
  "--disable-gpu",
  "--no-first-run",
  "--no-default-browser-check",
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

const ver = await waitDebugger();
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

async function shoot(out, height, beyond = true) {
  const res = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: beyond });
  writeFileSync(out, Buffer.from(res.data, "base64"));
}

await send("Page.enable");
await send("Network.enable");
if (cookie) {
  const [name, ...rest] = cookie.split("=");
  const host = new URL(meUrl).hostname;
  await send("Network.setCookie", { name, value: rest.join("="), domain: host, path: "/" });
}

const results = {};

// 桌面
await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: meUrl });
await sleep(2500);
await send("Runtime.evaluate", {
  expression: `(() => { const el = document.querySelector(".delbox"); if (el) el.scrollIntoView({block:"center"}); return !!el; })()`,
  returnByValue: true,
});
await sleep(400);
await shoot(outDesk, 1000);

// 展开 + 断言
const r1 = await send("Runtime.evaluate", {
  expression: `(() => {
    const t = document.querySelector(".del-toggle");
    if (!t) return { err: "no toggle" };
    t.click();
    return { clicked: true, label: t.textContent };
  })()`,
  returnByValue: true,
  awaitPromise: true,
});
results.toggle = r1.result.value;
await sleep(300);

const r2 = await send("Runtime.evaluate", {
  expression: `(() => {
    const p = document.querySelector(".delpanel");
    if (!p) return { err: "no panel" };
    const confirm = [...p.querySelectorAll("button")].find((b) => b.textContent.includes("确认注销"));
    const inputs = p.querySelectorAll("input");
    return {
      panel: true,
      inputs: inputs.length,
      lead: p.querySelector(".del-lead")?.textContent.slice(0, 40),
      disabledBefore: confirm?.disabled,
      confirmText: confirm?.textContent,
    };
  })()`,
  returnByValue: true,
});
results.expanded = r2.result.value;

// 填密码（不填「注销」）→ 仍应禁用
const r3 = await send("Runtime.evaluate", {
  expression: `(() => {
    const p = document.querySelector(".delpanel");
    const ins = p.querySelectorAll("input");
    const setVal = (el, v) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
      setter.call(el, v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    };
    setVal(ins[0], "pass12345");
    return { staged: true };
  })()`,
  returnByValue: true,
});
await sleep(300);

const r4 = await send("Runtime.evaluate", {
  expression: `(() => {
    const p = document.querySelector(".delpanel");
    const confirm = [...p.querySelectorAll("button")].find((b) => b.textContent.includes("确认注销"));
    return { disabledAfterPwdOnly: confirm?.disabled };
  })()`,
  returnByValue: true,
});
results.afterPwdOnly = r4.result.value;

// 手打「注销」→ 应解禁
const r5 = await send("Runtime.evaluate", {
  expression: `(() => {
    const p = document.querySelector(".delpanel");
    const ins = p.querySelectorAll("input");
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(ins[1], "注销");
    ins[1].dispatchEvent(new Event("input", { bubbles: true }));
    return { typed: true };
  })()`,
  returnByValue: true,
});
await sleep(400);

const r6 = await send("Runtime.evaluate", {
  expression: `(() => {
    const p = document.querySelector(".delpanel");
    const confirm = [...p.querySelectorAll("button")].find((b) => b.textContent.includes("确认注销"));
    return { disabledAfterWord: confirm?.disabled, checked: p.querySelector(".delfield b")?.textContent };
  })()`,
  returnByValue: true,
});
results.afterWord = r6.result.value;

// 展开态截图（手机尺寸）
await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 1900, deviceScaleFactor: 1, mobile: true });
await sleep(600);
await send("Runtime.evaluate", {
  expression: `(() => { const el = document.querySelector(".delpanel"); if (el) el.scrollIntoView({block:"center"}); return true; })()`,
  returnByValue: true,
});
await sleep(500);
if (outOpen) await shoot(outOpen, 1900, false);

// 不提交：把输入清掉，避免误触发
await send("Runtime.evaluate", {
  expression: `(() => {
    const p = document.querySelector(".delpanel");
    p.querySelectorAll("input").forEach((el) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
      setter.call(el, "");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    return true;
  })()`,
  returnByValue: true,
});

console.log(JSON.stringify(results, null, 2));
ws.close();
child.kill();
process.exit(0);
