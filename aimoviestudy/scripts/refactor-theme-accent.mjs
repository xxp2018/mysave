// 第三遍：金色/主色渐变也走变量，浅色皮肤下不会留一块橘金色
import { readdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { join } from "node:path";

const dir = "apps/web/app";
const dry = process.argv.includes("--dry");

const rules = [
  [/#e0a13c/gi, "var(--gold, #E0A13C)"],
  [/linear-gradient\(90deg,\s*#ff7546,\s*#ffb03a\)/gi, "linear-gradient(90deg, var(--btn-hi, #FF7546), var(--accent-2, #FFB03A))"],
  [/linear-gradient\(180deg,\s*#ffb03a,\s*#ff7546\)/gi, "linear-gradient(180deg, var(--accent-2, #FFB03A), var(--btn-hi, #FF7546))"],
  [/linear-gradient\(118deg,\s*#FF9A5E\s*0%,\s*#FF5A2C\s*52%,\s*#FFB03A\s*100%\)/gi, "linear-gradient(118deg, var(--btn-hi, #FF9A5E) 0%, var(--accent, #FF5A2C) 52%, var(--accent-2, #FFB03A) 100%)"],
];

let total = 0;
for (const name of readdirSync(dir)) {
  const p = join(dir, name);
  if (!name.endsWith(".css") || !statSync(p).isFile()) continue;
  let src = readFileSync(p, "utf8");
  const before = src;
  let n = 0;
  for (const [re, to] of rules) {
    const hits = (src.match(re) ?? []).length;
    n += hits;
    src = src.replace(re, to);
  }
  if (src !== before) {
    total += n;
    if (!dry) writeFileSync(p, src, "utf8");
    console.log(`${name}: ${n}`);
  }
}
console.log(`\n${dry ? "[dry] " : ""}replacements=${total}`);
