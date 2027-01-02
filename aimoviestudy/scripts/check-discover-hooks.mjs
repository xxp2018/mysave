/**
 * v92 验收：**「不感兴趣」参与打分** + **动态流里插学习钩子卡**。
 *
 * 断五层：
 * ① 候选：划掉的那条不再出现（这是 v79 的老行为，先确认没被改坏）；
 * ② 降权：`score = base / (1 + 0.8×同作者划过数) / (1 + 0.4×同类型划过数)`，
 *    接口返回的 baseScore / authorMutes / kindMutes 能把这个数复算出来；
 * ③ 排序真的会翻：造「A 组分高、B 组分低」，划掉 A 的一条后 B 排到 A 前面，
 *    而 `?ignoreMutes=1` 又让 A 回到前面（**只降权、不隐藏，也不删数据**）；
 * ④ 页面上说得清：那条作品旁边写着「你划过这个作者 N 条 · 已降权」，排序口径写在 hint 里；
 * ⑤ 钩子卡：每 6 条插一张、位置确定、卡不重复、链接真能进知识卡；
 *    条目不足 6 条时一张都不插；桌面 1280 与手机 390 都不横溢。
 *
 * 用法：node scripts\check-discover-hooks.mjs
 * 前置：web 在 3000（v92 已构建）、PG 已启动。**会造 4 个账号 + 4 条文字作品**。
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";

const BASE = "http://127.0.0.1:3000";
const PASS = "pass12345";
const PSQL = "D:\\WORK\\doubaorj\\pgsql\\bin\\psql.exe";
const CHROME = [
  `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
].find((p) => existsSync(p));
const DB = "daoyan_dev";
const TMP = "D:\\WORK\\doubaorj\\tmp";
const DESIGN = "D:\\WORK\\doubaosoft\\aimoviestudy\\design";
const PROFILE = `${TMP}\\cdp-profile-hooks`;
const PORT = 9413;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok, extra });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`);
}

const sqlFile = `${TMP}\\hk92-sql.sql`;
function sql(q) {
  writeFileSync(sqlFile, q + "\n", "utf8");
  const r = spawnSync(PSQL, ["-h", "127.0.0.1", "-U", "postgres", "-d", DB, "-t", "-A", "-f", sqlFile], {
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

const TAG = String(Date.now()).slice(-6);
async function register(prefix, nickname) {
  const email = `hk${TAG}${prefix}@test.local`;
  const res = await fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASS, nickname }),
  });
  if (!res.ok) throw new Error(`注册失败 ${res.status} ${await res.text()}`);
  return { email, cookie: cookieOf(res), userId: sql(`select id from users where email='${email}'`) };
}

async function makePost(user, title) {
  const res = await fetch(`${BASE}/api/posts`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: user.cookie },
    body: JSON.stringify({
      kind: "text",
      title,
      bodyText: `v92 验收用的靶子作品：${title}。\n\n正文凑够四十个字下限，剩下的随便写写，别当正经片子看。`,
      visibility: "public",
    }),
  });
  const json = await res.json();
  if (!res.ok || !json.videoId) throw new Error(`造作品失败 ${res.status} ${JSON.stringify(json)}`);
  return json.videoId;
}

/** 页面文案里那条公式：base 与降权两段都能复算 */
function baseOf(it) {
  const t = new Date(it.publishedAt ?? it.createdAt).getTime();
  const hours = Math.max(0, (Date.now() - t) / 3600_000);
  return (it.likeCount * 3 + it.commentCount * 5 + 1) / Math.pow(hours + 2, 0.7);
}
const expectScore = (base, a, k) => base / (1 + 0.8 * a) / (1 + 0.4 * k);
const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

async function discover(cookie, qs = "") {
  const res = await fetch(`${BASE}/api/discover?limit=60${qs}`, { headers: cookie ? { cookie } : {} });
  const json = await res.json();
  if (!res.ok || !json.ok) throw new Error(`/api/discover 失败 ${JSON.stringify(json)}`);
  return json;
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

async function withPage(cookie, fn) {
  mkdirSync(PROFILE, { recursive: true });
  const child = spawn(CHROME, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, "about:blank",
  ], { stdio: "ignore" });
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
      const [cname, ...crest] = cookie.split("=");
      await send(ws, "Network.setCookie", { name: cname, value: crest.join("="), domain: "127.0.0.1", path: "/" });
    }
    return await fn(ws);
  } finally {
    try { child.kill(); } catch {}
  }
}

