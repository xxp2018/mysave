/**
 * 在架缺件巡检（v88）验收。
 *
 * 断五层：
 * ① 判据两档：在架缺件里「本机还有 → 可补推」「桶和本机都没有 → 只能下架」分得开，
 *    卡片报出两个数，条目上的标签也分开（在架 · 可补推 / 在架 · 只能下架）；
 * ② 默认不发威：不带参数跑只列账，库和桶都不动（下架是会改变用户可见状态的动作，不能手滑）；
 * ③ 补推：--push 把本机那份推回桶，作品继续在架，作者不该收到任何通知；
 * ④ 下架：--unpublish 把彻底丢了的转 private（status 仍是 published，只动可见性），
 *    给作者写一条 video_offline 通知，并留 audit_logs；
 * ⑤ 作者能看见：消息页把这条通知渲染成「作品已转为私密」，不是「诊断完成」。
 *
 * 用法：node scripts\check-heal-missing.mjs
 * 前置：PG 启动、STORAGE_DRIVER=tos、TOS_* 齐全、web 在 3000（拍消息页要用）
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
const PNPM = `${RUNTIME}\\node\\pnpm.cmd`;
const PSQL = `${RUNTIME}\\pgsql\\bin\\psql.exe`;
const STORAGE = `${RUNTIME}\\storage`;
const TMP = `${RUNTIME}\\tmp`;
const DB = "daoyan_dev";
const DESIGN = `${ROOT}\\design`;
const CHROME = [
  `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
].find((p) => fs.existsSync(p));
const PROFILE = `${TMP}\\cdp-profile-heal`;
const PORT = 9382;

const ENV_FILE = fs.readFileSync(path.join(ROOT, ".env"), "utf8");
const envVal = (k) => ENV_FILE.match(new RegExp(`^${k}="?([^"\\r\\n]*)"?`, "m"))?.[1];
// 跑 worker 的 tsx 要跟 web 同一套环境：把 .env 铺进子进程环境（不依赖 env.ps1）
const childEnv = { ...process.env };
for (const line of ENV_FILE.split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)\s*=\s*"?([^"\r\n]*)"?$/);
  if (m && !line.trim().startsWith("#")) childEnv[m[1]] = m[2];
}
childEnv.PATH = `${RUNTIME}\\node;${RUNTIME}\\ffmpeg\\bin;${RUNTIME}\\pgsql\\bin;${childEnv.PATH}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`);
}

/* ---------------- 库 ---------------- */
const sqlFile = `${TMP}\\hl88-sql.sql`;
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
async function head(key) {
  try {
    const r = await tos.headObject({ bucket: TOS_BUCKET, key });
    return { size: Number((r.data ?? {})["content-length"] ?? 0) };
  } catch {
    return null;
  }
}

