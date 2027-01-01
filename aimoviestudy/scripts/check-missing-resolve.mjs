/**
 * 缺件清账（v86）验收。
 *
 * 断四层：
 * ① 判据：桶和本机都没有的资产行分两档 —— 没人引用（可清账）/ 还被作品、诊断、切片、图集指着（不许清）；
 * ② 行为：`--delete` 只删「可清账」那批，被引用的行一条不动（外键也拦得住），且不碰桶里的对象；
 * ③ 对账：删完 audit 的 `missingCount` / `missingUnused` 各降 1，那条 key 不再出现在缺件里；
 * ④ 页面：卡片出现「其中 N 条…可清账」提示与命令，桌面 1280 / 手机 390 都不横溢。
 *
 * 用法：node scripts\check-missing-resolve.mjs
 * 前置：web 在 3000（v86 已构建）、PG 启动、STORAGE_DRIVER=tos、TOS_* 齐全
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
const PROFILE = `${TMP}\\cdp-profile-missing`;
const PORT = 9375;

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
const sqlFile = `${TMP}\\ms86-sql.sql`;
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

/* ---------------- HTTP ---------------- */
function cookieOf(res) {
  const raw = res.headers.getSetCookie?.() ?? [res.headers.get("set-cookie")];
  return raw.filter(Boolean).map((c) => c.split(";")[0]).join("; ");
}

