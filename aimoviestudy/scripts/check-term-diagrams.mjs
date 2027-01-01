/**
 * 术语示意图（v91）验收。
 *
 * 断六层：
 * ① 20 个词一张都不落：词典页 20 张图，且每张都有可读的 aria-label；
 * ② 全是内联矢量：页面不拉任何位图（不新增图片请求、HTML 里没有 <img>），
 *    viewBox 统一 168×96，图上没有硬编码颜色（六套皮肤靠 CSS 变量换色）；
 * ③ 词典页：桌面图 168 宽、手机限宽不横溢；
 * ④ 浮层：正文里点术语，卡里真的出现示意图，且卡不出屏、Esc 收得起；
 * ⑤ 切皮肤后图的线条颜色真的跟着变（证明走的是变量而不是写死的色值）；
 * ⑥ 截图三张：词典桌面、浮层展开、词典手机。
 *
 * 用法：node scripts\check-term-diagrams.mjs
 * 前置：web 在 3000（v91 已构建）。**不需要数据库、不造任何数据。**
 */
import { spawn } from "node:child_process";
import fs from "node:fs";

const BASE = "http://127.0.0.1:3000";
const ROOT = "D:\\WORK\\doubaosoft\\aimoviestudy";
const RUNTIME = "D:\\WORK\\doubaorj";
const TMP = `${RUNTIME}\\tmp`;
const DESIGN = `${ROOT}\\design`;
const CHROME = [
  `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
].find((p) => fs.existsSync(p));
const PROFILE = `${TMP}\\cdp-profile-terms`;
const PORT = 9391;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`);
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
async function goto(ws, url, wait = 2600) {
  await send(ws, "Page.navigate", { url });
  await sleep(wait);
  for (let i = 0; i < 20; i++) {
    const st = await evalJs(ws, `JSON.stringify({r: document.readyState, n: document.body ? document.body.innerText.length : 0})`).catch(() => null);
    if (st && JSON.parse(st).r === "complete" && JSON.parse(st).n > 0) return;
    await sleep(300);
  }
}
/**
 * 等正文里的术语真正被 React 接管（水合完成）再点。
 * /learn 首屏配图多，水合比词典页慢；没接管时点它只会被当成一次空点击，
 * 而且刚水合那一刻 Next 会把 RSC 重新挂一遍，页面会跳回顶部。
 */
async function waitTermHydrated(ws, timeout = 18000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const ok = await evalJs(
      ws,
      `(() => {
        const t = document.querySelector(".term");
        if (!t) return false;
        return Object.keys(t).some((k) => k.startsWith("__reactProps") && typeof t[k]?.onClick === "function");
      })()`,
    ).catch(() => false);
    if (ok) return true;
    await sleep(250);
  }
  return false;
}

/** 把第一个术语摆到视口里，用 instant 跳过页面平滑滚动（组件挂「一滚就收」，别和滚动抢时间）。 */
async function parkTerm(ws) {
  await evalJs(
    ws,
    `(() => {
      const t = document.querySelector(".term");
      if (!t) return 0;
      const r = t.getBoundingClientRect();
      const y = r.top + scrollY - Math.round((innerHeight - r.height) / 2);
      window.scrollTo({ top: Math.max(0, y), behavior: "instant" });
      return 1;
    })()`,
  );
  await sleep(450);
}

/** 走 React 委托的真实点击（headless 下 element.click() 不进 React 事件系统）。 */
async function clickTerm(ws) {
  return evalJs(
    ws,
    `(() => {
      const t = document.querySelector(".term");
      if (!t) return "no-term";
      t.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
      return "ok";
    })()`,
  );
}

async function withPage(fn, { width = 1280, height = 1120, mobile = false } = {}) {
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
    const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    const ws = new WebSocket(tabs.find((t) => t.type === "page").webSocketDebuggerUrl);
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
    await send(ws, "Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });

    // 顺便记一笔网络请求：所有图都该是内联 svg，不该出现图片请求
    const shots = [];
    ws.addEventListener("message", (ev) => {
      try {
        const m = JSON.parse(ev.data);
        if (m.method === "Network.requestWillBeSent") shots.push(m.params.request.url);
      } catch {}
    });
    return await fn(ws, shots);
  } finally {
    try {
      child.kill();
    } catch {}
  }
}

