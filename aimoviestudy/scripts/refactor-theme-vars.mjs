// 一次性把硬编码的深色叠加层改成变量，换皮肤才能整站生效。
// 用法：node scripts/refactor-theme-vars.mjs [--dry]
import { readdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { join } from "node:path";

const dir = "apps/web/app";
const dry = process.argv.includes("--dry");

const rules = [
  // 浅色/深色叠加层：rgba(244,242,238,x) → rgba(var(--overlay),x)
  [/rgba\(\s*244\s*,\s*242\s*,\s*238\s*,/g, "rgba(var(--overlay),"],
  // 主色的柔光/描边：rgba(255,90,44,x) → rgba(var(--accent-rgb),x)
  [/rgba\(\s*255\s*,\s*90\s*,\s*44\s*,/g, "rgba(var(--accent-rgb),"],
  // 玻璃底：底部 Tab 用 --glass，换浅色皮肤才不会留一条黑边
  [/background:\s*rgba\(\s*10\s*,\s*10\s*,\s*11\s*,\s*\.86\s*\)/g, "background:var(--glass)"],
  // 只出现在组件底色位置的几个深色十六进制，统一落到 --s1/--s2/--s3/--bg
  [/(background(?:-color)?:\s*)#141416\b/g, "$1var(--s1)"],
  [/(background(?:-color)?:\s*)#14141a\b/g, "$1var(--s1)"],
  [/(background(?:-color)?:\s*)#141416\b/g, "$1var(--s1)"],
  [/(background(?:-color)?:\s*)#1a1a1d\b/g, "$1var(--s2)"],
  [/(background(?:-color)?:\s*)#1b1b1f\b/g, "$1var(--s1)"],
  [/(background(?:-color)?:\s*)#121214\b/g, "$1var(--s1)"],
  [/(background:\s*)#131315\b/g, "$1var(--s1)"],
  [/(background:\s*)#232326\b/g, "$1var(--s3)"],
  [/(background:\s*)#1A1A1D\b/g, "$1var(--s2)"],
  [/0 0 0 6px #0A0A0B/g, "0 0 0 6px var(--bg)"],
  [/(color:\s*)#0A0A0B\b/g, "$1var(--bg)"],
  [/linear-gradient\(180deg,\s*#141416\s*0%,\s*#101012\s*100%\)/g, "linear-gradient(180deg,var(--s2) 0%,var(--s1) 100%)"],
  [/linear-gradient\(180deg,\s*#16161C\s*0%,\s*#0D0D11\s*100%\)/g, "linear-gradient(180deg,var(--s2) 0%,var(--s1) 100%)"],
  [/linear-gradient\(180deg,\s*#16161C,\s*#101014\)/g, "linear-gradient(180deg,var(--s2),var(--s1))"],
  [/linear-gradient\(140deg,\s*#2a2a27,\s*#101010\s*60%,\s*#3a3630\)/g, "linear-gradient(140deg,var(--s3),var(--s1) 60%,var(--s2))"],
  [/linear-gradient\(135deg,\s*#3a3a3e,\s*#1c1c20\)/g, "linear-gradient(135deg,var(--s3),var(--s2))"],
  [/linear-gradient\(135deg,\s*#1a1a1d,\s*#0d0d0f\)/g, "linear-gradient(135deg,var(--s3),var(--s1))"],
];

let touched = 0;
let total = 0;
for (const name of readdirSync(dir)) {
  const p = join(dir, name);
  if (!name.endsWith(".css") || !statSync(p).isFile()) continue;
  let src = readFileSync(p, "utf8");
  const before = src;
  const hits = [];
  for (const [re, to] of rules) {
    const n = (src.match(re) ?? []).length;
    if (n) {
      hits.push(`${re.source} × ${n}`);
      src = src.replace(re, to);
      total += n;
    }
  }
  if (src !== before) {
    touched++;
    if (!dry) writeFileSync(p, src, "utf8");
    console.log(`${name}: ${hits.join("; ")}`);
  }
}
console.log(`\n${dry ? "[dry] " : ""}files=${touched} replacements=${total}`);
