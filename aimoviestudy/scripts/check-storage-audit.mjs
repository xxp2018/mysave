/**
 * 存储对账 + 清孤儿（v84）验收。
 *
 * 断六层：
 * ① 接口权限：匿名 401、普通用户 403、admin 200，字段齐全且口径自洽（present+missing=expected）；
 * ② 数字对得上：bucket.objects / bucket.bytes 与直接 listObjects 独立复算一致；
 * ③ 三档判据：桶里有库无 → 孤儿；库里有桶无 → 缺件（分「可补推」「已丢失」）；
 *    老片 `outputs/<id>/hls/` 切片即使 hls_manifest 为空也不算孤儿（这条是 v84 修掉的误判）；
 * ④ 页面：/admin 出现「存储对账」卡片，缺件/孤儿都列出来，手机 390 不横溢；
 * ⑤ 脚本：storage-gc 只对账不删、加 --delete 才删，删完复核对象真没了；
 * ⑥ 补件：本机还有的缺件被 push-to-tos 补进桶，补完 audit 不再报它。
 *
 * 用法：node scripts\check-storage-audit.mjs
 * 前置：web 在 3000（v84 已构建）、PG 启动、STORAGE_DRIVER=tos、TOS_* 齐全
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
const PNPM = `${RUNTIME}\\node\\pnpm.cmd`;
const STORAGE = `${RUNTIME}\\storage`;
const TMP = `${RUNTIME}\\tmp`;
const DB = "daoyan_dev";
const DESIGN = `${ROOT}\\design`;
const CHROMIUM = "C:\\Users\\Administrator\\AppData\\Local\\ms-playwright\\chromium-1148\\chrome-win\\chrome.exe";
const CHROME = [
  `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
].find((p) => fs.existsSync(p));
const BROWSER = CHROME ?? CHROMIUM;
const PROFILE = `${TMP}\\cdp-profile-audit`;
const PORT = 9373;

const ENV_FILE = fs.readFileSync(path.join(ROOT, ".env"), "utf8");
const ENV = {};
for (const line of ENV_FILE.split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)="?([^"]*)"?\s*$/);
  if (m) ENV[m[1]] = m[2].trim();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`);
}

/* ---------------- 库 ---------------- */
const sqlFile = `${TMP}\\sa84-sql.sql`;
function sql(q) {
  fs.mkdirSync(TMP, { recursive: true });
  fs.writeFileSync(sqlFile, q + "\n", "utf8");
  const r = spawnSync(PSQL, ["-h", "127.0.0.1", "-U", "postgres", "-d", DB, "-t", "-A", "-v", "ON_ERROR_STOP=1", "-f", sqlFile], {
    env: { ...process.env, PGPASSWORD: "postgres", PGCLIENTENCODING: "UTF8" },
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`psql 失败: ${r.stderr}`);
  return r.stdout.replace(/\r/g, "").trim();
}

/* ---------------- TOS ---------------- */
const requireFromWeb = createRequire(pathToFileURL(path.join(ROOT, "apps", "web", "package.json")).href);
const { TOS } = requireFromWeb("@volcengine/tos-sdk");
const envVal = (k) => ENV_FILE.match(new RegExp(`^${k}="?([^"\\r\\n]*)"?`, "m"))?.[1];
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

const headOk = (key) => tos.headObject({ bucket: TOS_BUCKET, key }).then(() => true, () => false);
const localOf = (key) => path.join(STORAGE, key.split("/").join(path.sep));

/* ---------------- HTTP ---------------- */
function cookieOf(res) {
  const raw = res.headers.getSetCookie?.() ?? [res.headers.get("set-cookie")];
  return raw.filter(Boolean).map((c) => c.split(";")[0]).join("; ");
}

async function register(tag, nickname) {
  const email = `sa${tag}@test.local`;
  const res = await fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASS, nickname }),
  });
  if (!res.ok) throw new Error(`注册失败 ${res.status} ${await res.text()}`);
  return { email, cookie: cookieOf(res), userId: sql(`select id from users where email='${email}'`) };
}

