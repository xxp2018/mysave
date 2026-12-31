/**
 * 用户处置（禁言 / 封禁）的端到端验收 —— 需求 12.1 M4「用户与内容处置」。
 *
 * 口径：
 * - 禁言 = 只掐互动（评论 / 点赞 / 收藏 / 举报），看片、学习、投稿照旧
 * - 封禁 = 拦登录 + 删掉已有会话 + 公开作品转 private
 * - 每一步都落 audit_logs
 *
 * 这个脚本只打接口、只查库，不看页面长什么样。管理员用 e2e72586@test.local（admin）。
 * 用法：node scripts\check-dispose.mjs
 * 前置：web 在 3000、PG 已启动
 */
import { spawnSync } from "node:child_process";

const BASE = process.argv[2] ?? "http://127.0.0.1:3000";
const ADMIN_EMAIL = "e2e72586@test.local";
const PASS = "pass12345";
const PSQL = "D:\\WORK\\doubaorj\\pgsql\\bin\\psql.exe";
const DB = "daoyan_dev";

const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok, extra });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`);
}

function sql(q) {
  const r = spawnSync(PSQL, ["-h", "127.0.0.1", "-U", "postgres", "-d", DB, "-t", "-A", "-c", q], {
    env: { ...process.env, PGPASSWORD: "postgres" },
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`psql 失败: ${r.stderr}`);
  return r.stdout.trim();
}

function cookieOf(res) {
  const raw = res.headers.getSetCookie?.() ?? [res.headers.get("set-cookie")];
  return raw.filter(Boolean).map((c) => c.split(";")[0]).join("; ");
}

async function login(email) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASS }),
  });
  const body = await r.json().catch(() => ({}));
  return { res: r, body, cookie: cookieOf(r) };
}

async function register(nickname) {
  const email = `disp${Math.floor(Math.random() * 99999)}@test.local`;
  const r = await fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASS, nickname }),
  });
  if (!r.ok) throw new Error(`注册失败 ${r.status} ${await r.text()}`);
  return { email, cookie: cookieOf(r) };
}

async function api(cookie, path, opts = {}) {
  const r = await fetch(`${BASE}${path}`, {
    ...opts,
    headers: { cookie, ...(opts.body ? { "content-type": "application/json" } : {}), ...(opts.headers ?? {}) },
  });
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}

try {
  // 找一个公开片子当互动目标（没有就跑不动，直接说清楚）
  const targetId = sql(`select id from videos where visibility='public' and status='published' order by created_at desc limit 1`)
    .split("\n")[0]
    ?.trim();
  if (!targetId) throw new Error("库里没有公开成片，先跑一次 e2e-smoke 造一条");
  console.log(`互动目标：${BASE}/watch/${targetId}\n`);

  const admin = await login(ADMIN_EMAIL);
  if (!admin.res.ok) throw new Error(`管理员登录失败 ${admin.res.status}`);
  const adminId = admin.body.user?.id;

  // 现注册一个干净的号，避免老账号的历史状态干扰
  const victim = await register("处置验收");
  const victimId = sql(`select id from users where email='${victim.email}'`);

  // —— 基线：禁言前一切正常 ——
  const c0 = await api(victim.cookie, `/api/videos/${targetId}/comments`, {
    method: "POST",
    body: JSON.stringify({ content: "禁言前的基线评论，用来对比后面的 403。" }),
  });
  check("① 处置前能正常评论（基线）", c0.status === 200 && c0.body.ok === true, `status=${c0.status}`);

  const r0 = await api(victim.cookie, `/api/reactions`, { method: "POST", body: JSON.stringify({ videoId: targetId, kind: "like" }) });
  check("② 处置前能正常点赞（基线）", r0.status === 200 && r0.body.ok === true, `liked=${r0.body.liked}`);

  // —— 权限：普通用户不能处置别人 ——
  const deny = await api(victim.cookie, `/api/admin/users/${adminId}/dispose`, {
    method: "POST",
    body: JSON.stringify({ action: "mute", days: 3 }),
  });
  check("③ 普通用户调处置接口拿 403（不是 401，也不是 404）", deny.status === 403, `status=${deny.status} ${deny.body.error ?? ""}`);

  // —— 参数校验 ——
  const badDays = await api(admin.cookie, `/api/admin/users/${victimId}/dispose`, {
    method: "POST",
    body: JSON.stringify({ action: "mute", days: 365 }),
  });
  check("④ 禁言天数只认 1/3/7/30，传 365 被拒", badDays.status === 400, badDays.body.error ?? "");
  const badAction = await api(admin.cookie, `/api/admin/users/${victimId}/dispose`, {
    method: "POST",
    body: JSON.stringify({ action: "delete" }),
  });
  check("⑤ 非法动作被拒", badAction.status === 400, badAction.body.error ?? "");

  // —— 禁言 3 天 ——
  const mute = await api(admin.cookie, `/api/admin/users/${victimId}/dispose`, {
    method: "POST",
    body: JSON.stringify({ action: "mute", days: 3, reason: "验收脚本：测试禁言" }),
  });
  check("⑥ 禁言 3 天成功，返回到期时刻", mute.status === 200 && !!mute.body.muteUntil, mute.body.muteUntil ?? "");
  const dbMute = sql(`select mute_until is not null from users where id='${victimId}'`);
  check("⑦ 禁言写进 users.mute_until（刷新也不丢）", dbMute === "t", dbMute);

  const cMuted = await api(victim.cookie, `/api/videos/${targetId}/comments`, {
    method: "POST",
    body: JSON.stringify({ content: "禁言期间的评论，应该被拦下来。" }),
  });
  check("⑧ 禁言期间评论被拦（403 + muted 标记）", cMuted.status === 403 && cMuted.body.muted === true, cMuted.body.error ?? "");
  check("⑨ 拦下时告诉人还剩几天（不是一句「无权限」）", typeof cMuted.body.daysLeft === "number" && cMuted.body.daysLeft > 0, `daysLeft=${cMuted.body.daysLeft}`);

  const likeMuted = await api(victim.cookie, `/api/reactions`, { method: "POST", body: JSON.stringify({ videoId: targetId, kind: "favorite" }) });
  check("⑩ 禁言期间收藏被拦", likeMuted.status === 403, `status=${likeMuted.status}`);

  const reportMuted = await api(victim.cookie, `/api/reports`, {
    method: "POST",
    body: JSON.stringify({ targetType: "video", targetId, reason: "广告引流" }),
  });
  check("⑪ 禁言期间举报也被拦（禁言是掐互动，不是掐浏览）", reportMuted.status === 403, `status=${reportMuted.status}`);

  const unlike = await api(victim.cookie, `/api/reactions`, { method: "POST", body: JSON.stringify({ videoId: targetId, kind: "like" }) });
  check("⑫ 禁言仍允许「取消」自己以前的赞（不然记录会一直挂着）", unlike.status === 200 && unlike.body.liked === false, `liked=${unlike.body.liked}`);

  const readOk = await api(victim.cookie, `/api/videos/${targetId}/comments`);
  check("⑬ 禁言不影响看片读评论", readOk.status === 200 && Array.isArray(readOk.body.comments), `comments=${(readOk.body.comments ?? []).length}`);

  // —— 解除禁言 ——
  const unmute = await api(admin.cookie, `/api/admin/users/${victimId}/dispose`, {
    method: "POST",
    body: JSON.stringify({ action: "unmute" }),
  });
  check("⑭ 解除禁言成功", unmute.status === 200 && unmute.body.ok === true, `status=${unmute.status}`);
  const cAfter = await api(victim.cookie, `/api/videos/${targetId}/comments`, {
    method: "POST",
    body: JSON.stringify({ content: "解禁之后应该又能说话了，长度够十个字。" }),
  });
  check("⑮ 解禁后立刻能评论（不用重新登录）", cAfter.status === 200 && cAfter.body.ok === true, `status=${cAfter.status}`);

  // —— 封禁 ——
  // 先给这个人造一条公开作品，才好验「封禁会把公开作品转 private」。
  // 标题用 ASCII：psql 的 -c 在 Windows 走系统代码页，中文参数会被当成 GBK 打回来。
  const victimVideo = sql(
    `with v as (insert into videos (author_id, title, status, visibility, published_at) values ('${victimId}', 'dispose-check', 'published', 'public', now()) returning id) select id from v`,
  )
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean)[0];
  const beforeBan = sql(`select visibility from videos where id='${victimVideo}'`);
  check("⑯ 封禁前这条作品是公开的（造数据）", beforeBan === "public", beforeBan);

  const ban = await api(admin.cookie, `/api/admin/users/${victimId}/dispose`, {
    method: "POST",
    body: JSON.stringify({ action: "ban", reason: "验收脚本：测试封禁" }),
  });
  check("⑰ 封禁成功", ban.status === 200 && ban.body.ok === true, `status=${ban.status}`);

  const kb = sql(`select (banned_at is not null and ban_reason is not null and length(ban_reason) > 0) from users where id='${victimId}'`);
  check("⑱ 封禁写进 users.banned_at + ban_reason", kb === "t", kb);

  const afterBan = sql(`select visibility from videos where id='${victimVideo}'`);
  check("⑲ 封禁顺手把此人的公开作品转 private（封了号内容不能还挂着）", afterBan === "private", afterBan);

  const sessionsLeft = sql(`select count(*) from sessions where user_id='${victimId}'`);
  check("⑳ 封禁顺手清掉此人全部会话（旧 cookie 立刻失效）", sessionsLeft === "0", `sessions=${sessionsLeft}`);

  const stale = await api(victim.cookie, `/api/videos/${targetId}/comments`, {
    method: "POST",
    body: JSON.stringify({ content: "拿旧 cookie 再发一次，应该 401。" }),
  });
  check("㉑ 被踢掉的旧会话再发言直接 401", stale.status === 401, `status=${stale.status}`);

  const relogin = await login(victim.email);
  check("㉒ 封禁账号登录被拒，且话术说清是「被封」不是「密码错」",
    relogin.res.status === 403 && /封禁/.test(relogin.body.error ?? ""), `${relogin.res.status} ${relogin.body.error ?? ""}`);

  const adminBanSelf = await api(admin.cookie, `/api/admin/users/${adminId}/dispose`, {
    method: "POST",
    body: JSON.stringify({ action: "ban", reason: "self" }),
  });
  check("㉓ 管理员不能封自己（防把后台锁死）", adminBanSelf.status === 400, adminBanSelf.body.error ?? "");

  // —— 解封 ——
  const unban = await api(admin.cookie, `/api/admin/users/${victimId}/dispose`, { method: "POST", body: JSON.stringify({ action: "unban" }) });
  check("㉔ 解封成功", unban.status === 200 && unban.body.ok === true, `status=${unban.status}`);
  const relogin2 = await login(victim.email);
  check("㉕ 解封后能重新登录", relogin2.res.ok && !!relogin2.cookie, `status=${relogin2.res.status}`);

  // —— 审计 ——
  const audits = sql(
    `select string_agg(action, ',' order by created_at) from audit_logs where target_id='${victimId}' and target_type='user'`,
  );
  check("㉖ 四次处置都写进 audit_logs（谁在什么时候动了谁）",
    /user_mute/.test(audits) && /user_unmute/.test(audits) && /user_ban/.test(audits) && /user_unban/.test(audits), audits);

  const auditActor = sql(
    `select a.actor_id from audit_logs a where a.target_id='${victimId}' and a.target_type='user' order by a.created_at desc limit 1`,
  );
  check("㉗ 审计里记的是操作人（管理员），不是被处置的人", auditActor === adminId, `actor=${auditActor?.slice(0, 8)}`);

  console.log(`\n被封号的那位：${victim.email}（id ${victimId.slice(0, 8)}…）`);
  console.log(`后台入口：${BASE}/admin`);

  // —— 人审队列闭环（M1「内容审核后台最小版」：队列 + 下架 + 恢复）——
  // 用刚解封的人举报共享的那条公开片，管理员在队列里看到、下架、恢复，最后原样还回去
  const pb = await api(relogin2.cookie, `/api/reports`, {
    method: "POST",
    body: JSON.stringify({ targetType: "video", targetId, reason: "侵权盗用", detail: "处置验收：验人审队列" }),
  });
  check("㉘ 解禁后能举报（举报也是互动，权限口径一致）", pb.status === 200 && pb.body.ok === true, `status=${pb.status}`);

  const queue = await api(admin.cookie, `/api/admin/moderate`);
  const mine = (queue.body.pendingReports ?? []).find((r) => r.targetId === targetId && r.targetType === "video");
  check("㉙ 待处理队列里能看到这条举报（后台不是摆设）", !!mine, mine ? `reason=${mine.reason}` : "没找到");

  if (mine) {
    const rm = await api(admin.cookie, `/api/admin/moderate`, {
      method: "POST",
      body: JSON.stringify({ kind: "report", id: mine.id, action: "remove" }),
    });
    const vis = sql(`select visibility from videos where id='${targetId}'`);
    check("㉚ 人审「下架」把作品转 private（不是删库）", rm.status === 200 && vis === "private", `visibility=${vis}`);

    const rs = await api(admin.cookie, "/api/admin/moderate", {
      method: "POST",
      body: JSON.stringify({ kind: "report", id: mine.id, action: "restore" }),
    });
    const vis2 = sql(`select visibility from videos where id='${targetId}'`);
    check("㉛ 人审「恢复」能把它放回 public（误判可回退）", rs.status === 200 && vis2 === "public", `visibility=${vis2}`);
  }
} catch (e) {
  console.error("FAILED: " + e.message);
  results.push({ name: "runner", ok: false, extra: e.message });
}

const bad = results.filter((r) => !r.ok);
console.log(`\n${bad.length ? "FAILED" : "ALL PASS"}  ${results.length - bad.length}/${results.length}`);
if (bad.length) process.exitCode = 1;
