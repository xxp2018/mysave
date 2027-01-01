/**
 * 深度诊断（会员）验收（v80）。
 *
 * 断四层：
 * ① 门槛：免费用户 402（need_member，limit=0），会员才跑得动；非作者 403、匿名 401、不存在 404；
 * ② 逐镜：结果按每一镜给「时长 / 变化量档位 / 明暗 + 一句判定 + 一条改法」，
 *    镜头数与 metrics 对得上，建议改的那几镜改法互不重复；
 * ③ 与上一次逐镜对齐：第一次没有上一版（pairDeltas 空、pairAgainst 空），
 *    造一条改过时长的指标后再跑，逐镜对比就出来了，且结论里点出「变了什么」；
 * ④ 200 字计划落在 180–260 字之间；测了/没测的清单明写不做景别与越轴；
 * ⑤ 页面：作品页有逐镜卡 + 「跑一次深度诊断」；报告页可打印（@media print 把左栏/顶栏/页脚都收掉）；
 * ⑥ 外观：桌面 1280 与手机 390 都不横向溢出。
 *
 * 用法：node scripts\check-deep.mjs
 * 前置：web 在 3000、worker 在跑、PG 已启动、ffmpeg 在 D:\WORK\doubaorj\ffmpeg\bin
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const BASE = "http://127.0.0.1:3000";
const PASS = "pass12345";
const FF = "D:\\WORK\\doubaorj\\ffmpeg\\bin\\ffmpeg.exe";
const PSQL = "D:\\WORK\\doubaorj\\pgsql\\bin\\psql.exe";
// Edge 158 的 headless 起不来（DevTools 打印后 access violation 0xC0000005），
// 所以优先用 Playwright 自带的 Chromium 跑 CDP，Edge 只作为兜底。
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const CHROMIUM = "C:\\Users\\Administrator\\AppData\\Local\\ms-playwright\\chromium-1148\\chrome-win\\chrome.exe";
const BROWSER = existsSync(CHROMIUM) ? CHROMIUM : EDGE;
const DB = "daoyan_dev";
const TMP = "D:\\WORK\\doubaorj\\tmp";
const DIR = "D:\\WORK\\doubaorj\\storage\\_deep";
const PROFILE = `${TMP}\\cdp-profile-deep`;
const PORT = 9365;
const DESIGN = "D:\\WORK\\doubaosoft\\aimoviestudy\\design";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok, extra });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`);
}

/** 带中文/JSON 的查询走 UTF-8 临时文件，免得 GBK 控制台把结果读崩 */
const sqlFile = `${TMP}\\dp80-sql.sql`;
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
  const email = `dp${tag}@test.local`;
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

async function deep(cookie, videoId) {
  const res = await fetch(`${BASE}/api/diagnosis`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: cookie ?? "" },
    body: JSON.stringify({ videoId, level: "deep" }),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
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
    const page = list.find((t) => t.type === "page");
    if (!page) throw new Error("没有 page target");
    const ws = new WebSocket(page.webSocketDebuggerUrl);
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
  // 头一两次导航偶尔停在空白页（about:blank 的 provisional load 还没结束就发了新的 navigate），
  // 所以再等一会儿，真空白就重发一次。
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
  { name: "p1.mp4", w: 1080, h: 1920, t: 3.0 },
  { name: "p2.mp4", w: 1080, h: 1920, t: 1.2 },
  { name: "p3.mp4", w: 1080, h: 1920, t: 0.6 },
  { name: "p4.mp4", w: 1080, h: 1920, t: 2.4 },
];

const tag = String(Date.now()).slice(-6);
let videoId = null;
let deepId = null;
let author = null;

