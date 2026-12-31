// 背景图上传验证：node fetch + FormData（和浏览器同一条路径，PS 的 multipart 会被 Next 判成没收到文件）
// 用法：node check-cover.mjs
import { readFileSync } from "node:fs";

const BASE = "http://127.0.0.1:3000";
const COVER = "D:\\WORK\\doubaorj\\tmp\\cover.jpg";

const login = await fetch(`${BASE}/api/auth/login`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email: "s747733@test.local", password: "pass12345" }),
});
const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
if (!cookie) throw new Error("登录没拿到 cookie");

const bytes = readFileSync(COVER);
const fd = new FormData();
fd.append("file", new Blob([bytes], { type: "image/jpeg" }), "cover.jpg");
const up = await fetch(`${BASE}/api/auth/cover`, { method: "POST", headers: { cookie }, body: fd });
const upJson = await up.json();
console.log(`1) 传背景图 -> ${up.status} ok=${upJson.ok} coverUrl=${upJson.coverUrl ?? ""} ${upJson.error ?? ""}`);

if (upJson.coverUrl) {
  const img = await fetch(`${BASE}${upJson.coverUrl}`);
  const buf = Buffer.from(await img.arrayBuffer());
  console.log(`2) 读背景图 -> ${img.status} ${img.headers.get("content-type")} ${buf.length} bytes`);
}

const me = await fetch(`${BASE}/me`, { headers: { cookie } });
const meHtml = await me.text();
console.log(`3) /me 含 me-cover：${meHtml.includes("me-cover")}  含 A4 标签：${meHtml.includes("A4 ")}`);

// 留一张图给截图用，最后再撤