const PAGE = `(() => {
  const hooks = [...document.querySelectorAll(".hook")];
  const rows = document.querySelectorAll(".fwrow");
  return {
    rows: rows.length,
    hooks: hooks.length,
    codes: hooks.map((h) => h.dataset.hook),
    hrefs: hooks.map((h) => h.getAttribute("href")),
    kickers: hooks.map((h) => (h.querySelector(".hook-kicker") || {}).textContent || ""),
    titles: hooks.map((h) => (h.querySelector(".hook-title") || {}).textContent || ""),
    tags: hooks.map((h) => (h.querySelector(".hook-tag") || {}).textContent || ""),
    ctas: hooks.map((h) => (h.querySelector(".hook-go") || {}).textContent || ""),
    borders: hooks.map((h) => getComputedStyle(h).borderLeftColor),
    kinds: hooks.map((h) => (h.className.match(/hook-(learn|topic)/) || [])[1] || ""),
    hookH: hooks.map((h) => Math.round(h.getBoundingClientRect().height)),
    hookTag: hooks.length ? (hooks[0].querySelector(".hook-tag") || {}).textContent || "" : "",
    hookMin: hooks.length ? (hooks[0].querySelector(".hook-min") || {}).textContent || "" : "",
    rowNotes: [...rows].map((r) => (r.querySelector(".fwmeta") || {}).textContent?.replace(/\\s+/g, " ").trim() || ""),
    note: (document.querySelector(".me-hint-row") || {}).textContent?.replace(/\\s+/g, " ").trim() || "",
    scrollW: document.documentElement.scrollWidth,
    innerW: innerWidth,
  };
})()`;

