/**
 * 一键补推（v87）验收。
 *
 * 断四层：
 * ① 判据：库里有行 + 本机有文件 + 桶里没有 = 「可补推」缺件，卡片要报条数与体积，并给出按钮；
 * ② 权限：匿名 401、普通用户 403、非 tos 模式 400（本地模式没有桶可补）；
 * ③ 行为：点按钮 → 真把本机那份推回桶（桶里出现该 key、大小与本机一致、content-type 对），
 *    幂等再点一次不会重复上传（走「桶里已经有了」跳过），本机文件不被删（只增不删）；
 * ④ 对账：补完缺件数降下来、可补推归 0、按钮消失。
 *
 * 用法：node scripts\check-missing-push.mjs
 * 前置：web 在 3000（v87 已构建）、PG 启动、STORAGE_DRIVER=tos、TOS_* 齐全
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const BASE = "http://127.0.0.1:3000";
const PASS = "pass12345";
const ROOT = "D:\\WORK\\doubaosoft\\aimoviestudy";
const RUNTIME = "D:\\WORK\\doubaorj";
const PSQL = `${RUNTIME}\\pgsql\\bin\\psql.exe`;
const STORAGE = `${RUNTIME}\\storage`;
const TMP = `${RUNTIME}\\tmp`;
const DB = "daoyan_dev";
const DESIGN = `${ROOT}\\design`;
const CHROME = [
  `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
].find((p) => fs.existsSync(p));
const PROFILE = `${TMP}\\cdp-profile-push`;
const PORT = 9381;

const ENV_FILE = fs.readFileSync(path.join(ROOT, ".env"), "utf8");
const envVal = (k) => ENV_FILE.match(new RegExp(`^${k}="?([^"\\r\\n]*)"?`, "m"))?.[1];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`);
}

/* ---------------- 库 ---------------- */
const sqlFile = `${TMP}\\mp87-sql.sql`;
function sql(q) {
  fs.mkdirSync(TMP, { recursive: true });
  fs.writeFileSync(sqlFile, q + "\n", "utf8");
  const r = spawnSync(PSQL, ["-h", "127.0.0.1", "-U", "postgres", "-d", DB, "-t", "-A", "-q", "-v", "ON_ERROR_STOP=1", "-f", sqlFile], {
    env: { ...process.env, PGPASSWORD: "postgres", PGCLIENTENCODING: "UTF8" },
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`psql 失败: ${r.stderr}`);
  return r.stdout.replace(/\r/g, "").trim();
}

/* ---------------- TOS ---------------- */
const requireFromWeb = createRequire(pathToFileURL(path.join(ROOT, "apps", "web", "package.json")).href);
const { TOS } = requireFromWeb("@volcengine/tos-sdk");
const TOS_BUCKET = envVal("TOS_BUCKET");
const tos = new TOS({
  accessKeyId: envVal("TOS_ACCESS_KEY_ID"),
  accessKeySecret: envVal("TOS_ACCESS_KEY_SECRET"),
  endpoint: envVal("TOS_ENDPOINT"),
  region: envVal("TOS_REGION"),
  bucket: TOS_BUCKET,
});

async function listAll(prefix) {
  const out = [];
  let marker;
  for (let i = 0; i < 20; i++) {
    const input = marker ? { bucket: TOS_BUCKET, prefix, maxKeys: 1000, marker } : { bucket: TOS_BUCKET, prefix, maxKeys: 1000 };
    const r = await tos.listObjects(input);
    for (const o of r.data?.Contents ?? []) out.push({ key: o.Key, size: Number(o.Size ?? 0) });
    if (!r.data?.IsTruncated) break;
    marker = r.data?.NextMarker;
    if (!marker) break;
  }
  return out;
}

async function head(key) {
  try {
    const r = await tos.headObject({ bucket: TOS_BUCKET, key });
    const d = r.data ?? {};
    return { size: Number(d["content-length"] ?? 0), type: (d["content-type"] ?? "") + "" };
  } catch {
    return null;
  }
}

/* ---------------- HTTP ---------------- */
function cookieOf(res) {
  const raw = res.headers.getSetCookie?.() ?? [res.headers.get("set-cookie")];
  return raw.filter(Boolean).map((c) => c.split(";")[0]).join("; ");
}

async function register(tag, nickname, role = "user") {
  const email = `mp${tag}@test.local`;
  const res = await fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASS, nickname }),
  });
  if (!res.ok) throw new Error(`注册失败 ${res.status} ${await res.text()}`);
  const cookie = cookieOf(res);
  if (role === "admin") sql(`update users set role='admin' where email='${email}'`);
  return { email, cookie, userId: sql(`select id from users where email='${email}'`) };
}

