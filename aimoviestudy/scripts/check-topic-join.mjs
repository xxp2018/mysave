/**
 * 命题深链的验收（v94）：**从命题页「我也要交」进创作台，交的片自动挂到这一期**。
 *
 * 这条链子有四段，断在哪一段用户都会觉得「我明明参加了」：
 *  ① 命题页的两个入口得带 `?topic=<id>`（不然深链根本不存在）；
 *  ② 创作台要有地方说清「你在参加哪一期、这期要什么、什么时候截止」（不然交完才发现不合规矩）；
 *  ③ 投稿接口要真的把 `videos.topic_id` 写上（不然专题墙里看不到）；
 *  ④ 挂不上时**不能拦交片** —— 命题过期是运营的事，不该让一条片子交不上去。
 *
 * 用法：node scripts\check-topic-join.mjs
 * 前置：web 在 3000（生产构建已重启）、PG 已启动、ffmpeg 在 D:\WORK\doubaorj\ffmpeg\bin。
 *      不需要 worker 在跑：本脚本只看「挂没挂上」，不看成片。
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const BASE = "http://127.0.0.1:3000";
const PASS = "pass12345";
const FF = "D:\\WORK\\doubaorj\\ffmpeg\\bin\\ffmpeg.exe";
const PSQL = "D:\\WORK\\doubaorj\\pgsql\\bin\\psql.exe";
const CHROME = "C:\\Users\\Administrator\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe";
const DB = "daoyan_dev";
const TMP = "D:\\WORK\\doubaorj\\tmp";
const DIR = `${TMP}\\v94-join`;
const DESIGN = "D:\\WORK\\doubaosoft\\aimoviestudy\\design";
const PROFILE = `${TMP}\\cdp-profile-join`;
const PORT = 9416;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok, extra });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`);
}

const sqlFile = `${TMP}\\v94-sql.sql`;
/** 走 -f 文件：中文标题用 -c 会按 GBK 解错 */
function sql(q) {
  writeFileSync(sqlFile, q + "\n", "utf8");
  const r = spawnSync(PSQL, ["-h", "127.0.0.1", "-U", "postgres", "-d", DB, "-t", "-A", "-q", "-f", sqlFile], {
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

async function withPage({ cookie, url, width = 1280, height = 1000, fn }) {
  mkdirSync(PROFILE, { recursive: true });
  const child = spawn(CHROME, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, "about:blank",
  ], { stdio: "ignore" });
  try {
    for (let i = 0; i < 40; i += 1) {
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
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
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
    if (cookie) {
      const [name, ...rest] = cookie.split("=");
      await send(ws, "Network.setCookie", { name, value: rest.join("="), domain: "127.0.0.1", path: "/" });
    }
    await send(ws, "Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
    await send(ws, "Page.navigate", { url });
    await sleep(2600);
    return await fn(ws);
  } finally {
    try { child.kill(); } catch {}
  }
}

const TAG = String(Date.now()).slice(-6);

async function register(prefix, nickname) {
  const email = `join${TAG}${prefix}@test.local`;
  const res = await fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASS, nickname }),
  });
  if (!res.ok) throw new Error(`注册失败 ${res.status} ${await res.text()}`);
  return { email, cookie: cookieOf(res) };
}

