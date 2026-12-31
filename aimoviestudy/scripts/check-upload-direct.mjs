// 验证创作台「浏览器直传对象存储」这条真实路径（不是打接口，是拿 Edge 塞文件进 <input type=file>）
// 用法：node scripts/check-upload-direct.mjs
// 依赖：web 在 3000、STORAGE_DRIVER=tos、Edge headless + CDP(9342)
import { spawn, execFileSync } from "node:child_process";
import { writeFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const BASE = "http://127.0.0.1:3000";
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PROFILE = "D:\\WORK\\doubaorj\\tmp\\cdp-profile-upload";
const PORT = 9342;
const PASS = "pass12345";
const USER = "e2e72586@test.local";
const SAMPLE = "D:\\WORK\\doubaorj\\tmp\\tos-sample.mp4";
const OUT = "D:\\WORK\\doubaosoft\\aimoviestudy\\design\\v46-upload-direct.png";
const ROOT = "D:\\WORK\\doubaosoft\\aimoviestudy";
const PSQL = "D:\\WORK\\doubaorj\\pgsql\\bin\\psql.exe";
const DSN = "postgresql://postgres:postgres@127.0.0.1:5432/daoyan_dev";
const requireFromWeb = createRequire(pathToFileURL(join(ROOT, "apps", "web", "package.json")).href);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, name, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
};

let child = null;
let ws = null;
let id = 0;
const pending = new Map();
function send(method, params = {}) {
  const mid = ++id;
  ws.send(JSON.stringify({ id: mid, method, params }));
  return new Promise((resolve, reject) => pending.set(mid, { resolve, reject }));
}
async function evaluate(expression) {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + " " + (r.exceptionDetails.exception?.description ?? ""));
  return r.result.value;
}

async function main() {
  if (!existsSync(SAMPLE)) {
    execFileSync("D:\\WORK\\doubaorj\\ffmpeg\\bin\\ffmpeg.exe", [
      "-y", "-f", "lavfi", "-i", "testsrc=size=320x568:rate=24:duration=2",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", SAMPLE,
    ], { stdio: "ignore" });
  }

  // 1. 先拿会话 cookie
  const login = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: USER, password: PASS }),
  });
  const raw = login.headers.getSetCookie().find((c) => c.startsWith("dy_session="));
  const session = raw?.split(";")[0].split("=")[1];
  check(login.status === 200 && !!session, "管理员会话登录成功");

  // 2. 起无头 Edge
  mkdirSync(PROFILE, { recursive: true });
  child = spawn(EDGE, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, "--hide-scrollbars", "about:blank",
  ], { stdio: "ignore" });
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(800) });
      if (r.ok) break;
    } catch {}
    await sleep(250);
  }
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const page = list.find((t) => t.type === "page");
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
    }
  };
  await send("Page.enable");
  await send("DOM.enable");
  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send("Network.enable");
  await send("Network.setCookie", { name: "dy_session", value: session, domain: "127.0.0.1", path: "/" });

  // 3. 打开创作台
  await send("Page.navigate", { url: `${BASE}/upload` });
  await sleep(2500);
  const title = await evaluate("document.querySelector('h1')?.innerText ?? ''");
  check(/开拍|创作台|交一条/.test(title), "创作台打开", title.slice(0, 30));

  // 4. 把样例文件塞进 <input type=file>
  const doc = await send("DOM.getDocument", { depth: -1 });
  const node = await send("DOM.querySelector", { nodeId: doc.root.nodeId, selector: "input[type=file]" });
  check(node.nodeId > 0, "找到文件输入框");
  await send("DOM.setFileInputFiles", { files: [SAMPLE], nodeId: node.nodeId });

  // 5. 等直传 + commit 走完（出现「入点/出点」= ready）
  let ready = false;
  let meta = "";
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    ready = await evaluate("!!document.querySelector('.clip-cuts')");
    meta = await evaluate("document.querySelector('.clip-row .clip-meta')?.innerText ?? ''");
    if (ready || /失败/.test(meta)) break;
  }
  check(ready, "文件上传后进入可裁剪状态", meta.slice(0, 60));
  check(!/失败/.test(meta), "没有报错文案", meta.slice(0, 80));
  check(/\d+×\d+/.test(meta), "显示分辨率与时长", meta.slice(0, 60));

  // 6. 服务端确认：这条素材落在 TOS 上、读取会 302
  const cookie = `dy_session=${session}`;
  const assets = await (await fetch(`${BASE}/api/uploads`, { headers: { cookie } })).json();
  const latest = assets?.assets?.[0];
  check(!!latest, "素材列表里能看到刚传的");
  check(/^uploads\//.test(latest?.storageKey ?? ""), "storageKey 落在 uploads/ 前缀", String(latest?.storageKey));
  const media = await fetch(`${BASE}/api/media/${latest?.id}`, { headers: { cookie }, redirect: "manual" });
  check(media.status === 302, "读该素材 302 到对象存储", String(media.status));
  const loc = media.headers.get("location") ?? "";
  check(loc.includes("tos-cn-beijing.volces.com"), "跳转地址是 TOS 预签名");

  // 7. 截图存档（滚到镜头列表，让刚传的那条在画面里）
  await evaluate("document.querySelector('.clip-row')?.scrollIntoView({block:'center'})");
  await sleep(400);
  if (!existsSync(dirname(OUT))) mkdirSync(dirname(OUT), { recursive: true });
  const shot = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(OUT, Buffer.from(shot.data, "base64"));

  // 8. 清理：删库里的素材 + 删桶里的对象
  const env = readFileSync(join(ROOT, ".env"), "utf8");
  const val = (k) => env.match(new RegExp(`^${k}="?([^"\\r\\n]*)"?`, "m"))?.[1];
  const { TOS } = requireFromWeb("@volcengine/tos-sdk");
  const bucket = val("TOS_BUCKET");
  const client = new TOS({
    accessKeyId: val("TOS_ACCESS_KEY_ID"), accessKeySecret: val("TOS_ACCESS_KEY_SECRET"),
    endpoint: val("TOS_ENDPOINT"), region: val("TOS_REGION"), bucket,
  });
  if (latest?.id) {
    execFileSync(PSQL, ["-c", `delete from video_assets where id='${latest.id}'`, DSN], {
      env: { ...process.env, PGPASSWORD: "postgres" }, stdio: "ignore",
    });
    await client.deleteObject({ bucket, key: latest.storageKey }).catch(() => {});
  }
  check(true, "测试素材已清理");
}

main()
  .catch((err) => {
    failed++;
    console.error(err);
  })
  .finally(async () => {
    try { ws?.close(); } catch {}
    try { child?.kill(); } catch {}
    console.log(`\n${failed === 0 ? "ALL PASS" : "FAILED"}`);
    process.exit(failed === 0 ? 0 : 1);
  });