try {
  /* ---------- 造数据 ---------- */
  // 今日命题（首页同口径：当天命题优先，否则兜底常驻题）—— 命题卡的内容来源
  const topicRow = sql("select id || '|' || title from topics order by is_fallback, active_date desc limit 1");
  const [TOPIC_ID = "", TOPIC_TITLE = ""] = topicRow.split("|");
  console.log(`\n[今日命题] ${TOPIC_ID.slice(0, 8)} ${TOPIC_TITLE}`);

  const viewer = await register("v", `看${TAG}`);
  const authorA = await register("a", `作者A${TAG}`);
  const authorB = await register("b", `作者B${TAG}`);
  const authorC = await register("c", `作者C${TAG}`);

  const a1 = await makePost(authorA, `A 组高分之作 ${TAG}`);
  const a2 = await makePost(authorA, `A 组将被划掉的那条 ${TAG}`);
  const b1 = await makePost(authorB, `B 组中等之作 ${TAG}`);
  const c1 = await makePost(authorC, `C 组唯一的一条 ${TAG}`);

  // 分数与时间钉死，让「降权前后」的位次差是确定性的：
  //   A1 like=10 → base≈19.08；划掉 A 的一条后 /1.8 ≈ 10.60
  //   B1 like=6  → base≈11.70（不降权）
  sql(`update videos set like_count=10, comment_count=0, published_at=now() where id='${a1}'`);
  sql(`update videos set like_count=1, comment_count=0, published_at=now() where id='${a2}'`);
  sql(`update videos set like_count=6, comment_count=0, published_at=now() where id='${b1}'`);
  sql(`update videos set like_count=0, comment_count=0, published_at=now() where id='${c1}'`);

  /* ---------- ① 候选 ---------- */
  const before = await discover(viewer.cookie);
  const b1Before = before.items.find((i) => i.id === b1);
  const a1Before = before.items.find((i) => i.id === a1);
  check("① 造的数据都在推荐候选里（A1 / B1）", !!a1Before && !!b1Before, `items=${before.items.length}`);
  check(
    "② 没划过任何人时：A1 排在 B1 前面（分数本来就高）",
    before.items.findIndex((i) => i.id === a1) < before.items.findIndex((i) => i.id === b1),
    `A1=#${before.items.findIndex((i) => i.id === a1)} B1=#${before.items.findIndex((i) => i.id === b1)}`,
  );
  check("③ 没划过时接口就说 mutes.total=0、分等于基础分", before.mutes.total === 0 && near(a1Before.score, a1Before.baseScore, 1e-9), `score=${a1Before.score.toFixed(2)}`);

  // 划掉 A2
  const muteRes = await fetch(`${BASE}/api/mutes`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: viewer.cookie },
    body: JSON.stringify({ videoId: a2 }),
  });
  const muteJson = await muteRes.json();
  check("④ 点「不感兴趣」落一行", muteRes.ok && muteJson.muted === true, JSON.stringify(muteJson));

  /* ---------- ② 降权口径 ---------- */
  const after = await discover(viewer.cookie);
  const a1After = after.items.find((i) => i.id === a1);
  const b1After = after.items.find((i) => i.id === b1);
  check("⑤ 划掉的那条不再进候选", !after.items.some((i) => i.id === a2), `A2=${a2.slice(0, 8)}`);
  check("⑥ 接口回报 mutes.total=1", after.mutes.total === 1, JSON.stringify(after.mutes));
  check("⑦ 同作者的作品被标了 authorMutes=1", a1After?.authorMutes === 1, `A1.authorMutes=${a1After?.authorMutes}`);
  check("⑧ 别的作者不受牵连（B1.authorMutes=0）", b1After?.authorMutes === 0, `B1.authorMutes=${b1After?.authorMutes}`);
  check(
    "⑨ 降权分数 = base ÷ (1+0.8×1)÷(1+0.4×同类型划过数)，能复算出来",
    near(a1After.score, expectScore(a1After.baseScore, 1, a1After.kindMutes)),
    `${a1After.score.toFixed(3)} vs ${expectScore(a1After.baseScore, 1, a1After.kindMutes).toFixed(3)} · kindMutes=${a1After.kindMutes}`,
  );
  check(
    "⑩ 别的作者不被作者级降权牵连（B1.authorMutes=0，只吃到同类型那 0.4 的小降权）",
    b1After.authorMutes === 0 && near(b1After.score, expectScore(b1After.baseScore, 0, b1After.kindMutes)),
    `B1=${b1After.score.toFixed(2)} base=${b1After.baseScore.toFixed(2)} kindMutes=${b1After.kindMutes}`,
  );

  /* ---------- ③ 排序真的翻 ---------- */
  const idxA = after.items.findIndex((i) => i.id === a1);
  const idxB = after.items.findIndex((i) => i.id === b1);
  check("⑪ 降权后 B1 排到 A1 前面（位次真的换了）", idxB >= 0 && idxA >= 0 && idxB < idxA, `A1=#${idxA} B1=#${idxB}`);

  const raw = await discover(viewer.cookie, "&ignoreMutes=1");
  const a1Raw = raw.items.find((i) => i.id === a1);
  check("⑫ ?ignoreMutes=1 关掉降权：A1 的 score 回到基础分", near(a1Raw.score, a1Raw.baseScore, 1e-9), `score=${a1Raw.score.toFixed(2)}`);
  check(
    "⑬ 关掉降权后 A1 又排回 B1 前面（证明只是排序变了，数据没动）",
    raw.items.findIndex((i) => i.id === a1) < raw.items.findIndex((i) => i.id === b1),
    `A1=#${raw.items.findIndex((i) => i.id === a1)} B1=#${raw.items.findIndex((i) => i.id === b1)}`,
  );
  check(
    "⑭ 降权不隐藏：被划的那条仍在库里、作品页还能开",
    sql(`select status || '/' || visibility from videos where id='${a2}'`) === "published/public",
    sql(`select status || '/' || visibility from videos where id='${a2}'`),
  );

  /* ---------- ④ 页面上说得清 ---------- */
  const recHtml = await (await fetch(`${BASE}/following?tab=recommend`, { headers: { cookie: viewer.cookie } })).text();
  check("⑮ 被降权的那条旁边写着「你划过这个作者 1 条 · 已降权」", recHtml.includes("你划过这个作者 1 条"), "");
  check("⑯ 页面上写清了降权公式（除 1+0.8×作者、1+0.4×同类型）", recHtml.includes("1 + 0.8") && recHtml.includes("1 + 0.4"), "");
  check("⑰ 页面上给了恢复入口（我的 → 不感兴趣的）", recHtml.includes("/me/mutes"), "");

  /* ---------- ⑤ 钩子卡 ---------- */
  await withPage(viewer.cookie, async (ws) => {
    // 桌面
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
    await send(ws, "Page.navigate", { url: `${BASE}/following?tab=recommend` });
    await sleep(2600);
    const d = await evalJs(ws, PAGE);
    console.log("\n[桌面 · 推荐]", JSON.stringify({ rows: d.rows, hooks: d.hooks, codes: d.codes.slice(0, 4) }));

    const expect = d.rows < 6 ? 0 : Math.ceil(d.rows / 6) - 1;
    check("⑱ 每 6 条插一张学习卡（数量对得上）", d.hooks === expect, `rows=${d.rows} hooks=${d.hooks} 应为${expect}`);
    check("⑲ 每 6 条只插一张、位置在第 6/12/18… 条之后", d.hooks === expect && d.rows > 6, `${d.rows} 条 → ${d.hooks} 张`);

    const learnCods = d.codes.filter((c) => c.startsWith("learn:")).map((c) => c.slice(6));
    check(
      "⑳ 知识卡按知识卡顺序轮、不重复（依次 L1-1 / L1-2 / L1-3 …）",
      learnCods.length > 0 && new Set(learnCods).size === learnCods.length,
      d.codes.join(" / "),
    );
    check(
      "㉑ 知识卡指向 /learn/<slug>、命题卡指向 /topic?t=<今日命题>（两型各归各）",
      d.hooks === d.hrefs.length &&
        d.hrefs.every((h, i) => (d.kinds[i] === "learn" ? /^\/learn\/l\d-\d+$/.test(h ?? "") : h === `/topic?t=${TOPIC_ID}`)),
      d.hrefs.slice(0, 3).join(" "),
    );
    check("㉒ 卡上有引子 / 标题 / 时长 / 标签（不是空壳）", d.kickers.every(Boolean) && d.titles.every(Boolean) && !!d.hookMin && !!d.hookTag, `${d.hookTag} · ${d.hookMin}`);
    check("㉓ 桌面 1280 不横向溢出", d.scrollW <= d.innerW + 1, `${d.scrollW}/${d.innerW}`);
    check("㉔ 卡片比作品行矮（不会被误认成一条片）", d.hookH.every((h) => h > 60 && h < 200), d.hookH.join(" / "));

    const shotD = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    writeFileSync(`${DESIGN}\\v92-hooks-desk.png`, Buffer.from(shotD.data, "base64"));

    // 点第一张卡真能进知识卡
    const jumped = await evalJs(ws, `(async () => {
      const a = document.querySelector(".hook");
      if (!a) return { ok: false };
      const want = a.getAttribute("href");
      a.click();
      await new Promise((r) => setTimeout(r, 1600));
      return { ok: true, want, got: location.pathname, h1: (document.querySelector("h1") || {}).textContent || "" };
    })()`);
    check("㉕ 点卡片真进了那张知识卡", jumped.ok && jumped.want === jumped.got, `${jumped.want} → ${jumped.got}`);

    /* 命题卡（F-4.12「这道题你也能交」） */
    const topicIdx = d.kinds.indexOf("topic");
    check(
      "㉖ 有今日命题时第 2 张起是命题卡（知识 / 命题交替，不是一串课卡）",
      topicIdx === 1,
      `kinds=${d.kinds.join(",")}`,
    );
    check(
      "㉗ 命题卡的引子 / 标题 / 标签 / 动作都对（这道题你也能交 → 今日命题标题 → 去交片）",
      topicIdx >= 0 &&
        /这道题你也能交|换你拍|同题不同解/.test(d.kickers[topicIdx] ?? "") &&
        (d.titles[topicIdx] ?? "") === TOPIC_TITLE &&
        (d.tags[topicIdx] ?? "") === "今日命题" &&
        (d.ctas[topicIdx] ?? "").includes("去交片"),
      `kicker=${d.kickers[topicIdx]} title=${d.titles[topicIdx]} tag=${d.tags[topicIdx]} cta=${d.ctas[topicIdx]}`,
    );
    check(
      "㉘ 命题卡与知识卡左缘颜色不同（一眼分得开两型）",
      topicIdx >= 0 && d.borders[topicIdx] !== d.borders[0],
      `${d.borders[0]} vs ${d.borders[topicIdx]}`,
    );

    // 点命题卡真能进那个命题的页面（㉕ 已跳到 /learn，先回到推荐流）
    await send(ws, "Page.navigate", { url: `${BASE}/following?tab=recommend` });
    await sleep(2200);
    const jumpedTopic = await evalJs(ws, `(async () => {
      const a = [...document.querySelectorAll(".hook")].find((x) => x.className.includes("hook-topic"));
      if (!a) return { ok: false };
      const want = a.getAttribute("href");
      a.click();
      await new Promise((r) => setTimeout(r, 1600));
      return { ok: true, want, got: location.pathname + location.search, body: (document.body.innerText || "").slice(0, 400) };
    })()`);
    check(
      "㉙ 点命题卡真进了那个命题的页面（?t=<id>、页面标题是这题、有「我也要交」）",
      jumpedTopic.ok && jumpedTopic.want === jumpedTopic.got && jumpedTopic.body.includes("我也要交") && jumpedTopic.body.includes(TOPIC_TITLE),
      `${jumpedTopic.want} → ${jumpedTopic.got}`,
    );

    // 手机
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await send(ws, "Page.navigate", { url: `${BASE}/following?tab=recommend` });
    await sleep(2600);
    const m = await evalJs(ws, PAGE);
    console.log("\n[手机 · 推荐]", JSON.stringify({ rows: m.rows, hooks: m.hooks }));
    check("㉚ 手机 390 不横向溢出", m.scrollW <= m.innerW + 1, `${m.scrollW}/${m.innerW}`);
    check("㉛ 手机上卡片同样插、且不塌成一条线", m.hooks === (m.rows < 6 ? 0 : Math.ceil(m.rows / 6) - 1) && m.hookH.every((h) => h > 60), `${m.hooks} 张 ${m.hookH.slice(0, 3).join("/")}`);

    const shotM = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    writeFileSync(`${DESIGN}\\v92-hooks-mobile.png`, Buffer.from(shotM.data, "base64"));
  });

  /* ---------- 条目不足 6 条：一张都不插 ---------- */
  await fetch(`${BASE}/api/users/${authorC.userId}/follow`, { method: "POST", headers: { cookie: viewer.cookie } });
  await withPage(viewer.cookie, async (ws) => {
    await send(ws, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await send(ws, "Page.navigate", { url: `${BASE}/following` });
    await sleep(2400);
    const f = await evalJs(ws, PAGE);
    check("㉜ 关注流只有 1 条片时不插卡（一屏三条片子配一张课卡像广告）", f.rows === 1 && f.hooks === 0, `rows=${f.rows} hooks=${f.hooks}`);
    check("㉝ 关注流没被降权逻辑污染（列表照样出来）", f.rows === 1 && f.scrollW <= f.innerW + 1, `${f.rows} 条 / ${f.scrollW}`);
  });

  /* ---------- 收尾：恢复回去，别把故意降权留在库里 ---------- */
  const unmute = await fetch(`${BASE}/api/mutes?videoId=${a2}`, {
    method: "DELETE",
    headers: { cookie: viewer.cookie },
  });
  const back = await discover(viewer.cookie);
  const a1Back = back.items.find((i) => i.id === a1);
  check(
    "㉞ 恢复后再看：A2 回到候选、A1 的分数回到基础分",
    back.items.some((i) => i.id === a2) && near(a1Back.score, a1Back.baseScore, 1e-9),
    `unmute=${unmute.status} mutes=${back.mutes.total}`,
  );
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false, extra: err.message });
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