/** 交一条片；返回 {status, json}，把 topicJoined 一起带出来 */
async function submit(cookie, { title, assetId, topicId, visibility = "public" }) {
  const res = await fetch(`${BASE}/api/videos`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({
      title,
      description: "check-topic-join 自动投稿，用来验命题深链。",
      visibility,
      clips: [{ assetId }],
      ...(topicId === undefined ? {} : { topicId }),
    }),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {}
  return { status: res.status, json };
}

const topicIdOf = (videoId) => sql(`select coalesce(topic_id::text,'') from videos where id='${videoId}'`);

try {
  mkdirSync(DIR, { recursive: true });

  /* ---------- 前提：现役命题（专题页默认那一期） ---------- */
  const live = sql(
    `select id || '|' || title || '|' || coalesce(rules->>'shots','') || '|' || coalesce(rules->>'duration','') || '|' || coalesce(rules->>'ratio','')
     from topics
     where (active_date = (now() at time zone 'Asia/Shanghai')::date and is_fallback = false) or is_fallback = true
     order by active_date desc nulls last limit 1`,
  );
  if (!live) throw new Error("库里没有可用的命题（专题页会回落到写死的标题，这条链子就没得验）");
  const [liveId, liveTitle] = live.split("|");

  /* ---------- ① 命题详情接口 ---------- */
  const detailRes = await fetch(`${BASE}/api/topics/${liveId}`);
  const detail = await detailRes.json();
  check("① 命题详情接口能开到现役那一期", detailRes.status === 200 && detail.ok === true && detail.topic?.id === liveId, `status=${detailRes.status}`);
  check("② 标题与库里一致（不是回落到写死的文案）", detail.topic?.title === liveTitle, `页面=${detail.topic?.title}`);
  check(
    "③ 三条约束都给了值（库里没配就落回默认口径）",
    !!detail.topic?.shots && !!detail.topic?.duration && !!detail.topic?.ratio,
    `${detail.topic?.shots} / ${detail.topic?.duration} / ${detail.topic?.ratio}`,
  );
  check("④ 说了截没截止（现役这一期不该是截止态）", detail.topic?.closed === false && !!detail.topic?.deadlineLabel, `closed=${detail.topic?.closed} ${detail.topic?.deadlineLabel}`);

  const missing = await fetch(`${BASE}/api/topics/00000000-0000-0000-0000-000000000000`);
  const missingJson = await missing.json();
  check("⑤ 不存在的命题回 404、不编数据", missing.status === 404 && missingJson.ok === false, `status=${missing.status}`);

  /* ---------- ② 命题页两个入口都带深链 ---------- */
  const topicHtml = await (await fetch(`${BASE}/topic?t=${liveId}`)).text();
  const joinHrefs = topicHtml.split(`topic=${liveId}`).length - 1;
  check("⑥ 命题页「我也要交」带上了 ?topic=（深链真的存在）", topicHtml.includes(`href="/upload?topic=${liveId}"`), `出现 ${joinHrefs} 处`);
  check("⑦ 同一页「选择素材开拍」也带（两条入口不能只改一条）", joinHrefs >= 2, `出现 ${joinHrefs} 处`);

  /* ---------- ③ 创作台：说清参加哪一期 ---------- */
  const user = await register("a", `命题${TAG}`);

  await withPage({
    cookie: user.cookie,
    url: `${BASE}/upload?topic=${liveId}`,
    fn: async (ws) => {
      const bar = await evalJs(ws, `(() => {
        const el = document.querySelector('[data-join-topic]');
        if (!el) return { ok: false };
        const chips = [...el.querySelectorAll('.joinbar-rules .chip')].map((c) => c.textContent.trim());
        return {
          ok: true,
          id: el.getAttribute('data-join-topic'),
          text: el.textContent.replace(/\\s+/g, ' ').trim(),
          chips,
          btns: [...el.querySelectorAll('button, a')].map((b) => b.textContent.trim()),
        };
      })()`);
      check("⑧ 进创作台就有「正在参加」条", bar.ok && bar.id === liveId, `id=${bar.id}`);
      check("⑨ 条上写着这一期的标题", bar.ok && bar.text.includes(liveTitle), (bar.text || "").slice(0, 60));
      check(
        "⑩ 三条约束都摆出来了（交完才发现不合规矩就晚了）",
        bar.ok && bar.chips.length === 3 && bar.chips.join("/") === `${detail.topic.shots}/${detail.topic.duration}/${detail.topic.ratio}`,
        (bar.chips || []).join(" / "),
      );
      check("⑪ 有「不参加了」这条路（不是只能被粘住）", bar.ok && bar.btns.some((t) => t.includes("不参加了")), (bar.btns || []).join(" | "));

      // 默认（公开）态先留一张：这是大多数人看到的创作台首屏
      const shotOpen = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
      writeFileSync(`${DESIGN}\\v94-join-desk.png`, Buffer.from(shotOpen.data, "base64"));

      // 点「不参加了」：条收起、URL 里的 topic 也去掉
      const after = await evalJs(ws, `(async () => {
        const btn = [...document.querySelectorAll('[data-join-topic] button')].find((b) => b.textContent.includes('不参加了'));
        btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
        await new Promise((r) => setTimeout(r, 600));
        return { bar: !!document.querySelector('[data-join-topic]'), search: location.search, path: location.pathname };
      })()`);
      check("⑫ 点「不参加了」条就收起", after.bar === false, "");
      check("⑬ 同时把 URL 里的 ?topic= 去掉（刷新不再进这一期）", after.search === "" && after.path === "/upload", `${after.path}${after.search}`);

      // 选「仅自己可见」时要说清私密作品不进专题墙
      await send(ws, "Page.navigate", { url: `${BASE}/upload?topic=${liveId}` });
      await sleep(2600);
      const priv = await evalJs(ws, `(async () => {
        const btn = [...document.querySelectorAll('.visopt')].find((b) => b.textContent.includes('仅自己可见'));
        btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
        await new Promise((r) => setTimeout(r, 500));
        const warn = document.querySelector('[data-join-topic] .joinbar-warn');
        return warn ? warn.textContent.replace(/\\s+/g, ' ').trim() : null;
      })()`);
      check("⑭ 选私密时会提醒「私密作品不进专题墙」", !!priv && priv.includes("私密作品不进专题墙"), (priv || "").slice(0, 40));

      const shot = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
      writeFileSync(`${DESIGN}\\v94-join-private.png`, Buffer.from(shot.data, "base64"));
    },
  });

  await withPage({
    cookie: user.cookie,
    url: `${BASE}/upload?topic=${liveId}`,
    width: 390,
    height: 844,
    fn: async (ws) => {
      const m = await evalJs(ws, `(() => {
        const el = document.querySelector('[data-join-topic]');
        if (!el) return { ok: false };
        const r = el.getBoundingClientRect();
        return {
          ok: true,
          w: Math.round(r.width),
          scrollW: document.documentElement.scrollWidth,
          innerW: innerWidth,
          chips: el.querySelectorAll('.joinbar-rules .chip').length,
          btns: el.querySelectorAll('.row .btn').length,
        };
      })()`);
      check("⑮ 手机 390 上条不横溢、约束 chips 都在", m.ok && m.scrollW <= m.innerW + 1 && m.chips === 3, `${m.scrollW}/${m.innerW} chips=${m.chips}`);
      check("⑯ 手机上两个按钮都在（回看这一期 / 不参加了）", m.ok && m.btns === 2, `btns=${m.btns}`);
      const shot = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
      writeFileSync(`${DESIGN}\\v94-join-mobile.png`, Buffer.from(shot.data, "base64"));
    },
  });

  /* ---------- ④ 投稿真的挂上命题 ---------- */
  const clipFile = `${DIR}\\join-clip.mp4`;
  const gen = spawnSync(FF, [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=30:duration=1.2",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=1.2",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ar", "48000", "-shortest", clipFile,
  ], { encoding: "utf8" });
  if (gen.status !== 0) throw new Error(`造素材失败: ${gen.stderr}`);

  const up = await fetch(`${BASE}/api/uploads?filename=v94-join.mp4`, {
    method: "POST",
    headers: { cookie: user.cookie, "content-type": "video/mp4" },
    body: readFileSync(clipFile),
  });
  const upJson = await up.json();
  if (!up.ok || !upJson.asset) throw new Error(`素材上传失败: ${JSON.stringify(upJson)}`);
  const assetId = upJson.asset.id;

  const joined = await submit(user.cookie, { title: `命题验收：挂上这一期（${TAG}）`, assetId, topicId: liveId });
  check("⑰ 带 topicId 交片：接口回 topicJoined=true", joined.status === 200 && joined.json?.topicJoined === true, `status=${joined.status} ${JSON.stringify(joined.json)}`);
  const joinedId = joined.json?.videoId;
  check("⑱ 库里真写上了 videos.topic_id", !!joinedId && topicIdOf(joinedId) === liveId, `topic_id=${joinedId ? topicIdOf(joinedId) : "?"}`);
  check("⑲ 且没被误排进推荐位（topic_rank 仍是空）", sql(`select coalesce(topic_rank::text,'') from videos where id='${joinedId}'`) === "", "");

  const watchHtml = await (await fetch(`${BASE}/watch/${joinedId}`, { headers: { cookie: user.cookie } })).text();
  check(
    "⑳ 播放页回显「这条片参加命题 …」（作者能确认自己参加了）",
    watchHtml.includes('data-topic-ref') && watchHtml.includes(liveTitle),
    `len=${watchHtml.length}`,
  );

  const sig = sql(`select coalesce(meta->>'topic','') from events where name='video_submit' and target_id='${joinedId}'`);
  check("㉑ 埋点里记了「这条参加了命题」（meta.topic=1）", sig === "1", `meta.topic=${sig}`);

  /* ---------- ⑤ 挂不上时不能拦交片 ---------- */
  const plain = await submit(user.cookie, { title: `命题验收：普通投稿（${TAG}）`, assetId });
  check("㉒ 不带 topicId 的普通投稿不受影响（topicJoined=false，片子照交）", plain.status === 200 && plain.json?.topicJoined === false && !!plain.json?.videoId && topicIdOf(plain.json.videoId) === "", `status=${plain.status}`);

  const priv = await submit(user.cookie, { title: `命题验收：私密片（${TAG}）`, assetId, topicId: liveId, visibility: "private" });
  check("㉓ 私密片挂着命题交：片子照交，但不挂（专题墙只列公开作品）", priv.status === 200 && priv.json?.topicJoined === false && topicIdOf(priv.json.videoId) === "", `joined=${priv.json?.topicJoined}`);

  // 造一期已截止的、一期被运营下线的，各交一条
  const lateId = sql(
    `insert into topics (id, title, brief, is_fallback, status, deadline_at, created_at)
     values (gen_random_uuid(), 'v94 已截止的一期（${TAG}）', '验收用：截止时间在过去', false, 'open', now() - interval '2 hours', now())
     returning id`,
  );
  const late = await submit(user.cookie, { title: `命题验收：截止的一期（${TAG}）`, assetId, topicId: lateId });
  check("㉔ 截止的一期：交片成功但挂不上", late.status === 200 && late.json?.topicJoined === false && topicIdOf(late.json.videoId) === "", `joined=${late.json?.topicJoined}`);
  check("㉕ 详情接口对截止的一期也说 closed=true（前后同口径）", (await (await fetch(`${BASE}/api/topics/${lateId}`)).json()).topic?.closed === true, "");

  const offId = sql(
    `insert into topics (id, title, brief, is_fallback, status, created_at)
     values (gen_random_uuid(), 'v94 被下线的一期（${TAG}）', '验收用：status=closed', false, 'closed', now())
     returning id`,
  );
  const off = await submit(user.cookie, { title: `命题验收：下线的一期（${TAG}）`, assetId, topicId: offId });
  check("㉖ 运营下线的一期（status=closed）：同样挂不上、片子照交", off.status === 200 && off.json?.topicJoined === false && topicIdOf(off.json.videoId) === "", `joined=${off.json?.topicJoined}`);

  const ghost = await submit(user.cookie, { title: `命题验收：不存在的命题（${TAG}）`, assetId, topicId: "00000000-0000-0000-0000-000000000000" });
  check("㉗ 借一个不存在的 topicId：当没参加，不报错不拦", ghost.status === 200 && ghost.json?.topicJoined === false && topicIdOf(ghost.json.videoId) === "", `status=${ghost.status}`);
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false, extra: err.message });
}

// 收尾：验收造的「已截止 / 已下线」两期命题**必须删掉**。
// 它们是 status=open / deadline 在过去，留着会一直挂在专题页的「热门专题」目录里，
// 别人截图、量数据都会被这行假命题干扰。（测试作品跟着一起删，clips / render_jobs 级联。）
try {
  sql(`delete from topics where title like 'v94 %（%'`);
  sql(
    `delete from videos where title like '命题验收：%' and author_id in (select id from users where email like 'join%@test.local')`,
  );
  console.log("清理：验收造的命题与测试作品已删（clips / render_jobs 级联）");
} catch (err) {
  console.log("清理失败（不影响断言）：" + err.message);
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
