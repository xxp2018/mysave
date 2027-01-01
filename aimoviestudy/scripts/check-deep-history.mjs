/**
 * 深度诊断记录页 + 报告版本切换验收（v81）。
 *
 * 断五层：
 * ① 权限：没登录打不开记录页（跳登录）；别人的记录页看不到我的；
 * ② 分组：一条片一组，组内按版本倒序（新版在前），version 号从 1 数到 N；
 * ③ 直达：每一版都有 `?d=<诊断id>` 的报告直链，点开就是那一版的逐镜明细与计划；
 * ④ 版本条：报告页只有作者、且这条片跑过不止一版时才出；换版不改作品、不扣额度；
 *    别人的片子不给版本条；伪造/跨片的 ?d 一律回落到最新一版；
 * ⑤ 外观：桌面 1280 与手机 390 都不横向溢出，「看这一版报告」整枚在屏内。
 *
 * 用法：node scripts\check-deep-history.mjs
 * 前置：web 在 3000、worker 在跑、PG 已启动、ffmpeg 在 D:\WORK\doubaorj\ffmpeg\bin
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const BASE = "http://127.0.0.1:3000";
const PASS = "pass12345";
const FF = "D:\\WORK\\doubaorj\\ffmpeg\\bin\\ffmpeg.exe";
const PSQL = "D:\\WORK\\doubaorj\\pgsql\\bin\\psql.exe";
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const CHROMIUM = "C:\\Users\\Administrator\\AppData\\Local\\ms-playwright\\chromium-1148\\chrome-win\\chrome.exe";
const BROWSER = existsSync(CHROMIUM) ? CHROMIUM : EDGE;
const DB = "daoyan_dev";
const TMP = "D:\\WORK\\doubaorj\\tmp";
const DIR = "D:\\WORK\\doubaorj\\storage\\_deephist";
const PROFILE = `${TMP}\\cdp-profile-deephist`;
const PORT = 9367;
const DESIGN = "D:\\WORK\\doubaosoft\\aimoviestudy\\design";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok, extra });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`);
}

const sqlFile = `${TMP}\\dh81-sql.sql`;
function sql(q) {
  writeFileSync(sqlFile, q + "\n", "utf8");
  const r = spawnSync(PSQL, ["-h", "127.0.0.1", "-U", "postgres", "-d", DB, "-t", "-A", "-v", "ON_ERROR_STOP=1", "-f", sqlFile], {
    env: { ...process.env, PGPASSWORD: "postgres", PGCLIENTENCODING: "UTF8" },
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`psql 失败: ${r.stderr}`);
  return r.stdout.replace(/\r/g, "").trim();
}

function cookieOf(res) {
  const raw = res.headers.getSetCookie?.() ?? [res.headers.get("set-cookie")];
  return raw.filter(Boolean).map((c) => c.split(";")[0]).join("; ");
}

async function register(tag, nickname) {
  const email = `dph${tag}@test.local`;
  const res = await fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASS, nickname }),
  });
  if (!res.ok) throw new Error(`注册失败 ${res.status} ${await res.text()}`);
  return { email, cookie: cookieOf(res), userId: sql(`select id from users where email='${email}'`) };
}

async function upload(cookie, path, name) {
  const r = await fetch(`${BASE}/api/uploads?filename=${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { cookie, "content-type": "video/mp4" },
    body: readFileSync(path),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`上传失败 ${name}: ${JSON.stringify(j)}`);
  return j.asset;
}

async function submit(cookie, title, assets) {
  const res = await fetch(`${BASE}/api/videos`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({
      title,
      description: "深度诊断记录验收",
      clips: assets.map((a) => ({ assetId: a.id, inSec: null, outSec: null })),
    }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(`投稿失败: ${JSON.stringify(j)}`);
  return j.videoId;
}

async function deep(cookie, videoId) {
  const res = await fetch(`${BASE}/api/diagnosis`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: cookie ?? "" },
    body: JSON.stringify({ videoId, level: "deep" }),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

async function waitShallow(videoId, tries = 60) {
  for (let i = 0; i < tries; i++) {
    await sleep(3000);
    const id = sql(`select id from diagnoses where video_id='${videoId}' and depth='shallow' and status='done' order by created_at desc limit 1`);
    if (id) return id;
  }
  return null;
}

async function page(cookie, url) {
  const res = await fetch(url, { headers: cookie ? { cookie } : {}, redirect: "manual" });
  const html = res.status === 200 ? (await res.text()).replaceAll("<!-- -->", "") : "";
  return { status: res.status, location: res.headers.get("location"), html };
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
  mkdirSync(PROFILE, { recursive: true });
  const child = spawn(
    BROWSER,
    [
      "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
      `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, "--hide-scrollbars", "about:blank",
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

async function goto(ws, url, wait = 1800) {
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
    await sleep(1500);
  }
}

const CLIPS = [
  { name: "q1.mp4", t: 3.0 },
  { name: "q2.mp4", t: 1.2 },
  { name: "q3.mp4", t: 2.4 },
  { name: "q4.mp4", t: 0.6 },
];

const tag = String(Date.now()).slice(-6);
let videoA = null;
let videoB = null;
let author = null;

try {
  /* ---------- 准备两条真有成片的片子 ---------- */
  mkdirSync(DIR, { recursive: true });
  for (const c of CLIPS) {
    const out = `${DIR}\\${c.name}`;
    const r = spawnSync(FF, [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", `testsrc2=size=1080x1920:rate=30`,
      "-t", String(c.t), "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", out,
    ]);
    if (r.status !== 0) throw new Error(`ffmpeg 生成 ${c.name} 失败: ${r.stderr?.toString()}`);
  }

  author = await register(`${tag}a`, `记录${tag.slice(-3)}`);
  const other = await register(`${tag}b`, `路人${tag.slice(-3)}`);
  const fresh = await register(`${tag}c`, `新人${tag.slice(-3)}`);

  const assets = [];
  for (const c of CLIPS) assets.push(await upload(author.cookie, `${DIR}\\${c.name}`, c.name));

  videoA = await submit(author.cookie, `deephist-A-${tag}`, [assets[0], assets[1]]);
  videoB = await submit(author.cookie, `deephist-B-${tag}`, [assets[2], assets[3]]);

  const shallowA = await waitShallow(videoA);
  const shallowB = await waitShallow(videoB);
  check(
    "① 两条片子都出片并自动跑了免费基础版（深诊断的前提）",
    !!shallowA && !!shallowB,
    `A=${shallowA ? "ok" : "-"} B=${shallowB ? "ok" : "-"}`,
  );

  /* ---------- ② 门槛与空态 ---------- */
  const anonPage = await page(null, `${BASE}/me/diagnoses`);
  check(
    "② 没登录打不开记录页：直接跳登录（不是白屏或 500）",
    anonPage.status >= 300 && anonPage.status < 400 && (anonPage.location ?? "").includes("/login"),
    `${anonPage.status} → ${anonPage.location}`,
  );

  const freshHtml = await page(fresh.cookie, `${BASE}/me/diagnoses`);
  check(
    "③ 从没跑过深诊断的人看到的是空态（去挑片子），不是空列表",
    freshHtml.status === 200 && freshHtml.html.includes("data-dh-empty"),
    `status=${freshHtml.status}`,
  );
  check(
    "④ 非会员在这页被告知这是会员权益（给出去哪看权益的入口），不是被挡在门外",
    freshHtml.html.includes("data-dh-gate") && freshHtml.html.includes("data-dh-nomember"),
  );

  /* ---------- ③ 会员跑起来：A 跑两版、B 跑一版 ---------- */
  sql(`update users set tier='pro', tier_expires_at = now() + interval '30 day' where id='${author.userId}'`);

  const a1 = await deep(author.cookie, videoA);
  const b1 = await deep(author.cookie, videoB);
  check(
    "⑤ 会员在两条片子上各跑一次：都 done、额度 1→2",
    a1.status === 200 && b1.status === 200 && b1.json?.quota?.used === 2,
    JSON.stringify(b1.json?.quota ?? null),
  );

  // 造一份「上一版」指标（第 1 镜 3.0s → 1.2s），再跑第二版，模拟改完素材重渲
  sql(`
    insert into video_metrics (video_id, metrics)
    select video_id, jsonb_set(metrics, '{shots,0,dur}', '1.20'::jsonb) from video_metrics
    where video_id='${videoA}' order by created_at desc limit 1
  `);
  const a2 = await deep(author.cookie, videoA);
  const idA1 = a1.json?.jobId;
  const idA2 = a2.json?.jobId;
  const idB1 = b1.json?.jobId;
  check(
    "⑥ A 跑了第二版并留了两行（不覆盖第一版），额度走到 3/30",
    a2.status === 200 && a2.json?.quota?.used === 3 &&
      Number(sql(`select count(*) from diagnoses where video_id='${videoA}' and depth='deep'`)) === 2,
    JSON.stringify(a2.json?.quota ?? null),
  );

  /* ---------- ④ 记录页 ---------- */
  const listHtml = await page(author.cookie, `${BASE}/me/diagnoses`);
  const groups = (listHtml.html.match(/data-dh-group="[^"]+"/g) ?? []).length;
  check(
    "⑦ 记录页把两条片分两组（同一组里放这条片的每一版）",
    listHtml.status === 200 && groups === 2 && listHtml.html.includes(`data-dh-group="${videoA}"`),
    `组数=${groups}`,
  );
  check(
    "⑧ 组上写着这条片跑过几版：A=2 版、B=1 版",
    listHtml.html.includes(`data-dh-vers="2"`) && listHtml.html.includes(`data-dh-vers="1"`),
  );
  check(
    "⑨ 每一版都有身份与直链：A 的两版（第 2 版、第 1 版）和 B 的一版都在",
    listHtml.html.includes(`data-dh-attempt="${idA2}"`) &&
      listHtml.html.includes(`data-dh-attempt="${idA1}"`) &&
      listHtml.html.includes(`data-dh-attempt="${idB1}"`),
  );
  check(
    "⑩ 组内是「新版在前」：A 的版本号依次是 2、1",
    /data-dh-attempt="[^"]+" data-dh-ver="2"[\s\S]*data-dh-attempt="[^"]+" data-dh-ver="1"/.test(listHtml.html),
  );
  check(
    "⑪ 每一版都能直达那份报告（?d=<诊断id>），不是只给个「看最新」",
    listHtml.html.includes(`/watch/${videoA}/report?d=${idA1}`) &&
      listHtml.html.includes(`/watch/${videoB}/report?d=${idB1}`),
  );
  check(
    "⑫ 顶上是可数的名字：3 份报告 / 2 条片 / 1 条改过不止一版 / 本月已用 3-30",
    listHtml.html.includes("data-dh-sum") &&
      listHtml.html.includes(">3</b>份报告") &&
      listHtml.html.includes(">2</b>条片") &&
      listHtml.html.includes(">1</b>条改过不止一版") &&
      listHtml.html.includes(">3</b>/30"),
    `报告组数=${groups} 版本数=${(listHtml.html.match(/data-dh-attempt=/g) ?? []).length}`,
  );
  const otherList = await page(other.cookie, `${BASE}/me/diagnoses`);
  check(
    "⑬ 换个人打开记录页：看不到我的报告（各看各的）",
    otherList.status === 200 && otherList.html.includes("data-dh-empty") && !otherList.html.includes(`data-dh-attempt="${idA1}"`),
  );

  /* ---------- ⑤ 报告页版本切换 ---------- */
  const latestReport = await page(author.cookie, `${BASE}/watch/${videoA}/report`);
  check(
    "⑭ 默认打开还是最新一版（第 2 版 / 共 2 版），并给「看更早的第 1 版」",
    latestReport.html.includes(`data-ver-now="2"`) &&
      latestReport.html.includes(`data-ver-count="2"`) &&
      latestReport.html.includes(`data-ver-older`) &&
      latestReport.html.includes(`?d=${idA1}`),
  );

  const oldReport = await page(author.cookie, `${BASE}/watch/${videoA}/report?d=${idA1}`);
  const oldScore = JSON.parse(sql(`select score::text from diagnoses where id='${idA1}'`));
  check(
    "⑮ ?d=<第一版 id> 真的翻到第一版：页头写「第 1 版（共 2 版）」、逐镜条数对得上",
    oldReport.status === 200 &&
      oldReport.html.includes(`data-ver-now="1"`) &&
      (oldReport.html.match(/data-report-shot=/g) ?? []).length === (oldScore.shotNotes ?? []).length,
    `shots=${(oldReport.html.match(/data-report-shot=/g) ?? []).length}/${(oldScore.shotNotes ?? []).length}`,
  );
  check(
    "⑯ 第一版那份的计划是它自己当时写的（不是把最新那版的计划搬过来）",
    oldReport.html.includes(oldScore.plan200.slice(0, 18)),
    oldScore.plan200.slice(0, 18),
  );
  check(
    "⑰ 第一版上没有「看更早的一版」，只有「更新一版」和「回最新一版」",
    oldReport.html.includes(`data-ver-newer`) && !oldReport.html.includes(`data-ver-older`) &&
      oldReport.html.includes(`data-ver-latest`),
  );

  const forged = await page(author.cookie, `${BASE}/watch/${videoA}/report?d=${idB1}`);
  check(
    "⑱ 拿别的片的诊断 id 来拼 ?d 不认（回落到最新一版，不泄露别处的报告）",
    forged.html.includes(`data-ver-now="2"`),
  );

  const otherReport = await page(other.cookie, `${BASE}/watch/${videoA}/report?d=${idA1}`);
  check(
    "⑲ 别人打开我这条公开片子的报告：只给最新一版，也没有版本条（我的练手版本不往外露）",
    otherReport.status === 200 && otherReport.html.includes("data-report") && !otherReport.html.includes("data-report-ver"),
  );

  const oneVersion = await page(author.cookie, `${BASE}/watch/${videoB}/report`);
  check(
    "⑳ 只跑过一版的片子不出惹眼的版本条（没得翻就别摆切换器）",
    oneVersion.html.includes("data-report") && !oneVersion.html.includes("data-report-ver"),
  );

  /* ---------- ⑥ 外观 ---------- */
  await withPage(author.cookie, async (ws) => {
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1100, deviceScaleFactor: 1, mobile: false });
    await goto(ws, `${BASE}/me/diagnoses`, 2400);
    const desk = await evalJs(
      ws,
      `(() => ({
        groups: document.querySelectorAll("[data-dh-group]").length,
        attempts: document.querySelectorAll("[data-dh-attempt]").length,
        newest: (document.querySelector("[data-dh-attempt][data-dh-ver='2'] .dhv-new") || {}).textContent || "",
        links: [...document.querySelectorAll("[data-dh-report]")].map(a => a.getAttribute("href")),
        scrollW: document.documentElement.scrollWidth,
        innerW: innerWidth,
      }))()`,
    );
    check(
      "㉑ 桌面 1280：2 组 3 版、最新那版挂「最新」、每版直链都在、页面不被撑宽",
      desk.groups === 2 && desk.attempts === 3 && desk.newest.includes("最新") &&
        desk.links.length === 3 && desk.scrollW <= desk.innerW + 1,
      `${desk.groups}组/${desk.attempts}版 w=${desk.scrollW}/${desk.innerW}`,
    );
    const shot1 = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    writeFileSync(`${DESIGN}\\v81-diagnoses-desk.png`, Buffer.from(shot1.data, "base64"));

    await goto(ws, `${BASE}/watch/${videoA}/report?d=${idA1}`, 2200);
    const ver = await evalJs(
      ws,
      `(() => {
        const bar = document.querySelector("[data-report-ver]");
        const r = bar ? bar.getBoundingClientRect() : null;
        return {
          now: bar ? bar.getAttribute("data-ver-now") : "",
          count: bar ? bar.getAttribute("data-ver-count") : "",
          inside: r ? r.right <= innerWidth + 1 && r.left >= -1 : false,
          sub: (document.querySelector(".rptsub") || {}).textContent?.replace(/\\s+/g, " ").trim() || "",
        };
      })()`,
    );
    check(
      "㉒ 桌面报告页的版本条写着「第 1 版 / 共 2 版」，整条在屏内",
      ver.now === "1" && ver.count === "2" && ver.inside && ver.sub.includes("第 1 版"),
      `now=${ver.now}/${ver.count}`,
    );
    const shot2 = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    writeFileSync(`${DESIGN}\\v81-report-ver-desk.png`, Buffer.from(shot2.data, "base64"));

    // 打印时版本条不该跟着进纸
    await send(ws, "Emulation.setEmulatedMedia", { media: "print" });
    await sleep(400);
    const printBar = await evalJs(
      ws,
      `(() => { const b = document.querySelector("[data-report-ver]"); return b ? getComputedStyle(b).display : "missing"; })()`,
    );
    await send(ws, "Emulation.setEmulatedMedia", { media: "" });
    check("㉓ 打印时版本条收掉（打进纸里的只有报告本身）", printBar === "none", printBar);

    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
    await goto(ws, `${BASE}/me/diagnoses`, 2400);
    const mob = await evalJs(
      ws,
      `(() => {
        const links = [...document.querySelectorAll("[data-dh-report]")];
        const inside = links.map(a => { const r = a.getBoundingClientRect(); return r.right <= innerWidth + 1 && r.left >= -1; });
        const first = document.querySelector("[data-dh-attempt]");
        return {
          groups: document.querySelectorAll("[data-dh-group]").length,
          attempts: links.length,
          allInside: inside.every(Boolean),
          versW: first ? Math.round(first.getBoundingClientRect().width) : 0,
          scrollW: document.documentElement.scrollWidth,
          innerW: innerWidth,
        };
      })()`,
    );
    check(
      "㉔ 手机 390：记录页不横向溢出，每一版的「看这一版报告」都整枚在屏内",
      mob.groups === 2 && mob.attempts === 3 && mob.allInside && mob.scrollW <= mob.innerW + 1 && mob.versW <= mob.innerW,
      JSON.stringify(mob),
    );
    const shot3 = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    writeFileSync(`${DESIGN}\\v81-diagnoses-mobile.png`, Buffer.from(shot3.data, "base64"));

    await goto(ws, `${BASE}/watch/${videoA}/report?d=${idA1}`, 2200);
    const verM = await evalJs(
      ws,
      `(() => {
        const bar = document.querySelector("[data-report-ver]");
        const btns = [...(bar ? bar.querySelectorAll("a.wl-btn") : [])];
        const inside = btns.map(b => { const r = b.getBoundingClientRect(); return r.right <= innerWidth + 1 && r.left >= -1; });
        return { inside: inside.every(Boolean), n: btns.length, scrollW: document.documentElement.scrollWidth, innerW: innerWidth };
      })()`,
    );
    check(
      "㉕ 手机 390 报告页：版本条的切换按钮不被挤出屏、页面不被撑宽",
      verM.inside && verM.n >= 2 && verM.scrollW <= verM.innerW + 1,
      JSON.stringify(verM),
    );
    const shot4 = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    writeFileSync(`${DESIGN}\\v81-report-ver-mobile.png`, Buffer.from(shot4.data, "base64"));
  });
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false, extra: err.message });
} finally {
  if (process.env.KEEP) {
    console.log(`\n[保留现场] A=${videoA} B=${videoB} cookie=${author?.cookie ?? "-"} email=${author?.email ?? "-"}`);
  } else {
    try {
      for (const vid of [videoA, videoB].filter(Boolean)) {
        sql(`delete from video_metrics where video_id='${vid}'`);
        sql(`delete from diagnoses where video_id='${vid}'`);
        sql(`delete from videos where id='${vid}'`);
      }
      sql(`delete from videos where title ~ '^deephist-[AB]-[0-9]{6}$'`);
      const n = sql(`with d as (delete from users where email ~ '^dph[0-9]{6}[abc]?@test\\.local$' returning 1) select count(*) from d`);
      console.log(`\n[清理] 删除 ${n} 个测试账号、2 条验收作品及其指标/诊断行`);
    } catch (e) {
      console.log(`\n[清理失败] ${e.message}`);
    }
  }
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
