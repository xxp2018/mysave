import type { ReactNode } from "react";
import { TERMS } from "@/content/learn";
import { TermTip } from "@/components/term-tip";

/**
 * 自动给正文里的行话套浮层（需求 F-9.1）。
 *
 * 长词优先匹配（「大远景」不会被「远景」抢先切走），每条最多标一次 ——
 * 满页虚线圈反而更难读。只在服务端跑，产出的是 RSC 元素，前端不用带整份词典。
 */

const TIPS = new Map(
  [...TERMS]
    .sort((a, b) => b.term.length - a.term.length)
    .map((t) => [t.term, { id: t.id, term: t.term, short: t.short, watch: t.watch, group: t.group }]),
);

const PATTERN = new RegExp(
  `(${[...TIPS.keys()]
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|")})`,
  "g",
);

export function glossify(text: string, opts?: { max?: number }): ReactNode {
  const max = opts?.max ?? Infinity;
  if (!text) return text;
  const parts = text.split(PATTERN);
  if (parts.length === 1) return text;

  let used = 0;
  return parts.map((part, i) => {
    // split 带捕获组：奇数位是命中的词
    if (i % 2 === 0) return part;
    const tip = TIPS.get(part);
    if (!tip || used >= max) return part;
    used += 1;
    return <TermTip key={`${part}-${i}`} label={tip.term} short={tip.short} watch={tip.watch} group={tip.group} termId={tip.id} />;
  });
}

/** 词典里认得的词（给验证脚本与专题页复用） */
export const TERM_WORDS = [...TIPS.keys()];
