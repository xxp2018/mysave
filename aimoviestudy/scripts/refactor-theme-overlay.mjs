// 第二遍：把「白色低透明度叠加」改成 --overlay，浅色皮肤才不会留一层洗不掉的白雾。
// 只动 alpha ≤ 0.08 的：那是顶面高光/浅描边，不是压在视频上的白字（白字 alpha 普遍 ≥ 0.5）。
import { readdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { join } from "node:path";

const dir = "apps/web/app";
const dry = process.argv.includes("--dry");

const rules = [
  [/rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*0?\.0([0-8])\d*\s*\)/g, (m) => m.replace(/rgba\(\s*255\s*,\s*255\s*,\s*255/g, "rgba(var(--overlay)")],
  [/(--hi:\s*)rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*0?\.0\d+\s*\)/g, "$1rgba(var(--overlay), 0.05)"],
];

let touched = 0;
let total = 0;
for (const name of readdirSync(dir)) {
  const p = join(dir, name);
  if (!name.endsWith(".css") || !statSync(p).isFile()) continue;
  let src = readFileSync(p, "utf8");
  const before = src;
  let n = 0;
  for (const [re, to] of rules) {
    const hits = src.match(re) ?? [];
    n += hits.length;
    src = typeof to === "string" ? src.replace(re, to) : src.replace(re, (...args) => to(args[0]));
  }
  if (src !== before) {
    touched++;
    total += n;
    if (!dry) writeFileSync(p, src, "utf8");
    console.log(`${name}: ${n}`);
  }
}
console.log(`\n${dry ? "[dry] " : ""}files=${touched} replacements=${total}`);