try {
  /* ---------- 准备：一条真有成片的片子 ---------- */
  mkdirSync(DIR, { recursive: true });
  for (const c of CLIPS) {
    const out = `${DIR}\\${c.name}`;
    const r = spawnSync(FF, [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", `testsrc2=size=${c.w}x${c.h}:rate=30`,
      "-t", String(c.t), "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", out,
    ]);
    if (r.status !== 0) throw new Error(`ffmpeg 生成 ${c.name} 失败: ${r.stderr?.toString()}`);
  }

  author = await register(`${tag}a`, `深诊${tag.slice(-3)}`);
  const other = await register(`${tag}b`, `路人${tag.slice(-3)}`);

  const assets = [];
  for (const c of CLIPS) assets.push(await upload(author.cookie, `${DIR}\\${c.name}`, c.name));

  const vr = await fetch(`${BASE}/api/videos`, {
    method: "POST",
    headers: { cookie: author.cookie, "content-type": "application/json" },
    body: JSON.stringify({
      title: `deep-check-${tag}`,
      description: "深度诊断验收：四段不等长（3.0/1.2/0.6/2.4）",
      clips: assets.map((a) => ({ assetId: a.id, inSec: null, outSec: null })),
    }),
  });
  const vj = await vr.json();
  if (!vr.ok) throw new Error(`投稿失败: ${JSON.stringify(vj)}`);
  videoId = vj.videoId;

  // 等成片渲染完 + 自动浅诊断跑完（深度诊断复用它的 metrics，所以必须先有）
  let shallow = null;
  for (let i = 0; i < 60; i++) {
    await sleep(3000);
    const row = sql(
      `select id from diagnoses where video_id='${videoId}' and depth='shallow' and status='done' order by created_at desc limit 1`,
    );
    if (row) {
      shallow = row;
      break;
    }
  }
  const metricsRows = sql(`select count(*) from video_metrics where video_id='${videoId}'`);
  check(
    "① 成片渲染完就自动量了指标 + 出了免费基础版（深度诊断要复用这份 metrics）",
    !!shallow && Number(metricsRows) >= 1,
    `shallow=${shallow ?? "-"} metrics=${metricsRows}`,
  );

  /* ---------- ② 门槛 ---------- */
  const anon = await deep(null, videoId);
  check("② 匿名不能跑深度诊断（401）", anon.status === 401, `status=${anon.status}`);

  const asOther = await deep(other.cookie, videoId);
  check("③ 别人不能诊断我的片子（403 只能诊断自己的作品）", asOther.status === 403, `status=${asOther.status}`);

  const ghost = await deep(author.cookie, "00000000-0000-0000-0000-000000000000");
  check("④ 不存在的成片 404", ghost.status === 404, `status=${ghost.status}`);

  const freeRun = await deep(author.cookie, videoId);
  check(
    "⑤ 免费用户跑深度诊断被挡在门外：402 + need_member + 额度上限 0",
    freeRun.status === 402 && freeRun.json?.code === "need_member" && freeRun.json?.quota?.limit === 0,
    JSON.stringify(freeRun.json?.quota ?? null),
  );
  check(
    "⑥ 被挡住时给出口（先用免费版 / 开通会员），不是干瘪一句错误",
    Array.isArray(freeRun.json?.exits) && freeRun.json.exits.length >= 2,
    JSON.stringify(freeRun.json?.exits ?? []),
  );

  /* ---------- ③ 会员第一次跑 ---------- */
  sql(`update users set tier='pro', tier_expires_at = now() + interval '30 day' where id='${author.userId}'`);
  const run1 = await deep(author.cookie, videoId);
  deepId = run1.json?.jobId ?? null;
  check(
    "⑦ 会员跑得动：200 + done + level=deep + 额度 30 次",
    run1.status === 200 && run1.json?.status === "done" && run1.json?.level === "deep" &&
      run1.json?.quota?.limit === 30 && run1.json?.quota?.used === 1,
    JSON.stringify(run1.json?.quota ?? null),
  );

  const row = sql(
    `select id || '|' || depth || '|' || status from diagnoses where id='${deepId}'`,
  );
  check(
    "⑧ 落库：depth=deep、status=done（跟免费那份分开存，不互相覆盖）",
    row === `${deepId}|deep|done` &&
      Number(sql(`select count(*) from diagnoses where video_id='${videoId}' and depth='shallow' and status='done'`)) >= 1,
    row,
  );

  const raw = sql(`select score::text from diagnoses where id='${deepId}'`);
  const deepJson = JSON.parse(raw);
  check(
    "⑨ 结果外壳：version=1 · level=deep · engine=deep-v1",
    deepJson.version === 1 && deepJson.level === "deep" && deepJson.engine === "deep-v1",
    `v${deepJson.version} ${deepJson.level} ${deepJson.engine}`,
  );

  const notes = deepJson.shotNotes ?? [];
  check(
    "⑩ 逐镜判定：镜头数与成片对得上，每镜都有入出点/时长/档位/判定/改法",
    notes.length >= 4 &&
      notes.every(
        (n) =>
          typeof n.index === "number" && typeof n.start === "number" && typeof n.end === "number" &&
          n.dur > 0 && !!n.band && !!n.bandLabel && !!n.verdict && !!n.advice &&
          ["ok", "watch", "fix"].includes(n.level),
      ),
    `${notes.length} 镜：${notes.map((n) => `${n.index}${n.bandLabel}/${n.level}`).join(" ")}`,
  );
  check(
    "⑪ 每镜判定指得出证据（时间/时长/亮度/档位，不是「画面不错」这种空话）",
    notes.every((n) => /\d/.test(n.verdict) || n.verdict.includes(n.bandLabel)),
    notes[0]?.verdict ?? "",
  );
  const fixNotes = notes.filter((n) => n.level === "fix");
  check(
    "⑫ 「建议改」的那几镜，改法互不重复（同一句话抄三遍等于没给）",
    new Set(fixNotes.map((n) => n.advice)).size === fixNotes.length,
    `fix=${fixNotes.length}`,
  );
  check(
    "⑬ 第一次跑没有上一版：逐镜对比为空、pairAgainst 为 null",
    Array.isArray(deepJson.pairDeltas) && deepJson.pairDeltas.length === 0 && deepJson.pairAgainst === null,
    `pairs=${deepJson.pairDeltas?.length} against=${deepJson.pairAgainst}`,
  );

  const planLen = deepJson.plan200Len;
  check(
    "⑭ 改进计划落在 180–260 字（需求要的是一段 200 字，不是一句口号）",
    typeof deepJson.plan200 === "string" && planLen >= 180 && planLen <= 260 && planLen === deepJson.plan200.length,
    `${planLen} 字`,
  );
  check(
    "⑮ 计划里点名了要改的镜号（能照着改，不是泛泛而谈）",
    fixNotes.length === 0 || /第\s*\d+\s*镜/.test(deepJson.plan200),
    deepJson.plan200.slice(0, 40),
  );
  check(
    "⑯ 测了什么 / 没测什么都写死：明说景别与越轴不做，别让人以为 AI 看懂了画面",
    (deepJson.scope?.measured ?? []).length >= 4 &&
      (deepJson.scope?.notMeasured ?? []).some((m) => m.includes("景别")) &&
      (deepJson.scope?.notMeasured ?? []).some((m) => m.includes("越轴")),
    (deepJson.scope?.notMeasured ?? []).join(" / "),
  );

  /* ---------- ④ 造一条「上一版」指标，再看逐镜对齐 ---------- */
  // 直接把最新那份 metrics 复制一份、把第 1 镜时长从 3.00 改成 1.20，模拟「上一版改短了第一镜」
  sql(`
    insert into video_metrics (video_id, metrics)
    select video_id, jsonb_set(metrics, '{shots,0,dur}', '1.20'::jsonb) from video_metrics
    where video_id='${videoId}' order by created_at desc limit 1
  `);
  check(
    "⑰ 造一份「上一版」指标（第 1 镜 3.0s → 1.2s），模拟改完素材重渲",
    Number(sql(`select count(*) from video_metrics where video_id='${videoId}'`)) === 2,
  );
  const run2 = await deep(author.cookie, videoId);
  const deep2 = JSON.parse(sql(`select score::text from diagnoses where id='${run2.json?.jobId ?? "x"}'`));
  check(
    "⑱ 第二次跑：额度往上走（1→2），每次留一行不互相删",
    run2.status === 200 && run2.json?.quota?.used === 2 &&
      Number(sql(`select count(*) from diagnoses where video_id='${videoId}' and depth='deep'`)) === 2,
    JSON.stringify(run2.json?.quota ?? null),
  );
  check(
    "⑲ 逐镜对齐出来了：按位置对上、第一镜报「短了 1.8s」",
    (deep2.pairDeltas ?? []).length >= 4 &&
      !!deep2.pairAgainst &&
      (deep2.pairDeltas ?? [])[0].note.includes("1.8"),
    (deep2.pairDeltas ?? [])[0]?.note ?? "",
  );
  check(
    "⑳ 对齐结论是一句话（点出几镜变短/变长/换档），不是把表再抄一遍",
    typeof deep2.pairSummary === "string" && deep2.pairSummary.includes("镜能按位置对上"),
    deep2.pairSummary,
  );

  /* ---------- ⑤ 额度上墙（放在页面验收之后：占位行如果插在前面，
      作品页就会读到 score='{}' 的占位行，验的不是真结果） ---------- */

  /* ---------- ⑥ 页面 ---------- */
  const probe = await fetch(`${BASE}/watch/${videoId}`, { headers: { cookie: author.cookie }, redirect: "manual" });
  const probeHtml = await probe.text();
  console.log(
    `[probe] /watch/ 状态=${probe.status} 长度=${probeHtml.length} 含 data-deep=${probeHtml.includes("data-deep")} location=${probe.headers.get("location") ?? "-"}`,
  );

  await withPage(author.cookie, async (ws) => {
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1100, deviceScaleFactor: 1, mobile: false });
    await goto(ws, `${BASE}/watch/${videoId}`, 3000);

    const page = await evalJs(
      ws,
      `(() => {
        const card = document.querySelector("[data-deep]");
        const rows = [...document.querySelectorAll("[data-deep-shot]")].map(r => ({
          i: r.getAttribute("data-deep-shot"),
          lv: r.className,
          txt: r.textContent.replace(/\\s+/g, " ").slice(0, 60),
        }));
        const plan = document.querySelector("[data-deep-plan]");
        const rep = document.querySelector("[data-deep-report]");
        const run = document.querySelector("[data-deep-run]");
        return {
          hasCard: !!card,
          rows,
          pairs: document.querySelectorAll("[data-deep-pair] .dgpair").length,
          planLen: plan ? plan.textContent.trim().length : 0,
          reportHref: rep ? rep.getAttribute("href") : "",
          runText: run ? run.textContent.trim() : "",
          freeCard: !!document.querySelector("#diagnosis"),
          scrollW: document.documentElement.scrollWidth,
          innerW: innerWidth,
        };
      })()`,
    );
    check(
      "㉒ 作品页出了深度诊断卡：逐镜行数与镜头数一致，免费卡还在（两张并排）",
      page.hasCard && page.rows.length === notes.length && page.freeCard,
      `${page.rows.length} 行 / freeCard=${page.freeCard}`,
    );
    check(
      "㉓ 卡里有 200 字计划、逐镜对比表、报告入口",
      page.planLen >= 180 && page.pairs >= 4 && page.reportHref === `/watch/${videoId}/report`,
      `plan=${page.planLen} pairs=${page.pairs} href=${page.reportHref}`,
    );
    check("㉔ 桌面 1280 页面不被撑宽", page.scrollW <= page.innerW + 1, `${page.scrollW}/${page.innerW}`);

    const shotD = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    writeFileSync(`${DESIGN}\\v80-deep-desk.png`, Buffer.from(shotD.data, "base64"));

    /* ---- 报告页 ---- */
    await goto(ws, `${BASE}/watch/${videoId}/report`, 2200);
    const rep = await evalJs(
      ws,
      `(() => ({
        has: !!document.querySelector("[data-report]"),
        shots: document.querySelectorAll("[data-report-shot]").length,
        planLen: (document.querySelector("[data-report-plan]") || {}).textContent?.trim().length || 0,
        printBtn: !!document.querySelector("[data-print]"),
        scrollW: document.documentElement.scrollWidth,
        innerW: innerWidth,
      }))()`,
    );
    check(
      "㉕ 报告页渲染：逐镜明细全在、计划在、有「打印 / 存为 PDF」按钮",
      rep.has && rep.shots === notes.length && rep.planLen >= 180 && rep.printBtn,
      `${rep.shots} 行 plan=${rep.planLen}`,
    );
    check("㉖ 桌面 1280 报告页不横向溢出", rep.scrollW <= rep.innerW + 1, `${rep.scrollW}/${rep.innerW}`);

    const shotR = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    writeFileSync(`${DESIGN}\\v80-report-desk.png`, Buffer.from(shotR.data, "base64"));

    // 打印样式：切到 print 媒体，左栏/顶栏/页脚/工具条都该消失
    await send(ws, "Emulation.setEmulatedMedia", { media: "print" });
    await sleep(400);
    const printed = await evalJs(
      ws,
      `(() => {
        const vis = (sel) => { const el = document.querySelector(sel); if (!el) return "missing"; const s = getComputedStyle(el); return s.display; };
        const bodyBg = getComputedStyle(document.body).backgroundColor;
        return { rail: vis(".rail"), topbar: vis(".topbar"), tab: vis(".tabbar"), bar: vis(".rptbar"), foot: vis(".main > footer"), bodyBg };
      })()`,
    );
    await send(ws, "Emulation.setEmulatedMedia", { media: "" });
    check(
      "㉗ 打印样式真的生效：左栏 / 顶栏 / 底部 Tab / 工具条 / 页脚全部 display:none，底色转白",
      printed.rail === "none" && printed.topbar === "none" && printed.tab === "none" &&
        printed.bar === "none" && printed.foot === "none" && printed.bodyBg === "rgb(255, 255, 255)",
      JSON.stringify(printed),
    );

    /* ---- 手机 ---- */
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
    await goto(ws, `${BASE}/watch/${videoId}`, 2600);
    const mob = await evalJs(
      ws,
      `(() => {
        const card = document.querySelector("[data-deep]");
        const btn = document.querySelector("[data-deep-run]");
        const r = btn ? btn.getBoundingClientRect() : null;
        return {
          hasCard: !!card,
          rows: document.querySelectorAll("[data-deep-shot]").length,
          btnText: btn ? btn.textContent.trim() : "",
          btnInside: r ? r.right <= innerWidth + 1 && r.left >= -1 : false,
          scrollW: document.documentElement.scrollWidth,
          innerW: innerWidth,
        };
      })()`,
    );
    console.log("[手机作品页]", JSON.stringify(mob));
    check(
      "㉘ 手机 390：逐镜卡与按钮都在、按钮整枚在屏内、页面不被撑宽",
      mob.hasCard && mob.rows === notes.length && mob.btnInside && mob.scrollW <= mob.innerW + 1,
      JSON.stringify({ rows: mob.rows, btnInside: mob.btnInside, w: `${mob.scrollW}/${mob.innerW}` }),
    );

    await goto(ws, `${BASE}/watch/${videoId}/report`, 2200);
    const repM = await evalJs(
      ws,
      `(() => {
        const firstRow = document.querySelector("[data-report-shot]");
        const cell = firstRow ? firstRow.querySelector("td.t-verdict") : null;
        const adv = firstRow ? firstRow.querySelector("td.t-advice") : null;
        const r = firstRow ? firstRow.getBoundingClientRect() : null;
        const a = adv ? adv.getBoundingClientRect() : null;
        const cs = firstRow ? getComputedStyle(firstRow) : null;
        return {
          shots: document.querySelectorAll("[data-report-shot]").length,
          scrollW: document.documentElement.scrollWidth,
          innerW: innerWidth,
          rowDisplay: cs ? cs.display : "",
          rowW: r ? Math.round(r.width) : 0,
          verdictH: cell ? Math.round(cell.getBoundingClientRect().height) : 0,
          adviceInside: a ? a.right <= innerWidth + 1 && a.left >= -1 : false,
          adviceLen: adv ? adv.textContent.trim().length : 0,
          theadHidden: (() => { const th = document.querySelector(".rpttable thead"); return th ? getComputedStyle(th).display === "none" : false; })(),
        };
      })()`,
    );
    check(
      "㉙ 手机 390 报告页：逐镜改一条镜一张卡（表头收掉、判定与改法都在屏内），页面不被撑宽",
      repM.shots === notes.length && repM.scrollW <= repM.innerW + 1 && repM.rowDisplay === "block" &&
        repM.theadHidden && repM.rowW <= repM.innerW && repM.verdictH < 120 &&
        repM.adviceInside && repM.adviceLen > 10,
      JSON.stringify(repM),
    );
    const shotM = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    writeFileSync(`${DESIGN}\\v80-report-mobile.png`, Buffer.from(shotM.data, "base64"));

    /* ---- 没有深诊断的片子 → 报告页给空态，而不是白屏 ---- */
    const plainId = sql(
      `select v.id from videos v where v.status='published' and v.visibility='public'
         and not exists (select 1 from diagnoses d where d.video_id = v.id and d.depth='deep')
       order by v.created_at desc limit 1`,
    );
    if (plainId) {
      await goto(ws, `${BASE}/watch/${plainId}/report`, 1800);
      const empty = await evalJs(
        ws,
        `(() => ({
          empty: !!document.querySelector("[data-report-empty]"),
          has: !!document.querySelector("[data-report]"),
          text: (document.querySelector("[data-report-empty]") || {}).textContent?.replace(/\\s+/g," ").trim().slice(0, 50) || "",
        }))()`,
      );
      check(
        "㉚ 还没跑过深度诊断的片子，报告页给的是空态（回作品页去跑），不是白屏或 500",
        empty.empty === true && empty.has === false,
        empty.text,
      );
    } else {
      check("㉚ 还没跑过深度诊断的片子，报告页给的是空态", false, "库里没有可用于对照的公开成片");
    }
  });

  /* ---------- ⑦ 额度上墙 ---------- */
  // 28 条占位行直接复制真实那一份 score（不是 '{}'），免得作品页读到空壳
  sql(`
    insert into diagnoses (user_id, video_id, status, depth, score, summary, cost_tokens)
    select d.user_id, d.video_id, 'done', 'deep', d.score, d.summary, 0
    from diagnoses d cross join generate_series(1, 28)
    where d.id='${run2.json?.jobId}'
  `);
  const used = sql(`select count(*) from diagnoses where user_id='${author.userId}' and depth='deep'`);
  const run3 = await deep(author.cookie, videoId);
  check(
    "㉛ 一个月 30 次是硬上限：用满 30 次后第 31 次 402 + quota_exhausted，并给出「下月 1 日恢复」",
    Number(used) === 30 && run3.status === 402 && run3.json?.code === "quota_exhausted" &&
      run3.json?.quota?.limit === 30 && (run3.json?.exits ?? []).some((e) => e.includes("下月")),
    `已用 ${used} / ${JSON.stringify(run3.json?.quota ?? null)}`,
  );
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false, extra: err.message });
} finally {
  if (process.env.KEEP) {
    console.log(`\n[保留现场] videoId=${videoId} cookie=${author?.cookie ?? "-"} email=${author?.email ?? "-"}`);
  } else {
  try {
    if (videoId) {
      sql(`delete from video_metrics where video_id='${videoId}'`);
      sql(`delete from diagnoses where video_id='${videoId}'`);
      sql(`delete from videos where id='${videoId}'`);
    }
    sql(`delete from videos where title ~ '^deep-check-[0-9]{6}$'`);
    const n = sql(`with d as (delete from users where email ~ '^dp[0-9]{6}[ab]?@test\\.local$' returning 1) select count(*) from d`);
    console.log(`\n[清理] 删除 ${n} 个测试账号、1 条验收作品及其指标/诊断行`);
  } catch (e) {
    console.log(`\n[清理失败] ${e.message}`);
  }
  }
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
