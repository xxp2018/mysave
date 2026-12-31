// 验证 F-3.10 昵称 30 天限改 1 次
// 用法：node check-nickname.mjs
// 用真实接口 + psql 改时间戳模拟「冷却到期」
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const BASE = "http://127.0.0.1:3000";
const EMAIL = "s960427@test.local";
const PASS = "pass12345";
const PSQL = "D:\\WORK\\doubaorj\\pgsql\\bin\\psql.exe";
const DSN = "postgresql://postgres:postgres@127.0.0.1:5432/daoyan_dev";

let failed = 0;
const check = (ok, name, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
};

let cookie = "";
async function api(path, init = {}) {
  const res = await fetch(BASE + path, {
    ...init,
    headers: { "content-type": "application/json", cookie, ...(init.headers || {}) },
    redirect: "manual",
  });
  const ses = (res.headers.getSetCookie?.() ?? []).find((c) => c.startsWith("dy_session="));
  if (ses) cookie = ses.split(";")[0];
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}
// psql -c 带中文会 UTF8 报错，统一写无 BOM 的 .sql 再用 -f
let sqlSeq = 0;
const sql = (q) => {
  const file = `D:\\\\WORK\\\\doubaorj\\\\tmp\\\\nick-${process.pid}-${++sqlSeq}.sql`;
  writeFileSync(file, JSON.stringify(q).slice(1, -1) + "\n", "utf8");
  const r = spawnSync(PSQL, ["-t", "-A", "-f", file, DSN], {
    env: { ...process.env, PGPASSWORD: "postgres", PGCLIENTENCODING: "UTF8" },
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`psql 失败：${r.stderr}`);
  return r.stdout.trim();
};

const login = await api("/api/auth/login", { method: "POST", body: JSON.stringify({ email: EMAIL, password: PASS }) });
check(login.status === 200 && !!cookie, "登录测试账号", `status=${login.status}`);
if (!cookie) process.exit(1);

const before = await api("/api/auth/me");
const original = before.json?.user?.nickname ?? "";
const id = before.json?.user?.id ?? "";
check(original.length > 0, "读到当前昵称", original);

// 先把状态清干净：当作从没改过
sql(`update users set nickname_changed_at = null where id = '${id}'`);
const first = await api("/api/auth/me", { method: "PATCH", body: JSON.stringify({ nickname: `${original}·甲` }) });
check(first.status === 200, "没改过时能改第一次昵称", `status=${first.status} ${first.json?.error ?? ""}`);
const afterFirst = await api("/api/auth/me");
check(afterFirst.json?.user?.nickname === `${original}·甲`, "新昵称生效", afterFirst.json?.user?.nickname);
check(!!afterFirst.json?.user?.nicknameChangedAt, "记下了改昵称的时间");

const second = await api("/api/auth/me", { method: "PATCH", body: JSON.stringify({ nickname: `${original}·乙` }) });
check(second.status === 400 && /30 天只能改 1 次/.test(second.json?.error ?? ""), "冷却期内再改被拒", `${second.status} ${second.json?.error ?? ""}`);
check(/还有 30 天|还有 29 天/.test(second.json?.error ?? ""), "错误里带剩余天数", second.json?.error ?? "");

const same = await api("/api/auth/me", { method: "PATCH", body: JSON.stringify({ nickname: `${original}·甲` }) });
check(same.status === 200, "提交同名不算改，不拦", `status=${same.status}`);

const other = await api("/api/auth/me", { method: "PATCH", body: JSON.stringify({ bio: "冷却期里简介照样能改" }) });
check(other.status === 200, "冷却只锁昵称，简介照改", `status=${other.status}`);

const meHtml = await (await fetch(`${BASE}/me`, { headers: { cookie } })).text();
check(meHtml.includes("已锁定 · 还剩"), "资料页标出「已锁定 · 还剩 N 天」");
check(/id="me-nickname"[^>]*disabled/.test(meHtml) || /disabled[^>]*id="me-nickname"/.test(meHtml), "锁定期间昵称输入框置灰");

// 把时间戳推到 31 天前，模拟冷却到期
sql(`update users set nickname_changed_at = now() - interval '31 days' where id = '${id}'`);
const third = await api("/api/auth/me", { method: "PATCH", body: JSON.stringify({ nickname: `${original}·丙` }) });
check(third.status === 200, "冷却 30 天过后自动解锁", `status=${third.status} ${third.json?.error ?? ""}`);

// 收尾：昵称改回原名、时间戳清空、简介复原
sql(`update users set nickname = '${original}', nickname_changed_at = null, bio = null where id = '${id}'`);
const final = await api("/api/auth/me");
check(final.json?.user?.nickname === original, "已恢复原昵称", final.json?.user?.nickname);

console.log(failed === 0 ? "ALL PASS" : `${failed} FAILED`);
process.exitCode = failed ? 1 : 0;