function shot(ws, name) {
  return send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true }).then((r) => {
    fs.writeFileSync(`${DESIGN}\\${name}`, Buffer.from(r.data, "base64"));
  });
}

/** 只截首屏：浮层是 position:fixed，整页截图会把它画错位置，而且不能先 scrollTo(0,0)（一滚就收）。 */
function shotViewport(ws, name) {
  return send(ws, "Page.captureScreenshot", { format: "png" }).then((r) => {
    fs.writeFileSync(`${DESIGN}\\${name}`, Buffer.from(r.data, "base64"));
  });
}

function hideSticky(ws) {
  return evalJs(
    ws,
    `(() => {
      const h = document.querySelector("header, .top, .nav");
      if (h) h.style.display = "none";
      if (document.activeElement) document.activeElement.blur();
      window.scrollTo(0, 0);
      return 1;
    })()`,
  );
}

/* ================================ 跑 ================================ */
try {
  fs.mkdirSync(DESIGN, { recursive: true });

  /* ---------- ① 静态：20 张图一个不落 ---------- */
  const res = await fetch(`${BASE}/glossary`);
  const html = await res.text();
  const figs = html.match(/class="term-fig"/g) ?? [];
  const svgs = html.match(/class="term-svg"/g) ?? [];
  check("① /glossary 正常返回", res.status === 200, `HTTP ${res.status}`);
  check("② 词典页 20 个词都有示意图位", figs.length === 20, `${figs.length} 个`);

  const labels = [...html.matchAll(/<svg[^>]*class="term-svg"[^>]*aria-label="([^"]*)"/g)].map((m) => m[1]);
  const roles = (html.match(/<svg[^>]*class="term-svg"[^>]*role="img"/g) ?? []).length;
  check("③ 每张图都是 role=img（读屏软件知道这是图）", svgs.length === 20 && roles === 20, `svg ${svgs.length} / role ${roles}`);
  check(
    "④ 每张图都有说人话的 aria-label（不是空标签、不是复读）",
    labels.length === 20 && labels.every((l) => l.trim().length >= 8) && new Set(labels).size === 20,
    `唯一 ${new Set(labels).size} 条 · 例「${(labels[0] ?? "").slice(0, 18)}…」`,
  );

  const boxes = [...html.matchAll(/<svg[^>]*class="term-svg"[^>]*viewBox="([^"]*)"/g)].map((m) => m[1]);
  check("⑤ 20 张图同一画布（viewBox 0 0 168 96，缩放不会各自变形）", boxes.length === 20 && boxes.every((b) => b === "0 0 168 96"), `${new Set(boxes).size} 种 viewBox`);
  check("⑥ 页面里没有 <img>：全是内联矢量，不掉图片", (html.match(/<img\b/g) ?? []).length === 0, `${(html.match(/<img\b/g) ?? []).length} 个`);

  const svgBlocks = [...html.matchAll(/<svg[^>]*class="term-svg"[\s\S]*?<\/svg>/g)].map((m) => m[0]);
  const hardCoded = svgBlocks.reduce((n, b) => n + (b.match(/fill="#|stroke="#/g) ?? []).length, 0);
  check(
    "⑦ 图上没有写死的色值（fill/stroke 全走 CSS 变量，换皮肤不用重画）",
    svgBlocks.length === 20 && hardCoded === 0,
    `${svgBlocks.length} 张图 · ${hardCoded} 处 #hex`,
  );

  /* ---------- ② 桌面：尺寸、不横溢、颜色真的解析出来 ---------- */
  await withPage(async (ws, requests) => {
    await goto(ws, `${BASE}/glossary`, 3200);
    const lay = await evalJs(
      ws,
      `(() => {
        const figs = [...document.querySelectorAll(".gcard .term-fig")];
        const rects = figs.map((f) => { const r = f.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; });
        const strokes = [...document.querySelectorAll(".term-svg [stroke]")].slice(0, 40).map((el) => getComputedStyle(el).stroke);
        return {
          n: rects.length,
          widths: rects.map((r) => r.w),
          heights: rects.map((r) => r.h),
          scrollW: document.documentElement.scrollWidth,
          innerW: innerWidth,
          strokes: [...new Set(strokes)],
          ids: figs.map((f) => f.dataset.termId),
        };
      })()`,
    );
    check("⑧ 桌面 20 张图都真渲染出来了（有宽有高，不是塌成 0）", lay.n === 20 && lay.widths.every((w) => w > 100) && lay.heights.every((h) => h > 50), `宽 ${lay.widths[0]} 高 ${lay.heights[0]}`);
    check("⑨ 卡片里的图宽固定 168（不随卡宽撑满，也不会缩成邮票）", lay.widths.every((w) => w >= 165 && w <= 170), lay.widths.slice(0, 3).join("/"));
    check("⑩ 桌面 1280 不横溢", lay.scrollW <= lay.innerW + 1, `${lay.scrollW}/${lay.innerW}`);
    check(
      "⑪ 线条颜色被浏览器解析成实色（var() 真的生效，不是 inherited 的空值）",
      lay.strokes.length >= 1 && lay.strokes.every((s) => s && s !== "none" && s !== "rgba(0, 0, 0, 0)"),
      lay.strokes.slice(0, 3).join(" | "),
    );
    check("⑫ 每张图挂在对应术语 id 上（20 个 id 各不相同）", lay.ids.length === 20 && new Set(lay.ids).size === 20, `${new Set(lay.ids).size} 个`);

    const glossaryRequests = requests.slice();
    const imgReq = glossaryRequests.filter((u) => /\.(png|jpe?g|webp|gif|avif)(\?|$)/i.test(u) || u.includes("/api/media/"));
    check("⑬ 词典页没有任何位图请求（20 张示意图全在 HTML 里）", imgReq.length === 0, imgReq.slice(0, 2).join(" "));

    await hideSticky(ws);
    await sleep(400);
    await shot(ws, "v91-glossary.png");

    /* ---------- 皮肤：线条颜色跟着变量走 ---------- */
    const colorOf = () =>
      evalJs(
        ws,
        `(() => {
          const el = document.querySelector('.term-svg [stroke="var(--accent)"]') || document.querySelector(".term-svg path[stroke], .term-svg circle[stroke]");
          return el ? getComputedStyle(el).stroke : "";
        })()`,
      );
    const before = await colorOf();
    await evalJs(ws, `(() => { document.documentElement.dataset.skin = "paper"; return 1 })()`);
    await sleep(500);
    const after = await colorOf();
    check("⑭ 换到亮色皮肤 paper 后图的线条颜色真的变了（走的是 CSS 变量）", !!before && !!after && before !== after, `${before} → ${after}`);
    await evalJs(ws, `(() => { delete document.documentElement.dataset.skin; return 1 })()`);
    await sleep(400);
    const restored = await colorOf();
    check("⑮ 撤掉皮肤后颜色回到默认（没被写死成 paper 的色）", restored === before, restored);

    /* ---------- 浮层：卡里要有图 ---------- */
    await goto(ws, `${BASE}/learn`, 3000);
    const termCount = await evalJs(ws, `document.querySelectorAll(".term").length`);
    check("⑯ /learn 正文里有可点的术语（浮层入口还在）", termCount >= 1, `${termCount} 个术语`);

    // 术语要等它真被 React 接管再点，否则点了没反应
    const hyd1 = await waitTermHydrated(ws);
    check("⑯b 正文里的术语已挂上交互（等水合完成再过）", hyd1 === true, hyd1 ? "已接管" : "超时没接管");
    await parkTerm(ws);
    await clickTerm(ws);
    await sleep(650);
    const tip = await evalJs(
      ws,
      `(() => {
        const el = document.querySelector(".term-tip");
        if (!el) return { open: false };
        const svg = el.querySelector(".tt-fig .term-svg");
        const r = el.getBoundingClientRect();
        const sr = svg ? svg.getBoundingClientRect() : null;
        return {
          open: true,
          hasFig: !!svg,
          figW: sr ? Math.round(sr.width) : 0,
          figH: sr ? Math.round(sr.height) : 0,
          label: svg ? svg.getAttribute("aria-label") : "",
          left: Math.round(r.left),
          right: Math.round(r.right),
          top: Math.round(r.top),
          bottom: Math.round(r.bottom),
          innerW: innerWidth,
          innerH: innerHeight,
        };
      })()`,
    );
    check("⑰ 点术语弹出浮层", tip.open === true);
    check("⑱ 浮层里真的有示意图（跟着卡宽缩放，不是占位空格）", tip.hasFig && tip.figW > 200 && tip.figH > 100, `${tip.figW}×${tip.figH}`);
    check(
      "⑲ 浮层整体不出视口（带图变高了也不能被切掉）",
      tip.left >= 11 && tip.right <= tip.innerW - 11 && tip.top >= -1 && tip.bottom <= tip.innerH + 1,
      `l${tip.left} r${tip.right} t${tip.top} b${tip.bottom} / ${tip.innerW}×${tip.innerH}`,
    );
    check("⑳ 浮层里那张图也带 aria-label（读屏能念）", (tip.label ?? "").length >= 8, (tip.label ?? "").slice(0, 20));

    // 截图只截首屏、且不动任何布局：浮层是 fixed，只要页面滚一下它就被「滚动即收起」关掉
    // （早先在截图前 hideSticky 顺手 scrollTo(0,0)，把浮层自己截没了）
    await shotViewport(ws, "v91-term-tip.png");
    check("㉑b 浮层截图时卡片仍在（fixed 卡没被滚动收起）", (await evalJs(ws, `!!document.querySelector(".term-tip")`)) === true);

    await evalJs(ws, `document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    await sleep(400);
    const afterEsc = await evalJs(ws, `!!document.querySelector(".term-tip")`);
    check("㉑ Esc 能收起浮层（键盘也走得掉）", tip.open === true && afterEsc === false);
  });

  /* ---------- ⑤ 手机 390 ---------- */
  await withPage(
    async (ws) => {
      await goto(ws, `${BASE}/glossary`, 3000);
      const mob = await evalJs(
        ws,
        `(() => {
          const figs = [...document.querySelectorAll(".gcard .term-fig")];
          const w = figs.map((f) => Math.round(f.getBoundingClientRect().width));
          const card = document.querySelector(".gcard");
          const cr = card ? card.getBoundingClientRect() : null;
          return {
            n: figs.length,
            maxW: Math.max(...w),
            scrollW: document.documentElement.scrollWidth,
            innerW: innerWidth,
            cardW: cr ? Math.round(cr.width) : 0,
            stacked: card ? getComputedStyle(card.querySelector(".gcard-top")).flexDirection : "",
          };
        })()`,
      );
      check("㉒ 手机 390：图限宽不占满屏（≤240）", mob.n === 20 && mob.maxW <= 240 && mob.maxW > 100, `最宽 ${mob.maxW}`);
      check("㉓ 手机 390：词典卡改成竖排（图上、字下），页面不横溢", mob.stacked === "column" && mob.scrollW <= mob.innerW + 1, `${mob.stacked} · ${mob.scrollW}/${mob.innerW}`);
      await hideSticky(ws);
      await sleep(300);
      await shot(ws, "v91-glossary-mobile.png");

      await goto(ws, `${BASE}/learn`, 2800);
      await evalJs(ws, `(() => { const t = document.querySelector(".term"); if (t) t.scrollIntoView({ block: "center" }); return 1 })()`);
      await waitTermHydrated(ws);
      await parkTerm(ws);
      await clickTerm(ws);
      await sleep(650);
      const mTip = await evalJs(
        ws,
        `(() => {
          const el = document.querySelector(".term-tip");
          if (!el) return { open: false };
          const r = el.getBoundingClientRect();
          return {
            open: true,
            hasFig: !!el.querySelector(".tt-fig .term-svg"),
            left: Math.round(r.left),
            right: Math.round(r.right),
            scrollW: document.documentElement.scrollWidth,
            innerW: innerWidth,
          };
        })()`,
      );
      check(
        "㉔ 手机上浮层带图也落在屏内、不把页面顶宽",
        mTip.open && mTip.hasFig && mTip.left >= 11 && mTip.right <= mTip.innerW - 11 && mTip.scrollW <= mTip.innerW + 1,
        `l${mTip.left} r${mTip.right} / scroll ${mTip.scrollW}`,
      );
    },
    { width: 390, height: 844, mobile: true },
  );
} catch (err) {
  console.error("FAILED: " + err.message);
  results.push({ name: "runner", ok: false });
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL PASS"}  ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