async function register(tag, nickname) {
  const email = `ms${tag}@test.local`;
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
const UNUSED_KEY = `outputs/ms-unused-${tag}.mp4`; // 桶没有、本机没有、谁都不引用 → 可清账
const USED_KEY = `outputs/ms-used-${tag}.mp4`; // 桶没有、本机没有，但有草稿作品指着 → 不许清
let admin = null;
let draftVideoId = null;

try {
  fs.mkdirSync(DESIGN, { recursive: true });
  admin = await register(tag, `清账${tag.slice(-3)}`);
  sql(`update users set role='admin' where id='${admin.userId}'`);

  for (const [key, bytes] of [
    [UNUSED_KEY, 5_000_000],
    [USED_KEY, 6_000_000],
  ]) {
    sql(
      `insert into video_assets (owner_id, kind, storage_key, mime, size_bytes) values ('${admin.userId}', 'output', '${key}', 'video/mp4', ${bytes})`,
    );
  }
  const usedAssetId = sql(`select id from video_assets where storage_key='${USED_KEY}'`);
  draftVideoId = sql(`insert into videos (author_id, title, status, output_asset_id) values ('${admin.userId}', '清账草稿${tag.slice(-3)}', 'draft', '${usedAssetId}') returning id`);

  const before = (await audit(admin.cookie)).body?.audit ?? {};
  check(
    "① audit 返回 missingUnused，且比缺件总数小或相等（能清账的是子集）",
    typeof before.missingUnused === "number" && before.missingUnused <= before.missingCount,
    `unused=${before.missingUnused} / missing=${before.missingCount}`,
  );

  const bucketBefore = [...(await listAll("outputs/")), ...(await listAll("covers/"))];

  /* ---------- ① 判据 ---------- */
  const dry = runTsx("resolve-missing.ts", ["--limit", "200"]);
  const head = dry.out.split("\n").find((l) => l.includes("可清账（没人引用）")) ?? "";
  const tail = dry.out.split("\n").find((l) => l.includes("不许清（还被指着）")) ?? "";
  check(
    "② 只列账不删：打印两档统计与「未加 --delete」",
    dry.status === 0 && head.includes("可清账") && tail.includes("不许清") && dry.out.includes("未加 --delete"),
    `${head.trim()} ${tail.trim()}`,
  );
  check("③ 谁都不引用的那条落在「可清账」清单里", dry.out.includes(UNUSED_KEY), UNUSED_KEY);
  check(
    "④ 被草稿作品指着的那条落在「不许清」清单里，并带上引用来源",
    dry.out.includes(USED_KEY) && /不许清[\s\S]*ms-used-[\s\S]*作品「清账草稿/.test(dry.out),
    dry.out.split("\n").find((l) => l.includes("ms-used-"))?.trim().slice(0, 80) ?? "",
  );
  check(
    "⑤ dry 之后两条资产行都还在（对账不动账）",
    Number(sql(`select count(*) from video_assets where storage_key in ('${UNUSED_KEY}','${USED_KEY}')`)) === 2,
  );

  /* ---------- ② 页面要先看（清完就没「可清账」提示了） ---------- */
  await withPage(admin.cookie, async (ws) => {
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1500, deviceScaleFactor: 1, mobile: false });
    await goto(ws, `${BASE}/admin`, 4200);
    const card = await evalJs(
      ws,
      `(() => {
        const sec = document.querySelector(".sa");
        if (!sec) return null;
        const hints = [...sec.querySelectorAll(".sa-hint")].map((d) => (d.textContent || "").replace(/\\s+/g, " ").trim());
        return {
          hints,
          right: Math.round(sec.getBoundingClientRect().right),
          scrollW: document.documentElement.scrollWidth,
          innerW: innerWidth,
        };
      })()`,
    );
    const cleanHint = card?.hints.find((h) => h.includes("可清账"));
    check(
      "⑥ 卡片出现「其中 N 条…可清账」提示与 resolve-missing 命令",
      !!cleanHint && cleanHint.includes("resolve-missing.ts --delete"),
      cleanHint?.slice(0, 90) ?? "没有这条提示",
    );
    check(
      "⑦ 桌面 1280：卡片在屏内、页面不横溢",
      !!card && card.right <= card.innerW + 1 && card.scrollW <= card.innerW + 1,
      `${card?.right}/${card?.innerW}`,
    );
    await evalJs(ws, `(() => { const s = document.querySelector(".sa"); if (s) s.scrollIntoView({block: "start"}); window.scrollBy(0, -80); return 1 })()`);
    await sleep(600);
    const shot = await send(ws, "Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(`${DESIGN}\\v86-missing-cleanup.png`, Buffer.from(shot.data, "base64"));

    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
    await goto(ws, `${BASE}/admin`, 3800);
    const mob = await evalJs(
      ws,
      `(() => {
        const sec = document.querySelector(".sa");
        if (!sec) return null;
        const r = sec.getBoundingClientRect();
        return { right: Math.round(r.right), w: Math.round(r.width), scrollW: document.documentElement.scrollWidth, innerW: innerWidth };
      })()`,
    );
    check(
      "⑧ 手机 390：卡片整块在屏内、不横溢",
      !!mob && mob.right <= mob.innerW + 1 && mob.scrollW <= mob.innerW + 1,
      mob ? `${mob.w}px scrollW=${mob.scrollW}/${mob.innerW}` : "找不到卡片",
    );
  });

  /* ---------- ③ 真删 ---------- */
  const del = runTsx("resolve-missing.ts", ["--delete"]);
  check(
    "⑨ --delete 只删「可清账」那一档，并打印复核行",
    del.status === 0 &&
      del.out.includes(`已删 ${before.missingUnused} 条`) &&
      /复核：库里 outputs\/covers 资产行 \d+ 条/.test(del.out),
    del.out.split("\n").find((l) => l.includes("已删"))?.trim() ?? "",
  );
  check(
    "⑩ 可清账那条被删掉",
    Number(sql(`select count(*) from video_assets where storage_key='${UNUSED_KEY}'`)) === 0,
  );
  check(
    "⑪ 被引用的那条安然无恙（不许清档生效）",
    Number(sql(`select count(*) from video_assets where storage_key='${USED_KEY}'`)) === 1,
  );
  check(
    "⑫ 引用它的草稿作品没被动（外键关系完好）",
    sql(`select id from videos where id='${draftVideoId}'`) === draftVideoId,
    `draft=${draftVideoId}`,
  );
  const bucketAfter = [...(await listAll("outputs/")), ...(await listAll("covers/"))];
  check(
    "⑬ 桶一个对象都没动（清的是库里的账，不是桶里的文件）",
    bucketAfter.length === bucketBefore.length,
    `${bucketBefore.length} → ${bucketAfter.length}`,
  );

  /* ---------- ④ 对账 ---------- */
  const after = (await audit(admin.cookie)).body?.audit ?? {};
  check(
    "⑭ 删完可清账归 0，缺件总数只剩被引用的那条",
    after.missingUnused === 0 && after.missingCount === before.missingCount - before.missingUnused,
    `${before.missingCount}→${after.missingCount} · unused ${before.missingUnused}→${after.missingUnused}`,
  );
  check(
    "⑮ 缺件清单里不再有那条可清账 key，但被引用的那条还在",
    !after.missing.some((m) => m.key === UNUSED_KEY) && after.missing.some((m) => m.key === USED_KEY),
  );
  const usedEntry = after.missing.find((m) => m.key === USED_KEY);
  check(
    "⑯ 被引用的缺件被标成 referenced（页面能说清为什么不许删）",
    usedEntry?.referenced === true,
    `referenced=${usedEntry?.referenced}`,
  );
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false });
} finally {
  if (process.env.KEEP) {
    console.log(`\n[保留现场] admin=${admin?.email} draft=${draftVideoId}`);
  } else {
    try {
      if (draftVideoId) sql(`delete from videos where id='${draftVideoId}'`);
      sql(`delete from video_assets where storage_key in ('${UNUSED_KEY}','${USED_KEY}')`);
      const n = sql(`with d as (delete from users where email ~ '^ms[0-9]{6}@test\\.local$' returning 1) select count(*) from d`);
      console.log(`\n[清理] 删除 ${n} 个测试账号、草稿作品与两条测试资产行（桶里本来就没放东西）`);
    } catch (e) {
      console.log(`\n[清理失败] ${e.message}`);
    }
  }
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
