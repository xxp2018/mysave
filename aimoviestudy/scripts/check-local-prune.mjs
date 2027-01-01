/**
 * 本机工作盘回收（v85）验收。
 *
 * 断五层：
 * ① 对账口径：本地 outputs/covers 和桶里对起来，分「已在桶里可清 / 待补推 / 本地孤儿」三档，
 *    口径与 storage-gc、后台卡片一致（认主规则同一套）；
 * ② 安全闸：ARCHIVE_KEEP_LOCAL=1 拒绝删（退 2）、STORAGE_DRIVER=local 直接不干活（退 0），
 *    以免「本地就是唯一存储」时把文件删成 404；
 * ③ 回收行为：--delete 只删已在桶里的那批，本机独有（待补推/孤儿）一个不动；
 *    --delete --orphan --scratch 才扩到孤儿和验收临时目录，且 —— 桶内对象数不变；
 * ④ 页面：/admin「存储对账」卡片多一行「本机工作盘」，数字与独立 fs 走查一致，手机 390 不横溢；
 * ⑤ 收尾：删完页面照常播（桶里某条已发布作品的切片 HEAD 200）。
 *
 * 用法：node scripts\check-local-prune.mjs
 * 前置：web 在 3000（v85 已构建）、PG 启动、STORAGE_DRIVER=tos、TOS_* 齐全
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
const PROFILE = `${TMP}\\cdp-profile-prune`;
const PORT = 9374;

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
const sqlFile = `${TMP}\\lp85-sql.sql`;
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

/** 独立走查本机 outputs/ + covers/（不借脚本的实现，用来验脚本数字） */
function walkLocal() {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) out.push({ key: path.relative(STORAGE, full).split(path.sep).join("/"), size: fs.statSync(full).size });
    }
  };
  for (const prefix of ["outputs", "covers"]) {
    const dir = path.join(STORAGE, prefix);
    if (fs.existsSync(dir)) walk(dir);
  }
  return out;
}

/* ---------------- HTTP ---------------- */
function cookieOf(res) {
  const raw = res.headers.getSetCookie?.() ?? [res.headers.get("set-cookie")];
  return raw.filter(Boolean).map((c) => c.split(";")[0]).join("; ");
}