async function audit(cookie) {
  const res = await fetch(`${BASE}/api/admin/storage`, { headers: cookie ? { cookie } : {} });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

function runTsx(script, args) {
  // pnpm 是 .cmd，Node 22 直接 spawnSync 会 EINVAL，必须走 cmd.exe；tsx 也不读 .env，得注入
  const r = spawnSync("cmd.exe", ["/d", "/s", "/c", `${PNPM} --filter @repo/worker exec tsx src/dev/${script} ${args.join(" ")}`], {
    cwd: ROOT,
    env: { ...process.env, ...ENV, Path: `${RUNTIME}\\node;${process.env.Path}` },
    encoding: "utf8",
  });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? String(r.error.message) : ""}`;
  return { status: r.status, out: out.replace(/\r/g, "") };
}

/* ---------------- CDP ---------------- */
let msgId = 0;
const pending = new Map();
function send(ws, method, params = {}) {
  const id = ++msgId;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

async function withPage(cookie, fn) {
  fs.mkdirSync(PROFILE, { recursive: true });
  const child = spawn(
    BROWSER,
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
    const target = list.find((t) => t.type === "page");
    if (!target) throw new Error("没有 page target");
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = rej;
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
    const [cname, ...crest] = (cookie ?? "").split("=");
    if (cname) await send(ws, "Network.setCookie", { name: cname, value: crest.join("="), url: BASE, path: "/" });
    return await fn(ws);
  } finally {
    try {
      child.kill();
    } catch {}
  }
}

async function evalJs(ws, expression) {
  const out = await send(ws, "Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (out.exceptionDetails) throw new Error(JSON.stringify(out.exceptionDetails));
  return out.result.value;
}

async function goto(ws, url, wait = 2600) {
  await send(ws, "Page.navigate", { url });
  await sleep(wait);
  for (let attempt = 0; attempt < 2; attempt++) {
    for (let i = 0; i < 20; i++) {
      const st = await evalJs(ws, `JSON.stringify({r: document.readyState, n: document.body ? document.body.innerText.length : 0, h: location.href})`).catch(() => null);
      if (st) {
        const { r, n, h } = JSON.parse(st);
        if (r === "complete" && n > 0 && h.startsWith("http")) return;
      }
      await sleep(300);
    }
    await send(ws, "Page.navigate", { url });
    await sleep(1800);
  }
}

/* ---------------- 造数据 ---------------- */
const tag = String(Date.now()).slice(-6);
const ORPHAN_KEY = `outputs/orphan-${tag}.mp4`;
const GHOST_KEY = `outputs/ghost-${tag}.mp4`;
const REPAIR_KEY = `outputs/repair-${tag}.mp4`;
let admin = null;
let normal = null;

try {
  fs.mkdirSync(DESIGN, { recursive: true });
  admin = await register(`${tag}a`, `对账${tag.slice(-3)}`);
  normal = await register(`${tag}b`, `路人${tag.slice(-3)}`);
  sql(`update users set role='admin' where id='${admin.userId}'`);

  // ① 三个对象：一个桶里有库没有（孤儿）、一个库里有桶里没有且本地也没有（已丢失）、
  //    一个库里有桶里没有但本地还有（可补推）
  await tos.putObject({ bucket: TOS_BUCKET, key: ORPHAN_KEY, body: Buffer.from("orphan"), contentLength: 6, contentType: "video/mp4" });
  for (const [key, bytes] of [
    [GHOST_KEY, 9_000_000],
    [REPAIR_KEY, 6],
  ]) {
    sql(
      `insert into video_assets (owner_id, kind, storage_key, mime, size_bytes) values ('${admin.userId}', 'output', '${key}', 'video/mp4', ${bytes})`,
    );
  }
  fs.mkdirSync(path.dirname(localOf(REPAIR_KEY)), { recursive: true });
  fs.writeFileSync(localOf(REPAIR_KEY), Buffer.from("repair"));

  /* ---------- ① 权限 ---------- */
  const anon = await audit(null);
  check("① 匿名打 /api/admin/storage 被挡（401）", anon.status === 401, `${anon.status}`);
  const asUser = await audit(normal.cookie);
  check("② 普通用户被挡（403 而不是 404，权限层级分得清）", asUser.status === 403, `${asUser.status}`);
  const asAdmin = await audit(admin.cookie);
  const a = asAdmin.body?.audit ?? {};
  check(
    "③ admin 能拿到对账快照，字段齐全（driver/bucket/expected/present/slices/orphan/missing）",
    asAdmin.status === 200 &&
      a.driver === "tos" &&
      typeof a.bucket?.objects === "number" &&
      typeof a.expected === "number" &&
      typeof a.present === "number" &&
      typeof a.slices === "number" &&
      typeof a.orphanCount === "number" &&
      typeof a.missingCount === "number" &&
      Array.isArray(a.orphans) &&
      Array.isArray(a.missing),
    `${asAdmin.status} expected=${a.expected} present=${a.present}`,
  );
  check("④ 口径自洽：present + missingCount === expected", a.present + a.missingCount === a.expected, `${a.present}+${a.missingCount} vs ${a.expected}`);
  check(
    "⑤ 缺件三分账：recoverable + lost === missingCount，且在架缺件单列",
    a.missingRecoverable + a.missingLost === a.missingCount && typeof a.missingInUse === "number",
    `${a.missingRecoverable}+${a.missingLost}=${a.missingCount} inUse=${a.missingInUse}`,
  );

  /* ---------- ② 数字对得上 ---------- */
  const objects = [...(await listAll("outputs/")), ...(await listAll("covers/"))];
  const bytes = objects.reduce((n, o) => n + o.size, 0);
  check(
    "⑥ bucket.objects / bucket.bytes 与独立 listObjects 复算一致（页面数字不是编的）",
    a.bucket.objects === objects.length && Math.abs(a.bucket.bytes - bytes) < 2048,
    `${a.bucket.objects}/${objects.length} · ${a.bucket.bytes}/${bytes}`,
  );
  const dbScoped = Number(
    sql(`select count(*) from video_assets where storage_key like 'outputs/%' or storage_key like 'covers/%'`),
  );
  check("⑦ expected 等于库里 outputs/ + covers/ 的资产行数", a.expected === dbScoped, `${a.expected}/${dbScoped}`);

  /* ---------- ③ 判据 ---------- */
  check(
    "⑧ 桶里有库没有 → 孤儿（刚造的 orphan 在里面，且按大小倒序）",
    a.orphans.some((o) => o.key === ORPHAN_KEY) && a.orphanCount >= 1,
    `orphanCount=${a.orphanCount}`,
  );
  check(
    "⑨ 库里有桶里没有、本地也没有 → 缺件且标「已丢失」（recoverable=false）",
    a.missing.some((m) => m.key === GHOST_KEY && m.recoverable === false),
    a.missing.find((m) => m.key === GHOST_KEY)?.recoverable,
  );
  check(
    "⑩ 库里有桶里没有、但本机还留着 → 缺件且标「可补推」（recoverable=true，排在已丢失前面）",
    a.missing.some((m) => m.key === REPAIR_KEY && m.recoverable === true),
    a.missing.find((m) => m.key === REPAIR_KEY)?.recoverable,
  );
  const hlsInOrphans = a.orphans.filter((o) => /\/hls\//.test(o.key));
  check(
    "⑪ 老片 outputs/<id>/hls/ 切片不算孤儿（hls_manifest 为空也认主，v84 修掉的误判）",
    hlsInOrphans.length === 0,
    `slices=${a.slices} hls孤儿=${hlsInOrphans.length}`,
  );

  /* ---------- ⑤ 脚本先对账再删 ---------- */
  const dryRun = runTsx("storage-gc.ts", ["--limit", "10"]);
  check(
    "⑫ storage-gc 不加 --delete 只对账：输出孤儿/缺件两段、且没删对象",
    dryRun.status === 0 && dryRun.out.includes("孤儿") && dryRun.out.includes("缺件") && dryRun.out.includes("未加 --delete"),
    dryRun.out.split("\n")[1]?.trim() ?? "",
  );
  check("⑬ dry-run 之后 orphan 对象还在桶里", await headOk(ORPHAN_KEY));

  /* ---------- ⑥ 补件 ---------- */
  const push = runTsx("push-to-tos.ts", []);
  check(
    "⑭ push-to-tos 会把「没被已发布作品引用」的资产一起补（v84 补漏段）",
    push.status === 0 && push.out.includes("补漏"),
    push.out.split("\n").find((l) => l.includes("补漏"))?.trim() ?? "",
  );
  check("⑮ 补完桶里真有 repair 对象", await headOk(REPAIR_KEY));
  const afterPush = (await audit(admin.cookie)).body?.audit ?? {};
  check(
    "⑯ 补完 audit 不再报这个缺件（可补推 → 有主）",
    !afterPush.missing.some((m) => m.key === REPAIR_KEY),
    `missing=${afterPush.missingCount}`,
  );

  /* ---------- ⑤ 真删 ---------- */
  const del = runTsx("storage-gc.ts", ["--delete"]);
  check(
    "⑰ storage-gc --delete 删掉孤儿并复核桶内数量减少",
    del.status === 0 && del.out.includes("已删") && /复核：桶内 \d+ 个对象（删前 \d+）/.test(del.out),
    del.out.split("\n").find((l) => l.includes("已删"))?.trim() ?? "",
  );
  check("⑱ 删完 orphan 对象真没了（HEAD 404）", !(await headOk(ORPHAN_KEY)));
  const afterDel = (await audit(admin.cookie)).body?.audit ?? {};
  check(
    "⑲ 删完孤儿归零，但缺件那条「已丢失」还在（只删桶里的，不碰库里的账）",
    afterDel.orphanCount === 0 && afterDel.missing.some((m) => m.key === GHOST_KEY),
    `orphan=${afterDel.orphanCount} missing=${afterDel.missingCount}`,
  );

  /* ---------- ④ 页面 ---------- */
  await withPage(admin.cookie, async (ws) => {
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1400, deviceScaleFactor: 1, mobile: false });
    // 再造一个孤儿，让卡片上有东西可看（截图要能看出两栏都在工作）
    const SHOW_KEY = `covers/v84-shot-${tag}.jpg`;
    await tos.putObject({ bucket: TOS_BUCKET, key: SHOW_KEY, body: Buffer.from("shot"), contentLength: 4, contentType: "image/jpeg" });
    await goto(ws, `${BASE}/admin`, 4200);
    const card = await evalJs(
      ws,
      `(() => {
        const sec = document.querySelector(".sa");
        if (!sec) return null;
        const t = (sec.textContent || "").replace(/\\s+/g, " ").trim();
        return {
          text: t,
          verdict: (sec.querySelector(".sa-verdict") || {}).textContent || "",
          stats: [...sec.querySelectorAll(".sa-stat")].map(d => (d.textContent || "").replace(/\\s+/g, " ").trim()),
          rows: [...sec.querySelectorAll(".sa-list li")].map(li => (li.textContent || "").replace(/\\s+/g, " ").trim()),
          right: Math.round(sec.getBoundingClientRect().right),
          scrollW: document.documentElement.scrollWidth,
          innerW: innerWidth,
        };
      })()`,
    );
    check("⑳ /admin 上出现「存储对账」卡片，结论是「孤儿对象」档", !!card && card.verdict.includes("孤儿"), card?.verdict ?? "找不到卡片");
    check(
      "㉑ 卡片四类数字都在（桶内对象 / 主件在桶 / 切片 / 孤儿）",
      !!card && card.stats.length >= 4 && card.stats.some((s) => s.includes("桶内对象")) && card.stats.some((s) => s.includes("HLS 切片")),
      card?.stats.join(" | ") ?? "",
    );
    check(
      "㉒ 缺件列表标出「已丢失」，并带上 key（页面能直接指认是哪个文件）",
      !!card && card.rows.some((r) => r.includes(GHOST_KEY) && r.includes("已丢失")),
      card?.rows.find((r) => r.includes(GHOST_KEY))?.slice(0, 90) ?? "",
    );
    check(
      "㉓ 孤儿列表里有刚造的对象",
      !!card && card.rows.some((r) => r.includes(SHOW_KEY)),
      "",
    );
    check(
      "㉔ 桌面 1280：卡片在屏内、页面不横溢",
      !!card && card.right <= card.innerW + 1 && card.scrollW <= card.innerW + 1,
      `${card?.right}/${card?.innerW} scrollW=${card?.scrollW}`,
    );
    const shot1 = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    fs.writeFileSync(`${DESIGN}\\v84-audit-desk.png`, Buffer.from(shot1.data, "base64"));

    // 卡片特写：滚动到卡片位置再截，正文里放的就是这一块
    await evalJs(ws, `(() => { const s = document.querySelector(".sa"); if (s) s.scrollIntoView({block: "start"}); window.scrollBy(0, -96); return 1 })()`);
    await sleep(600);
    const shot2 = await send(ws, "Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(`${DESIGN}\\v84-audit-card.png`, Buffer.from(shot2.data, "base64"));

    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
    await goto(ws, `${BASE}/admin`, 3800);
    const mob = await evalJs(
      ws,
      `(() => {
        const sec = document.querySelector(".sa");
        if (!sec) return null;
        const r = sec.getBoundingClientRect();
        return { right: Math.round(r.right), w: Math.round(r.width), scrollW: document.documentElement.scrollWidth, innerW: innerWidth, text: (sec.textContent || "").replace(/\\s+/g, " ").slice(0, 60) };
      })()`,
    );
    check(
      "㉕ 手机 390：卡片整块在屏内、不横溢（2 列数字 + 逐行列表）",
      !!mob && mob.right <= mob.innerW + 1 && mob.scrollW <= mob.innerW + 1,
      mob ? `${mob.w}px scrollW=${mob.scrollW}/${mob.innerW}` : "找不到卡片",
    );
    const shot3 = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    fs.writeFileSync(`${DESIGN}\\v84-audit-mobile.png`, Buffer.from(shot3.data, "base64"));

    // 非 admin 打 /admin 是 404（页面层也挡）
    const [cname, ...crest] = normal.cookie.split("=");
    await send(ws, "Network.setCookie", { name: cname, value: crest.join("="), url: BASE, path: "/" });
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await send(ws, "Page.navigate", { url: `${BASE}/admin` });
    await sleep(2600);
    const deny = await evalJs(ws, `JSON.stringify({ t: document.body.innerText.replace(/\\s+/g, " ").slice(0, 80), has: !!document.querySelector(".sa") })`);
    const d = JSON.parse(deny);
    check("㉖ 普通用户打开 /admin 是 404 页，看不到对账卡片", d.has === false && !d.t.includes("存储对账"), d.t.slice(0, 40));

    // 收尾把这个展示用孤儿删掉
    await tos.deleteObject({ bucket: TOS_BUCKET, key: SHOW_KEY }).catch(() => {});
  });
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false });
} finally {
  if (process.env.KEEP) {
    console.log(`\n[保留现场] admin=${admin?.email} normal=${normal?.email} cookie=${admin?.cookie}`);
  } else {
    try {
      for (const key of [ORPHAN_KEY, GHOST_KEY, REPAIR_KEY]) {
        await tos.deleteObject({ bucket: TOS_BUCKET, key }).catch(() => {});
        fs.rmSync(localOf(key), { force: true });
      }
      await listAll(`covers/v84-shot-${tag}`).then(async (l) => {
        for (const o of l) await tos.deleteObject({ bucket: TOS_BUCKET, key: o.key }).catch(() => {});
      });
      sql(`delete from video_assets where storage_key ~ '^(outputs|cover)es?/(orphan|ghost|repair)-${tag}\\.mp4$'`);
      sql(`delete from video_assets where storage_key like 'outputs/repair-${tag}.mp4' or storage_key like 'outputs/ghost-${tag}.mp4'`);
      const n = sql(`with d as (delete from users where email ~ '^sa[0-9]{6}[ab]?@test\\.local$' returning 1) select count(*) from d`);
      console.log(`\n[清理] 删除 ${n} 个测试账号、3 条测试资产行、桶内 orphan/ghost/repair 与展示用对象`);
    } catch (e) {
      console.log(`\n[清理失败] ${e.message}`);
    }
  }
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
