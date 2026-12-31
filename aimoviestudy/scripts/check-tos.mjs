/**
 * 对象存储（火山引擎 TOS）接入验证：直传签发 → 浏览器 PUT → commit 落库 → 302 播放。
 * 跑法：pnpm exec node scripts/check-tos.mjs
 * 依赖：web 在 3000 端口、STORAGE_DRIVER=tos、测试账号 e2e72586@test.local。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const BASE = "http://127.0.0.1:3000";
const PASS = "pass12345";
const ADMIN = "e2e72586@test.local";
const ROOT = "D:\\WORK\\doubaosoft\\aimoviestudy";
const RUNTIME = "D:\\WORK\\doubaorj";
const PSQL = path.join(RUNTIME, "pgsql", "bin", "psql.exe");
const FFMPEG = path.join(RUNTIME, "ffmpeg", "bin", "ffmpeg.exe");
const DSN = "postgresql://postgres:postgres@127.0.0.1:5432/daoyan_dev";
const SAMPLE = path.join(RUNTIME, "tmp", "tos-sample.mp4");

const requireFromWeb = createRequire(pathToFileURL(path.join(ROOT, "apps", "web", "package.json")).href);
const { TOS } = requireFromWeb("@volcengine/tos-sdk");

let pass = 0;
let fail = 0;
const createdKeys = [];

function check(name, cond, extra = "") {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    console.log(`  ✗ ${name}${extra ? " — " + extra : ""}`);
  }
}

function cookieClient() {
  let cookie = "";
  return async function api(pathname, init = {}) {
    const res = await fetch(BASE + pathname, {
      ...init,
      headers: { cookie, ...(init.headers || {}) },
      redirect: "manual",
    });
    const setCookie = res.headers.getSetCookie?.() ?? [];
    const ses = setCookie.find((c) => c.startsWith("dy_session="));
    if (ses) cookie = ses.split(";")[0];
    return res;
  };
}

function psql(sql) {
  return execFileSync(PSQL, ["-v", "ON_ERROR_STOP=1", "-c", sql, DSN], {
    env: { ...process.env, PGPASSWORD: "postgres", PGCLIENTENCODING: "UTF8" },
    encoding: "utf8",
  });
}

function tosClient() {
  const env = fs.readFileSync(path.join(ROOT, ".env"), "utf8");
  const val = (k) => env.match(new RegExp(`^${k}="?([^"\\r\\n]*)"?`, "m"))?.[1];
  return {
    client: new TOS({
      accessKeyId: val("TOS_ACCESS_KEY_ID"),
      accessKeySecret: val("TOS_ACCESS_KEY_SECRET"),
      endpoint: val("TOS_ENDPOINT"),
      region: val("TOS_REGION"),
      bucket: val("TOS_BUCKET"),
    }),
    bucket: val("TOS_BUCKET"),
  };
}

const json = async (res) => {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 200) };
  }
};

async function main() {
  console.log("\n== 准备：2 秒竖屏样例视频 ==");
  fs.mkdirSync(path.dirname(SAMPLE), { recursive: true });
  if (!fs.existsSync(SAMPLE)) {
    execFileSync(
      FFMPEG,
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc=size=320x568:rate=24:duration=2",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=2",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-shortest",
        SAMPLE,
      ],
      { stdio: "ignore" },
    );
  }
  const size = fs.statSync(SAMPLE).size;
  const bytes = fs.readFileSync(SAMPLE);
  check("样例视频生成", size > 1000, `${size}B`);

  const anon = cookieClient();
  const api = cookieClient();

  console.log("\n== 1. 权限 ==");
  {
    const res = await anon("/api/uploads/presign?filename=a.mp4&size=1000", { method: "POST" });
    check("未登录 presign 401", res.status === 401, String(res.status));
    const r2 = await anon("/api/uploads");
    check("未登录素材列表 401", r2.status === 401, String(r2.status));
  }

  console.log("\n== 2. 登录 ==");
  {
    const res = await api("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: ADMIN, password: PASS }),
    });
    check("登录成功", res.status === 200, String(res.status));
  }

  console.log("\n== 3. 签发直传地址 ==");
  let signed;
  {
    const noSize = await api("/api/uploads/presign?filename=a.mp4", { method: "POST" });
    check("缺 size 400", noSize.status === 400, String(noSize.status));

    const tooBig = await api(`/api/uploads/presign?filename=a.mp4&size=${301 * 1024 * 1024}`, { method: "POST" });
    check("超 300MB 413", tooBig.status === 413, String(tooBig.status));

    const res = await api(`/api/uploads/presign?filename=sample.mp4&size=${size}&mime=video%2Fmp4`, {
      method: "POST",
    });
    signed = await json(res);
    check("签发 200", res.status === 200, String(res.status));
    check("返回 uploadUrl 指向 TOS", typeof signed.uploadUrl === "string" && signed.uploadUrl.includes("tos-cn-beijing.volces.com"));
    check("key 落在本人 uploads 目录", /^uploads\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.mp4$/.test(signed.key ?? ""), String(signed.key));
    if (signed.key) createdKeys.push(signed.key);
    const hasSession = typeof signed.uploadUrl === "string" && signed.uploadUrl.includes("X-Tos-Signature");
    check("uploadUrl 带预签名", hasSession);
  }

  console.log("\n== 4. 浏览器直传（PUT 到 TOS）==");
  {
    const res = await fetch(signed.uploadUrl, {
      method: "PUT",
      headers: { "content-type": "video/mp4" },
      body: bytes,
    });
    check("PUT 200", res.status === 200, String(res.status));
  }

  console.log("\n== 5. commit 入库 ==");
  let asset;
  {
    const forged = await api("/api/uploads/commit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        assetId: signed.assetId,
        key: `uploads/00000000-0000-0000-0000-000000000000/${signed.assetId}.mp4`,
      }),
    });
    check("别人的目录 400", forged.status === 400, String(forged.status));

    const missing = await api("/api/uploads/commit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ assetId: "11111111-1111-1111-1111-111111111111", key: "uploads/x/y.mp4" }),
    });
    check("非法 key 400", missing.status === 400, String(missing.status));

    const res = await api("/api/uploads/commit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ assetId: signed.assetId, key: signed.key, mime: "video/mp4" }),
    });
    const body = await json(res);
    asset = body.asset;
    check("commit 200", res.status === 200, `${res.status} ${JSON.stringify(body).slice(0, 120)}`);
    check("入库类型 upload", asset?.kind === "upload", String(asset?.kind));
    check("入库大小与文件一致", Number(asset?.sizeBytes) === size, `${asset?.sizeBytes} vs ${size}`);
    check("ffprobe 读出时长约 2 秒", Math.abs(Number(asset?.durationSec) - 2) < 0.5, String(asset?.durationSec));
    check("有音轨", asset?.hasAudio === true);
    check("storageKey 就是 TOS key", asset?.storageKey === signed.key);

    const dup = await api("/api/uploads/commit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ assetId: signed.assetId, key: signed.key, mime: "video/mp4" }),
    });
    check("重复 commit 409", dup.status === 409, String(dup.status));
  }

  console.log("\n== 6. 读取走对象存储 ==");
  {
    const res = await api(`/api/media/${asset.id}`);
    const loc = res.headers.get("location") ?? "";
    check("本地无文件时 302", res.status === 302, String(res.status));
    check("Location 指向 TOS 预签名", loc.includes("tos-cn-beijing.volces.com") && loc.includes("X-Tos-Signature"));

    const ranged = await fetch(loc, { headers: { range: "bytes=0-1023" } });
    check("预签名 URL 支持 Range 206", ranged.status === 206, String(ranged.status));
    check("Range 返回 1024B", ranged.headers.get("content-length") === "1024", String(ranged.headers.get("content-length")));
    const buf = Buffer.from(await ranged.arrayBuffer());
    check("首段与本地一致", buf.equals(bytes.subarray(0, 1024)));
  }

  console.log("\n== 7. 老的服务端中转上传仍然可用 ==");
  let proxied;
  {
    const res = await api(`/api/uploads?filename=proxy.mp4`, {
      method: "POST",
      headers: { "content-type": "video/mp4" },
      body: bytes,
    });
    const body = await json(res);
    proxied = body.asset;
    check("中转上传 200", res.status === 200, `${res.status} ${JSON.stringify(body).slice(0, 120)}`);
    check("中转后 storageKey 在 TOS", /^uploads\//.test(proxied?.storageKey ?? ""), String(proxied?.storageKey));
    if (proxied?.storageKey) createdKeys.push(proxied.storageKey);

    const local = path.join(RUNTIME, "storage", proxied.storageKey.split("/").join(path.sep));
    check("本地临时文件已删除", !fs.existsSync(local), local);

    const media = await api(`/api/media/${proxied.id}`);
    check("中转素材读取同样 302", media.status === 302, String(media.status));
  }

  console.log("\n== 8. 对象存储里确实有这两个对象 ==");
  {
    const { client, bucket } = tosClient();
    for (const key of createdKeys) {
      const head = await client.headObject({ bucket, key }).then(
        (r) => r.data,
        () => null,
      );
      check(`HEAD ${key.split("/").pop()} 存在`, head != null);
    }
  }

  console.log("\n== 9. 清理 ==");
  {
    const ids = [asset.id, proxied.id];
    psql(`delete from video_assets where id in ('${ids.join("','")}')`);
    const { client, bucket } = tosClient();
    for (const key of createdKeys) {
      await client.deleteObject({ bucket, key }).catch(() => {});
    }
    const left = await client.listObjects({ bucket, prefix: `uploads/` }).then((r) => r.data?.Contents ?? []);
    const ours = left.filter((o) => createdKeys.includes(o.Key));
    check("对象已删除", ours.length === 0, `${ours.length} 个还在`);
  }

  console.log(`\n${fail === 0 ? "ALL PASS" : "FAILED"}  ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