async function register(tag, nickname) {
  const email = `lp${tag}@test.local`;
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

function runTsx(script, args, extraEnv = {}) {
  // pnpm 是 .cmd，Node 22 直接 spawnSync 会 EINVAL，必须走 cmd.exe；tsx 也不读 .env，得注入
  const r = spawnSync("cmd.exe", ["/d", "/s", "/c", `${PNPM} --filter @repo/worker exec tsx src/dev/${script} ${args.join(" ")}`], {
    cwd: ROOT,
    env: { ...process.env, ...ENV, ...extraEnv, Path: `${RUNTIME}\\node;${process.env.Path}` },
    encoding: "utf8",
    timeout: 180_000,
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
const IN_KEY = `outputs/lp-${tag}.mp4`; // 桶里也有 + 本地也有 → 可清
const KEEP_KEY = `outputs/lp-keep-${tag}.mp4`; // 只有本地、库里有资产行 → 待补推，不许删
const ORPH_KEY = `outputs/lp-orphan-${tag}.mp4`; // 只有本地、库里没行 → 本地孤儿，默认不删
const SCRATCH = `_lp-${tag}`; // 验收临时目录
const SHOT_KEY = `covers/lp-shot-${tag}.jpg`; // 页面截图用的「本地+桶都有」封面
let admin = null;

try {
  fs.mkdirSync(DESIGN, { recursive: true });
  admin = await register(tag, `回收${tag.slice(-3)}`);
  sql(`update users set role='admin' where id='${admin.userId}'`);

  // 三个本地文件都造 64 字节，桶里只放 IN_KEY
  for (const key of [IN_KEY, KEEP_KEY, ORPH_KEY]) {
    fs.mkdirSync(path.dirname(localOf(key)), { recursive: true });
    fs.writeFileSync(localOf(key), Buffer.alloc(64, 1));
  }
  await tos.putObject({ bucket: TOS_BUCKET, key: IN_KEY, body: Buffer.alloc(64, 1), contentLength: 64, contentType: "video/mp4" });
  sql(
    `insert into video_assets (owner_id, kind, storage_key, mime, size_bytes) values ('${admin.userId}', 'output', '${KEEP_KEY}', 'video/mp4', 64)`,
  );
  fs.mkdirSync(path.join(STORAGE, SCRATCH), { recursive: true });
  fs.writeFileSync(path.join(STORAGE, SCRATCH, "note.txt"), Buffer.alloc(32, 2));

  const bucketBefore = [...(await listAll("outputs/")), ...(await listAll("covers/"))];
  const bucketKeySet = new Set(bucketBefore.map((o) => o.key));

  /* ---------- ① 对账口径（dry） ---------- */
  const dry = runTsx("prune-local.ts", ["--limit", "400"]);
  check(
    "① prune-local 不加 --delete 只对账，三档数字都在",
    dry.status === 0 && dry.out.includes("已在桶里（可清）") && dry.out.includes("桶里还没有（要留）") && dry.out.includes("本地孤儿") && dry.out.includes("未加 --delete"),
    dry.out.split("\n")[1]?.trim() ?? "",
  );
  check("② 已在桶里 + 本地也有 → 列进「可清」", dry.out.includes(IN_KEY), IN_KEY);
  check("③ 只有本地、库里有资产行 → 列进「待补推」（不许删）", dry.out.includes(KEEP_KEY), KEEP_KEY);
  check("④ 只有本地、库里没行 → 列进「本地孤儿」（默认也不删）", dry.out.includes(ORPH_KEY), ORPH_KEY);
  check("⑤ 下划线目录被单独报出来，提示要 --scratch 才清", dry.out.includes(SCRATCH), SCRATCH);
  check(
    "⑥ dry 之后三个文件都还在本机（对账不动盘）",
    [IN_KEY, KEEP_KEY, ORPH_KEY].every((k) => fs.existsSync(localOf(k))),
    "",
  );

  /* ---------- ② 安全闸 ---------- */
  const keepLocal = runTsx("prune-local.ts", ["--delete"], { ARCHIVE_KEEP_LOCAL: "1" });
  check(
    "⑦ ARCHIVE_KEEP_LOCAL=1 时拒绝删（非 0 退出，文件不动）",
    keepLocal.status !== 0 && keepLocal.out.includes("ARCHIVE_KEEP_LOCAL") && fs.existsSync(localOf(IN_KEY)),
    `exit=${keepLocal.status}`,
  );
  const localMode = runTsx("prune-local.ts", ["--delete"], { STORAGE_DRIVER: "local" });
  check(
    "⑧ STORAGE_DRIVER=local 时直接不干活（退 0：本地就是唯一存储，删了就是删库）",
    localMode.status === 0 && localMode.out.includes("不能回收") && fs.existsSync(localOf(IN_KEY)),
    `exit=${localMode.status}`,
  );

  /* ---------- ③ 回收行为 ---------- */
  const del = runTsx("prune-local.ts", ["--delete"]);
  check(
    "⑨ --delete 只删「已在桶里」的那批，并打印复核行",
    del.status === 0 && del.out.includes("已删") && /复核：本地还占 \d+ 个文件/.test(del.out),
    del.out.split("\n").find((l) => l.includes("已删"))?.trim() ?? "",
  );
  check("⑩ 已在桶里的文件被删掉（本机不再留）", !fs.existsSync(localOf(IN_KEY)));
  check(
    "⑪ 本机独有的两个文件一个都没动（待补推 / 本地孤儿）",
    fs.existsSync(localOf(KEEP_KEY)) && fs.existsSync(localOf(ORPH_KEY)),
    "",
  );
  check("⑫ 验收临时目录没被动（要 --scratch）", fs.existsSync(path.join(STORAGE, SCRATCH)));

  const bucketMid = [...(await listAll("outputs/")), ...(await listAll("covers/"))];
  check(
    "⑬ 桶一个对象都没少（回收只是本机腾盘，不动远端）",
    bucketMid.length === bucketBefore.length && (await headOk(IN_KEY)),
    `${bucketBefore.length} → ${bucketMid.length}`,
  );

  const del2 = runTsx("prune-local.ts", ["--delete", "--orphan", "--scratch"]);
  check(
    "⑭ --delete --orphan --scratch：孤儿与临时目录清掉",
    del2.status === 0 && !fs.existsSync(localOf(ORPH_KEY)) && !fs.existsSync(path.join(STORAGE, SCRATCH)),
    del2.out.split("\n").find((l) => l.includes("临时目录"))?.trim() ?? "",
  );
  check(
    "⑮ 连 --orphan 也不删「待补推」的那份（唯一一份还留着，等 push-to-tos）",
    fs.existsSync(localOf(KEEP_KEY)),
    "",
  );
  const assetsLeft = Number(sql(`select count(*) from video_assets where storage_key='${KEEP_KEY}'`));
  check("⑯ 全程不动库里的账（资产行还在，缺件仍可补推）", assetsLeft === 1, `${assetsLeft}`);

  /* ---------- ④ 后台卡片 ---------- */
  // 卡片要有「可回收」这个 chip 才看得出功能在起作用：造一个桶里也有、本地也有的封面
  await tos.putObject({ bucket: TOS_BUCKET, key: SHOT_KEY, body: Buffer.alloc(48, 3), contentLength: 48, contentType: "image/jpeg" });
  fs.writeFileSync(localOf(SHOT_KEY), Buffer.alloc(48, 3));
  bucketKeySet.add(SHOT_KEY);

  const asAdmin = await audit(admin.cookie);
  const a = asAdmin.body?.audit ?? {};
  const localNow = walkLocal();
  check(
    "⑰ /api/admin/storage 返回 localDisk，且数字与独立 fs 走查一致",
    asAdmin.status === 200 &&
      typeof a.localDisk?.files === "number" &&
      a.localDisk.files === localNow.length &&
      Math.abs(a.localDisk.bytes - localNow.reduce((n, f) => n + f.size, 0)) < 2048,
    `${a.localDisk?.files}/${localNow.length} · ${a.localDisk?.bytes}B`,
  );
  const reclaimTruth = localNow.filter((f) => bucketKeySet.has(f.key)).length;
  check(
    "⑱ localDisk.reclaimFiles 与「本地 ∩ 桶」独立复算一致（可回收数字不是拍的）",
    a.localDisk?.reclaimFiles === reclaimTruth,
    `${a.localDisk?.reclaimFiles}/${reclaimTruth}`,
  );

  await withPage(admin.cookie, async (ws) => {
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1400, deviceScaleFactor: 1, mobile: false });
    await goto(ws, `${BASE}/admin`, 4200);
    const card = await evalJs(
      ws,
      `(() => {
        const sec = document.querySelector(".sa");
        if (!sec) return null;
        const local = sec.querySelector(".sa-local");
        return {
          hasLocal: !!local,
          localText: local ? (local.textContent || "").replace(/\\s+/g, " ").trim() : "",
          right: Math.round(sec.getBoundingClientRect().right),
          scrollW: document.documentElement.scrollWidth,
          innerW: innerWidth,
        };
      })()`,
    );
    check(
      "⑲ /admin 存储卡片多出「本机工作盘」一行（文件数 + 体积 + 可回收）",
      !!card?.hasLocal && card.localText.includes("本机工作盘") && card.localText.includes("可回收"),
      card?.localText.slice(0, 90) ?? "找不到卡片",
    );
    check(
      "⑳ 桌面 1280：卡片在屏内、页面不横溢",
      !!card && card.right <= card.innerW + 1 && card.scrollW <= card.innerW + 1,
      `${card?.right}/${card?.innerW}`,
    );
    await evalJs(ws, `(() => { const s = document.querySelector(".sa"); if (s) s.scrollIntoView({block: "start"}); window.scrollBy(0, -80); return 1 })()`);
    await sleep(600);
    const shot = await send(ws, "Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(`${DESIGN}\\v85-local-disk.png`, Buffer.from(shot.data, "base64"));

    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
    await goto(ws, `${BASE}/admin`, 3800);
    const mob = await evalJs(
      ws,
      `(() => {
        const l = document.querySelector(".sa-local");
        if (!l) return null;
        const r = l.getBoundingClientRect();
        return { right: Math.round(r.right), w: Math.round(r.width), scrollW: document.documentElement.scrollWidth, innerW: innerWidth, text: (l.textContent || "").replace(/\\s+/g, " ").slice(0, 40) };
      })()`,
    );
    check(
      "㉑ 手机 390：这一行整块在屏内、不横溢",
      !!mob && mob.right <= mob.innerW + 1 && mob.scrollW <= mob.innerW + 1,
      mob ? `${mob.w}px scrollW=${mob.scrollW}/${mob.innerW}` : "找不到这一行",
    );
  });

  /* ---------- ⑤ 回收后页面照常播 ---------- */
  const pubRows = sql(
    `select v.id || '|' || coalesce(v.hls_manifest,'') || '|' || coalesce(a.storage_key,'') from videos v left join video_assets a on a.id = v.output_asset_id where v.status='published' and v.visibility='public'`,
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [id, hls, out] = line.split("|");
      return { id, hls, out };
    });
  const broken = [];
  for (const p of pubRows) {
    if (p.out && !(await headOk(p.out))) broken.push(`${p.id.slice(0, 8)} 成片`);
    if (p.hls && !(await headOk(p.hls))) broken.push(`${p.id.slice(0, 8)} 切片`);
  }
  check(
    `㉒ 全部 ${pubRows.length} 条在架作品的成片/三档切片都在桶里（本机副本删干净也照常播）`,
    pubRows.length > 0 && broken.length === 0,
    broken.length ? `${broken.length} 处缺：${broken.slice(0, 3).join(" / ")}` : `${pubRows.length} 条全在`,
  );
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false });
} finally {
  if (process.env.KEEP) {
    console.log(`\n[保留现场] admin=${admin?.email}`);
  } else {
    try {
      for (const key of [IN_KEY, KEEP_KEY, ORPH_KEY, SHOT_KEY]) {
        await tos.deleteObject({ bucket: TOS_BUCKET, key }).catch(() => {});
        fs.rmSync(localOf(key), { force: true });
      }
      fs.rmSync(path.join(STORAGE, SCRATCH), { recursive: true, force: true });
      const n = sql(`with d as (delete from users where email ~ '^lp[0-9]{6}@test\\.local$' returning 1) select count(*) from d`);
      console.log(`\n[清理] 删除 ${n} 个测试账号、本地/桶内测试对象与 _lp 临时目录`);
    } catch (e) {
      console.log(`\n[清理失败] ${e.message}`);
    }
  }
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