const push = (cookie) =>
  fetch(`${BASE}/api/admin/storage/push`, { method: "POST", headers: cookie ? { cookie } : {} });

async function audit(cookie) {
  const res = await fetch(`${BASE}/api/admin/storage`, { headers: cookie ? { cookie } : {} });
  return (await res.json().catch(() => ({})))?.audit ?? {};
}

/* ---------------- CDP ---------------- */
let msgId = 0;
const pending = new Map();
function send(ws, method, params = {}) {
  const id = ++msgId;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}
async function evalJs(ws, expression) {
  const out = await send(ws, "Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (out.exceptionDetails) throw new Error(JSON.stringify(out.exceptionDetails));
  return out.result.value;
}
async function goto(ws, url, wait = 3000) {
  await send(ws, "Page.navigate", { url });
  await sleep(wait);
  for (let i = 0; i < 20; i++) {
    const st = await evalJs(ws, `JSON.stringify({r: document.readyState, n: document.body ? document.body.innerText.length : 0})`).catch(() => null);
    if (st && JSON.parse(st).r === "complete" && JSON.parse(st).n > 0) return;
    await sleep(300);
  }
}
async function withPage(cookie, fn) {
  fs.mkdirSync(PROFILE, { recursive: true });
  const child = spawn(
    CHROME,
    [
      "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
      `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, "--hide-scrollbars", "--mute-audio", "about:blank",
    ],
    { stdio: "ignore" },
  );
  try {
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(800) });
        if (r.ok) break;
      } catch {}
      await sleep(250);
    }
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    const ws = new WebSocket(list.find((t) => t.type === "page").webSocketDebuggerUrl);
    await new Promise((ok, no) => {
      ws.onopen = ok;
      ws.onerror = no;
    });
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const { resolve, reject } = pending.get(m.id);
        pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      }
    };
    await send(ws, "Page.enable");
    await send(ws, "Runtime.enable");
    await send(ws, "Network.enable");
    const [cn, ...cv] = cookie.split("=");
    await send(ws, "Network.setCookie", { name: cn, value: cv.join("="), url: BASE, path: "/" });
    return await fn(ws);
  } finally {
    try {
      child.kill();
    } catch {}
  }
}

/* ---------------- 造数据 ---------------- */
const tag = String(Date.now()).slice(-6);
// 两条「可补推」缺件：库里有行、本机有文件、桶里故意没有
const GHOST = [
  { key: `outputs/mp-ghost-${tag}.mp4`, bytes: 240_000, kind: "output", type: "video/mp4" },
  { key: `covers/mp-ghost-${tag}.jpg`, bytes: 9_000, kind: "cover", type: "image/jpeg" },
];
let admin = null;
let plain = null;

try {
  fs.mkdirSync(DESIGN, { recursive: true });
  admin = await register(tag, `补推${tag.slice(-3)}`, "admin");
  plain = await register(`${tag}b`, `路人${tag.slice(-3)}`);

  for (const g of GHOST) {
    const abs = path.join(STORAGE, g.key.split("/").join(path.sep));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    // 真文件：内容随便，大小要能被 stat 出来（验收要比对体积）
    fs.writeFileSync(abs, Buffer.alloc(g.bytes, 7));
    sql(
      `insert into video_assets (owner_id, kind, storage_key, mime, size_bytes) values ('${admin.userId}', '${g.kind}', '${g.key}', '${g.type}', ${g.bytes})`,
    );
  }
  // 保险：桶里本来就不该有（万一上一次跑挂了残留）
  for (const g of GHOST) await tos.deleteObject({ bucket: TOS_BUCKET, key: g.key }).catch(() => {});

  const before = await audit(admin.cookie);
  check(
    "① 造的两条缺件都进了「可补推」，卡片能报条数与体积",
    before.missingRecoverable >= 2 &&
      before.missing.filter((m) => m.recoverable).some((m) => m.key === GHOST[0].key) &&
      before.missingRecoverableBytes >= GHOST[0].bytes + GHOST[1].bytes,
    `可补推 ${before.missingRecoverable} 件 / ${before.missingRecoverableBytes} B`,
  );
  const entry = before.missing.find((m) => m.key === GHOST[0].key);
  check(
    "② 缺件条目带本机真实体积（不是库里那可能为 0 的 size_bytes）",
    entry?.localSize === GHOST[0].bytes,
    `localSize=${entry?.localSize} 期望 ${GHOST[0].bytes}`,
  );
  check("③ 补推前桶里确实没有这两个对象", !(await head(GHOST[0].key)) && !(await head(GHOST[1].key)));

  /* ---------- ② 权限 ---------- */
  const anon = await push(null);
  check("④ 匿名补推 401", anon.status === 401, `HTTP ${anon.status}`);
  const denied = await push(plain.cookie);
  check("⑤ 普通用户补推 403", denied.status === 403, `HTTP ${denied.status}`);

  /* ---------- ③ 页面 ---------- */
  let clicked = null;
  await withPage(admin.cookie, async (ws) => {
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1400, deviceScaleFactor: 1, mobile: false });
    await goto(ws, `${BASE}/admin`, 4200);
    const ui = await evalJs(
      ws,
      `(() => {
        const sec = document.querySelector(".sa");
        if (!sec) return null;
        const btn = sec.querySelector(".sa-btn");
        const row = sec.querySelector(".sa-push-row");
        const r = row ? row.getBoundingClientRect() : null;
        return {
          btn: btn ? btn.textContent.trim() : null,
          disabled: btn ? btn.disabled : null,
          note: (sec.querySelector(".sa-push-note")?.textContent || "").replace(/\\s+/g, " ").trim(),
          rowRight: r ? Math.round(r.right) : null,
          innerW: innerWidth,
          scrollW: document.documentElement.scrollWidth,
        };
      })()`,
    );
    check(
      "⑥ 卡片出现「补推这 N 件」按钮，文案带体积",
      !!ui?.btn && /补推这 \d+ 件 · /.test(ui.btn) && ui.disabled === false,
      ui?.btn ?? "没有按钮",
    );
    check(
      "⑦ 按钮旁有一句人话说明（只增不删、可反复点）",
      !!ui?.note && ui.note.includes("只增不删"),
      ui?.note?.slice(0, 50) ?? "",
    );
    check("⑧ 桌面 1280：按钮行在屏内、页面不横溢", !!ui && ui.rowRight <= ui.innerW + 1 && ui.scrollW <= ui.innerW + 1, `${ui?.rowRight}/${ui?.innerW}`);

    await evalJs(ws, `(() => { const s = document.querySelector(".sa"); if (s) s.scrollIntoView({block:"start"}); const h = document.querySelector("header, .top, .nav"); if (h) h.style.display = "none"; window.scrollBy(0,-24); return 1 })()`);
    await sleep(500);
    const shotBefore = await send(ws, "Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(`${DESIGN}\\v87-push-before.png`, Buffer.from(shotBefore.data, "base64"));

    // 真点按钮
    clicked = await evalJs(
      ws,
      `(() => {
        const btn = document.querySelector(".sa .sa-btn");
        if (!btn) return "no-button";
        btn.click();
        return "clicked";
      })()`,
    );
    // 等接口回来 + refresh 重算（对账要扫桶，留够时间）
    let msg = null;
    for (let i = 0; i < 40; i++) {
      await sleep(700);
      msg = await evalJs(ws, `(document.querySelector(".sa .sa-push-msg")?.textContent || "").trim()`);
      if (msg && /补推 \d+ 件/.test(msg)) break;
    }
    check("⑨ 点按钮后界面回报结果（补推 N 件 · 体积）", !!msg && /补推 \d+ 件（/.test(msg), msg?.slice(0, 60) ?? "没有结果文案");

    // 再等 refresh 把对账重算完（要重新扫一遍桶，留够时间），直到按钮消失
    let after = null;
    for (let i = 0; i < 24; i++) {
      await sleep(900);
      after = await evalJs(
        ws,
        `(() => {
          const sec = document.querySelector(".sa");
          return {
            btn: sec.querySelector(".sa-btn")?.textContent.trim() ?? null,
            verdict: sec.querySelector(".sa-verdict")?.textContent.trim() ?? null,
            headings: [...sec.querySelectorAll("h3")].map((h) => (h.textContent || "").replace(/\\s+/g, " ").trim()),
          };
        })()`,
      );
      if (after?.btn === null) break;
    }
    await evalJs(ws, `(() => { const s = document.querySelector(".sa"); if (s) s.scrollIntoView({block:"start"}); const h = document.querySelector("header, .top, .nav"); if (h) h.style.display = "none"; window.scrollBy(0,-24); return 1 })()`);
    await sleep(500);
    const shotAfter = await send(ws, "Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(`${DESIGN}\\v87-push-after.png`, Buffer.from(shotAfter.data, "base64"));
    check(
      "⑩ 补推完按钮消失（可补推归 0，没有可推的了）",
      clicked === "clicked" && after?.btn === null,
      `click=${clicked} btn=${after?.btn}`,
    );
  });

  /* ---------- 桶与库 ---------- */
  const h0 = await head(GHOST[0].key);
  const h1 = await head(GHOST[1].key);
  check(
    "⑪ 桶里两个对象都出现了，大小与本机一致",
    h0?.size === GHOST[0].bytes && h1?.size === GHOST[1].bytes,
    `${h0?.size}/${GHOST[0].bytes} · ${h1?.size}/${GHOST[1].bytes}`,
  );
  check(
    "⑫ content-type 按扩展名给对（mp4→video/mp4，jpg→image/jpeg）",
    (h0?.type ?? "").includes("video/mp4") && (h1?.type ?? "").includes("image/jpeg"),
    `${h0?.type} · ${h1?.type}`,
  );
  check(
    "⑬ 本机那份没被删（补推只增不删）",
    fs.existsSync(path.join(STORAGE, GHOST[0].key.split("/").join(path.sep))) &&
      fs.existsSync(path.join(STORAGE, GHOST[1].key.split("/").join(path.sep))),
  );
  check(
    "⑭ 库里的资产行没被动（补推不写库）",
    Number(sql(`select count(*) from video_assets where storage_key in ('${GHOST[0].key}','${GHOST[1].key}')`)) === 2,
  );

  const afterAudit = await audit(admin.cookie);
  check(
    "⑮ 对账里这两条不再是缺件，appeared 数 +2",
    !afterAudit.missing.some((m) => m.key === GHOST[0].key || m.key === GHOST[1].key) &&
      afterAudit.present >= before.present + 2,
    `present ${before.present}→${afterAudit.present}`,
  );

  /* ---------- 幂等：再点一次接口不重复推 ---------- */
  const again = await push(admin.cookie);
  const againBody = await again.json().catch(() => ({}));
  const againData = againBody ?? {};
  check(
    "⑯ 再点一次幂等：没有可推的就不推（pushed=0）",
    again.status === 200 && (againData.pushed ?? -1) === 0,
    `HTTP ${again.status} pushed=${againData.pushed}`,
  );
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false });
} finally {
  if (process.env.KEEP) {
    console.log(`\n[保留现场] admin=${admin?.email} ghosts=${GHOST.map((g) => g.key).join(",")}`);
  } else {
    try {
      for (const g of GHOST) {
        await tos.deleteObject({ bucket: TOS_BUCKET, key: g.key }).catch(() => {});
        const abs = path.join(STORAGE, g.key.split("/").join(path.sep));
        fs.rmSync(abs, { force: true });
      }
      sql(`delete from video_assets where storage_key in ('${GHOST[0].key}','${GHOST[1].key}')`);
      const n = sql(`with d as (delete from users where email ~ '^mp[0-9]{6}b?@test\\.local$' returning 1) select count(*) from d`);
      console.log(`\n[清理] 删除 ${n} 个测试账号、两条资产行、桶内两个测试对象与本机文件`);
    } catch (e) {
      console.log(`\n[清理失败] ${e.message}`);
    }
  }
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
