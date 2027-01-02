/**
 * 「命题收不收图文」的验收（v95）：**图集 / 文字也能参加同一期，且门槛与视频共用一套**。
 *
 * v94 把视频那条链接通了，但图文创作台还是断的：`/upload/post` 不认 `?topic=`，
 * 交上去的图集 / 文字和这一期毫无关系。同时发现一个真 bug —— `POST /api/posts` 的
 * `topicId` 只查「库里有没有这个 id」，于是能挂到**已截止 / 已下线**的期上，
 * 私密作品也照挂（专题墙只列公开作品，挂上去等于挂了个空名字）。
 *
 * 本脚本验四件事：
 *  ① 图文创作台带着 `?topic=` 进来会挂一条「正在参加」，且**不摆视频那三条约束**
 *    （1～3 个镜头 / 3～15 秒 / 竖屏对一组定格图、一段字没有意义），改成一句话说清；
 *  ② 交图集 / 交文字都能写进 `videos.topic_id`，且不误排进推荐位；
 *  ③ 挂不上时不拦发布：私密 / 已截止 / 已下线 / 不存在的 id，四种都照发；
 *  ④ 同题墙认得图文：卡片按 kind 标「图集 / 文字」，不再给图文写 `0:00`，
 *    没配封面的文字作品不显示「渲染中」。
 *
 * 用法：node scripts\check-topic-join-post.mjs
 * 前置：web 在 3000（生产构建已重启）、PG 已启动、ffmpeg 在 D:\WORK\doubaorj\ffmpeg\bin。
 *      不需要 worker：图文不进渲染队列。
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
const DIR = `${TMP}\\v95-post`;
const DESIGN = "D:\\WORK\\doubaosoft\\aimoviestudy\\design";
const PROFILE = `${TMP}\\cdp-profile-join-post`;
const PORT = 9417;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok, extra });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`);
}

const sqlFile = `${TMP}\\v95-sql.sql`;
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
    await sleep(2800);
    return await fn(ws);
  } finally {
    try { child.kill(); } catch {}
  }
}

const TAG = String(Date.now()).slice(-6);

async function register(prefix, nickname) {
  const email = `joinpost${TAG}${prefix}@test.local`;
  const res = await fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASS, nickname }),
  });
  if (!res.ok) throw new Error(`注册失败 ${res.status} ${await res.text()}`);
  return { email, cookie: cookieOf(res) };
}

/** 交一条图文；返回 {status, json}，把 topicJoined 一起带出来 */
async function submitPost(cookie, { kind, title, bodyText, assetIds = [], topicId, visibility = "public" }) {
  const res = await fetch(`${BASE}/api/posts`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({
      kind,
      title,
      description: "check-topic-join-post 自动投稿，用来验图文能不能参加命题。",
      bodyText,
      assetIds,
      visibility,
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

const BODY_200 =
  "这一期问的是「怎么用一个镜头讲清一次犹豫」。我这一组图的思路是：先用一张空镜交代他站在便利店门口，" +
  "第二张才给到他想推门又缩回手的那一下 —— 犹豫本身没有动，动的是他没做的事。真去拍的话我会把它压成一个镜头。" +
  "这段字先放在这里，等我把机器架好再拍一次。";

try {
  mkdirSync(DIR, { recursive: true });

  /* ---------- 前提：现役命题 ---------- */
  const live = sql(
    `select id || '|' || title from topics
     where (active_date = (now() at time zone 'Asia/Shanghai')::date and is_fallback = false) or is_fallback = true
     order by active_date desc nulls last limit 1`,
  );
  if (!live) throw new Error("库里没有可用的命题");
  const [liveId, liveTitle] = live.split("|");

  /* ---------- 素材：两张图（图集要 ≥2 张） ---------- */
  const img1 = `${DIR}\\p1.png`;
  const img2 = `${DIR}\\p2.png`;
  for (const [file, src] of [[img1, "smptebars=size=720x480:rate=1"], [img2, "testsrc2=size=720x480:rate=1"]]) {
    const gen = spawnSync(FF, ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", src, "-frames:v", "1", file], { encoding: "utf8" });
    if (gen.status !== 0) throw new Error(`造图失败: ${gen.stderr}`);
  }

  const user = await register("a", `图文${TAG}`);

  async function uploadImage(file, name) {
    const res = await fetch(`${BASE}/api/uploads/image?filename=${encodeURIComponent(name)}`, {
      method: "POST",
      headers: { cookie: user.cookie, "content-type": "image/png" },
      body: readFileSync(file),
    });
    const json = await res.json();
    if (!res.ok || !json.asset) throw new Error(`图上传失败: ${JSON.stringify(json)}`);
    return json.asset.id;
  }
  const a1 = await uploadImage(img1, "v95-p1.png");
  const a2 = await uploadImage(img2, "v95-p2.png");

  /* ---------- ① 图文创作台：说清「参加哪一期、但不受那三条约束」 ---------- */
  const postUrl = `${BASE}/upload/post?kind=gallery&topic=${liveId}`;

  await withPage({
    cookie: user.cookie,
    url: postUrl,
    fn: async (ws) => {
      const bar = await evalJs(ws, `(() => {
        const el = document.querySelector('[data-join-topic]');
        if (!el) return { ok: false };
        const tabs = [...document.querySelectorAll('.posttabs a')].map((a) => ({ t: a.textContent.trim(), href: a.getAttribute('href') }));
        return {
          ok: true,
          id: el.getAttribute('data-join-topic'),
          kind: el.getAttribute('data-join-kind'),
          text: el.textContent.replace(/\\s+/g, ' ').trim(),
          chips: el.querySelectorAll('.joinbar-rules .chip').length,
          btns: [...el.querySelectorAll('button, a')].map((b) => b.textContent.trim()),
          tabs,
        };
      })()`);
      check("① 图文创作台带 ?topic= 进来，就挂一条「正在参加」", bar.ok && bar.id === liveId, `id=${bar.id}`);
      check("② 条上写着这一期的标题", bar.ok && bar.text.includes(liveTitle), (bar.text || "").slice(0, 60));
      check(
        "③ 图文条不摆视频那三 chip（镜头数 / 时长 / 竖屏对图文无意义）",
        bar.ok && bar.chips === 0,
        `chips=${bar.chips}`,
      );
      check(
        "④ 改成一句话说清「不参与那几条约束」",
        bar.ok && bar.text.includes("不参与镜头数"),
        (bar.text || "").slice(0, 80),
      );
      check(
        "⑤ 条上有「回看这一期 / 不参加了」两条路",
        bar.ok && bar.btns.some((t) => t.includes("回看这一期")) && bar.btns.some((t) => t.includes("不参加了")),
        (bar.btns || []).join(" | "),
      );
      const videoTab = bar.ok ? bar.tabs.find((t) => t.t === "视频") : null;
      check(
        "⑥ 切到「视频」tab 也不丢这一期（?topic= 跟着走）",
        !!videoTab && videoTab.href === `/upload?topic=${liveId}`,
        videoTab?.href,
      );

      const shot = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
      writeFileSync(`${DESIGN}\\v95-join-post-desk.png`, Buffer.from(shot.data, "base64"));

      // 退出：条收起，URL 只留下 kind
      const after = await evalJs(ws, `(async () => {
        const btn = [...document.querySelectorAll('[data-join-topic] button')].find((b) => b.textContent.includes('不参加了'));
        btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
        await new Promise((r) => setTimeout(r, 600));
        return { bar: !!document.querySelector('[data-join-topic]'), search: location.search, path: location.pathname };
      })()`);
      check("⑦ 点「不参加了」条就收起", after.bar === false, "");
      check("⑧ 同时把 URL 里的 topic 抹掉，kind 留着", after.path === "/upload/post" && after.search === "?kind=gallery", `${after.path}${after.search}`);
    },
  });

  await withPage({
    cookie: user.cookie,
    url: postUrl,
    width: 390,
    height: 844,
    fn: async (ws) => {
      const m = await evalJs(ws, `(() => {
        const el = document.querySelector('[data-join-topic]');
        if (!el) return { ok: false };
        return {
          ok: true,
          scrollW: document.documentElement.scrollWidth,
          innerW: innerWidth,
          btns: el.querySelectorAll('.row .btn').length,
        };
      })()`);
      check("⑨ 手机 390 上条不横溢", m.ok && m.scrollW <= m.innerW + 1, `${m.scrollW}/${m.innerW}`);
      check("⑩ 手机上两个按钮都在", m.ok && m.btns === 2, `btns=${m.btns}`);
      const shot = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
      writeFileSync(`${DESIGN}\\v95-join-post-mobile.png`, Buffer.from(shot.data, "base64"));
    },
  });

  /* ---------- ② 交图集 / 交文字都能挂上 ---------- */
  const galleryTitle = `图文命题验收：一组图讲犹豫（${TAG}）`;
  const g = await submitPost(user.cookie, { kind: "gallery", title: galleryTitle, assetIds: [a1, a2], topicId: liveId });
  check("⑪ 图集带 topicId 交：接口回 topicJoined=true", g.status === 200 && g.json?.topicJoined === true, `status=${g.status} ${JSON.stringify(g.json)}`);
  check("⑫ 库里真写上了 videos.topic_id", !!g.json?.videoId && topicIdOf(g.json.videoId) === liveId, `topic_id=${topicIdOf(g.json?.videoId)}`);
  check("⑬ 且没被误排进推荐位（topic_rank 仍是空）", sql(`select coalesce(topic_rank::text,'') from videos where id='${g.json?.videoId}'`) === "", "");

  const textTitle = `图文命题验收：一段字讲犹豫（${TAG}）`;
  const t = await submitPost(user.cookie, { kind: "text", title: textTitle, bodyText: BODY_200, topicId: liveId });
  check("⑭ 文字带 topicId 交：同样挂得上", t.status === 200 && t.json?.topicJoined === true && topicIdOf(t.json?.videoId) === liveId, `joined=${t.json?.topicJoined}`);

  const sig = sql(`select coalesce(meta->>'topic','') from events where name='video_submit' and target_id='${g.json?.videoId}'`);
  check("⑮ 埋点里记了「这条图文参加了命题」（meta.topic=1）", sig === "1", `meta.topic=${sig}`);

  /* ---------- ③ 挂不上时不拦发布（v62 那版的漏洞在这里） ---------- */
  const priv = await submitPost(user.cookie, { kind: "gallery", title: `图文命题验收：私密图集（${TAG}）`, assetIds: [a1, a2], topicId: liveId, visibility: "private" });
  check("⑯ 私密图集挂着命题发：照发，但不挂（专题墙只列公开作品）", priv.status === 200 && priv.json?.topicJoined === false && topicIdOf(priv.json.videoId) === "", `joined=${priv.json?.topicJoined}`);

  const lateId = sql(
    `insert into topics (id, title, brief, is_fallback, status, deadline_at, created_at)
     values (gen_random_uuid(), 'v95 已截止的一期（${TAG}）', '验收用：截止时间在过去', false, 'open', now() - interval '2 hours', now())
     returning id`,
  );
  const late = await submitPost(user.cookie, { kind: "gallery", title: `图文命题验收：截止的一期（${TAG}）`, assetIds: [a1, a2], topicId: lateId });
  check("⑰ 截止的一期挂不上（v62 那版会误挂）", late.status === 200 && late.json?.topicJoined === false && topicIdOf(late.json.videoId) === "", `joined=${late.json?.topicJoined}`);

  const offId = sql(
    `insert into topics (id, title, brief, is_fallback, status, created_at)
     values (gen_random_uuid(), 'v95 被下线的一期（${TAG}）', '验收用：status=closed', false, 'closed', now())
     returning id`,
  );
  const off = await submitPost(user.cookie, { kind: "text", title: `图文命题验收：下线的一期（${TAG}）`, bodyText: BODY_200, topicId: offId });
  check("⑱ 运营下线的一期（status=closed）同样挂不上", off.status === 200 && off.json?.topicJoined === false && topicIdOf(off.json.videoId) === "", `joined=${off.json?.topicJoined}`);

  const ghost = await submitPost(user.cookie, { kind: "text", title: `图文命题验收：不存在的命题（${TAG}）`, bodyText: BODY_200, topicId: "00000000-0000-0000-0000-000000000000" });
  check("⑲ 借一个不存在的 topicId：当没参加，不报错不拦", ghost.status === 200 && ghost.json?.topicJoined === false && topicIdOf(ghost.json.videoId) === "", `status=${ghost.status}`);

  /* ---------- ④ 同题墙认得图文 ---------- */
  const wallHtml = await (await fetch(`${BASE}/topic?t=${liveId}`)).text();
  /** 只截这一张卡自己的 HTML：从最近的 `class="wcard"` 起到标题之后 700 字符 */
  const cardOf = (title) => {
    const at = wallHtml.indexOf(title);
    if (at < 0) return { found: false, kind: "", html: "" };
    const before = wallHtml.slice(Math.max(0, at - 1500), at);
    const start = before.lastIndexOf('class="wcard"');
    const html = before.slice(start < 0 ? 0 : start) + wallHtml.slice(at, at + 900);
    const kind = [...html.matchAll(/data-kind="(\w+)"/g)][0]?.[1] ?? "";
    return { found: true, kind, html };
  };
  const gw = cardOf(galleryTitle);
  check("⑳ 同题墙里真能看到这条图集", gw.found, `len=${wallHtml.length}`);
  check("㉑ 图集卡片标着 data-kind=gallery（不是当成视频）", gw.kind === "gallery", `kind=${gw.kind}`);
  check("㉒ 图集卡片右侧写「图集」，不写 0:00", gw.html.includes("图集") && !gw.html.includes("0:00"), gw.html.slice(0, 60));

  const tw = cardOf(textTitle);
  check("㉓ 文字作品也上了墙，且 data-kind=text", tw.found && tw.kind === "text", `kind=${tw.kind}`);
  check(
    "㉔ 没配封面的文字卡片不显示「渲染中」（改成「文字作品」）",
    tw.html.includes("文字作品") && !tw.html.includes("渲染中"),
    tw.html.slice(0, 60),
  );

  /* ---------- ⑤ 专题页给了图文入口 ---------- */
  const topicHtml = await (await fetch(`${BASE}/topic?t=${liveId}`)).text();
  check(
    "㉕ 专题页上传卡片给了「交一组图」这个入口，且带着这一期",
    topicHtml.includes(`data-post-join="gallery"`) && topicHtml.includes(`/upload/post?kind=gallery&amp;topic=${liveId}`),
    `出现 ${topicHtml.split("data-post-join").length - 1} 处`,
  );
  check(
    "㉖ 「交一段字」也在",
    topicHtml.includes(`data-post-join="text"`) && topicHtml.includes(`/upload/post?kind=text&amp;topic=${liveId}`),
    "",
  );
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false, extra: err.message });
}

// 收尾：造的命题（已截止 / 已下线）会一直挂在专题目录里，测试作品也一起删干净
try {
  sql(`delete from topics where title like 'v95 %（%'`);
  sql(
    `delete from videos where (title like '图文命题验收：%' or title like '命题验收：%') and author_id in (select id from users where email like 'joinpost%@test.local')`,
  );
  console.log("清理：验收造的命题与测试作品已删");
} catch (err) {
  console.log("清理失败（不影响断言）：" + err.message);
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