/* ---------------- 跑巡检脚本 ---------------- */
function heal(flags = []) {
  const r = spawnSync(PNPM, ["--filter", "@repo/worker", "exec", "tsx", "src/dev/heal-missing.ts", ...flags], {
    cwd: ROOT,
    env: childEnv,
    encoding: "utf8",
    shell: true,
    timeout: 240_000,
  });
  const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`.replace(/\r/g, "");
  return { code: r.status, out };
}

/* ---------------- HTTP ---------------- */
function cookieOf(res) {
  const raw = res.headers.getSetCookie?.() ?? [res.headers.get("set-cookie")];
  return raw.filter(Boolean).map((c) => c.split(";")[0]).join("; ");
}
async function register(tag, nickname, role = "user") {
  const email = `hl${tag}@test.local`;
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
// A：在架作品，成片本机还有一份、桶里没有 → 应该被 --push 救回来
// B：在架作品，成片桶和本机都没有 → 只能 --unpublish 转私密
const A = { key: `outputs/hl-fix-${tag}.mp4`, bytes: 233_000 };
const B = { key: `outputs/hl-lost-${tag}.mp4` };
let admin = null;
let author = null;
let videoA = null;
let videoB = null;

const visOf = (id) => sql(`select visibility || '/' || status from videos where id='${id}'`);
const notifyCount = (id) => Number(sql(`select count(*) from notifications where type='video_offline' and payload->>'videoId'='${id}'`));

try {
  fs.mkdirSync(DESIGN, { recursive: true });
  admin = await register(tag, `巡检${tag.slice(-3)}`, "admin");
  author = await register(`${tag}b`, `作者${tag.slice(-3)}`);

  // A 的本机文件（真文件，体积要能 stat 出来）
  const absA = path.join(STORAGE, A.key.split("/").join(path.sep));
  fs.mkdirSync(path.dirname(absA), { recursive: true });
  fs.writeFileSync(absA, Buffer.alloc(A.bytes, 9));
  await tos.deleteObject({ bucket: TOS_BUCKET, key: A.key }).catch(() => {});
  await tos.deleteObject({ bucket: TOS_BUCKET, key: B.key }).catch(() => {});

  const assetA = sql(
    `insert into video_assets (owner_id, kind, storage_key, mime, size_bytes) values ('${author.userId}','output','${A.key}','video/mp4',${A.bytes}) returning id`,
  );
  const assetB = sql(
    `insert into video_assets (owner_id, kind, storage_key, mime, size_bytes) values ('${author.userId}','output','${B.key}','video/mp4',0) returning id`,
  );
  videoA = sql(
    `insert into videos (author_id, title, status, visibility, output_asset_id, published_at) values ('${author.userId}','巡检可救-${tag}','published','public','${assetA}',now()) returning id`,
  );
  videoB = sql(
    `insert into videos (author_id, title, status, visibility, output_asset_id, published_at) values ('${author.userId}','巡检丢件-${tag}','published','public','${assetB}',now()) returning id`,
  );

  /* ---------- ① 判据两档 ---------- */
  const before = await audit(admin.cookie);
  check(
    "① 在架缺件报出条数，且能补推 / 只能下架两档分得开",
    before.missingInUse >= 2 && before.missingInUseRecoverable >= 1 && before.missingInUseLost >= 1,
    `在架 ${before.missingInUse} = 可补 ${before.missingInUseRecoverable} + 只能下架 ${before.missingInUseLost}`,
  );
  const flagA = before.missing.find((m) => m.key === A.key)?.inUse;
  check("② 两条缺件都被认成「在架引用」（inUse）", flagA === true && before.missing.find((m) => m.key === B.key)?.inUse === true);

  /* ---------- ② 默认不发威 ---------- */
  const dry = heal();
  check(
    "③ 不带参数跑只列账：报在架作品数、可补推与只能下架两档",
    dry.code === 0 && /在架缺件巡检/.test(dry.out) && /本机还有，能补推：\d+ 条/.test(dry.out) && /彻底丢了，只能下架：\d+ 条/.test(dry.out),
    dry.out.split("\n").filter((l) => l.includes("在架作品") || l.includes("本机还有") || l.includes("彻底丢了"))[0]?.trim() ?? "",
  );
  check(
    "④ dry 之后什么都不动：B 仍 public、作者没收到通知、桶里仍没有 A",
    visOf(videoB) === "public/published" && notifyCount(videoB) === 0 && !(await head(A.key)),
    `${visOf(videoB)} · 通知 ${notifyCount(videoB)}`,
  );
  check("⑤ dry 输出里点名了「只能下架」那条作品", dry.out.includes(`巡检丢件-${tag}`));

  /* ---------- ③ 补推 ---------- */
  const pushRun = heal(["--push"]);
  const hA = await head(A.key);
  check(
    "⑥ --push 把本机那份推回桶，大小与本机一致",
    pushRun.code === 0 && hA?.size === A.bytes,
    `桶里 ${hA?.size} / 本机 ${A.bytes}`,
  );
  check("⑦ 补推成功的作品继续在架（still public/published）", visOf(videoA) === "public/published", visOf(videoA));
  check("⑧ 补推不会给别人发「转私密」通知", notifyCount(videoA) === 0);
  check(
    "⑨ --push 只补不摘：B 还在架、也没被写通知",
    visOf(videoB) === "public/published" && notifyCount(videoB) === 0,
    `${visOf(videoB)} · 通知 ${notifyCount(videoB)}`,
  );

  /* ---------- ④ 下架 ---------- */
  const offRun = heal(["--unpublish"]);
  check(
    "⑩ --unpublish 把彻底丢了的作品转私密，status 仍是 published（只动可见性）",
    offRun.code === 0 && visOf(videoB) === "private/published",
    visOf(videoB),
  );
  const note = sql(`select payload->>'note' from notifications where type='video_offline' and payload->>'videoId'='${videoB}' limit 1`);
  check("⑪ 作者收到 video_offline 通知，payload 带人话说明", notifyCount(videoB) === 1 && note.length > 10, note.slice(0, 40));
  check(
    "⑫ 通知里带上了缺失的 key（作者/运维知道缺的是哪个文件）",
    sql(`select payload->>'missingKeys' from notifications where type='video_offline' and payload->>'videoId'='${videoB}' limit 1`).includes(B.key),
  );
  check(
    "⑬ 留了审计：audit_logs 有 video.unpublish_missing（actor 为空表示系统动作）",
    sql(`select count(*) from audit_logs where action='video.unpublish_missing' and target_id='${videoB}' and actor_id is null`) === "1",
  );
  const againRun = heal(["--unpublish"]);
  check(
    "⑭ 重复跑 --unpublish 幂等：已经私密的不会再摘一次，也不会重复通知",
    againRun.code === 0 && notifyCount(videoB) === 1 && sql(`select count(*) from audit_logs where action='video.unpublish_missing' and target_id='${videoB}'`) === "1",
    `通知 ${notifyCount(videoB)} · 审计 ${sql(`select count(*) from audit_logs where action='video.unpublish_missing' and target_id='${videoB}'`)}`,
  );

  /* ---------- ⑤ 作者能看见 ---------- */
  const after = await audit(admin.cookie);
  const bAfter = after.missing.find((m) => m.key === B.key);
  check(
    "⑮ 两条都从「在架缺件」里出清：A 补推后不再是缺件、B 转私密后 inUse 归 false",
    after.missingInUse === before.missingInUse - 2 &&
      !after.missing.some((m) => m.key === A.key) &&
      (bAfter ? bAfter.inUse === false : true),
    `在架缺件 ${before.missingInUse} → ${after.missingInUse} · B 条目 ${bAfter ? `inUse=${bAfter.inUse}` : "已消失"}`,
  );

  await withPage(author.cookie, async (ws) => {
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1200, deviceScaleFactor: 1, mobile: false });
    await goto(ws, `${BASE}/messages`, 3600);
    const ui = await evalJs(
      ws,
      `(() => {
        const rows = [...document.querySelectorAll(".msgrow")];
        const hit = rows.find((r) => (r.innerText || "").includes("巡检丢件-${tag}"));
        return {
          total: rows.length,
          kind: hit ? (hit.querySelector(".msgkind")?.textContent || "").trim() : null,
          text: hit ? (hit.innerText || "").replace(/\\s+/g, " ").trim() : null,
          chips: [...document.querySelectorAll(".chiprow .chip")].map((c) => (c.textContent || "").replace(/\\s+/g, " ").trim()),
          hasBtn: hit ? [...hit.querySelectorAll("a,button")].map((e) => e.textContent.trim()).includes("去我的作品重新上传") : false,
        };
      })()`,
    );
    check(
      "⑯ 消息页把它渲染成「作品已转为私密」，不是「诊断完成」",
      ui?.kind === "作品已转为私密" && !(ui?.text ?? "").includes("诊断跑完了"),
      ui?.kind ?? `没找到这条消息（共 ${ui?.total} 条）`,
    );
    check(
      "⑰ 消息里解释清楚为什么摘 + 给出重传入口",
      (ui?.text ?? "").includes("源文件") && ui?.hasBtn === true,
      ui?.text?.slice(0, 60) ?? "",
    );
    check(
      "⑱ 顶部统计出现「转私密」chip",
      (ui?.chips ?? []).some((c) => c.includes("转私密")),
      (ui?.chips ?? []).join(" | "),
    );

    const h = await evalJs(ws, `(() => { const x = document.querySelector("header, .top, .nav"); if (x) x.style.display = "none"; const r = document.querySelector(".msgrow"); if (r) r.scrollIntoView({block:"center"}); window.scrollBy(0,-40); return 1 })()`);
    void h;
    await sleep(500);
    const shot = await send(ws, "Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(`${DESIGN}\\v88-msg-offline.png`, Buffer.from(shot.data, "base64"));
  });
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false });
} finally {
  if (process.env.KEEP) {
    console.log(`\n[保留现场] admin=${admin?.email} author=${author?.email} A=${videoA} B=${videoB}`);
  } else {
    try {
      sql(`delete from notifications where type='video_offline' and payload->>'videoId' in ('${videoA}','${videoB}')`);
      sql(`delete from audit_logs where action='video.unpublish_missing' and target_id in ('${videoA}','${videoB}')`);
      sql(`delete from videos where id in ('${videoA}','${videoB}')`);
      sql(`delete from video_assets where storage_key in ('${A.key}','${B.key}')`);
      for (const k of [A.key, B.key]) {
        await tos.deleteObject({ bucket: TOS_BUCKET, key: k }).catch(() => {});
        fs.rmSync(path.join(STORAGE, k.split("/").join(path.sep)), { force: true });
      }
      const n = sql(`with d as (delete from users where email ~ '^hl[0-9]{6}b?@test\\.local$' returning 1) select count(*) from d`);
      console.log(`\n[清理] 删除 ${n} 个测试账号、2 条作品、2 条资产行、2 个桶对象与本机文件`);
    } catch (e) {
      console.log(`\n[清理失败] ${e.message}`);
    }
  }
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
